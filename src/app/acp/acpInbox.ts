/**
 * ACP 事件收件箱：`acp-event` 从 Tauri 到 `handleAcpEvent` 之间的整条投递机制。
 *
 * 这里只管「事件按什么顺序、什么时候、交不交给处理函数」，不管事件**是什么意思**
 * （那是 `handleAcpEvent`）。改这里之前必读 `docs/agents/delivery-durability.md`
 * （投递持久性：转录游标 + 投递日志 + 先装载再应用）。红线，按代码顺序：
 *
 * 1. **批处理**（2026-10-16 假死根因）：两个 agent 并发流式时 acp-event 每秒 60–80 条，
 *    每条各自 setState 会把根组件打满。先进收件箱，每 50ms 统一应用一次（React 18 合并
 *    成一个渲染批次）；一片最多 200 条，片与片之间让出事件循环。
 * 2. **恢复补账**（2026-12-14，`lib/revealCatchUp.ts`）：最小化/托盘隐藏会冻住页面，整场
 *    回合的事件在 WebView2 里排队、回来时一次灌入。恢复窗口内整批落定（一片 3000 条），
 *    不演出流式；窗口跟着收件箱排空走，持续输出的回合不会把演出一直压着。
 * 3. **seq 缺口补收**（2026-11-18）：后端给每条事件盖按会话递增的 seq。跳号 = 有投递丢了
 *    （emit 卡死 / 主线程冻结 / 页面重载；**挂起不算**，WebView2 代为排队）。扣住该会话后续
 *    事件，向后端要缺的那段（`acp_replay_events`，一页 2048），按序回灌；重复（seq ≤ 已见）
 *    直接丢。同一个缺口只补一次；回补明确成功但仍缺失时报告缺口后继续。
 *    读取失败或超时会暂停该会话并等待显式重试，不能把未完成读取误判为缺失。
 * 4. **基线 = 转录游标**（2026-12-06）：第一次见到某会话的事件时，若转录装载留了游标
 *    （`seqSeed`）就从游标起算；没有游标才退回「第一条到达的事件当基线」。
 * 5. **先装载再应用**（historyHold）：一个对话的事件只在它的转录装进 rail 之后才应用——
 *    rail 里只有新事件没有历史时，下一次落盘是整份重写，会把历史吃掉。**别为了「及时」去掉。**
 * 6. 满页补发的会话在收件箱排空后主动要下一页：回合已结束时不会再有「下一条事件」来触发。
 * 7. 守卫（归属、重载中）在**应用时**判断，不在到达时——事件在收件箱里等的时候状态会变。
 * 8. 卸载只处理一片；剩余及在途读取交给同一状态存储的下一次挂载，迟到回调不得写入。
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  beginRevealCatchUp,
  CATCH_UP_FALLBACK_END_MS,
  endRevealCatchUpSoon,
  extendRevealCatchUp,
  isRevealSettled,
} from "../../lib/revealCatchUp";
import type { AcpEvent } from "../../lib/types";

type DebugEntry = {
  sessionId?: string;
  level?: "info" | "warn" | "error";
  source: string;
  summary: string;
  detail?: string;
};

export type AcpInboxDeps = {
  /** 一条事件的真正处理（`handleAcpEvent`）。 */
  handle: (payload: AcpEvent) => void;
  /** 撕出窗口的会话 id；主窗为 null。决定补发时向后端报的 target。 */
  detachedSessionId: string | null;
  /** 本窗口已按序处理到的 seq（与落盘游标同一张表，`acpSeqBySessionRef.current`）。 */
  lastSeqBySession: Map<string, number>;
  /** 转录装载时从末行游标播种的基线（`acpSeqSeedRef.current`）。 */
  seqSeed: Map<string, number>;
  /** 事件到达即说明这个会话的 agent 还活着（发送静默看门狗）。 */
  onEventSeen: (sessionId: string) => void;
  /** 应用时的守卫：本窗口拥有这个会话、且它不在重载中。 */
  accepts: (sessionId: string) => boolean;
  /** 转录已在 rail 里（装载完成、不在装载中）。 */
  transcriptReady: (sessionId: string) => boolean;
  /** 触发并等待转录装载。 */
  waitTranscriptReady: (sessionId: string) => Promise<void>;
  /** 每批应用前后的钩子（刷新可见集合、合并影子、汇报流兴趣）。 */
  beforeBatch: () => void;
  afterBatch: () => void;
  log: (entry: DebugEntry) => void;
  /** 监听真正挂上之后（撕出窗口在这里宣告自己接手了流）。 */
  onListening: () => void;
  /** 卸载时、断开监听之前。 */
  onDispose: () => void;
  /** First failure per session/kind; each explicit failed retry and each gap reports again. */
  onDeliveryIssue?: (issue: AcpDeliveryIssue) => void;
  onDeliveryRecovered?: (sessionId: string, kind: Exclude<AcpDeliveryIssue["kind"], "gap">) => void;
};

