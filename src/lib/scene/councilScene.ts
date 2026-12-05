/**
 * Soft 主题预览用的圆桌演示数据（只在 previewScene() === "ref" 时被 council.ts 取用）。
 *
 * 形状严格对齐 src/lib/council.ts 的真实类型：召集页的初始席位 / 议题，
 * 以及「进行中」（page=councilRun）的一份 RunDetail。文案照设计画布 K / L。
 */
import type {
  CouncilMessage,
  CouncilModelInfo,
  CouncilModelsResult,
  CouncilMode,
  CouncilSpec,
  CouncilState,
  MemberSpec,
  RunDetail,
  RunSummary,
} from "../council";

export const SCENE_COUNCIL_RUN_ID = "scene-council-run";

const MINUTE = 60_000;

const TITLE = "存档 v3 迁移方案怎么定";

const TASK =
  "现有存档是 v2 的 JSON，字段散落在 6 个类里。要迁到 v3 的分块格式，老存档必须能读，迁移失败不能丢档。约束：不改战斗 API；Unity 2023 LTS；存档在主线程以外写。期望产出：分阶段迁移计划、回滚方式、验收用例。";

const SCENE_MODELS: CouncilModelInfo[] = [
  { id: "claude-code · opus-5.5", contextWindow: 200_000, maxOutput: 64_000, images: true },
  { id: "codex · gpt-6.2", contextWindow: 400_000, maxOutput: 100_000, images: true },
  { id: "dsh · deepseek-v4.1", contextWindow: 128_000, maxOutput: 32_000, images: false },
  { id: "opencode · glm-5.4", contextWindow: 200_000, maxOutput: 64_000, images: false },
];

const SCENE_MEMBERS: MemberSpec[] = [
  {
    id: "architect",
    displayName: "架构师",
    model: "claude-code · opus-5.5",
    role: "负责总体架构设计与技术选型",
    isChair: true,
    tier: "lead",
  },
  {
    id: "archivist",
    displayName: "存档专家",
    model: "codex · gpt-6.2",
    role: "负责迁移方案与兼容性",
    isChair: false,
    tier: "lead",
  },
  {
    id: "skeptic",
    displayName: "质疑者",
    model: "dsh · deepseek-v4.1",
    role: "负责找出方案的逻辑与工程缺陷",
    isChair: false,
    tier: "contributor",
  },
  {
    id: "tester",
    displayName: "测试",
    model: "opencode · glm-5.4",
    role: "负责测试策略与验证设计",
    isChair: false,
    tier: "contributor",
  },
];

export interface CouncilSceneSetup {
  title: string;
  task: string;
  mode: CouncilMode;
  members: MemberSpec[];
  rounds: number;
  maxConcurrent: number;
  maxRequests: number;
}

export function sceneCouncilSetup(): CouncilSceneSetup {
  return {
    title: TITLE,
    task: TASK,
    mode: "council_only",
    members: SCENE_MEMBERS,
    rounds: 2,
    maxConcurrent: 4,
    maxRequests: 60,
  };
}

export function sceneCouncilModels(): CouncilModelsResult {
  return { ready: true, models: SCENE_MODELS };
}

export function sceneCouncilRuns(): RunSummary[] {
  const now = Date.now();
  return [
    {
      runId: SCENE_COUNCIL_RUN_ID,
      title: TITLE,
      phase: "reviewing",
      mode: "council_only",
      memberCount: SCENE_MEMBERS.length,
      rounds: 2,
      messageCount: 3,
      createdAt: now - 8 * MINUTE,
      updatedAt: now,
    },
  ];
}

export function sceneCouncilRunDetail(): RunDetail {
  const now = Date.now();
  const spec: CouncilSpec = {
    runId: SCENE_COUNCIL_RUN_ID,
    title: TITLE,
    task: TASK,
    mode: "council_only",
    members: SCENE_MEMBERS,
    rounds: 2,
    maxConcurrent: 4,
    budget: { maxRequests: 60, maxTokens: null, wallClockSecs: null },
    createdAt: now - 8 * MINUTE,
    projectId: null,
    cwd: null,
    executor: null,
  };

  const messages: CouncilMessage[] = [
    {
      messageId: "scene-msg-1",
      runId: SCENE_COUNCIL_RUN_ID,
      round: 2,
      from: "architect",
      to: "archivist",
      kind: "critique",
      content:
        "存档专家的方案把 v2→v3 放在加载时一次性转换，但存档在后台线程写。如果玩家在转换中途退出，半个 v3 文件会把唯一的存档覆盖掉。转换必须写到临时文件，校验通过再原子替换，并保留 v2 原件至少一个版本。",
      timestamp: now - 2 * MINUTE,
      meta: { replyLabel: "回应 存档专家 · 提案 2" },
    },
    {
      messageId: "scene-msg-2",
      runId: SCENE_COUNCIL_RUN_ID,
      round: 2,
      from: "skeptic",
      to: "architect",
      kind: "critique",
      content:
        "分块格式的收益没有被量化：现在单档 180KB，读写都在 20ms 内。真正的问题是 6 个类各自序列化。先做字段收拢、版本号进头部，分块可以放到下一期。",
      timestamp: now - MINUTE,
      meta: { replyLabel: "回应 架构师 · 提案 1" },
    },
    {
      messageId: "scene-msg-3",
      runId: SCENE_COUNCIL_RUN_ID,
      round: 2,
      from: "archivist",
      to: "architect",
      kind: "critique",
      content:
        "同意原子替换。补充一点：迁移要能在编辑器里批量跑，拿线上 2000 份样本档做回归——失败的档单独列出，不要静默跳过。至于分块，我保留意见：云同步那边已经按块计费了，如果",
      timestamp: now,
      meta: null,
    },
  ];

  const state: CouncilState = {
    runId: SCENE_COUNCIL_RUN_ID,
    phase: "reviewing",
    round: 2,
    pausedFrom: null,
    memberStatus: {
      architect: "done",
      archivist: "working",
      skeptic: "done",
      tester: "idle",
    },
    budgetUsage: {
      requests: 38,
      tokensEst: 412_000,
      startedAt: now - 8 * MINUTE,
    },
    tasks: [],
    updatedAt: now,
    error: null,
    pendingApproval: null,
    approvedVerifications: null,
    rejectedVerifications: null,
  };

  return {
    spec,
    state,
    messages,
    transitions: [],
    plan: null,
    live: true,
  };
}
