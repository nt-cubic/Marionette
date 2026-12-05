/**
 * Soft 主题预览用的「模型设置」演示数据（只在 previewScene() === "ref" 且
 * ppage=settings 时被 api.ts / modelLibrary.ts 的预览分支取用）。
 *
 * 文案与状态照设计画布 I / S：Claude 订阅已登录（Max 计划）且共享开着，
 * 右栏三条额度环（5 小时 22%、7 天 64%、Opus 7 天 31%），模型清单三行；
 * 左栏来源为 智谱 GLM / DeepSeek / Ollama / OpenRouter。
 */
import { previewScene } from "../mockScene";
import type { SourceScan } from "../modelLibrary";
import type { EngineFamilyModels, EngineQuotaEntry } from "../api";

const MINUTE = 60_000;

function ahead(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

/** 下个周四 09:00（画布上的「周四 09:00 重置」）。 */
function nextThursday(): string {
  const date = new Date();
  let diff = (4 - date.getDay() + 7) % 7;
  if (diff === 0 && date.getHours() >= 9) diff = 7;
  date.setDate(date.getDate() + diff);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

/** 预览里的「模型设置」板：只在 scene=ref & ppage=settings 时启用。 */
export function modelSettingsPreview(): boolean {
  if (previewScene() !== "ref") return false;
  try {
    return new URLSearchParams(window.location.search).get("ppage") === "settings";
  } catch {
    return false;
  }
}

export function previewModelSettingsScan(): SourceScan | null {
  if (!modelSettingsPreview()) return null;
  return {
    sources: [
      {
        id: "zhipu", label: "智谱 GLM", endpoint: "https://open.bigmodel.cn/api/paas/v4", protocol: "chat",
        origins: ["Marionette · credentials.json#zhipu"], issue: null,
        models: [
          { id: "glm-5.4", label: "GLM-5.4", nativeIds: {} },
          { id: "glm-5.3", label: "GLM-5.3", nativeIds: {} },
        ],
      },
      {
        id: "deepseek", label: "DeepSeek", endpoint: "https://api.deepseek.com/v1", protocol: "chat",
        origins: ["Marionette · credentials.json#deepseek"], issue: null,
        models: [
          { id: "deepseek-v4.1", label: "DeepSeek V4.1", nativeIds: {} },
          { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", nativeIds: {} },
        ],
      },
      {
        id: "ollama", label: "Ollama", endpoint: "https://ollama.com/v1", protocol: "chat",
        origins: ["Marionette · credentials.json#ollama"], issue: null,
        models: [
          { id: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", nativeIds: {} },
          { id: "qwen-3.5", label: "Qwen 3.5", nativeIds: {} },
        ],
      },
      {
        id: "openrouter", label: "OpenRouter", endpoint: "https://openrouter.ai/api/v1", protocol: "chat",
        origins: ["Marionette · credentials.json#openrouter"], issue: null,
        models: [
          { id: "moonshotai/kimi-k3", label: "Kimi K3", nativeIds: {} },
        ],
      },
    ],
    warnings: [],
    paths: [],
    aliases: {},
    accounts: [],
    signedIn: ["claude", "codex", "gemini"],
    familyAccounts: {
      claude: [{ email: "mari@example.com", displayName: "Mari", plan: "max", organization: "", project: "", accountRef: "scene-claude", isDefault: true, expired: false }],
      codex: [{ email: "mari@example.com", displayName: "Mari", plan: "plus", organization: "", project: "", accountRef: "scene-codex", isDefault: true, expired: false }],
      gemini: [{ email: "mari@example.com", displayName: "Mari", plan: "antigravity", organization: "", project: "", accountRef: "scene-gemini", isDefault: true, expired: false }],
    },
  };
}

/** 模型设置预览的订阅共享 / 来源排序（Claude 共享开、来源按画布顺序）。 */
export function previewModelSettingsPreferences() {
  return {
    hiddenProviders: [] as string[],
    hiddenModels: [] as string[],
    providerOrder: ["engine:zhipu", "engine:deepseek", "engine:ollama", "engine:openrouter"],
    modelOrder: {} as Record<string, string[]>,
    subscriptionShares: { claude: true } as Record<string, boolean>,
  };
}

export function previewModelSettingsQuotas(): EngineQuotaEntry[] | null {
  if (!modelSettingsPreview()) return null;
  return [
    {
      provider: "claude",
      name: "Claude",
      plan: "Max",
      windows: [
        { name: "5 小时", used: 22, resetsAt: ahead(3 * 60 * MINUTE + 40 * MINUTE) },
        { name: "7 天", used: 64, resetsAt: nextThursday() },
        { name: "Opus 7 天", used: 31, resetsAt: nextThursday() },
      ],
    },
    {
      provider: "zhipu",
      name: "智谱 GLM",
      windows: [{ name: "5 小时", used: 86, resetsAt: ahead(58 * MINUTE) }],
    },
    {
      provider: "deepseek",
      name: "DeepSeek",
      windows: [],
      balance: "¥16.73",
    },
  ];
}

export function previewModelSettingsFamilyModels(): EngineFamilyModels | null {
  if (!modelSettingsPreview()) return null;
  return {
    note: null,
    families: {
      claude: [
        { id: "claude/opus-5.5", displayName: "opus-5.5", contextWindow: 1_000_000, maxOutput: 0, images: true, levels: ["low", "medium", "high", "xhigh"] },
        { id: "claude/sonnet-5.5", displayName: "sonnet-5.5", contextWindow: 1_000_000, maxOutput: 0, images: true, levels: ["low", "medium", "high", "xhigh"] },
        { id: "claude/haiku-5.5", displayName: "haiku-5.5", contextWindow: 200_000, maxOutput: 0, images: true, levels: [] },
      ],
    },
  };
}