export type AcpDeliveryIssue = {
  sessionId: string;
  kind: "gap" | "replay-failed" | "handler-failed" | "history-failed" | "publish-failed";
  afterSeq?: number;
  nextSeq?: number;
  skipped?: number;
  recovery: "review-history" | "retry-replay" | "retry-handler" | "retry-history" | "retry-publish";
};

export type AcpInboxTransport = {
  subscribe: (callback: (payload: AcpEvent) => void) => Promise<() => void>;
  replay: (sessionId: string, sinceSeq: number, target: string, limit: number) => Promise<AcpEvent[]>;
};

const defaultTransport: AcpInboxTransport = {
  subscribe: (callback) => listen<AcpEvent>("acp-event", (event) => callback(event.payload)),
  replay: (sessionId, sinceSeq, target, limit) => invoke<AcpEvent[]>("acp_replay_events", {
    sessionId, sinceSeq, target, limit,
  }),
};

type InboxHandoff = {
  events: AcpEvent[];
  failed: Map<string, AcpEvent[]>;
  replay: Map<string, number>;
  replayFailed: Map<string, number>;
  replayHolds: Map<string, AcpEvent[]>;
  replayAttempts: Map<string, number>;
  historyHolds: Map<string, AcpEvent[]>;
  historyFailed: Set<string>;
  reported: Map<string, Set<AcpDeliveryIssue["kind"]>>;
  retryingHandler: Map<string, AcpEvent>;
  retrying: Map<string, Set<Exclude<AcpDeliveryIssue["kind"], "gap">>>;
  pendingPublish: Set<string>;
};
const handoffs = new WeakMap<Map<string, number>, InboxHandoff>();

export type AcpRetryKind = Exclude<AcpDeliveryIssue["kind"], "gap">;

export type AcpInbox = {
  /** 从 `sinceSeq` 之后向后端补收这个会话的事件（转录装载完成后调用）。 */
  requestReplay: (sessionId: string, sinceSeq: number) => void;
  /** False means the requested action was unavailable or already in progress. */
  retrySession: (sessionId: string, kind?: AcpRetryKind) => boolean;
  dispose: () => void;
};

const ACP_EVENT_FLUSH_MS = 50;
// 每片最多同步消化的事件数：重放/追赶可能一次塞进几千条，单循环照旧
// 打满主线程（假死根因的变体）——每片之间让出事件循环。
const ACP_FLUSH_CHUNK = 200;
const ACP_CATCH_UP_CHUNK = 3000;
/** flush 定时器比排定时间晚这么多，说明主线程/页面停过。 */
const ACP_LATE_FLUSH_MS = 1000;
/** 回到可见后这段时间内到达的事件算挂起期间积压的。 */
const RESUME_BACKLOG_MS = 800;
/** 一次补发要一页；页面是满的就说明后面可能还有。 */
const REPLAY_PAGE = 2048;
/** A broken IPC read must not keep a session held forever. */
const REPLAY_TIMEOUT_MS = 15_000;
// The disk writer retries independently. A partial replay would let seqStep
// commit a permanent gap. Retry the same cursor within the existing deadline.
const JOURNAL_RETRY_MS = [100, 200, 400, 800, 1600, 2400] as const;
const HISTORY_TIMEOUT_MS = 30_000;

/**
 * 一条带 seq 的事件到达时怎么办（红线 3/4）：
 * - `baseline`：这个会话还没有基线（没游标、没见过）→ 以它为基线，应用。
 * - `next`：正好是下一条 → 应用，游标播种的基线用完即弃。
 * - `duplicate`：seq ≤ 已见 → 丢弃（重复投递）。
 * - `refill`：跳号且这个缺口还没补过 → 扣住，向后端要缺的那段。
 * - `accept-loss`：跳号但这个缺口已经补过一次没补到 → 认了，跳到新 seq 继续应用。
 */
