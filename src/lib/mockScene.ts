import { agents as baseAgents } from "./mockData";
import type { AgentConfig, CapabilitySnapshot, ChangedFile, Project, Session, SessionEvent } from "./types";
import type { AcpTerminalRow, BridgeModelsResult, ChiefTask, EngineQuotaEntry, StaffProfile, StaffRegistrySnapshot } from "./api";
import type { PlanEntry } from "./acpPlan";

const MINUTE = 60_000;
const DAY = 86_400_000;
const NOW = Date.now();

const ago = (ms: number): string => new Date(NOW - ms).toISOString();
/** Start of Mari's chat and of the vitest delegation turn (used by tasks and transcripts). */
const STAFF_START = NOW - 50 * MINUTE;
const VITEST_START = NOW - 14 * MINUTE;
const ahead = (ms: number): string => new Date(NOW + ms).toISOString();

function pastDate(month: number, day: number): string {
  const date = new Date(NOW);
  const candidate = new Date(date.getFullYear(), month, day, 9, 0, 0, 0);
  if (candidate.getTime() > NOW) candidate.setFullYear(candidate.getFullYear() - 1);
  return candidate.toISOString();
}

function nextWeekday(weekday: number, hour: number): string {
  const date = new Date(NOW);
  let diff = (weekday - date.getDay() + 7) % 7;
  if (diff === 0 && date.getHours() >= hour) diff = 7;
  date.setDate(date.getDate() + diff);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
}

function nextMonth(month: number, day: number): string {
  const date = new Date(NOW);
  const candidate = new Date(date.getFullYear(), month, day, 0, 0, 0, 0);
  if (candidate.getTime() <= NOW) candidate.setFullYear(candidate.getFullYear() + 1);
  return candidate.toISOString();
}

let cachedScene: "ref" | null | undefined;

export function previewScene(): "ref" | null {
  // Preview scene (`?scene=ref`) is only served by Vite dev (`scripts/shoot-readme.mjs`).
  // Returning null on the Vite-defined PROD constant lets Rollup dead-code-eliminate
  // preview branches in production Tauri builds.
  if ((import.meta as { env?: { PROD?: boolean } }).env?.PROD) return null;
  if (cachedScene !== undefined) return cachedScene;
  if (typeof window === "undefined" || "__TAURI_INTERNALS__" in window) {
    cachedScene = null;
    return cachedScene;
  }
  let scene: string | null = null;
  try {
    scene = new URLSearchParams(window.location.search).get("scene");
  } catch {
    scene = null;
  }
  cachedScene = scene === "ref" ? "ref" : null;
  return cachedScene;
}

export const SCENE_PROJECT_DEMO_ID = "scene-project-demo-app";
export const SCENE_PROJECT_MARIONETTE_ID = "scene-project-marionette";
export const SCENE_PROJECT_SEASIDE_ID = "scene-project-seaside";
export const SCENE_PROJECT_JINGZHE_ID = "scene-project-jingzhe";
export const SCENE_PROJECT_RIME_CONFIG_ID = "scene-project-rime-config";
export const SCENE_PROJECT_UNITY_ID = "scene-project-unity-shader-lab";
export const SCENE_PROJECT_HOMELAB_ID = "scene-project-homelab";
export const SCENE_PROJECT_BLOG_ID = "scene-project-blog";

export const SCENE_SESSION_GREET_ID = "scene-session-greet-en-zh";
export const SCENE_SESSION_README_ID = "scene-session-readme-install";
export const SCENE_SESSION_VITEST_ID = "scene-session-vitest";
export const SCENE_SESSION_TRAY_ID = "scene-session-tray-monochrome";
export const SCENE_SESSION_DEVLOG_ID = "scene-session-devlog-rotate";
export const SCENE_SESSION_CAMERA_ID = "scene-session-camera-curve";
export const SCENE_SESSION_WEEKLY_ID = "scene-session-weekly-report";
export const SCENE_SESSION_GITHUB_ID = "scene-session-github-issue";
export const SCENE_SESSION_DEEPSEEK_ID = "scene-session-deepseek-local";
/** Mari's own chat (origin "chief"); `chief_staff_ensure_session` returns it in the preview. */
export const SCENE_SESSION_STAFF_ID = "scene-session-staff-mari";

const DEMO_ROOT = "D:\\Projects\\demo-app";
const MARIONETTE_ROOT = "D:\\Projects\\Marionette";

