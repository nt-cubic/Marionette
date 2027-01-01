export type SessionInfoDevServer = {
  label: string;
  port: number;
  origin?: string;
  terminalId?: string;
  serviceKey?: string;
  unavailable?: "unknown" | "unreachable";
};

export type SessionInfoEnvironment = {
  projectName: string | null;
  path: string | null;
  branch: string | null;
  changeCount: number | null;
  worktree: string | null;
  devServers: SessionInfoDevServer[];
};

export type SessionInfoCategory = {
  key: string;
  label: string;
  tokens: number | null;
  estimated?: boolean;
};

export type SessionInfoContext = {
  used: number | null;
  size: number | null;
  categories: SessionInfoCategory[] | null;
};

export type SessionInfoTokenDetail = {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
};

export type SessionInfoStats = {
  agentLabel?: string | null;
  modelLabel?: string | null;
  decodeTps: number | null;
  prefillTps: number | null;
  firstTokenMs: number | null;
  cacheHit: number | null;
  turns: number | null;
  steps: number | null;
  added: number | null;
  removed: number | null;
  tokenDetail?: SessionInfoTokenDetail | null;
};

export type SessionInfoScene = {
  environment: SessionInfoEnvironment;
  context: SessionInfoContext;
  stats: SessionInfoStats;
};

export const sessionInfoScene: SessionInfoScene = {
  environment: {
    projectName: "demo-app",
    path: "D:\\Projects\\demo-app",
    branch: "design/soft-theme",
    changeCount: 3,
    worktree: "worktree-a1b2",
    devServers: [{ label: "vite", port: 5199 }],
  },
  context: {
    used: 414_000,
    size: 475_000,
    categories: [
      { key: "conversation", label: "对话", tokens: 312_000 },
      { key: "memory", label: "记忆与说明", tokens: 78_000, estimated: true },
      { key: "tools", label: "工具定义", tokens: 21_000 },
      { key: "system", label: "系统提示", tokens: 11_000 },
    ],
  },
  stats: {
    agentLabel: "Codex CLI",
    modelLabel: "6.2 Sol",
    decodeTps: 36,
    prefillTps: 440,
    firstTokenMs: 8_300,
    cacheHit: 99,
    turns: 11,
    steps: 317,
    added: 10_575,
    removed: 1_203,
    tokenDetail: {
      input: 680_000,
      output: 170_000,
      cacheRead: 50_200_000,
      cacheWrite: null,
    },
  },
};