export type SeqStep = "baseline" | "next" | "duplicate" | "refill" | "accept-loss";

export function seqStep(last: number | undefined, seq: number, gapTriedOnce: boolean): SeqStep {
  if (last === undefined) return "baseline";
  if (seq <= last) return "duplicate";
  if (seq === last + 1) return "next";
  return gapTriedOnce ? "accept-loss" : "refill";
}

/** A failed handler must not advance the delivery cursor past the event. */
export function applyAcpEvent(
  payload: AcpEvent,
  deps: Pick<AcpInboxDeps, "handle" | "lastSeqBySession" | "seqSeed">,
): void {
  deps.handle(payload);
  const seq = typeof payload.seq === "number" && payload.seq > 0 ? payload.seq : 0;
  if (payload.sessionId && seq > 0) {
    deps.seqSeed.delete(payload.sessionId);
    deps.lastSeqBySession.set(payload.sessionId, seq);
  }
}

/** Reorder only within one session and one bounded slice; unsequenced rows are barriers. */
function orderBatch(batch: AcpEvent[]): void {
  const groups = new Map<string, { slots: number[]; events: AcpEvent[] }>();
  const barriers = new Set<string>();
  for (const [index, event] of batch.entries()) {
    if (!event.sessionId) continue;
    if (!(typeof event.seq === "number" && event.seq > 0)) {
      barriers.add(event.sessionId);
      continue;
    }
    const group = groups.get(event.sessionId) ?? { slots: [], events: [] };
    group.slots.push(index);
    group.events.push(event);
    groups.set(event.sessionId, group);
  }
  for (const [sessionId, group] of groups) {
    if (barriers.has(sessionId)) continue;
    group.events.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
    for (const [i, event] of group.events.entries()) {
      const slot = group.slots[i];
      if (slot !== undefined) batch[slot] = event;
    }
  }
}

