# tools — Windows 启动 / 构建 / 发布

根目录的 GUI 双击入口只有 `..\start-marionette.bat`，其余脚本都在这里；根目录的另一个文件 `install.ps1` 是发布资产（一行安装器，`releases/latest/download/install.ps1` 靠它），属有意例外。
本目录同时用来放本地二进制：`build-portable.bat` 会优先找 `upx.exe` 或 `upx\upx.exe`。

右下角「检查更新」直接显示 GitHub 最新 Release 的正文，发布前请在对应的 `docs/releases/v<版本号>.md` 写好面向用户的更新日志。已有 tag 重传资产不会更新正文；需要修改已发布的日志时，另行编辑 GitHub Release 正文。

| 脚本 | 用途 |
|---|---|
| `build-portable.bat` | 打便携版：默认使用进程内 Rust 引擎，产物在 `release\<版本号>\Marionette.exe`（按版本分目录，运行中的**旧版本**不会锁住新构建）。**同一版本号在跑时**（`Marionette.exe` 被占用）不再报错退场：自动降级写成 `release\<版本号>\Marionette (N).exe`（N 取最小空闲号，1–99）并照常 `exit 0`，且**不动** `current-build.txt`/快捷方式（指针必须留在 `publish-release` 会传的那份 canonical `Marionette.exe`）。默认不导入/编译 magpie；一个发布周期的回退用 `MARIONETTE_ENGINE=magpie`。环境变量：`SKIP_UPX=1`、`REQUIRE_UPX=1`、`INSTALL_UPX=1`、`NOPAUSE=1`；magpie 回退时另认 `SKIP_MAGPIE_IMPORT=1`（沿用已有 `third_party\magpie`）、`MAGPIE_TAG=v…`（钉死种子版本） |
| `launch-latest.vbs` / `.ps1` | Stable shortcut launcher; reads `release/current-build.txt`, which is updated after a successful portable build. Use `.ps1 -ShowTarget` to inspect the target; exit an older instance before launching a new one (the launcher says so when one is still running, e.g. hidden by background residency). |
| `publish-release.bat` | 把 `release\<版本号>\Marionette.exe` 发到 GitHub Release（`gh`）。**同时上传仓库根的 `install.ps1`**（一行安装器，`releases/latest/download/install.ps1` 这个地址靠它成立）。默认读取 `docs\releases\v<版本号>.md` 作为用户更新说明；不存在时才生成安装/校验摘要。已有同 tag 则 `--clobber` 覆盖资产。可选 `-NotesFile`、`-Draft` |
| `import-magpie.ps1` | 吸纳/更新 magpie 回退源码进 `third_party\magpie`（只留构建子集）。不传 `-Tag` 时取上游 **latest 稳定 release**；可 `-Tag v…` 或环境变量 `MAGPIE_TAG`。仅 `MARIONETTE_ENGINE=magpie` 的发布回退路径会调用。**导入后自动重放引擎种子补丁**（`magpie-seed\main_seed.go` → `main_seed.go` + 给上游 `main.go` 加 `!marionette_seed` guard）：便携版内嵌的是精简"纯网关"magpie（绕过 `internal/cli` 整个 agent 管理器，UPX 载荷 ~12MB vs 完整 ~19.6MB），上游重构导致补丁失配会在编译时报错，不会静默 |
| `magpie-seed/` | 引擎种子补丁源：`main_seed.go`（build tag `marionette_seed`）只挂 gateway/routing/usage 三个插件，跑 `serve` 以及精简 `provider`/`group`/`models`（自定义来源登记不需要上游完整 magpie）。改插件集/启动序列在这里改，`import-magpie.ps1` 会把它拷进 `third_party\magpie`。**2026-11-17 起裁掉 `stats.Run`**（上游遥测 + 它是 `internal/agent` 唯一入口，-1.45MB packed）。上游盯梢/移植管线在 `scripts\upstream-watch.mts`（本地研究克隆默认 `<repo>/../magpie-upstream`，不建 fork 零推送），合同清单 `docs\plan-engine-contract.md` |
| `rebuild-quick.bat` | 增量重建 debug 二进制并重启；Vite 还在跑就只重启 exe |
| `start-marionette-quick.bat` | 已有 debug 构建时的快速启动：只拉起 Vite + `marionette.exe`，跳过工具链检查 |
| `doctor.bat` / `doctor-fix.bat` | Double-click health check: runs `Marionette.exe --doctor` (no window, no instance lock, no engine wake, no tokens) and prints `~/.marionette/logs/doctor-report.txt`. `doctor-fix.bat` adds `--fix` (removes dead bridge bindings and saved shared-model choices the engine no longer lists; writes `.bak` first, refuses while the app is running). Exit 0/1/2 = ok/warn/fail. |
| `bump-version.bat` | 版本号提升的包装（转发给 `bump-version.ps1`；不带参数会交互询问）。完成后提示接着 `build-portable`、再 `publish-release` |
| `bump-version.ps1` | 一次改完 `package.json`、`package-lock.json`、`src-tauri\tauri.conf.json`、`Cargo.toml`、`Cargo.lock` |
| `ensure-msvc.bat` | 检查 MSVC / Windows SDK，缺失时可经 winget 安装 |
| `ensure-rust.bat` | 检查 Rust 工具链，缺失时可经 rustup 安装 |
| `run-tests-msvc.bat` | 在没有全局 VS 环境的 shell 里跑 cargo 测试（先 `call` vcvars64 再转发参数到 `src-tauri` 的 `cargo test --bin marionette`）。用法：`tools\run-tests-msvc.bat <过滤词>`；真机 oracle 加 `-- --ignored --nocapture`（如 `antigravity_quota_oracle`） |
| `probe-computer-helper.py` | 自检：对一个构建产物跑 CU helper 协议四连（Ready/未知 op 拒绝/假 configure 拒绝/stdin 关净退）。用法 `python tools/probe-computer-helper.py <Marionette.exe>` |
| `probe-cu-e2e.py` | 自检：helper → cua-driver → list-windows 端到端（用真机已装的驱动，打印窗口清单与 grantable 标记） |
| `capture-window.py` | PrintWindow 拍任意顶层窗（注意：GPU 合成内容在部分沙箱/虚拟 GPU 下拍不出，验证浏览器/CU 画面优先用 CDP screenshot 或 DOM 几何） |
| 环境钩子 `MARIONETTE_AUTO_BROWSER_TAB=1` (可选 `MARIONETTE_AUTO_BROWSER_URL` 指定页面) / `MARIONETTE_AUTO_CU_CHECK=1` / `MARIONETTE_SKIP_AGENT_AUTO_UPDATE=1` | E2E 演练：开机自动开浏览器标签（冻死复现）/ 自动跑 CU 面板全流程（日志看 `[cu-check]`；冻死检测口径 = 数 `ui-heartbeat`，60s 一条，停跳即 JS 冻死；心跳在跳但末尾 `frames=stalled` = JS 活着、GPU 侧不出帧，看门狗会重启 GPU 进程）/ 跳过启动时的 agent 自动升级（一次性隔离实例必须带，否则会对全局 npm 包做 `npm install -g`；正常使用不要设）。环境开关 `MARIONETTE_DISABLE_ACP_JOURNAL=1`：关掉 ACP 事件投递日志（`~\.marionette\acp-journal\`，页面重载/被杀后按转录游标补收的来源），只用于排查与 `verify-durability-e2e.mjs --no-journal` 的反向验证；正常使用不要设 |
| `demo-instance.bat` / `.ps1` | 起一个隔离的演示实例：`USERPROFILE` 与 `WEBVIEW2_USER_DATA_FOLDER` 都指向临时 profile，只看得见预置的 `demo-app`，用于截图与试用 |
| `build-now.ps1` | 本地快捷打便携版（设 `SKIP_MAGPIE_IMPORT=1` + `NOPAUSE=1` 后转发 `build-portable.bat`）；路径基于 `$PSScriptRoot`，可从任意工作目录调用 |
| `install-app.ps1` | 把 `release\current-build.txt` 指向的构建**装成正式应用**：拷进 `%LOCALAPPDATA%\Programs\Marionette`、建开始菜单快捷方式、目录加进用户 PATH。免管理员；重跑即升级（安装路径不变，应用内更新 `app_update.rs` 也原地替换这个 exe，快捷方式永不失效）。`-Uninstall` 卸载（保留 `~\.marionette` 用户数据）。**面向最终用户的一行版是仓库根的 `install.ps1`**（从 GitHub Release 下载 exe 而不是拷 `release\`，两者逻辑同步维护） |
| `web-chat-bridge\` | 内置 ChatGPT / DeepSeek **网页版**聊天桥的源码（随 exe 编译携带，无需手动注册；CDP 驱动浏览器，不经引擎、无工具）。见其 `README.md` |

`ensure-*.bat` 由其它脚本 `call`，一般不单独双击。
`REQUIRE_UPX=1` 现在同时拦「UPX 未安装」和「压缩失败」：两种情况都直接 fail，不再静默发出未压缩产物；exe 被占用写 `.new.exe` 时该模式也会 fail（发布管线要的是真产物）。

## 演示实例（截图用）

`demo-instance.bat` 准备一个丢弃式的 profile（默认 `%TEMP%\marionette-demo`）并在其中启动一个实例：

- **隔离**：`USERPROFILE` 与 `WEBVIEW2_USER_DATA_FOLDER` 都指向该 profile，所以 `projects.json`、会话、日志、单实例锁、WebView2 存储（主题 / 布局 / localStorage）全在临时目录里 —— 真实数据不会被读写，正在用的实例也不会被踢（单实例锁在 `<USERPROFILE>\.marionette\instance.lock`，换 profile 就互不相干）。
- **隔离的只是数据，不是机器**：实例启动时照常执行 agent 自动更新，`npm install -g` 改的是**全局** npm 包（2026-11-26 实锤：一个 `-AgentConfig none -NoSeed` 的隔离实例把 `@openma/deepseek-harness-acp` 和 `zcode-acp-server` 升了级）。这不是 bug——正式实例下次启动也会这么做——但只是想拍图或量内存时要心里有数。
- **预置**：`demo-app` 演示项目（一个小 git 仓库，带一个未提交改动）已经写进演示 profile 的 `projects.json`，所以窗口里看不到任何真实项目或对话。
- **拍图状态**：默认再写一份预置对话——`demo-seed\session.json.tmpl` 落成 `<demo-app>\.marionette\sessions\index.json` 里的一条会话，`demo-seed\transcript.jsonl.tmpl` 落成同目录 `transcripts\<id>.jsonl`。内容是「读文件 → 改文件 → 跑命令 → 回复带代码块」的一整回合（SessionEvent JSONL，`parseTranscriptEvents` 直接吃得下），**不跑 agent、不耗额度、每次构图一样**；模板里的中文和文案随便改，时间戳由脚本填。`-NoSeed` 跳过。
- **语言**：`-Lang zh-CN`（默认）给 WebView2 传 `--lang`，时钟按中文排版；机器是日文/英文区域设置时也不会冒出「午後 0:26」。
- **agent**：默认把 `~/.grok/config.toml` 拷进演示 profile，否则实例里没有可用的 agent 能回答。**这份副本含凭据**，用完删掉整个演示目录即可；`-AgentConfig none` 可跳过。
- 重复运行会复用同一个 profile（对话历史保留）；同一 profile 再次启动会按单实例逻辑交给已在运行的那个，不会开第二个窗口。预置会话用固定 id，重跑会原地替换，不会长出第二条。

参数：`-DemoRoot <path>`、`-AgentConfig grok|none`、`-Exe <path>`、`-Lang <tag>`、`-NoSeed`。

抓图：对目标窗口句柄用 `PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT)`。不要用 `SetForegroundWindow` + 屏幕截图 —— Windows 会拒绝后台进程抢前台，结果抓到的是上层窗口（也就是你真实在用的那个实例）的画面。

改这些脚本时注意：脚本现在位于 `tools\`，仓库根要用 `%~dp0..` 表示。
