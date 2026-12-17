/**
 * 每个会话「当前回合」的记账：回合开始、首字、结束、取消、探针回合……全部在这一张表里。
 *
 * 这里只放**数据和它的生命周期规则**，不调 React、不发 IPC。谁在什么时候写哪一格，见
 * 每个字段的注释；改回合行为之前先读 `docs/agents/turn-lifecycle.md`（再次进入对话、
 * Agent 空闲自退、取消与回合槽）。
 *
 * 红线：
 * - **一个回合开始时三格一起重置**：`startedAt` 清掉（首字时间由第一块流式分块写，
 *   `useSessionRails.applyStreamPart`）、`sentAt` 记现在、`grokUsage` 归零。
 * - **探针回合（/status、/usage）不是回合**：`probe` 里的会话不武装再次进入、不出 Reply 卡、
 *   回合结束一律回 waiting（2026-11-12「点刷新，对话又开始工作」）。
 * - **取消三件套**：`streamSuppressed`（取消后迟到的 Thinking/Reply 不得粘到「已中断」卡上，
 *   回合边界/进程退出/下一次发送时清）、`cancelWatchdogs`（取消后多久没回音，
 *   `CANCEL_ACK_GRACE_MS`）、`cancelIgnored`（取消没被应答 = 进程卡死，下一次发送先重启进程）。
 * - **回合槽**：ACP 一个会话同时只能有一个 `session/prompt`；`slotWaiters` 里的发送在回合边界
 *   被唤醒（`session/cancel/ack` 或真正的 turn/complete；取消合成的那条边界不放行）。
 * - 会话删除时 `forgetTurn` 清掉它的每一格；新加的格子必须加进去（`verify-turn-book.mts` 会查）。
 * - 只有 `turn/complete` 结束一个回合（Codeg 同口径）；`rpc/response`（set_config / model / mode /
 *   探针）不结束回合，也不解锁输入框。
 */
import type { GrokTurnUsage } from "../../lib/usage";

type FinalizeRows = Array<{ add: number | null; del: number | null }> | null;

export type ReentrySegment = {
  startedAt: number;
  lastAt: number;
  timer: ReturnType<typeof setTimeout>;
};

export type TurnBook = {
  /** 本回合第一块 assistant 分块到达的时刻（回复耗时的起点）。由 rails 首块写入，回合开始时清。 */
  startedAt: Record<string, number>;
  /** 本回合 prompt 交给 ACP 的时刻（TTFT 起点）。 */
  sentAt: Record<string, number>;
  /** Grok 每次模型调用的 `response_completed` 累计（一回合多次调用）。 */
  grokUsage: Record<string, GrokTurnUsage>;
  /** 回合真正结束的时刻（turn/complete / 进程退出）。再次进入的优雅期与取消看门狗都看它。 */
  endedAt: Record<string, number>;
  /**
   * 再次进入段（agent 在 turn/complete 之后自己续跑：后台指令回来）。计时器在安静时收尾，
   * 因为好几个适配器根本不为续跑发边界（见 lib/agentReentry.ts）。
   */
  reentry: Record<string, ReentrySegment>;
  /**
   * `session/cancel` 没被应答的会话。取消是 fire-and-forget 通知，卡在工具或模型调用里的
   * agent 永远读不到——进程从此不可恢复，下一次发送必须替换它，而不是往没人读的管道里写。
   */
  cancelIgnored: Set<string>;
  /**
   * 用户中断之后，迟到的 agent_message / thought 分块不得接到已封口的「**Interrupted.**」卡上
   * （也不得开新的 Thought）。turn/complete、进程退出或下一次发送时清。
   */
  streamSuppressed: Set<string>;
  /** 取消后的应答看门狗。 */
  cancelWatchdogs: Map<string, ReturnType<typeof setTimeout>>;
  /** 停在回合槽上的发送（`sendPromptWithTurnWait`），回合边界由 ACP 事件唤醒。 */
  slotWaiters: Map<string, Set<() => void>>;
  /** 当前回合是静默 prompt（`sendSilentPrompt`）：turn/complete 时消费，那一回合安静结束。 */
  silent: Set<string>;
  /**
   * 当前回合是额度探针（用量面板刷新发的 `/status`、`/usage`）。turn/complete 时消费：
   * 不响、不发桌面通知，也不再触发回合后的额度探测（探针本身刚带回新数据——再探一次会让
   * 每次点刷新都发两次）。
   */
  probe: Set<string>;
  /**
   * 台账的实时输入（2026-11-09）：本回合内上下文读数是否真的实时更新过（usage_update / Grok
   * 每次调用；冻结的种子值不得进占用图）。
   */
  ctxFresh: Record<string, boolean>;
  /** 本回合内观察到的压缩完成次数（ACP compaction_update completed）。 */
  compactions: Record<string, number>;
  /** Grok 上一回合的会话累计费用快照（costUsdTicks 是会话累计，台账记差值）。 */
  grokPrevCostUsd: Record<string, number>;
  /** 上一次记账的回合结束时刻（再次进入段的 digest 去重）。 */
  ledgerLastRecord: Record<string, number>;
  /** 本回合待完成的 git 对账 promise（它的行回填 git 口径的改动行数）。 */
  finalize: Record<string, Promise<FinalizeRows>>;
};

