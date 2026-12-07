/**
 * Soft 主题预览用的「子代理」演示数据（只在 previewScene() === "ref" 时，
 * DelegationRoutingDialog 拿它代替 delegation_routing_settings 命令）。
 */
import { previewScene } from "../mockScene";

const AGENTS: [string, string][] = [
  ["claude-code", "Claude Code"],
  ["codex", "Codex CLI"],
  ["opencode", "OpenCode"],
  ["grok-build", "Grok Build"],
  ["deepseek-harness", "DeepSeek Harness"],
  ["zcode", "ZCode"],
];

export function previewDelegationSnapshot<T>(): T | null {
  if (previewScene() !== "ref") return null;
  return {
    settings: {
      agents: AGENTS.map(([agentId], index) => ({
        agentId,
        disabled: index === 3,
        allowedModels: index === 0 ? ["sonnet-5.5", "haiku-5.5"] : null,
        preferredModel: index === 0 ? "sonnet-5.5" : null,
        maxModelCallsPerTask: index === 0 ? 40 : 0,
        maxCostPerTaskUsd: 0,
      })),
      disabledSources: [],
      disabledSourceModels: {},
      allowUnknownQuota: true,
      maxConcurrentDelegations: 0,
      presets: [
        {
          id: "preset-preview-ds",
          alias: "ds-flash",
          agentId: "codex",
          modelId: "source-deepseek/deepseek-v4.1-flash",
        },
      ],
      defaultPresetId: "preset-preview-ds",
    },
    agents: AGENTS.map(([agentId, label], index) => ({
      agentId,
      label,
      enabled: true,
      models:
        index === 0
          ? [
              { id: "opus-5.5", label: "opus-5.5" },
              { id: "sonnet-5.5", label: "sonnet-5.5" },
              { id: "haiku-5.5", label: "haiku-5.5" },
              { id: "source-zhipu/glm-5.4", label: "GLM-5.4", sourceId: "source-zhipu" },
            ]
          : [{ id: "source-deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", sourceId: "source-deepseek" }],
    })),
    sources: [
      { id: "source-zhipu", ids: ["source-zhipu"], label: "智谱 GLM", host: "open.bigmodel.cn" },
      { id: "source-deepseek", ids: ["source-deepseek"], label: "DeepSeek", host: "api.deepseek.com" },
    ],
  } as T;
}
