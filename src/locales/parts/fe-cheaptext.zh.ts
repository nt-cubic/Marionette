/** P1-13 cheap text model settings dialog. */
export const zh = {
  "cheapText.title": "辅助文本模型",
  "cheapText.lead":
    "用一个小而便宜的模型生成会话标题、分支名和提交摘要。它独立于对话，不计入 agent 的额度统计；没有可用来源时，标题会保留第一条消息。",
  "cheapText.enable": "启用辅助文本生成",
  "cheapText.secModel": "模型",
  "cheapText.secLimits": "限制",
  "cheapText.source": "来源",
  "cheapText.sourcePlaceholder": "自动选择（开箱即用）",
  "cheapText.model": "模型",
  "cheapText.modelPlaceholder": "填写模型 ID",
  "cheapText.style": "标题风格",
  "cheapText.stylePlaceholder": "可选，例如：简短、动宾结构",
  "cheapText.maxTokens": "最大输出 token",
  "cheapText.timeout": "超时（毫秒）",
  "cheapText.limitsHint":
    "输出上限 16–512 token；超时 1500–30000 毫秒。范围外会自动收敛。",
  "cheapText.readinessReady": "凭据就绪",
  "cheapText.readinessMissing": "缺少可用密钥",
  "cheapText.readinessOff": "已关闭：只保留首句标题",
  "cheapText.readinessUnset": "还没有选择来源和模型",
  "cheapText.readinessProtocol": "这个来源不能用于辅助文本",
  "cheapText.savedReady": "当前配置可用",
  "cheapText.savedMissing": "当前配置缺少密钥",
  "cheapText.savedUnset": "当前还没有保存配置",
  "cheapText.noSources":
    "还没有可选的来源。先在「模型设置」里添加 API Key 或自定义来源。",
  "cheapText.loading": "正在读取配置…",
  "cheapText.save": "保存",
  "cheapText.saving": "保存中…",
  "cheapText.saveFailed": "保存失败",
  "cheapText.savedStatus":
    "已保存。新配置会用于之后的标题、分支名和提交摘要。",
  "cheapText.enhanceSec": "提示词增强",
  "cheapText.enhanceEnable": "启用提示词增强",
  "cheapText.enhanceModel": "改写用模型",
  "cheapText.enhanceFollow": "跟随辅助文本模型",
  "cheapText.enhanceOff": "已关闭，输入框不显示增强按钮",
  "cheapText.enhanceUnset": "跟随的模型还没有配置",
  "cheapText.enhanceReady": "就绪，输入框会显示增强按钮",
  "cheapText.enhanceNote":
    "输入框旁的闪光按钮会把草稿原地改写成可执行的提示词：只理顺、不补全，路径与命令逐字保留，拿不准的地方标成「假定」。改完可一键恢复原文。",
  "cheapText.enhancePrivacy":
    "点增强时，草稿会发送到上面这个来源。它不经过 agent，也不计入 agent 的额度统计。",
} as const;
