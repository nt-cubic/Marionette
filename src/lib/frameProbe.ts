/**
 * Frame probe — is this page still producing frames?
 *
 * 2026-12-06: the WebView2 GPU side stopped presenting while everything else
 * stayed alive. The 60s UI heartbeat was on time, ACP events kept being
 * processed and persisted, yet the compositor frame did not change by a pixel
 * for 40 minutes. A heartbeat cannot see that shape; `requestAnimationFrame`
 * can — it only fires inside a BeginMainFrame, i.e. when the renderer is
 * actually asked for a frame.
 *
 * One `requestAnimationFrame` per interval, never a loop: an idle app asks for
 * exactly one frame every 20s and nothing in between.
 *
 * `stalled` is a fact about rAF, not a verdict. rAF legitimately stops when the
 * page is hidden, the display is asleep or the window is fully covered — the
 * caller skips pings while hidden, and the Rust watchdog
 * (webview_recovery.rs) gates the rest on presence / desktop / exposure.
 */

/** A ping that has not been answered for this long means rAF is not firing. */
export const FRAME_PING_TIMEOUT_MS = 10_000;
/** How often to ask for a frame. Also the worst-case latency of a verdict. */
export const FRAME_PING_INTERVAL_MS = 20_000;

export interface FrameProbeState {
  /** The latest ping timed out: rAF did not come back. */
  stalled: boolean;
  /** `now()` of the last answered ping; null = none answered yet. */
  lastFrameAt: number | null;
}

/** Injected so the probe is testable without a browser. */
export interface FrameProbeDeps {
  requestFrame(callback: () => void): unknown;
  cancelFrame(handle: unknown): void;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface FrameProbe {
  /** Ask for one frame. No-op while a ping is already in flight. */
  poke(): void;
  /**
   * Drop the ping in flight without judging it — the page just went hidden,
   * where a timeout would only report the expected.
   */
  reset(): void;
  state(): FrameProbeState;
}

/**
 * @param onResult called once per completed ping (answered or timed out),
 *   with the resulting state. Not called for a ping cancelled by `reset()`.
 */
export function createFrameProbe(
  deps: FrameProbeDeps,
  onResult: (state: FrameProbeState) => void,
  timeoutMs: number = FRAME_PING_TIMEOUT_MS,
): FrameProbe {
  let stalled = false;
  let lastFrameAt: number | null = null;
  // 0 = no ping in flight; otherwise an id, so a callback from a ping that was
  // already reset or settled cannot act on the ping that replaced it.
  let inFlight = 0;
  let nextId = 0;
  let frameHandle: unknown = null;
  let timer: unknown = null;

  const state = (): FrameProbeState => ({ stalled, lastFrameAt });

  return {
    poke() {
      if (inFlight !== 0) return;
      const id = ++nextId;
      inFlight = id;
      frameHandle = deps.requestFrame(() => {
        if (id !== inFlight) return;
        deps.clearTimeout(timer);
        inFlight = 0;
        frameHandle = null;
        timer = null;
        lastFrameAt = deps.now();
        stalled = false;
        onResult(state());
      });
      timer = deps.setTimeout(() => {
        if (id !== inFlight) return;
        if (frameHandle !== null) deps.cancelFrame(frameHandle);
        inFlight = 0;
        frameHandle = null;
        timer = null;
        stalled = true;
        onResult(state());
      }, timeoutMs);
    },
    reset() {
      if (inFlight === 0) return;
      deps.clearTimeout(timer);
      if (frameHandle !== null) deps.cancelFrame(frameHandle);
      inFlight = 0;
      frameHandle = null;
      timer = null;
    },
    state,
  };
}
