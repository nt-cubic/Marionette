/**
 * 员工工作台投影（纯函数；无 IO、无 React、无 i18n）。
 *
 * 输入只有两样：员工名下的任务账本行（`ChiefTask[]`）与员工聊天的可见事件。
 * 输出三组给右栏与名册（待你处理 / 进行中 / 最近交付）、给「等你 · N」的计数，
 * 以及任务卡在聊天流里的落点。卡片是账本的渲染期投影：这里不产生任何可写
 * 业务状态，也不往转录里写事件（docs/plans/plan-staff-experience.md
 * 「施工对账与定案」1）。状态是投影，账本才是事实。
 */
import { eventTimeMs } from "./sessionOrder";
import type { ChiefTask } from "./api";
import { projectAttention, type AttentionCategory } from "./fleetAttention";

/** 任务卡的七种呈现。只有真实终态才是交付 / 失败 / 取消。 */
export type StaffTaskPhase =
  /** proposed / starting */
  | "accepted"
  | "running"
  /** waiting_user */
  | "waiting"
  /** completed */
  | "delivered"
  | "failed"
  | "interrupted"
  | "cancelled";

export const STAFF_PHASE_LABEL_KEY: Record<StaffTaskPhase, string> = {
  accepted: "staff.phase.accepted",
  running: "staff.phase.running",
  waiting: "staff.phase.waiting",
  delivered: "staff.phase.delivered",
  failed: "staff.phase.failed",
  interrupted: "staff.phase.interrupted",
  cancelled: "staff.phase.cancelled",
};

export function staffTaskPhase(task: Pick<ChiefTask, "status">): StaffTaskPhase {
  switch (task.status) {
    case "running":
      return "running";
    case "waiting_user":
      return "waiting";
    case "completed":
      return "delivered";
    case "failed":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "cancelled":
      return "cancelled";
    default:
      return "accepted";
  }
}

/** 等待原因的先后：会过期的审批排在提问前面。 */
const WAITING_RANK: Record<string, number> = {
  permission: 0,
  plan_approval: 1,
  question: 2,
  user_input: 3,
};

export function staffWaitingRank(reason?: string | null): number {
  return WAITING_RANK[reason ?? ""] ?? 4;
}

/**
 * 「变了没有」的键。任务行不带账本的 eventId，这里用任务行的变化代替；
 * 真正的回执去重在账本侧，键是 eventId（`seq` 会重复，不能用）。
 */
export function staffReceiptKey(task: Pick<ChiefTask, "taskId" | "updatedAt" | "status">): string {
  return `${task.taskId}:${task.updatedAt}:${task.status}`;
}

/** 最近一次活动的时间（毫秒）。账本没有就 null，不用墙钟编。 */
export function staffTaskEventAt(task: ChiefTask): number | null {
  const at = task.lastEventAt ?? task.updatedAt ?? task.createdAt;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : null;
}

export type StaffWorkItem = {
  task: ChiefTask;
  phase: StaffTaskPhase;
  attention: AttentionCategory;
  /** 现在需要人：审批 / 提问 / 失败 / 中断 / 卡死。 */
  needsAction: boolean;
  receiptKey: string;
  lastEventAt: number | null;
};

export type StaffWorkbench = {
  /** 需要人处理：先按等待原因排，之后是卡死、中断、失败。 */
  needsYou: StaffWorkItem[];
  /** 已接单与进行中（含排队重试），最近活动的在前。 */
  running: StaffWorkItem[];
  /** 最近交付（最多 `deliveredLimit` 条），最新的在前。 */
  delivered: StaffWorkItem[];
  /** 其中还没被看到的交付数（晚于 `readAt`）。 */
  unreadDelivered: number;
  /** 「等你 · N」的 N。 */
  pendingCount: number;
};

export type StaffWorkbenchOptions = {
  staffId: string;
  /** 员工当前的聊天会话；旧账的任务可能只认它。 */
  sessionId?: string | null;
  now?: number;
  /** 这位员工的已读时刻；晚于它的交付算未读。 */
  readAt?: number | null;
  deliveredLimit?: number;
};

