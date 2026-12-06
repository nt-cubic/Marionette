/**
 * verify-frame-probe — 帧活性探测（JS 活着但网页不出帧）
 *
 * lib/frameProbe.ts 的行为：
 * 1. rAF 回来 = 没停摆；rAF 不回来、超时 = 停摆，且每次 ping 只报一次结果。
 * 2. 同一时刻只挂一个 rAF：在途时 poke 是空操作——空闲的应用每个周期只要一帧。
 * 3. 页面隐藏时 reset()：在途 ping 被作废，迟到的 rAF 回调 / 迟到的超时都不改状态、
 *    不上报（隐藏时 rAF 停是正常的）。
 * 4. 停摆之后下一帧回来 → 恢复。
 *
 * 跑法：npx tsx scripts/verify-frame-probe.mts
 */

import {
  createFrameProbe,
  FRAME_PING_INTERVAL_MS,
  FRAME_PING_TIMEOUT_MS,
  type FrameProbeState,
} from "../src/lib/frameProbe";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** 手动时钟 + 手动触发的 rAF / 定时器。 */
function harness(timeoutMs = FRAME_PING_TIMEOUT_MS) {
  let clock = 1_000;
  // 和浏览器一致：被 cancelAnimationFrame 取消的请求不会再交付，挪进 abandoned
  // （需要模拟「取消了却迟到」的用例自己去取）。
  const frames: Array<{ handle: object; callback: () => void }> = [];
  const abandoned: Array<() => void> = [];
  const timers: Array<{ at: number; run: () => void; handle: object }> = [];
  const results: FrameProbeState[] = [];
  let frameRequests = 0;
  const probe = createFrameProbe(
    {
      requestFrame(callback) {
        frameRequests += 1;
        const handle = {};
        frames.push({ handle, callback });
        return handle;
      },
      cancelFrame(handle) {
        const index = frames.findIndex((frame) => frame.handle === handle);
        if (index >= 0) abandoned.push(frames.splice(index, 1)[0].callback);
      },
      now: () => clock,
      setTimeout(run, ms) {
        const handle = {};
        timers.push({ at: clock + ms, run, handle });
        return handle;
      },
      clearTimeout(handle) {
        const index = timers.findIndex((timer) => timer.handle === handle);
        if (index >= 0) timers.splice(index, 1);
      },
    },
    (state) => results.push({ ...state }),
    timeoutMs,
  );
  return {
    probe,
    results,
    get frameRequests() {
      return frameRequests;
    },
    get pendingTimers() {
      return timers.length;
    },
    /** 浏览器交付下一帧（最早的在途请求）。 */
    frame() {
      frames.shift()?.callback();
    },
    /** 已取消的请求此刻才「迟到」——全部交付一次，返回交付了几条。 */
    deliverAbandoned() {
      const late = abandoned.splice(0);
      for (const callback of late) callback();
      return late.length;
    },
    advance(ms: number) {
      clock += ms;
      for (const timer of timers.filter((timer) => timer.at <= clock)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

// 1. 健康页面：rAF 回来 → 不停摆；一次 ping 只要一帧、留 0 个定时器
{
  const h = harness();
  h.probe.poke();
  check("poke 请求恰好一帧", h.frameRequests === 1);
  h.frame();
  check("帧回来 → 未停摆", h.probe.state().stalled === false);
  check("记录 lastFrameAt", h.probe.state().lastFrameAt === 1_000);
  check("帧回来后不留定时器", h.pendingTimers === 0);
  check("每次完成的 ping 上报一次", h.results.length === 1 && h.results[0].stalled === false);
}

// 2. rAF 不回来：超时 → 停摆；反复超时不重复误报，状态保持
{
  const h = harness();
  h.probe.poke();
  h.advance(FRAME_PING_TIMEOUT_MS - 1);
  check("超时前不算停摆", h.probe.state().stalled === false && h.results.length === 0);
  h.advance(1);
  check("超时 → 停摆", h.probe.state().stalled === true);
  check("停摆时取消挂起的 rAF", h.deliverAbandoned() === 1 && h.pendingTimers === 0);
  h.probe.poke();
  h.advance(FRAME_PING_TIMEOUT_MS);
  check("再次超时仍上报结果（看门狗要新鲜证据）", h.results.length === 2 && h.results[1].stalled === true);
}

// 3. 在途时 poke 是空操作：一个周期内不会堆出第二个 rAF
{
  const h = harness();
  h.probe.poke();
  h.probe.poke();
  h.probe.poke();
  check("在途时 poke 不再请求帧", h.frameRequests === 1);
  h.frame();
  h.probe.poke();
  check("上一 ping 结束后可以再请求", h.frameRequests === 2);
}

// 4. 隐藏时 reset：两条被作废的 ping，迟到的 rAF 回调与迟到的超时都不算数
{
  const h = harness();
  h.probe.poke();
  h.probe.reset();
  check("reset 后无在途定时器", h.pendingTimers === 0);
  h.probe.poke();
  h.probe.reset();
  check("reset 取消了两条挂起的 rAF", h.deliverAbandoned() === 2);
  check("作废 ping 的迟到帧不上报", h.results.length === 0);
  h.advance(FRAME_PING_TIMEOUT_MS * 2);
  check("作废 ping 不会再触发超时上报", h.results.length === 0 && h.probe.state().stalled === false);
}

// 5. 停摆 → 恢复
{
  const h = harness();
  h.probe.poke();
  h.advance(FRAME_PING_TIMEOUT_MS);
  check("先停摆", h.probe.state().stalled === true);
  h.probe.poke();
  h.frame();
  check("下一帧回来 → 恢复", h.probe.state().stalled === false);
  check("恢复上报了结果", h.results.length === 2 && h.results[1].stalled === false);
  check("lastFrameAt 跟着前进", h.probe.state().lastFrameAt === 1_000 + FRAME_PING_TIMEOUT_MS);
}

// 6. 停摆状态下那个已超时 ping 的 rAF 此刻才「迟到」（cancel 没拦住的极端情况）：
//    属于已结束的 ping，不采纳；当前 ping 自己的帧才算
{
  const h = harness();
  h.probe.poke();
  h.advance(FRAME_PING_TIMEOUT_MS);
  h.probe.poke();
  h.deliverAbandoned();
  check("已超时 ping 的迟到帧不会让状态误恢复", h.probe.state().stalled === true);
  h.frame(); // 当前 ping 的帧
  check("当前 ping 的帧才算", h.probe.state().stalled === false);
}

// 7. 节奏常量：确认窗口要留足一个 ping 周期给页面去报「帧回来了」
{
  // Rust 的 FRAME_STALL_KILL_AFTER = 40s；这里只钉住前端自己的两个常量关系
  check("超时短于周期（每个周期都能给出结论）", FRAME_PING_TIMEOUT_MS < FRAME_PING_INTERVAL_MS);
  check("周期是 20s", FRAME_PING_INTERVAL_MS === 20_000);
}

console.log(failures === 0 ? "\nverify-frame-probe: all checks passed" : `\nverify-frame-probe: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