export const sceneProjects: Project[] = [
  {
    id: SCENE_PROJECT_DEMO_ID,
    name: "demo-app",
    rootPath: DEMO_ROOT,
    createdAt: ago(19 * DAY),
    lastOpenedAt: ago(2 * MINUTE),
    shelf: "loaded",
  },
  {
    id: SCENE_PROJECT_MARIONETTE_ID,
    name: "Marionette",
    rootPath: MARIONETTE_ROOT,
    createdAt: ago(90 * DAY),
    lastOpenedAt: ago(5 * 60 * MINUTE),
    shelf: "loaded",
  },
  {
    id: SCENE_PROJECT_SEASIDE_ID,
    name: "Seaside",
    rootPath: "D:\\Projects\\Seaside",
    createdAt: ago(60 * DAY),
    lastOpenedAt: ago(26 * MINUTE),
    shelf: "library",
  },
  {
    id: SCENE_PROJECT_JINGZHE_ID,
    name: "Jingzhe",
    rootPath: "D:\\Projects\\Jingzhe",
    createdAt: ago(40 * DAY),
    lastOpenedAt: ago(DAY),
    shelf: "library",
  },
  {
    id: SCENE_PROJECT_RIME_CONFIG_ID,
    name: "rime-config",
    rootPath: "D:\\Projects\\rime-config",
    createdAt: ago(50 * DAY),
    lastOpenedAt: ago(3 * DAY),
    shelf: "library",
  },
  {
    id: SCENE_PROJECT_UNITY_ID,
    name: "unity-shader-lab",
    rootPath: "D:\\Projects\\unity-shader-lab",
    createdAt: pastDate(9, 18),
    lastOpenedAt: pastDate(10, 12),
    shelf: "library",
  },
  {
    id: SCENE_PROJECT_HOMELAB_ID,
    name: "homelab",
    rootPath: "D:\\Projects\\homelab",
    createdAt: pastDate(8, 2),
    lastOpenedAt: pastDate(9, 30),
    shelf: "library",
  },
  {
    id: SCENE_PROJECT_BLOG_ID,
    name: "blog",
    rootPath: "D:\\Projects\\blog",
    createdAt: pastDate(6, 1),
    lastOpenedAt: pastDate(8, 18),
    shelf: "library",
  },
];

export const sceneAgents: AgentConfig[] = [
  ...baseAgents.slice(0, 4),
  {
    id: "pi",
    label: "Pi",
    command: "pi-acp",
    args: [],
    cwdMode: "project-root",
    launchMode: "pty",
    sendStrategy: "stdin",
    parser: "ansi-raw",
    transport: "acp",
    enabled: true,
    install: { manager: "npm", package: "pi-acp", requires: [], note: null },
  },
  ...baseAgents.slice(4),
  {
    id: "zcode",
    label: "ZCode",
    command: "zcode-acp",
    args: [],
    cwdMode: "project-root",
    launchMode: "hybrid",
    sendStrategy: "http",
    parser: "ansi-raw",
    transport: "acp",
    enabled: true,
    install: { manager: "manual", package: null, requires: [], note: null },
  },
  {
    id: "antigravity",
    label: "Google Antigravity",
    command: "agy_acp_server",
    args: [],
    cwdMode: "project-root",
    launchMode: "pty",
    sendStrategy: "stdin",
    parser: "ansi-raw",
    transport: "acp",
    enabled: true,
    install: { manager: "manual", package: null, requires: [], note: null },
  },
  {
    id: "web-chatgpt",
    label: "ChatGPT 网页版",
    command: "node",
    args: ["chatgpt"],
    cwdMode: "project-root",
    launchMode: "pty",
    sendStrategy: "stdin",
    parser: "ansi-raw",
    transport: "acp",
    enabled: true,
    install: { manager: "manual", package: null, requires: [], note: null },
  },
  {
    id: "web-deepseek",
    label: "DeepSeek 网页版",
    command: "node",
    args: ["deepseek"],
    cwdMode: "project-root",
    launchMode: "pty",
    sendStrategy: "stdin",
    parser: "ansi-raw",
    transport: "acp",
    enabled: true,
    install: { manager: "manual", package: null, requires: [], note: null },
  },
];

function sceneSession(args: {
  id: string;
  projectId: string;
  agentId: string;
  label: string;
  cwd: string;
  status: Session["status"];
  lastActiveAt: string;
  startedAt?: string;
  preferredModel?: string | null;
  preferredMode?: string | null;
  preferredEffortId?: string | null;
}): Session {
  return {
    id: args.id,
    projectId: args.projectId,
    agentId: args.agentId,
    label: args.label,
    cwd: args.cwd,
    status: args.status,
    processId: args.status === "running" || args.status === "waiting" ? 4200 : null,
    startedAt: args.startedAt ?? args.lastActiveAt,
    lastActiveAt: args.lastActiveAt,
    transcriptPath: `${args.cwd}\\.marionette\\transcripts\\${args.id}.jsonl`,
    handoffPath: `${args.cwd}\\.marionette\\handoff.md`,
    viewMode: "clean",
    preferredModel: args.preferredModel ?? null,
    preferredMode: args.preferredMode ?? null,
    preferredEffortId: args.preferredEffortId ?? null,
  };
}