/** 需要人的各组先后：0 = 在等你答，1 = 卡死，2 = 中断，3 = 失败。 */
function actionRank(item: StaffWorkItem): number {
  switch (item.attention) {
    case "approval":
    case "input":
      return 0;
    case "stalled":
      return 1;
    case "interruption":
      return 2;
    default:
      return 3;
  }
}

/** 这位员工的任务：优先认稳定的 staffId，退回当前会话 id。 */
export function tasksForStaff(
  tasks: readonly ChiefTask[],
  staffId: string,
  sessionId?: string | null,
): ChiefTask[] {
  return tasks.filter(
    (task) => task.staffId != null ? task.staffId === staffId
      : Boolean(sessionId) && task.chiefSessionId === sessionId,
  );
}

export function toStaffWorkItem(task: ChiefTask, now?: number): StaffWorkItem {
  const attention = projectAttention({ ...task, now });
  return {
    task,
    phase: staffTaskPhase(task),
    attention: attention.category,
    needsAction: attention.requiresAction,
    receiptKey: staffReceiptKey(task),
    lastEventAt: staffTaskEventAt(task),
  };
}

const byNewest = (left: StaffWorkItem, right: StaffWorkItem) =>
  (right.task.updatedAt ?? 0) - (left.task.updatedAt ?? 0);

/** 等你最久的排最前面；时间读不懂的沉底。 */
const byWaitingLongest = (left: StaffWorkItem, right: StaffWorkItem) => {
  const rank = staffWaitingRank(left.task.waitingReason) - staffWaitingRank(right.task.waitingReason);
  if (rank !== 0) return rank;
  const leftAt = left.lastEventAt ?? Number.POSITIVE_INFINITY;
  const rightAt = right.lastEventAt ?? Number.POSITIVE_INFINITY;
  return leftAt - rightAt;
};

/**
 * 把员工名下的账本行折成三组。与名册行同一份事实：
 * - 待你处理走 `projectAttention` 的「需要人」判定，不受 5 分钟终态保留期约束
 *   （失败与中断在用户处理之前一直在）；
 * - 进行中是已接单 / 在跑 / 排队重试；
 * - 最近交付按已读时刻算未读。
 */
export function selectStaffWorkbench(
  tasks: readonly ChiefTask[],
  options: StaffWorkbenchOptions,
): StaffWorkbench {
  const now = options.now ?? Date.now();
  const readAt = options.readAt ?? 0;
  const deliveredLimit = options.deliveredLimit ?? 8;
  const items = tasksForStaff(tasks, options.staffId, options.sessionId).map((task) =>
    toStaffWorkItem(task, now),
  );

  const needsYou = items
    .filter((item) => item.needsAction)
    .sort((left, right) => {
      const rank = actionRank(left) - actionRank(right);
      if (rank !== 0) return rank;
      // 在等你答的：等得最久的在前（它们会过期）；其余新的在前。
      return actionRank(left) === 0 ? byWaitingLongest(left, right) : byNewest(left, right);
    });
  const running = items
    .filter((item) => !item.needsAction && (item.phase === "accepted" || item.phase === "running"))
    .sort((left, right) => {
      const leftAt = left.lastEventAt ?? 0;
      const rightAt = right.lastEventAt ?? 0;
      return rightAt - leftAt;
    });
  const deliveredAll = items.filter((item) => item.phase === "delivered");
  const unreadDelivered = deliveredAll.filter(
    (item) => (item.task.updatedAt ?? 0) > readAt,
  ).length;

  return {
    needsYou,
    running,
    delivered: [...deliveredAll].sort(byNewest).slice(0, Math.max(0, deliveredLimit)),
    unreadDelivered,
    pendingCount: needsYou.length,
  };
}

/** 任务卡上可以做的动作；调用方决定文案与是否显示。 */
export type StaffTaskAction = "review" | "stop" | "resume" | "deliverable" | "open";