export function createTurnBook(): TurnBook {
  return {
    startedAt: {},
    sentAt: {},
    grokUsage: {},
    endedAt: {},
    reentry: {},
    cancelIgnored: new Set(),
    streamSuppressed: new Set(),
    cancelWatchdogs: new Map(),
    slotWaiters: new Map(),
    silent: new Set(),
    probe: new Set(),
    ctxFresh: {},
    compactions: {},
    grokPrevCostUsd: {},
    ledgerLastRecord: {},
    finalize: {},
  };
}

/**
 * 会话被删除：清掉它在每一格里的记账（再次进入的计时器、取消看门狗一并停掉）。
 * 停在回合槽上的发送不唤醒——它们会在自己的超时到点时以 false 返回，不会向已删除的会话再发。
 * 新加按会话的格子必须在这里清；`verify-turn-book.mts` 逐格检查。
 */
export function forgetTurn(book: TurnBook, sessionId: string): void {
  const segment = book.reentry[sessionId];
  if (segment?.timer) clearTimeout(segment.timer);
  const watchdog = book.cancelWatchdogs.get(sessionId);
  if (watchdog) clearTimeout(watchdog);
  delete book.startedAt[sessionId];
  delete book.sentAt[sessionId];
  delete book.grokUsage[sessionId];
  delete book.endedAt[sessionId];
  delete book.reentry[sessionId];
  book.cancelIgnored.delete(sessionId);
  book.streamSuppressed.delete(sessionId);
  book.cancelWatchdogs.delete(sessionId);
  book.slotWaiters.delete(sessionId);
  book.silent.delete(sessionId);
  book.probe.delete(sessionId);
  delete book.ctxFresh[sessionId];
  delete book.compactions[sessionId];
  delete book.grokPrevCostUsd[sessionId];
  delete book.ledgerLastRecord[sessionId];
  delete book.finalize[sessionId];
}

/**
 * How long an agent may stay silent after `session/cancel` before we call the
 * turn unrecoverable. Cancel gets no reply, so renewed output is the only ack;
 * most agents react quickly; Antigravity can take about nine seconds.
 */
// Antigravity 1.5.0 measured 9.2s between session/cancel and the old prompt's
// JSON-RPC response. A 6s watchdog declared a healthy cancel wedged, and the
// follow-up raced the still-unwinding turn. Wait past the measured tail before
// replacing a process; faster agents still clear this on their first event.
export const CANCEL_ACK_GRACE_MS = 15_000;

/**
 * How long a `session/prompt` refused by the ACP concurrency gate waits for the
 * occupying turn to end before retrying once. Generous on purpose: the turn in
 * flight may be one the UI never saw start (a hidden slash replay), and giving
 * up early is what produced the bogus "Agent 错误: a turn is already in flight".
 */
export const TURN_SLOT_WAIT_MS = 120_000;

/** Wake every send parked on `sessionId`'s turn slot (see `waitForTurnSlot`). */
export function releaseTurnSlotWaiters(
  waiters: Map<string, Set<() => void>>,
  sessionId: string
) {
  const list = waiters.get(sessionId);
  if (!list?.size) return;
  waiters.delete(sessionId);
  for (const wake of list) wake();
}

/**
 * Resolve once `sessionId` reports a turn boundary (`turn/complete` or process
 * end), or `false` when `timeoutMs` passes first — a turn that never ends must
 * not park the send forever.
 */
export function waitForTurnSlot(
  waiters: Map<string, Set<() => void>>,
  sessionId: string,
  timeoutMs: number
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const list = waiters.get(sessionId) ?? new Set<() => void>();
    function finish(freed: boolean) {
      if (settled) return;
      settled = true;
      list.delete(wake);
      if (list.size === 0 && waiters.get(sessionId) === list) {
        waiters.delete(sessionId);
      }
      resolve(freed);
    }
    function wake() {
      finish(true);
    }
    list.add(wake);
    waiters.set(sessionId, list);
    setTimeout(() => finish(false), timeoutMs);
  });
}

/**
 * True turn boundary (Codeg-aligned). Generic `rpc/response` is used for
 * set_config / model / mode / probes and must NOT end a turn.
 */
export function isTurnCompleteMethod(method: string | null | undefined): boolean {
  return method === "turn/complete";
}

export function turnStopReason(data: unknown): string {
  if (!data || typeof data !== "object") return "end_turn";
  const d = data as Record<string, unknown>;
  const raw = d.stopReason ?? d.stop_reason;
  return typeof raw === "string" && raw.trim() ? raw.trim() : "end_turn";
}
