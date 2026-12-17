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
 *    直接丢。同一个缺口只补一次，补不到就认了——宁可残缺不要卡死。
 * 4. **基线 = 转录游标**（2026-12-06）：第一次见到某会话的事件时，若转录装载留了游标
 *    （`seqSeed`）就从游标起算；没有游标才退回「第一条到达的事件当基线」。
 * 5. **先装载再应用**（historyHold）：一个对话的事件只在它的转录装进 rail 之后才应用——
 *    rail 里只有新事件没有历史时，下一次落盘是整份重写，会把历史吃掉。**别为了「及时」去掉。**
 * 6. 满页补发的会话在收件箱排空后主动要下一页：回合已结束时不会再有「下一条事件」来触发。
 * 7. 守卫（归属、重载中）在**应用时**判断，不在到达时——事件在收件箱里等的时候状态会变。
 * 8. 卸载时先排空收件箱，再断开监听，别静默丢掉最后一个批处理窗口的流。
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
};

export type AcpInbox = {
  /** 从 `sinceSeq` 之后向后端补收这个会话的事件（转录装载完成后调用）。 */
  requestReplay: (sessionId: string, sinceSeq: number) => void;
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

export function startAcpInbox(deps: AcpInboxDeps): AcpInbox {
  let disposed = false;
  let unlistenAcp: (() => void) | undefined;
  const acpInbox: AcpEvent[] = [];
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
  const holdBySession = new Map<string, AcpEvent[]>();
  const replayInflight = new Set<string>();
  const replayAttempts = new Map<string, number>();
  /** 等着要下一页的会话——上一页应用完（inbox 排空）再要。 */
  const drainAgain = new Set<string>();
  const requestAcpReplay = (sessionId: string, sinceSeq: number) => {
    if (replayInflight.has(sessionId)) return;
    replayInflight.add(sessionId);
    const target = deps.detachedSessionId ? `detached-${deps.detachedSessionId}` : "main";
    void invoke<AcpEvent[]>("acp_replay_events", {
      sessionId,
      sinceSeq,
      target,
      limit: REPLAY_PAGE,
    })
      .then((missed) => {
        const held = holdBySession.get(sessionId) ?? [];
        holdBySession.delete(sessionId);
        acpInbox.unshift(...(missed ?? []), ...held);
        if ((missed ?? []).length >= REPLAY_PAGE) drainAgain.add(sessionId);
      })
      .catch(() => {
        // 后端拒绝（旧版本二进制等）：放行扣住的事件——宁可残缺不要卡死。
        drainAgain.delete(sessionId);
        const held = holdBySession.get(sessionId) ?? [];
        holdBySession.delete(sessionId);
        acpInbox.unshift(...held);
      })
      .finally(() => {
        replayInflight.delete(sessionId);
        scheduleAcpFlush();
      });
  };

  // ── 转录未就绪的对话：先扣住，装完再叠上去（红线 5）──
  const historyHold = new Map<string, AcpEvent[]>();
  const holdForHistory = (sessionId: string, payload: AcpEvent) => {
    let held = historyHold.get(sessionId);
    if (!held) historyHold.set(sessionId, (held = []));
    held.push(payload);
    if (held.length > 1) return;
    void deps
      .waitTranscriptReady(sessionId)
      .catch(() => undefined)
      .finally(() => {
        const waiting = historyHold.get(sessionId);
        historyHold.delete(sessionId);
        if (waiting && waiting.length > 0) {
          acpInbox.unshift(...waiting);
          scheduleAcpFlush();
        }
      });
  };

  const flushAcpInbox = () => {
    acpFlushTimer = undefined;
    if (disposed) {
      acpInbox.length = 0;
      return;
    }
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
    deps.beforeBatch();
    // One bad event must not drop the rest of the batch.
    for (const payload of batch) {
      // Any event for a session proves its agent is alive — retire the
      // send-silence watchdog before guards can skip the event.
      if (payload.sessionId) deps.onEventSeen(payload.sessionId);
      try {
        // Guards run at processing time, exactly as they did pre-batching —
        // ownership / reload state may flip while events sit in the inbox.
        if (payload.sessionId && !deps.accepts(payload.sessionId)) continue;
        // Its transcript is not in the rail (never loaded, still loading, or
        // evicted): applying now would build a rail of events without the
        // history under them — and the next flush rewrites the file from it.
        if (payload.sessionId && !deps.transcriptReady(payload.sessionId)) {
          holdForHistory(payload.sessionId, payload);
          continue;
        }
        // Seq gap recovery — see 红线 3/4 in the file header.
        const seq = typeof payload.seq === "number" && payload.seq > 0 ? payload.seq : 0;
        if (payload.sessionId && seq > 0) {
          const sid = payload.sessionId;
          if (holdBySession.has(sid)) {
            // A refill for this session is in flight; keep order intact.
            holdBySession.get(sid)!.push(payload);
            continue;
          }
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
          if (step === "accept-loss") replayAttempts.delete(gapKey);
          if (step !== "baseline") deps.seqSeed.delete(sid);
          lastSeqBySession.set(sid, seq);
        }
        deps.handle(payload);
      } catch (err) {
        deps.log({
          sessionId: payload.sessionId,
          level: "error",
          source: "acp",
          summary: `event handler failed: ${String(err)}`,
        });
      }
    }
    deps.afterBatch();
    // 还有积压：下一片在事件循环里继续（0ms 让出主线程）。
    if (acpInbox.length > 0) {
      acpFlushTimer = window.setTimeout(flushAcpInbox, 0);
    } else {
      // 排空了：上一页补发是满页的会话可能还有下一页（红线 6）。
      for (const sessionId of drainAgain) {
        if (
          replayInflight.has(sessionId) ||
          holdBySession.has(sessionId) ||
          historyHold.has(sessionId)
        ) {
          continue;
        }
        drainAgain.delete(sessionId);
        const last = lastSeqBySession.get(sessionId);
        if (last !== undefined) requestAcpReplay(sessionId, last);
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

  void listen<AcpEvent>("acp-event", (event) => {
    if (disposed) return;
    const now = performance.now();
    // 回到可见后一瞬到达 = 挂起期间排队的那批：补账，不演出。投递分几波
    // 到也接得住（每次都在窗口内重新计时）。
    if (!isRevealSettled(now) && wasAway(now)) {
      beginRevealCatchUp(now);
      endRevealCatchUpSoon(CATCH_UP_FALLBACK_END_MS, now);
    }
    acpInbox.push(event.payload);
    scheduleAcpFlush();
  }).then((dispose) => {
    if (disposed) {
      dispose();
      return;
    }
    unlistenAcp = dispose;
    deps.onListening();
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
    dispose: () => {
      // Drain whatever is still in the inbox so teardown (unmount / detached
      // hide) cannot silently drop up to one flush window of stream. Also
      // clears the pending timer slot; a late callback on an empty inbox is a
      // no-op.
      flushAcpInbox();
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      deps.onDispose();
      unlistenAcp?.();
    },
  };
}