export function startAcpInbox(deps: AcpInboxDeps, transport: AcpInboxTransport = defaultTransport): AcpInbox {
  let disposed = false;
  let unlistenAcp: (() => void) | undefined;
  const previous = handoffs.get(deps.lastSeqBySession);
  handoffs.delete(deps.lastSeqBySession);
  let acpInbox: AcpEvent[] = previous?.events ?? [];
  const failedBySession = previous?.failed ?? new Map<string, AcpEvent[]>();
  const reported = previous?.reported ?? new Map<string, Set<AcpDeliveryIssue["kind"]>>();
  const retrying = previous?.retrying ?? new Map<string, Set<Exclude<AcpDeliveryIssue["kind"], "gap">>>();
  const markRetry = (sessionId: string, kind: Exclude<AcpDeliveryIssue["kind"], "gap">) => {
    const kinds = retrying.get(sessionId) ?? new Set<Exclude<AcpDeliveryIssue["kind"], "gap">>();
    kinds.add(kind);
    retrying.set(sessionId, kinds);
  };
  const finishRetry = (sessionId: string, kind: Exclude<AcpDeliveryIssue["kind"], "gap">) => {
    const kinds = retrying.get(sessionId);
    const wasRetry = kinds?.delete(kind) ?? false;
    if (kinds && !kinds.size) retrying.delete(sessionId);
    return wasRetry;
  };
  const report = (issue: AcpDeliveryIssue) => {
    if (issue.kind !== "gap") {
      const kinds = reported.get(issue.sessionId) ?? new Set<AcpDeliveryIssue["kind"]>();
      const retried = finishRetry(issue.sessionId, issue.kind);
      if (kinds.has(issue.kind) && !retried) return;
      kinds.add(issue.kind);
      reported.set(issue.sessionId, kinds);
    }
    try { deps.onDeliveryIssue?.(issue); } catch { /* UI reporting cannot break delivery. */ }
  };
  const recovered = (sessionId: string, kind: Exclude<AcpDeliveryIssue["kind"], "gap">) => {
    finishRetry(sessionId, kind);
    const kinds = reported.get(sessionId);
    if (!kinds?.delete(kind)) return;
    if (!kinds.size) reported.delete(sessionId);
    try { deps.onDeliveryRecovered?.(sessionId, kind); } catch { /* UI reporting cannot break delivery. */ }
  };
  const retryingHandler = previous?.retryingHandler ?? new Map<string, AcpEvent>();
  const interruptHandlerRetry = (sessionId: string, events: AcpEvent[]): boolean => {
    const retried = retryingHandler.get(sessionId);
    if (!retried || !events.includes(retried)) return false;
    failedBySession.set(sessionId, events.concat(failedBySession.get(sessionId) ?? []));
    retryingHandler.delete(sessionId);
    report({ sessionId, kind: "handler-failed", nextSeq: retried.seq, recovery: "retry-handler" });
    return true;
  };
  const pendingPublish = previous?.pendingPublish ?? new Set<string>();
  const publish = (sessions: Iterable<string>) => {
    try {
      deps.afterBatch();
      for (const sessionId of pendingPublish) recovered(sessionId, "publish-failed");
      pendingPublish.clear();
    } catch (error) {
      for (const sessionId of sessions) {
        pendingPublish.add(sessionId);
        report({ sessionId, kind: "publish-failed", recovery: "retry-publish" });
      }
      deps.log({ level: "error", source: "acp", summary: `batch publish failed: ${String(error)}` });
    }
  };
  let acpFlushTimer: number | undefined;
  /** 这一轮 flush 是什么时候排上的：定时器明显晚到 = 页面刚被冻过。 */
  let acpFlushScheduledAt = 0;
  /** 页面离开 / 回来的时刻：回来一瞬到达的事件属于补账，不是直播。 */
  let hiddenAt = 0;
  let resumedAt = 0;
  /** 真的离开过（不是一闪而过），且刚回来——这批是积压。 */
  const wasAway = (now: number): boolean =>
    resumedAt > 0 &&
    hiddenAt > 0 &&
    resumedAt - hiddenAt > 500 &&
    now - resumedAt < RESUME_BACKLOG_MS;

  const lastSeqBySession = deps.lastSeqBySession;
  const holdBySession = previous?.replayHolds ?? new Map<string, AcpEvent[]>();
  const replayFailed = previous?.replayFailed ?? new Map<string, number>();
  const replayInflight = new Map<string, number>();
  const replayTimers = new Map<string, number>();
  const replayAttempts = previous?.replayAttempts ?? new Map<string, number>();
  /** 等着要下一页的会话——上一页应用完（inbox 排空）再要。 */
  const drainAgain = new Map<string, number>();
  const requestAcpReplay = (sessionId: string, sinceSeq: number) => {
    if (replayInflight.has(sessionId) || replayFailed.has(sessionId)) return;
    replayInflight.set(sessionId, sinceSeq);
    const target = deps.detachedSessionId ? `detached-${deps.detachedSessionId}` : "main";
    const release = (missed: AcpEvent[]) => {
      const held = holdBySession.get(sessionId) ?? [];
      holdBySession.delete(sessionId);
      // Later arrivals may already be queued in the next batch. Merge them too,
      // so 1,3,2,4 cannot discard 2 after an empty replay.
      const queued: AcpEvent[] = [];
      const other: AcpEvent[] = [];
      for (const event of acpInbox) (event.sessionId === sessionId ? queued : other).push(event);
      const combined = missed.concat(held, queued);
      // Unknown-seq events are barriers: never invent their relative order.
      for (let start = 0; start < combined.length;) {
        if ((combined[start]?.seq ?? 0) <= 0) { start++; continue; }
        let end = start + 1;
        while (end < combined.length && (combined[end]?.seq ?? 0) > 0) end++;
        const sorted = combined.slice(start, end).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
        for (const [i, item] of sorted.entries()) combined[start + i] = item;
        start = end;
      }
      acpInbox = combined.concat(other);
    };
    let expired = false;
    const deadline = new Promise<never>((_, reject) => {
      replayTimers.set(sessionId, window.setTimeout(() => {
        expired = true;
        reject(new Error("ACP replay timed out"));
      }, REPLAY_TIMEOUT_MS));
    });
    const request = Promise.resolve().then(async () => {
      for (let attempt = 0; ; attempt++) {
        if (disposed || expired) throw new Error("Inactive ACP replay");
        try {
          return await transport.replay(sessionId, sinceSeq, target, REPLAY_PAGE);
        } catch (error) {
          const delay = JOURNAL_RETRY_MS[attempt];
          if (error !== "ACP_JOURNAL_PENDING" || delay === undefined || disposed || expired) throw error;
          await new Promise<void>(resolve => window.setTimeout(resolve, delay));
        }
      }
    });
    void Promise.race([request, deadline])
      .then((missed) => {
        if (disposed) return;
        if (!Array.isArray(missed) || missed.some(row => !row || typeof row !== "object" || row.sessionId !== sessionId)) {
          throw new Error("Invalid ACP replay response");
        }
        const rows = missed;
        if (rows.length >= REPLAY_PAGE && !rows.some(row => row.sessionId === sessionId && (row.seq ?? 0) > sinceSeq)) {
          throw new Error("ACP replay page made no progress");
        }
        replayFailed.delete(sessionId);
        recovered(sessionId, "replay-failed");
        release(rows);
        if (rows.length >= REPLAY_PAGE) drainAgain.set(sessionId, sinceSeq);
      })
      .catch(() => {
        if (disposed) return;
        drainAgain.delete(sessionId);
        replayFailed.set(sessionId, sinceSeq);
        const held = holdBySession.get(sessionId);
        if (held && interruptHandlerRetry(sessionId, held)) holdBySession.delete(sessionId);
        report({ sessionId, kind: "replay-failed", afterSeq: sinceSeq, recovery: "retry-replay" });
        // A real gap stays held until the user retries; other sessions continue.
        // A proactive read with no held gap does not stop an otherwise live stream.
      })
      .finally(() => {
        const timer = replayTimers.get(sessionId);
        if (timer !== undefined) window.clearTimeout(timer);
        replayTimers.delete(sessionId);
        replayInflight.delete(sessionId);
        if (!disposed) scheduleAcpFlush();
      });
  };

  // ── 转录未就绪的对话：先扣住，装完再叠上去（红线 5）──
  const historyHold = previous?.historyHolds ?? new Map<string, AcpEvent[]>();
  const historyWaiting = new Set<string>();
  const historyTimers = new Map<string, number>();
  const historyFailed = previous?.historyFailed ?? new Set<string>();
  const loadHistory = (sessionId: string) => {
    if (historyWaiting.has(sessionId)) return;
    historyWaiting.add(sessionId);
    const deadline = new Promise<never>((_, reject) => {
      historyTimers.set(sessionId, window.setTimeout(() => reject(new Error("Transcript load timed out")), HISTORY_TIMEOUT_MS));
    });
    const load = Promise.resolve().then(() => {
      if (disposed) throw new Error("Inbox disposed");
      return deps.waitTranscriptReady(sessionId);
    });
    void Promise.race([load, deadline]).catch(() => undefined).finally(() => {
      const timer = historyTimers.get(sessionId);
      if (timer !== undefined) window.clearTimeout(timer);
      historyTimers.delete(sessionId);
      historyWaiting.delete(sessionId);
      if (disposed) return;
      if (!deps.transcriptReady(sessionId)) {
        historyFailed.add(sessionId);
        const waiting = historyHold.get(sessionId);
        if (waiting && interruptHandlerRetry(sessionId, waiting)) historyHold.set(sessionId, []);
        report({ sessionId, kind: "history-failed", recovery: "retry-history" });
        return;
      }
      historyFailed.delete(sessionId);
      recovered(sessionId, "history-failed");
      const waiting = historyHold.get(sessionId) ?? [];
      historyHold.delete(sessionId);
      acpInbox = waiting.concat(acpInbox);
      scheduleAcpFlush();
    });
  };
  const holdForHistory = (sessionId: string, payload: AcpEvent) => {
    const held = historyHold.get(sessionId) ?? [];
    held.push(payload);
    historyHold.set(sessionId, held);
    if (!historyFailed.has(sessionId)) loadHistory(sessionId);
  };

  const flushAcpInbox = () => {
    acpFlushTimer = undefined;
    if (disposed) return;
    if (acpInbox.length === 0) {
      // 补发全部结束、也没有积压：给一小段安静期后恢复演出。
      if (isRevealSettled() && replayInflight.size === 0) endRevealCatchUpSoon();
      return;
    }
    const flushNow = performance.now();
    // 定时器明显晚到且堆积成山：页面刚被冻过（没等到 visibilitychange 的
    // 兜底——主线程长阻塞、极长挂起都走这条）。
    if (
      !isRevealSettled(flushNow) &&
      acpInbox.length >= 40 &&
      flushNow - acpFlushScheduledAt > ACP_LATE_FLUSH_MS
    ) {
      beginRevealCatchUp(flushNow);
      endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, flushNow);
    }
    const catchingUp = isRevealSettled(flushNow);
    if (catchingUp) extendRevealCatchUp(flushNow);
    const batch = acpInbox.splice(
      0,
      catchingUp ? Math.min(acpInbox.length, ACP_CATCH_UP_CHUNK) : ACP_FLUSH_CHUNK,
    );
    orderBatch(batch);
    try {
      deps.beforeBatch();
    } catch (error) {
      deps.log({ level: "error", source: "acp", summary: `batch preparation failed: ${String(error)}` });
    }
    // One bad event must not drop the rest of the batch.
    for (let index = 0; index < batch.length; index++) {
      const payload = batch[index];
      if (!payload) continue;
      // Any event for a session proves its agent is alive — retire the
      // send-silence watchdog before guards can skip the event.
      try {
        if (payload.sessionId) deps.onEventSeen(payload.sessionId);
        if (payload.sessionId && failedBySession.has(payload.sessionId)) {
          failedBySession.get(payload.sessionId)!.push(payload);
          continue;
        }
        // Guards run at processing time, exactly as they did pre-batching —
        // ownership / reload state may flip while events sit in the inbox.
        if (payload.sessionId && !deps.accepts(payload.sessionId)) {
          if (retryingHandler.get(payload.sessionId) === payload) {
            failedBySession.set(payload.sessionId, [payload]);
            report({ sessionId: payload.sessionId, kind: "handler-failed", nextSeq: payload.seq,
              recovery: "retry-handler" });
          }
          continue;
        }
        // Its transcript is not in the rail (never loaded, still loading, or
        // evicted): applying now would build a rail of events without the
        // history under them — and the next flush rewrites the file from it.
        if (payload.sessionId && historyHold.has(payload.sessionId) && deps.transcriptReady(payload.sessionId)) {
          const waiting = historyHold.get(payload.sessionId)!;
          historyHold.delete(payload.sessionId);
          historyFailed.delete(payload.sessionId);
          recovered(payload.sessionId, "history-failed");
          acpInbox = waiting.concat([payload], acpInbox);
          continue;
        }
        if (payload.sessionId && !deps.transcriptReady(payload.sessionId)) {
          holdForHistory(payload.sessionId, payload);
          continue;
        }
        // A refill holds every later event for this session, including legacy
        // unsequenced rows whose position cannot be reconstructed from seq.
        if (payload.sessionId && holdBySession.has(payload.sessionId)) {
          holdBySession.get(payload.sessionId)!.push(payload);
          continue;
        }
        // Seq gap recovery — see 红线 3/4 in the file header.
        const seq = typeof payload.seq === "number" && payload.seq > 0 ? payload.seq : 0;
        if (payload.sessionId && seq > 0) {
          const sid = payload.sessionId;
          const last = lastSeqBySession.get(sid) ?? deps.seqSeed.get(sid);
          const gapKey = `${sid}:${last}`;
          const step = seqStep(last, seq, (replayAttempts.get(gapKey) ?? 0) >= 1);
          if (step === "duplicate") continue;
          if (step === "refill") {
            replayAttempts.set(gapKey, 1);
            holdBySession.set(sid, [payload]);
            requestAcpReplay(sid, last!);
            continue;
          }
          if (step === "next") replayAttempts.delete(gapKey);
          if (step === "accept-loss" && last !== undefined) {
            // A missing event may have arrived just behind this slice after the
            // replay resolved. Look ahead only one slice, preserving the budget.
            const limit = Math.min(acpInbox.length, catchingUp ? ACP_CATCH_UP_CHUNK : ACP_FLUSH_CHUNK);
            let found = -1;
            for (let i = 0; i < limit; i++) {
              const candidate = acpInbox[i];
              if (candidate?.sessionId === sid && candidate.seq === last + 1) { found = i; break; }
              if (candidate?.sessionId === sid && !(typeof candidate.seq === "number" && candidate.seq > 0)) break;
            }
            if (found >= 0) {
              const earlier = acpInbox.splice(found, 1)[0];
              if (earlier) {
                batch[index] = earlier;
                batch.splice(index + 1, 0, payload);
                const overflow = batch.pop();
                if (overflow) acpInbox.unshift(overflow);
                index--;
                continue;
              }
            }
          }
          if (step === "accept-loss") {
            replayAttempts.delete(gapKey);
            report({ sessionId: sid, kind: "gap", afterSeq: last, nextSeq: seq,
              skipped: last === undefined ? undefined : seq - last - 1, recovery: "review-history" });
            deps.log({
              sessionId: sid,
              level: "warn",
              source: "acp",
              summary: "ACP event gap could not be recovered",
              detail: `last=${last} next=${seq}`,
            });
          }
        }
        applyAcpEvent(payload, deps);
        if (payload.sessionId && retryingHandler.get(payload.sessionId) === payload) {
          retryingHandler.delete(payload.sessionId);
          recovered(payload.sessionId, "handler-failed");
        }
      } catch (err) {
        if (payload.sessionId) {
          failedBySession.set(payload.sessionId, [payload]);
          report({ sessionId: payload.sessionId, kind: "handler-failed", nextSeq: payload.seq,
            recovery: "retry-handler" });
        }
        deps.log({
          sessionId: payload.sessionId,
          level: "error",
          source: "acp",
          summary: `event handler failed: ${String(err)}`,
        });
      }
    }
    publish(new Set(batch.map(payload => payload.sessionId)));
    // 还有积压：下一片在事件循环里继续（0ms 让出主线程）。
    if (acpInbox.length > 0) {
      acpFlushTimer = window.setTimeout(flushAcpInbox, 0);
    } else {
      // 排空了：上一页补发是满页的会话可能还有下一页（红线 6）。
      for (const [sessionId, previousCursor] of drainAgain) {
        if (
          replayInflight.has(sessionId) ||
          holdBySession.has(sessionId) ||
          historyHold.has(sessionId) ||
          failedBySession.has(sessionId)
        ) {
          continue;
        }
        drainAgain.delete(sessionId);
        const last = lastSeqBySession.get(sessionId) ?? deps.seqSeed.get(sessionId);
        if (last !== undefined && last > previousCursor) {
          requestAcpReplay(sessionId, last);
        } else if (deps.accepts(sessionId)) {
          replayFailed.set(sessionId, previousCursor);
          report({ sessionId, kind: "replay-failed", afterSeq: previousCursor, recovery: "retry-replay" });
        }
      }
      // 补账落定：再给一小段安静期（后面的投递波次还在路上），然后恢复
      // 正常的流式演出。只缩短不延长——持续输出的回合不会把窗口撑大。
      // 还有补发在飞就先等它：缺口那批也属于「没人在看时到的」。
      if (catchingUp && replayInflight.size === 0) endRevealCatchUpSoon();
    }
  };
  const scheduleAcpFlush = () => {
    if (acpFlushTimer === undefined) {
      acpFlushScheduledAt = performance.now();
      acpFlushTimer = window.setTimeout(flushAcpInbox, ACP_EVENT_FLUSH_MS);
    }
  };

  void transport.subscribe((payload) => {
    if (disposed) return;
    const now = performance.now();
    // 回到可见后一瞬到达 = 挂起期间排队的那批：补账，不演出。投递分几波
    // 到也接得住（每次都在窗口内重新计时）。
    if (!isRevealSettled(now) && wasAway(now)) {
      beginRevealCatchUp(now);
      endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, now);
    }
    acpInbox.push(payload);
    scheduleAcpFlush();
  }).then((dispose) => {
    if (disposed) {
      dispose();
      return;
    }
    unlistenAcp = dispose;
    deps.onListening();
    for (const [sessionId, sinceSeq] of previous?.replay ?? []) requestAcpReplay(sessionId, sinceSeq);
    for (const [sessionId, events] of failedBySession) {
      report({ sessionId, kind: "handler-failed", nextSeq: events[0]?.seq, recovery: "retry-handler" });
    }
    for (const [sessionId, sinceSeq] of replayFailed) {
      report({ sessionId, kind: "replay-failed", afterSeq: sinceSeq, recovery: "retry-replay" });
    }
    for (const sessionId of historyHold.keys()) {
      if (historyFailed.has(sessionId)) report({ sessionId, kind: "history-failed", recovery: "retry-history" });
      else loadHistory(sessionId);
    }
    for (const sessionId of pendingPublish) {
      report({ sessionId, kind: "publish-failed", recovery: "retry-publish" });
    }
    if (acpInbox.length) scheduleAcpFlush();
  });

  // 回到可见（2026-12-14）：先把挂起期间的积压按「最终态」落定（见
  // lib/revealCatchUp.ts），再对账投递缺口。挂起本身不丢事件（WebView2
  // 代为排队）；这里的 replay 只兜队列溢出 / 极长挂起。
  const onVisibilityChange = () => {
    const now = performance.now();
    if (document.visibilityState !== "visible") {
      hiddenAt = now;
      return;
    }
    resumedAt = now;
    // 一闪而过的隐藏不算「没人在看」：没冻住、也没错过什么，不压演出。
    if (hiddenAt > 0 && now - hiddenAt > 500) {
      beginRevealCatchUp(now);
      endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, now);
    }
    for (const [sessionId, last] of lastSeqBySession) requestAcpReplay(sessionId, last);
    scheduleAcpFlush();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  return {
    requestReplay: requestAcpReplay,
    retrySession: (sessionId, kind) => {
      if (disposed) return false;
      let started = false;
      const wants = (candidate: AcpRetryKind) =>
        (kind === undefined || kind === candidate) && !retrying.get(sessionId)?.has(candidate);
      if (wants("publish-failed") && pendingPublish.has(sessionId)) {
        started = true;
        markRetry(sessionId, "publish-failed");
        publish([sessionId]);
      }
      const failed = failedBySession.get(sessionId);
      if (wants("handler-failed") && failed?.length && !replayFailed.has(sessionId) && !historyFailed.has(sessionId)) {
        started = true;
        failedBySession.delete(sessionId);
        retryingHandler.set(sessionId, failed[0]!);
        markRetry(sessionId, "handler-failed");
        acpInbox = failed.concat(acpInbox);
        scheduleAcpFlush();
      }
      const replayCursor = replayFailed.get(sessionId);
      if (wants("replay-failed") && replayCursor !== undefined && !replayInflight.has(sessionId)) {
        started = true;
        replayFailed.delete(sessionId);
        markRetry(sessionId, "replay-failed");
        requestAcpReplay(sessionId, replayCursor);
      }
      if (wants("history-failed") && historyFailed.has(sessionId) && historyHold.has(sessionId) && !historyWaiting.has(sessionId)) {
        started = true;
        historyFailed.delete(sessionId);
        markRetry(sessionId, "history-failed");
        loadHistory(sessionId);
      }
      return started;
    },
    dispose: () => {
      if (acpFlushTimer !== undefined) window.clearTimeout(acpFlushTimer);
      // One bounded slice only. Remaining arrivals survive a same-store remount;
      // in-flight reads are reissued by the next listener after ownership setup.
      flushAcpInbox();
      if (acpFlushTimer !== undefined) window.clearTimeout(acpFlushTimer);
      disposed = true;
      // Leave bounded read deadlines armed so a never-settling IPC/load cannot
      // retain this disposed inbox forever. Their completions are guarded above.
      const events = acpInbox;
      const replay = new Map(replayInflight);
      for (const [sessionId, previousCursor] of drainAgain) {
        const cursor = lastSeqBySession.get(sessionId) ?? deps.seqSeed.get(sessionId) ?? previousCursor;
        if (!replay.has(sessionId)) replay.set(sessionId, cursor);
      }
      if (events.length || failedBySession.size || replay.size || replayFailed.size || historyHold.size || reported.size || pendingPublish.size) {
        handoffs.set(lastSeqBySession, { events, failed: failedBySession, replay, replayFailed, replayHolds: holdBySession,
          replayAttempts, historyHolds: historyHold, historyFailed, reported, retryingHandler, retrying, pendingPublish });
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
      deps.onDispose();
      unlistenAcp?.();
    },
  };
}
