# 收纳盒（memo-box）开发手册

一句话：karakeep 式「收集→整理成对话」——文字/链接/图片/文件收进 `~/.marionette/memos/`，
整窗接住 OS 拖放，一键整理成对话或文档。

## 文件地图（改 X 找 Y）

| 想改什么 | 去哪 | 备注 |
|---|---|---|
| 存储层 | `src-tauri/src/memos.rs` → `~/.marionette/memos/` | `index.json`（原子写、读失败 fail-open 空表、500 条上限）+ `files/`（内容哈希命名，重拖同内容=同条目；文件夹整树复制不去重） |
| 页面组件 | `src/components/MemoBox.tsx` | 无 `showClose`（标题与关闭在挂载点铬里） |
| 侧栏分组 | `ProjectShelf.tsx` 的 `memoSessions` prop + `src/lib/sessionGroups.ts::splitShelfChatSessions` | 聊天下方「收纳盒」分组，非空才显示 |
| 伪标签挂载 | App.tsx `memoOpen`（标签存在）/`memoActive`（选中）；`SessionTabs` 的 `memoTab` prop | 普通窗口=标签页；也可拖到其它窗格或拆成独立窗口。 |
| 整窗拖放 | `MemoBox` 的 onDragDropEvent | **不做 rect 命中测试**（见红线） |
| 命令 | `create_chat_session` 的 `origin` 参数 | 白名单只认 `"memo"`，其余回落 `"user"` |
| 幽灵项目过滤 | `sessionGroups.ts::withoutGhostProjects` | 旧 inbox 项目（rootPath→`~/.marionette/inbox`） |

## 红线（绝不能做）

- **memo 页激活时整窗接住 OS 拖放，不做 rect 命中测试**：旧实现只认页面矩形，
  拖到侧栏/标签行=无声 no-op（本机 memos 目录从未落盘的事故根因）。`enter` 无
  paths 不武装（页内 memo 行拖拽保持纯 HTML5 链路）。
- **「开新对话」一律建 `origin:"memo"` 的 Chat 会话**：memo 会话在运行时**就是普通
  Chat 会话**（spawn cwd/prefs/标签全走 CHAT_PROJECT_ID 原路径）——**别给它开新
  特判分支**。「整理成文档」开着项目仍建进项目，没开项目落收纳盒组。
- **别恢复 inbox 收集箱项目**（10-22 方案遗留，已清）。
- **图片卡禁止定高 `cover` 裁切**：`memoImageOrient` 按横竖比完整显示（横图铺满宽、
  竖图触顶后收窄，`object-fit:contain`）。

## 交互清单（现状）

1. 整窗拖入（OS 级）；页内拖到输入框（HTML5）；多选开新对话/整理成文档。
2. 单列帖子流：顶部 `memo-box__compose`（Ctrl+Enter 保存；裸 URL 转 link 条目）。
3. 不同卡片按 text/image/link/file 渲染，图片用 `object-fit: contain`。
4. 收纳盒标签可拖到其它窗格、拖出主窗口，或点标签上的 ↗ 直接拆成独立窗口。
5. 独立窗口带最小化、最大化、关闭与「合并回主窗口」。

## 验证

```bash
npx tsx scripts/verify-memo-box.mts
npm run build && npx tsc --noEmit
```

真机：拖文件进 memo 页 → 开新对话带材料清单 → 重拖同内容不出新条目；再点 ↗ 确认独立窗口与合并回主窗。

## Sources

- `AGENTS.md` Memo Box section
- `src-tauri/src/memos.rs`
- `src/components/MemoBox.tsx`
- `src/lib/detachedWindow.ts`