/**
 * 「打开交付物」的落点：worker 声明触及的第一个文件（账本里的结构化
 * `touchedFiles`）。旧账只有展示字符串 `artifacts`，不去解析它——那会把界面
 * 绑死在后端的一句中文文案上；没有结构化路径就不给入口，不编。
 */
export function staffDeliverablePath(task: Pick<ChiefTask, "touchedFiles">): string | null {
  return (task.touchedFiles ?? []).find((path) => path.trim().length > 0) ?? null;
}

export function staffTaskActions(task: ChiefTask): StaffTaskAction[] {
  const phase = staffTaskPhase(task);
  const actions: StaffTaskAction[] = [];
  if (phase === "waiting") actions.push("review");
  if (phase === "interrupted") actions.push("resume");
  if (phase === "accepted" || phase === "running" || phase === "waiting") actions.push("stop");
  if (phase === "delivered" && staffDeliverablePath(task)) actions.push("deliverable");
  if (task.workerSessionId) actions.push("open");
  return actions;
}

export type StaffTaskUnit = {
  kind: "staff_task";
  key: string;
  taskId: string;
  /** 聊天事件下标空间里的落点（与交付卡的 anchorIndex 同义）。 */
  index: number;
};

export function staffTaskUnitKey(taskId: string): string {
  return `staff-task-${taskId}`;
}

/** 任务卡落在第一条「不早于任务创建时间」的消息之前；同一落点按创建先后。 */
export function staffTaskAnchors(
  chatEvents: readonly { createdAt?: string }[],
  tasks: readonly ChiefTask[],
): Array<{ task: ChiefTask; index: number }> {
  const times = chatEvents.map((event) => eventTimeMs(event.createdAt ?? ""));
  const ordered = (at: number | undefined): number => (at && at > 0 ? at : Number.POSITIVE_INFINITY);
  const sorted = [...tasks].sort((left, right) => ordered(left.createdAt) - ordered(right.createdAt));
  return sorted.map((task) => {
    // 没有创建时间（或为 0）的任务不知道该落在哪里：放到末尾，不猜位置。
    const createdAt = ordered(task.createdAt);
    let index = 0;
    // 时间读不懂的消息被跨过：卡落在它们后面。
    while (index < times.length && !(times[index]! >= createdAt)) index += 1;
    return { task, index };
  });
}

/**
 * 把任务卡并入员工聊天的平铺单元列表（与 `buildTurnDeliveries` 并入交付卡
 * 是同一机制）。`rows` 按聊天事件顺序排列，`index` 是事件下标。
 */
export function mergeStaffTaskUnits<T extends { index: number }>(
  rows: readonly T[],
  chatEvents: readonly { createdAt?: string }[],
  tasks: readonly ChiefTask[],
): Array<T | StaffTaskUnit> {
  const anchors = staffTaskAnchors(chatEvents, tasks);
  const merged: Array<T | StaffTaskUnit> = [];
  let next = 0;
  const pushDue = (eventIndex: number) => {
    while (next < anchors.length && anchors[next]!.index <= eventIndex) {
      const anchor = anchors[next]!;
      merged.push({
        kind: "staff_task",
        key: staffTaskUnitKey(anchor.task.taskId),
        taskId: anchor.task.taskId,
        index: anchor.index,
      });
      next += 1;
    }
  };
  for (const row of rows) {
    pushDue(row.index);
    merged.push(row);
  }
  pushDue(Number.MAX_SAFE_INTEGER);
  return merged;
}

/** 账本事件的文案键；不认识的事件种类归到「进展」。 */
export const STAFF_LEDGER_EVENT_LABEL_KEY: Record<string, string> = {
  "task.created": "staff.event.created",
  "task.started": "staff.event.started",
  "task.waiting_user": "staff.event.waiting",
  "task.progress": "staff.event.progress",
  "task.completed": "staff.event.completed",
  "task.failed": "staff.event.failed",
  "task.cancelled": "staff.event.cancelled",
  "task.interrupted": "staff.event.interrupted",
};

export function staffLedgerEventLabelKey(kind: string): string {
  return STAFF_LEDGER_EVENT_LABEL_KEY[kind] ?? "staff.event.progress";
}