export const sceneSessions: Session[] = [
  sceneSession({
    id: SCENE_SESSION_GREET_ID,
    projectId: SCENE_PROJECT_DEMO_ID,
    agentId: "claude-code",
    label: "greet 中英文两版",
    cwd: DEMO_ROOT,
    status: "running",
    lastActiveAt: ago(0),
    startedAt: ago(12 * MINUTE),
    preferredModel: "opus-5.5",
    preferredMode: "default",
    preferredEffortId: "high",
  }),
  sceneSession({
    id: SCENE_SESSION_README_ID,
    projectId: SCENE_PROJECT_DEMO_ID,
    agentId: "zcode",
    label: "README 补安装说明",
    cwd: DEMO_ROOT,
    status: "exited",
    lastActiveAt: ago(2 * 60 * MINUTE),
    startedAt: ago(3 * 60 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_VITEST_ID,
    projectId: SCENE_PROJECT_DEMO_ID,
    agentId: "codex",
    label: "测试改成 vitest",
    cwd: DEMO_ROOT,
    status: "waiting",
    lastActiveAt: ago(5 * MINUTE),
    startedAt: ago(14 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_TRAY_ID,
    projectId: SCENE_PROJECT_MARIONETTE_ID,
    agentId: "zcode",
    label: "托盘图标改成单色",
    cwd: MARIONETTE_ROOT,
    status: "exited",
    lastActiveAt: ago(5 * 60 * MINUTE),
    startedAt: ago(6 * 60 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_DEVLOG_ID,
    projectId: SCENE_PROJECT_MARIONETTE_ID,
    agentId: "codex",
    label: "dev.log 轮转",
    cwd: MARIONETTE_ROOT,
    status: "exited",
    lastActiveAt: ago(DAY),
    startedAt: ago(DAY + 25 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_CAMERA_ID,
    projectId: SCENE_PROJECT_SEASIDE_ID,
    agentId: "claude-code",
    label: "相机抖动换成曲线配置",
    cwd: "D:\\Projects\\Seaside",
    status: "waiting",
    lastActiveAt: ago(26 * MINUTE),
    startedAt: ago(2 * 60 * MINUTE),
  }),
];

export const sceneChatSessions: Session[] = [
  {
    ...sceneSession({
      id: SCENE_SESSION_STAFF_ID,
      projectId: "project-chat",
      agentId: "claude-code",
      label: "Mari",
      cwd: "",
      status: "waiting",
      lastActiveAt: ago(4 * MINUTE),
      startedAt: ago(DAY),
      preferredModel: "opus-5.5",
    }),
    origin: "chief",
  },
  sceneSession({
    id: SCENE_SESSION_WEEKLY_ID,
    projectId: "project-chat",
    agentId: "pi",
    label: "周报润色",
    cwd: "",
    status: "exited",
    lastActiveAt: ago(DAY),
    startedAt: ago(DAY + 40 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_GITHUB_ID,
    projectId: "project-chat",
    agentId: "claude-code",
    label: "帮我接上 GitHub 看看那个 PR",
    cwd: "",
    status: "exited",
    lastActiveAt: ago(2 * DAY),
    startedAt: ago(2 * DAY + 30 * MINUTE),
  }),
  sceneSession({
    id: SCENE_SESSION_DEEPSEEK_ID,
    projectId: "project-chat",
    agentId: "deepseek",
    label: "给电脑装一个 DeepSeek harness",
    cwd: "",
    status: "exited",
    lastActiveAt: ago(3 * DAY),
    startedAt: ago(3 * DAY + 50 * MINUTE),
  }),
  sceneSession({
    id: "scene-session-recipe",
    projectId: "project-chat",
    agentId: "claude-code",
    label: "这周的菜谱",
    cwd: "",
    status: "exited",
    lastActiveAt: ago(5 * DAY),
    startedAt: ago(5 * DAY + 20 * MINUTE),
  }),
];

export const sceneAllSessions: Session[] = [...sceneSessions, ...sceneChatSessions];

export const sceneOpenSessionIds = [
  SCENE_SESSION_GREET_ID,
  SCENE_SESSION_README_ID,
  SCENE_SESSION_VITEST_ID,
  SCENE_SESSION_TRAY_ID,
  SCENE_SESSION_DEVLOG_ID,
  SCENE_SESSION_WEEKLY_ID,
];

export const scenePlanBySession: Record<string, PlanEntry[]> = {
  [SCENE_SESSION_GREET_ID]: [
    { content: "定位 reduce_english_filter", status: "completed", priority: "high" },
    { content: "改过滤规则", status: "in_progress", priority: "high" },
    { content: "补回归测试", status: "pending", priority: "medium" },
  ],
};

export const sceneGreetingCapabilities: CapabilitySnapshot = {
  modes: [
    { id: "default", label: "默认权限" },
    { id: "acceptEdits", label: "接受编辑" },
    { id: "plan", label: "计划模式" },
    { id: "bypassPermissions", label: "跳过权限" },
  ],
  models: [
    { id: "opus-5.5", label: "opus-5.5", description: "1M context · images" },
    { id: "sonnet-5.5", label: "Sonnet 5.5", description: "1M context · images" },
    { id: "haiku-5.5", label: "Haiku 5.5", description: "200K context" },
  ],
  thinkingEffort: null,
  effortOptions: [
    { id: "default", label: "Default" },
    { id: "low", label: "Low" },
    { id: "high", label: "High" },
    { id: "max", label: "Max" },
  ],
  supportsCancel: true,
  currentMode: "default",
  currentModel: "opus-5.5",
  currentEffort: null,
  currentEffortId: "high",
  modelConfigId: "model",
  modeConfigId: "mode",
  effortConfigId: "effort",
  permissionOptions: [],
  permissionConfigId: null,
  currentPermission: null,
  permissionLabel: null,
  modelContextSizes: {
    "opus-5.5": 1_000_000,
    "sonnet-5.5": 1_000_000,
    "haiku-5.5": 200_000,
  },
  agentPromptImage: true,
  modelImages: {
    "opus-5.5": true,
    "sonnet-5.5": true,
    "haiku-5.5": false,
  },
};

export const sceneChangedFiles: ChangedFile[] = [
  { path: "rime/default.yaml", changeType: "modified", additions: 3, deletions: 75 },
  { path: "test/but.test.ts", changeType: "added", additions: 31, deletions: 0 },
];

export const sceneQuotaEntries: EngineQuotaEntry[] = [
  {
    provider: "claude",
    name: "Claude",
    plan: "Max",
    windows: [
      { name: "5 hours", used: 34, resetsAt: ahead(102 * MINUTE) },
      { name: "7 days", used: 12, resetsAt: nextWeekday(4, 9) },
    ],
  },
  {
    provider: "codex",
    name: "Codex",
    windows: [{ name: "Weekly", used: 26, resetsAt: nextWeekday(4, 9) }],
  },
  {
    provider: "zhipu",
    name: "智谱 GLM",
    windows: [{ name: "5 hours", used: 87, resetsAt: ahead(58 * MINUTE) }],
  },
  {
    provider: "grok",
    name: "Grok",
    windows: [{ name: "Weekly", used: 30, resetsAt: nextWeekday(4, 9) }],
  },
  {
    provider: "opencode",
    name: "opencode.ai",
    windows: [{ name: "Monthly", used: 100, resetsAt: nextMonth(11, 20) }],
  },
  {
    provider: "deepseek",
    name: "DeepSeek",
    windows: [],
    balance: "¥16.7",
  },
];

export const sceneTerminals: AcpTerminalRow[] = [
  {
    terminalId: "scene-terminal-rime-test",
    sessionId: SCENE_SESSION_GREET_ID,
    command: "跑 rime 测试",
    running: true,
    startedAtMs: NOW - 42_000,
    outputTail: "rime test ... running",
  },
];

const sceneStaffProfile: StaffProfile = {
  staffId: "scene-staff-mari",
  name: "Mari",
  title: "研究助理",
  persona: "帮你查资料、整理结论、盯回归测试。",
  agentId: "claude-code",
  model: "opus-5.5",
  allowedProjects: [
    {
      projectId: SCENE_PROJECT_DEMO_ID,
      enabled: true,
      remoteMode: "approve_writes",
      allowedAgents: [],
      maxConcurrentWorkers: 2,
      maxTaskMinutes: 120,
      allowComputerUse: false,
      selfModification: false,
    },
  ],
  sessionId: SCENE_SESSION_STAFF_ID,
  telegramChatId: null,
  autonomy: "assisted",
  maxActiveTasks: 3,
  maxTurnsPerTask: 20,
  maxWallMinutesPerTask: 120,
  maxModelCallsPerTask: 40,
  maxCostPerTaskUsd: 5,
  maxReportsPerHour: 6,
  notificationCooldownMinutes: 10,
  quietHours: null,
  allowBackgroundWork: true,
  allowTelegram: false,
  pausedUntilUserResumes: false,
  createdAt: NOW - 30 * DAY,
  updatedAt: NOW - 2 * DAY,
};

export const sceneStaffSnapshot: StaffRegistrySnapshot = {
  paused: false,
  staff: [sceneStaffProfile],
};

export const sceneChiefTasks: ChiefTask[] = [
  {
    taskId: "scene-task-regression",
    requestId: "scene-request-regression",
    staffId: null,
    chiefSessionId: SCENE_SESSION_GREET_ID,
    title: "补回归测试",
    goal: "补一条 but 输入的中文候选回归测试",
    projectId: SCENE_PROJECT_DEMO_ID,
    workerSessionId: "scene-session-worker-regression",
    agentId: "codex",
    model: "gpt-6.2",
    displayModel: "gpt-6.2",
    status: "running",
    waitingReason: null,
    turnCount: 3,
    createdAt: NOW - 3 * MINUTE,
    updatedAt: NOW - 5_000,
    lastEventAt: NOW - 5_000,
    lastSummary: "Codex · gpt-6.2 · 只读",
    role: "test",
    workspaceMode: "shared",
  },
  ...sceneStaffTasks(),
  ...sceneDelegateTasks(),
];

// ── Mari's work cards (staff chat) ──────────────────────────────────────────

function sceneStaffTasks(): ChiefTask[] {
  const base = {
    staffId: "scene-staff-mari",
    chiefSessionId: SCENE_SESSION_STAFF_ID,
    projectId: SCENE_PROJECT_DEMO_ID,
    workspaceMode: "shared" as const,
  };
  return [
    {
      ...base,
      taskId: "scene-staff-task-changes",
      requestId: "scene-staff-req-changes",
      title: "整理 demo-app 这周的改动",
      goal: "读 git log 和最近的对话，按主题整理这一周的改动，列出没有测试覆盖的地方。",
      workerSessionId: "scene-session-staff-worker-changes",
      agentId: "opencode",
      model: "glm-5.4",
      displayModel: "glm-5.4",
      displayModelName: "GLM-5.4",
      status: "completed",
      turnCount: 4,
      createdAt: STAFF_START + 60_000,
      updatedAt: STAFF_START + 9 * MINUTE,
      lastEventAt: STAFF_START + 9 * MINUTE,
      lastSummary: "这周 12 个提交：greet 拆成中英文两版、rime 英文过滤改成 mode: all、托盘图标。greetZh 和过滤规则都还没有回归测试。",
      role: "research",
      touchedFiles: ["notes/weekly-changes.md"],
    },
    {
      ...base,
      taskId: "scene-staff-task-tests",
      requestId: "scene-staff-req-tests",
      title: "给 greetZh 补回归测试",
      goal: "在 src/greeting.test.ts 里给 greetZh 补中文用例，跑通 node src/greeting.test.ts。",
      workerSessionId: "scene-session-staff-worker-tests",
      agentId: "codex",
      model: "gpt-6.2",
      displayModel: "gpt-6.2",
      status: "running",
      turnCount: 2,
      createdAt: STAFF_START + 10 * MINUTE,
      updatedAt: NOW - 20_000,
      lastEventAt: NOW - 20_000,
      lastSummary: "正在跑 node src/greeting.test.ts",
      role: "test",
    },
    {
      ...base,
      taskId: "scene-staff-task-filter",
      requestId: "scene-staff-req-filter",
      title: "修 rime 英文过滤规则",
      goal: "but 被当成英文单词吞掉了中文候选。改 rime/default.yaml 的 reduce_english_filter，改之前先请示。",
      workerSessionId: "scene-session-staff-worker-filter",
      agentId: "claude-code",
      model: "sonnet-5.5",
      displayModel: "sonnet-5.5",
      status: "waiting_user",
      waitingReason: "permission",
      turnCount: 3,
      createdAt: STAFF_START + 10 * MINUTE + 5_000,
      updatedAt: NOW - 3 * MINUTE,
      lastEventAt: NOW - 3 * MINUTE,
      lastSummary: "要改 rime/default.yaml，等你批准写入",
      role: "implementation",
    },
  ];
}

// ── AI delegation from「测试改成 vitest」 ────────────────────────────────────

function sceneDelegateTasks(): ChiefTask[] {
  const base = {
    staffId: null,
    chiefSessionId: SCENE_SESSION_VITEST_ID,
    projectId: SCENE_PROJECT_DEMO_ID,
    workspaceMode: "shared" as const,
  };
  return [
    {
      ...base,
      taskId: "scene-delegate-vitest-compat",
      requestId: "scene-delegate-req-compat",
      title: "查 vitest 4 的不兼容写法",
      goal: "读 vitest 4 的迁移文档，对照 src/**/*.test.ts，列出要改的写法。只读，不要改文件。",
      workerSessionId: "scene-session-delegate-compat",
      agentId: "opencode",
      model: "big-pickle",
      displayModel: "big-pickle",
      displayModelName: "big-pickle",
      displayProvider: "OpenCode Zen",
      status: "completed",
      turnCount: 3,
      createdAt: VITEST_START + 70_000,
      updatedAt: VITEST_START + 6 * MINUTE,
      lastEventAt: VITEST_START + 6 * MINUTE,
      lastSummary: "需要改两处：`node:test` 的 `assert` 换成 vitest 的 `expect`；`test.only` 在 CI 下会报错，删掉。其余写法兼容。",
      role: "research",
    },
    {
      ...base,
      taskId: "scene-delegate-vitest-readme",
      requestId: "scene-delegate-req-readme",
      title: "把 README 里的测试命令改成 vitest",
      goal: "README.md 和 CONTRIBUTING.md 里所有 node src/*.test.ts 的命令换成 npx vitest run。",
      workerSessionId: "scene-session-delegate-readme",
      agentId: "deepseek-harness",
      model: "deepseek-v4.1-flash",
      displayModel: "deepseek-v4.1-flash",
      displayModelName: "DeepSeek V4.1 Flash",
      displayProvider: "DeepSeek",
      status: "running",
      turnCount: 1,
      createdAt: VITEST_START + 75_000,
      updatedAt: NOW - 40_000,
      lastEventAt: NOW - 40_000,
      lastSummary: "改 README.md",
      role: "implementation",
      checkpointBase: "a1b2c3d",
    },
  ];
}

const TURN_START = NOW - 6 * MINUTE;
const RUNNING_START = NOW - 61_000;

/** A unified-diff body with the given line counts, so the tally shows +add −del. */
function diffText(add: number, del: number): string {
  return [
    ...Array.from({ length: del }, (_, i) => `- old line ${i + 1}`),
    ...Array.from({ length: add }, (_, i) => `+ new line ${i + 1}`),
  ].join(String.fromCharCode(10));
}

function eventTime(base: number, offsetMs: number): string {
  return new Date(base + offsetMs).toISOString();
}

const greetingTurn: SessionEvent[] = [
  {
    type: "user_message",
    sessionId: SCENE_SESSION_GREET_ID,
    text: "把 greet 拆成中英文两个版本：greet 保持英文，新增 greetZh 返回「你好，世界」，再给中文版补一条测试。",
    createdAt: new Date(TURN_START).toISOString(),
    agentId: "zcode",
    agentLabel: "ZCode",
    modelId: "glm-5.3",
    modelLabel: "glm-5.3",
    providerLabel: undefined,
    modeLabel: "Standard",
    effortLabel: "high",
  },
  {
    type: "thought",
    sessionId: SCENE_SESSION_GREET_ID,
    text: "先看 src/greeting.ts 现在怎么导出，再把中文版和测试一起补上。",
    createdAt: eventTime(TURN_START, 4_000),
  },
  {
    type: "tool_call",
    sessionId: SCENE_SESSION_GREET_ID,
    toolCallId: "scene-read-greeting",
    toolName: "read",
    title: "读取 src/greeting.ts",
    text: "read · src/greeting.ts",
    status: "completed",
    path: "src/greeting.ts",
    createdAt: eventTime(TURN_START, 8_000),
    completedAt: eventTime(TURN_START, 9_000),
  },
  {
    type: "tool_call",
    sessionId: SCENE_SESSION_GREET_ID,
    toolCallId: "scene-edit-greeting",
    toolName: "edit",
    title: "编辑 src/greeting.ts",
    text: "edit · src/greeting.ts (+3)",
    status: "completed",
    path: "src/greeting.ts",
    detail: diffText(3, 0),
    createdAt: eventTime(TURN_START, 13_000),
    completedAt: eventTime(TURN_START, 15_000),
  },
  {
    type: "tool_call",
    sessionId: SCENE_SESSION_GREET_ID,
    toolCallId: "scene-test-greeting",
    toolName: "bash",
    title: "运行 node src/greeting.test.ts",
    text: "bash · node src/greeting.test.ts",
    status: "completed",
    detail: "ok",
    createdAt: eventTime(TURN_START, 18_000),
    completedAt: eventTime(TURN_START, 24_000),
  },
  {
    type: "file_change",
    sessionId: SCENE_SESSION_GREET_ID,
    path: "src/greeting.ts",
    changeType: "modified",
    add: 3,
    del: 0,
    createdAt: eventTime(TURN_START, 25_000),
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_GREET_ID,
    text: "`greetZh` 和 `greet` 放在同一个文件里，共用导出；测试补了一条中文用例，`node src/greeting.test.ts` 输出 ok。",
    createdAt: eventTime(TURN_START, 30_000),
    endedAt: eventTime(TURN_START, 30_000),
    agentId: "zcode",
    agentLabel: "ZCode",
    modelId: "glm-5.3",
    modelLabel: "glm-5.3",
    providerLabel: undefined,
    modeLabel: "Standard",
    effortLabel: "high",
    durationMs: 12_400,
    turnStats: {
      input: 1_400,
      output: 1_800,
      total: 1_800,
      durationMs: 12_400,
      ttftMs: 900,
    },
  },
  {
    type: "handoff_prepared",
    sessionId: SCENE_SESSION_GREET_ID,
    targetAgentId: "claude-code",
    handoffPath: `${DEMO_ROOT}\\.marionette\\handoff.md`,
    prompt: "带上摘要和 1 处改动",
    createdAt: eventTime(TURN_START, 35_000),
  },
  {
    type: "user_message",
    sessionId: SCENE_SESSION_GREET_ID,
    text: "输入法测试里 but 那条为什么没有中文候选？查一下再改。",
    createdAt: new Date(RUNNING_START - 400).toISOString(),
    agentId: "claude-code",
    agentLabel: "Claude Code",
    modelId: "opus-5.5",
    modelLabel: "Opus 5.5",
    providerLabel: "Claude",
    modeLabel: "default",
    effortLabel: "High",
  },
];

const thoughtTimes = [0, 1_500, 3_000, 8_000, 12_000, 15_000, 24_000, 37_000, 50_000, 59_000];
const commandTimes = [3_400, 5_000, 8_000, 12_000, 16_000, 46_000, 58_000];
const readTimes = [26_000, 27_500, 30_000, 35_000, 54_000];

const runningThoughts: SessionEvent[] = thoughtTimes.map((offset, index): SessionEvent => ({
  type: "thought",
  sessionId: SCENE_SESSION_GREET_ID,
  text:
    index === thoughtTimes.length - 1
      ? "也许测试工具输入的是 `but`，但输入法把 `but` 当成英文单词，首选 \"but\" 被降权，中文候选因为 but 不是合法拼音所以没生成？可截图里明明生成了。也许是改成 `reduce_english_filter/mode: all` 之后，过滤器把 \"but\" 挪走了……"
      : index === 0
        ? "先复现一下：but 的输入序列、候选顺序，和当前过滤规则都对上。"
        : "继续对照 reduce_english_filter 的分支，看看 which 条件命中了。",
  createdAt: eventTime(RUNNING_START, offset),
}));

const runningCommands: SessionEvent[] = commandTimes.map((offset, index): SessionEvent => ({
  type: "tool_call",
  sessionId: SCENE_SESSION_GREET_ID,
  toolCallId: `scene-cmd-${index}`,
  toolName: "bash",
  title: index === commandTimes.length - 1 ? "跑 rime 回归" : "检查候选与过滤器",
  text: index === commandTimes.length - 1 ? "bash · 跑 rime 回归" : "bash · 检查候选与过滤器",
  status: index === commandTimes.length - 1 ? "in_progress" : "completed",
  detail: index === commandTimes.length - 1 ? "running" : "done",
  createdAt: eventTime(RUNNING_START, offset),
  completedAt: index === commandTimes.length - 1 ? undefined : eventTime(RUNNING_START, offset + 1_000),
}));

const runningReads: SessionEvent[] = readTimes.map((offset, index): SessionEvent => ({
  type: "tool_call",
  sessionId: SCENE_SESSION_GREET_ID,
  toolCallId: `scene-read-${index}`,
  toolName: "read",
  title: "读取 rime 配置",
  text: "read · rime/default.yaml",
  status: "completed",
  path: index % 2 === 0 ? "rime/default.yaml" : "rime/schema.yaml",
  createdAt: eventTime(RUNNING_START, offset),
  completedAt: eventTime(RUNNING_START, offset + 500),
}));

const runningEdit: SessionEvent = {
  type: "tool_call",
  sessionId: SCENE_SESSION_GREET_ID,
  toolCallId: "scene-edit-rime-default",
  toolName: "edit",
  title: "编辑 rime/default.yaml",
  text: "edit · rime/default.yaml (+3 -75)",
  status: "completed",
  path: "rime/default.yaml",
  detail: diffText(3, 75),
  createdAt: eventTime(RUNNING_START, 42_000),
  completedAt: eventTime(RUNNING_START, 44_000),
};

const runningTurn: SessionEvent[] = [
  ...runningThoughts,
  ...runningCommands,
  ...runningReads,
  runningEdit,
];

const greetingTranscript: SessionEvent[] = [...greetingTurn, ...runningTurn].sort(
  (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
);

const staffTranscript: SessionEvent[] = [
  {
    type: "user_message",
    sessionId: SCENE_SESSION_STAFF_ID,
    text: "帮我看看 demo-app 这周改了什么，顺手把缺的测试补上。输入法过滤那块要动配置的话，先问我。",
    createdAt: eventTime(STAFF_START, 0),
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_STAFF_ID,
    text: "好。我先让人把这周的改动整理出来，看看哪里缺测试，再分头去补。",
    createdAt: eventTime(STAFF_START, 40_000),
    endedAt: eventTime(STAFF_START, 40_000),
    agentId: "claude-code",
    agentLabel: "Claude Code",
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_STAFF_ID,
    text: "改动整理好了：这周 12 个提交，主要是 greet 拆成中英文两版和 rime 的英文过滤，两处都没有回归测试。\n\n我派了两件事：greetZh 的测试交给 Codex 在补；过滤规则要改 `rime/default.yaml`，按你说的，等你点头再写。",
    createdAt: eventTime(STAFF_START, 9 * MINUTE + 30_000),
    endedAt: eventTime(STAFF_START, 9 * MINUTE + 30_000),
    agentId: "claude-code",
    agentLabel: "Claude Code",
  },
  {
    type: "user_message",
    sessionId: SCENE_SESSION_STAFF_ID,
    text: "过滤规则先给我看看 diff。",
    createdAt: eventTime(STAFF_START, 40 * MINUTE),
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_STAFF_ID,
    text: "diff 在「修 rime 英文过滤规则」那张卡里，点「去确认」就能看到：把 `mode: all` 改回 `mode: auto`，再把 but 加进白名单，一共 4 行。",
    createdAt: eventTime(STAFF_START, 40 * MINUTE + 20_000),
    endedAt: eventTime(STAFF_START, 40 * MINUTE + 20_000),
    agentId: "claude-code",
    agentLabel: "Claude Code",
  },
];

const vitestTranscript: SessionEvent[] = [
  {
    type: "user_message",
    sessionId: SCENE_SESSION_VITEST_ID,
    text: "把测试从 node 脚本迁到 vitest。迁移你来做；README 里的测试命令派个便宜模型去改，再让 OpenCode 的免费模型查一下 vitest 4 有没有不兼容的写法。",
    createdAt: eventTime(VITEST_START, 0),
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_VITEST_ID,
    text: "好。我先装 vitest、改配置；两件旁支派出去：兼容性调研给 OpenCode 的免费模型，README 交给 DeepSeek V4.1 Flash。",
    createdAt: eventTime(VITEST_START, 60_000),
    endedAt: eventTime(VITEST_START, 60_000),
    agentId: "codex",
    agentLabel: "Codex",
    modelId: "gpt-6.2",
    modelLabel: "gpt-6.2",
  },
  {
    type: "subtask_started",
    sessionId: SCENE_SESSION_VITEST_ID,
    childSessionId: "scene-session-delegate-compat",
    agentId: "opencode",
    agentLabel: "OpenCode",
    modelId: "big-pickle",
    displayModel: "big-pickle",
    providerLabel: "OpenCode Zen",
    modelLabel: "big-pickle",
    prompt: "读 vitest 4 的迁移文档，对照 src/**/*.test.ts，列出要改的写法。只读，不要改文件。",
    taskTitle: "查 vitest 4 的不兼容写法",
    createdAt: eventTime(VITEST_START, 70_000),
    initiatedBy: "agent",
    taskId: "scene-delegate-vitest-compat",
  },
  {
    type: "subtask_started",
    sessionId: SCENE_SESSION_VITEST_ID,
    childSessionId: "scene-session-delegate-readme",
    agentId: "deepseek-harness",
    agentLabel: "DeepSeek Harness",
    modelId: "deepseek-v4.1-flash",
    displayModel: "deepseek-v4.1-flash",
    providerLabel: "DeepSeek",
    modelLabel: "DeepSeek V4.1 Flash",
    prompt: "README.md 和 CONTRIBUTING.md 里所有 node src/*.test.ts 的命令换成 npx vitest run。",
    taskTitle: "把 README 里的测试命令改成 vitest",
    createdAt: eventTime(VITEST_START, 75_000),
    initiatedBy: "agent",
    taskId: "scene-delegate-vitest-readme",
  },
  {
    type: "subtask_result",
    sessionId: SCENE_SESSION_VITEST_ID,
    childSessionId: "scene-session-delegate-compat",
    agentId: "opencode",
    status: "done",
    summary: "需要改两处：`node:test` 的 `assert` 换成 vitest 的 `expect`；`test.only` 在 CI 下会报错，删掉。其余写法兼容。",
    displayModel: "big-pickle",
    providerLabel: "OpenCode Zen",
    modelLabel: "big-pickle",
    durationMs: 4 * MINUTE + 50_000,
    createdAt: eventTime(VITEST_START, 6 * MINUTE),
    initiatedBy: "agent",
    taskId: "scene-delegate-vitest-compat",
  },
  {
    type: "assistant_message",
    sessionId: SCENE_SESSION_VITEST_ID,
    text: "调研回来了，两处要改，我顺手改掉了：`assert` 换成 `expect`，删了一个 `test.only`。`npx vitest run` 现在 14 个用例全过。README 那边还在改，回来我再汇总。",
    createdAt: eventTime(VITEST_START, 9 * MINUTE),
    endedAt: eventTime(VITEST_START, 9 * MINUTE),
    agentId: "codex",
    agentLabel: "Codex",
    modelId: "gpt-6.2",
    modelLabel: "gpt-6.2",
  },
];

export function sceneTranscriptEvents(sessionId: string): SessionEvent[] {
  if (sessionId === SCENE_SESSION_GREET_ID) return greetingTranscript;
  if (sessionId === SCENE_SESSION_STAFF_ID) return staffTranscript;
  if (sessionId === SCENE_SESSION_VITEST_ID) return vitestTranscript;
  return [];
}


export function sceneTranscriptPage(sessionId: string): { events: unknown[]; totalLines: number; firstLine: number } {
  const events = sceneTranscriptEvents(sessionId);
  return { events, totalLines: events.length, firstLine: 0 };
}

function sceneSplit(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("psplit") === "1";
  } catch {
    return false;
  }
}

export function seedSceneUiRestore(): void {
  if (previewScene() !== "ref") return;
  try {
    window.localStorage.setItem(
      "marionette-ui-restore",
      JSON.stringify({
        sessionId: SCENE_SESSION_GREET_ID,
        projectId: SCENE_PROJECT_DEMO_ID,
        openSessionIds: sceneOpenSessionIds,
        // The canvas keeps the Marionette group folded (2 tabs behind its label).
        splitLayout: sceneSplit()
          ? {
              // `&psplit=1`: three panes (left | right-top / right-bottom) for split chrome work.
              version: 1,
              focusedPaneId: "pane-1",
              root: {
                type: "split",
                id: "split-root",
                axis: "vertical",
                ratio: 0.5,
                a: {
                  type: "leaf",
                  id: "pane-1",
                  tabIds: [SCENE_SESSION_GREET_ID, SCENE_SESSION_README_ID],
                  activeTabId: SCENE_SESSION_GREET_ID,
                },
                b: {
                  type: "split",
                  id: "split-right",
                  axis: "horizontal",
                  ratio: 0.5,
                  a: {
                    type: "leaf",
                    id: "pane-2",
                    tabIds: [SCENE_SESSION_VITEST_ID, SCENE_SESSION_TRAY_ID],
                    activeTabId: SCENE_SESSION_VITEST_ID,
                  },
                  b: {
                    type: "leaf",
                    id: "pane-3",
                    tabIds: [SCENE_SESSION_DEVLOG_ID, SCENE_SESSION_WEEKLY_ID],
                    activeTabId: SCENE_SESSION_WEEKLY_ID,
                  },
                },
              },
            }
          : {
              version: 1,
              focusedPaneId: "pane-1",
              root: {
                type: "leaf",
                id: "pane-1",
                tabIds: sceneOpenSessionIds,
                activeTabId: SCENE_SESSION_GREET_ID,
                collapsedGroups: [`project:${SCENE_PROJECT_MARIONETTE_ID}`],
              },
            },
        updatedAt: Date.now(),
      }),
    );
    window.localStorage.setItem(
      "marionette-project-shelf-collapsed",
      JSON.stringify([SCENE_PROJECT_MARIONETTE_ID]),
    );
    window.localStorage.setItem("marionette-context-tab", "current");
    window.localStorage.setItem("marionette-project-library-hint-dismissed", "1");
    window.localStorage.removeItem("marionette-layout");
  } catch {
    // localStorage may be unavailable in the preview sandbox.
  }
}

/** Shared models the engine offers every agent (model picker in the preview). */
export const sceneBridgeModels: BridgeModelsResult = {
  models: [
    ["deepseek/deepseek-v4.1-pro", "DeepSeek V4.1 Pro", "deepseek"],
    ["deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek"],
    ["codex/gpt-6.2", "gpt-6.2", "codex"],
    ["grok/grok-5", "Grok 5", "grok"],
    ["zhipu/glm-5.3", "GLM-5.3", "zhipu"],
    ["moonshot/kimi-k3", "Kimi K3", "moonshot"],
  ].map(([modelId, label, preset]) => ({ entryId: "engine", modelId: modelId!, label: label!, preset: preset! })),
  sources: [{ entryId: "engine", preset: "engine", label: "Marionette", fromScan: false }],
  note: null,
};
