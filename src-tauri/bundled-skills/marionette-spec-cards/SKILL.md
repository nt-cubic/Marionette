---
name: spec-cards
description: 在回复里用 ```spec 围栏（JSON）渲染生成式卡片：card / table / steps / chart + actions。适合状态摘要、对比表、步骤清单和指标图表；不用于普通代码块或长篇正文。
---

# 生成式卡片（```spec）

当你想让用户「一眼说清」结构化结果时，在回复里写一个 ` ```spec ` 围栏，里面放一个 JSON 对象。Marionette 会把它渲染成原生卡片，而不是代码块。

- **什么时候用**：部署/任务状态摘要、方案对比、步骤与进度清单、小型指标图（柱 / 折线 / 饼）、带下一步按钮的结论卡。
- **什么时候不用**：普通代码示例（用真实语言围栏，如 ` ```ts `）、长段解释（用普通 Markdown）、大数据集（下面有严格上限）。
- 围栏内容必须是**严格 JSON**：不能有注释、尾逗号或多余文字。流式尚未写完时界面会安静地显示「等待数据完整」，不会报错，所以可以放心逐字生成。
- 一次回复可以放多张卡片，每张围栏只有一个顶层对象；`type` 必填，取值 `card` / `table` / `steps` / `chart`。
- 所有类型都支持可选的 `title`（≤300 字符）和 `actions`：1–6 个 `{ "label": "…", "prompt": "…" }`（`label` ≤160 字符，`prompt` ≤8000 字符）。点击按钮只会把 `prompt` 预填进输入框，**不会自动发送**，所以 `prompt` 要写成用户会说的完整一句话。
- **上限与安全**：原始 JSON ≤ 131072 字符，嵌套深度 ≤ 64；禁止 `__proto__` / `constructor` / `prototype` 键；任何超限或形状错误都会降级成「数据未完整或格式错误」的卡片。
- 颜色 `tone` 只有四种：`ok`（绿）、`warn`（黄）、`err`（红）、`dim`（灰）。不要写十六进制色值。

## 字段形状与上限

### card
- `fields`（必填，1–40 项）：`{ "name": "…" (≤120), "value": "…" (≤8000), "hint": "…" (可选, ≤1000) }`
- `body`（可选，≤20000 字符）：卡片底部的补充说明。

### table
- `columns`（必填，1–32 个非空字符串，每个 ≤200 字符）：表头。
- `rows`（必填，1–200 行）：每行是与 `columns` 等长的数组；单元格是字符串（≤2000 字符）或 `{ "text": "…", "tone": "ok|warn|err|dim" }`。

### steps
- `items`（必填，1–100 项）：`{ "label": "…" (≤500), "state": "done" | "active" | "todo" | "error", "note": "…" (可选, ≤1000) }`

### chart
- `chart`（必填）：`"bar"` | `"line"` | `"pie"`。
- `series`（必填，1–8 组）：`{ "name": "…" (可选, ≤200), "points": [ { "label": "…" (可选, ≤200), "value": 数字（有限） } ] }`，每组 1–200 个点。

## 示例

### 1. 部署状态卡（card）

````markdown
```spec
{
  "type": "card",
  "title": "发布状态",
  "fields": [
    { "name": "环境", "value": "prod", "hint": "us-east-1" },
    { "name": "版本", "value": "v1.2.3" },
    { "name": "回滚点", "value": "v1.2.2" }
  ],
  "body": "灰度 20%，错误率正常。",
  "actions": [
    { "label": "继续放量", "prompt": "把 prod 灰度从 20% 提到 50%，先检查错误率。" },
    { "label": "回滚", "prompt": "把 prod 回滚到 v1.2.2 并确认健康检查。" }
  ]
}
```
````

### 2. 方案对比表（table）

````markdown
```spec
{
  "type": "table",
  "title": "方案对比",
  "columns": ["方案", "延迟", "成本", "结论"],
  "rows": [
    ["缓存直读", "8 ms", "低", { "text": "推荐", "tone": "ok" }],
    ["回源查询", "120 ms", "中", { "text": "可用", "tone": "warn" }],
    ["全量重算", "900 ms", "高", { "text": "不建议", "tone": "err" }]
  ],
  "actions": [
    { "label": "采用缓存直读", "prompt": "实现缓存直读方案，并补上缓存失效与回归测试。" }
  ]
}
```
````

### 3. 执行步骤（steps）

````markdown
```spec
{
  "type": "steps",
  "title": "迁移进度",
  "items": [
    { "label": "冻结写入", "state": "done" },
    { "label": "导出旧数据", "state": "done", "note": "12.4 GB" },
    { "label": "双写校验", "state": "active", "note": "跑到 62%" },
    { "label": "切换读路径", "state": "todo" },
    { "label": "回滚预案演练", "state": "error", "note": "等待负责人确认" }
  ]
}
```
````

### chart 形状速记

图表的 JSON 形状如下（`chart` 换成 `"bar"`、`"line"` 或 `"pie"` 即可）：

```json
{
  "type": "chart",
  "chart": "bar",
  "title": "各环境耗时（ms）",
  "series": [
    { "name": "p50", "points": [ { "label": "dev", "value": 42 }, { "label": "prod", "value": 58 } ] }
  ]
}
```
