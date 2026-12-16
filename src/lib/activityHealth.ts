/**
 * Shared activity-health levels for Clean / Composer / activity bar.
 *
 * Goal: users can tell "still live", "quiet but maybe fine", "likely stuck"
 * without guessing — especially when a tool stays in_progress forever.
 */

export type ActivityHealth = "idle" | "live" | "quiet" | "stalled" | "stuck";

/**
 * First silence warning for an active turn. Long tools, slow models and nested
 * agents are routinely silent for minutes, so nothing is called quiet/stalled
 * before five minutes without a single stream update.
 */
export const SILENCE_WARN_MS = 5 * 60_000;

/** Silence thresholds while a turn is active (running / starting). */
export const ACTIVITY_THRESHOLDS = {
  /** First warning: stream has gone quiet. */
  quietMs: SILENCE_WARN_MS,
  /** Stronger: likely hung mid-tool or mid-think. */
  stalledMs: SILENCE_WARN_MS + 60_000,
  /** Almost certainly stuck — recommend interrupt. */
  stuckMs: SILENCE_WARN_MS + 3 * 60_000,
  /**
   * Nested subagents (OpenCode `task`, etc.) usually emit **zero** parent-ACP
   * events while working, so they run the same ladder: their silence is the
   * expected signal, and warning earlier than a normal turn would be noise.
   */
  subagentQuietMs: SILENCE_WARN_MS,
  subagentStalledMs: SILENCE_WARN_MS + 60_000,
  subagentStuckMs: SILENCE_WARN_MS + 3 * 60_000,
  /**
   * Persistent goal (`Persistent` effort / an active goal): the agent sleeps
   * between checks by design. 30 / 45 / 60 minutes of total silence is still a
   * fault worth surfacing, but nothing shorter is.
   */
  longRunningQuietMs: 30 * 60_000,
  longRunningStalledMs: 45 * 60_000,
  longRunningStuckMs: 60 * 60_000,
} as const;

/** "6+ minutes" style label for warning copy, derived from a threshold. */
export function silenceLabel(ms: number): string {
  return `${Math.round(ms / 60_000)}+ minutes`;
}

export type ActivityHealthOpts = {
  /** An in-progress tool is a nested agent (task/subagent) with no parent stream. */
  openSubagent?: boolean;
  /**
   * Persistent goal: the agent legitimately sleeps between checks for minutes
   * to hours. Same ladder as a subagent, but far longer — a real wedged turn
   * still gets caught, just not before the work has had a chance to resume.
   */
  longRunning?: boolean;
};

export function activityHealth(
  status: "starting" | "running" | "waiting" | "exited" | "error" | string,
  lastActivityAt: number | null | undefined,
  now: number = Date.now(),
  opts?: ActivityHealthOpts
): ActivityHealth {
  if (status !== "running" && status !== "starting") return "idle";
  if (lastActivityAt == null) return "live";
  const silentFor = now - lastActivityAt;
  if (opts?.longRunning) {
    if (silentFor >= ACTIVITY_THRESHOLDS.longRunningStuckMs) return "stuck";
    if (silentFor >= ACTIVITY_THRESHOLDS.longRunningStalledMs) return "stalled";
    if (silentFor >= ACTIVITY_THRESHOLDS.longRunningQuietMs) return "quiet";
    return "live";
  }
  if (opts?.openSubagent) {
    // Expected silence while nested agent runs inside the process.
    if (silentFor >= ACTIVITY_THRESHOLDS.subagentStuckMs) return "stuck";
    if (silentFor >= ACTIVITY_THRESHOLDS.subagentStalledMs) return "stalled";
    if (silentFor >= ACTIVITY_THRESHOLDS.subagentQuietMs) return "quiet";
    return "live";
  }
  if (silentFor >= ACTIVITY_THRESHOLDS.stuckMs) return "stuck";
  if (silentFor >= ACTIVITY_THRESHOLDS.stalledMs) return "stalled";
  if (silentFor >= ACTIVITY_THRESHOLDS.quietMs) return "quiet";
  return "live";
}

export function isToolInProgress(status: string | undefined | null): boolean {
  if (!status) return false;
  // Terminal statuses: completed / failed / cancelled / error / success / rejected …
  // ACP may also send "updated" mid-flight — treat open tools as in-progress only
  // for clearly non-terminal verbs.
  if (/complet|fail|cancel|error|success|reject|abort|denied|timeout/i.test(status)) {
    return false;
  }
  return /run|progress|in_progress|pending|updated/i.test(status);
}

export function formatAgo(ms: number, now: number = Date.now()): string {
  const sec = Math.max(0, Math.floor((now - ms) / 1000));
  if (sec < 2) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${min % 60}m ago`;
}

/**
 * Tools that run a nested agent inside the agent process.
 *
 * These are the ones that go silent: a subagent's approval prompt is handled
 * inside its own runtime, and at least opencode's `task` never forwards it over
 * ACP — so the client is never asked, nothing appears on screen, and the tool
 * sits `in_progress` forever. Observed: two 6-minute hangs with 2–4 ACP events
 * total and zero `session/request_permission`, while the same read done by the
 * main model asked for permission in 1ms and finished in 19s.
 *
 * `title` matters: OpenCode often renames the card to the agent/prompt while
 * the stable tool name is still `task` (or arrives late).
 */
export {
  isSubagentTool,
  isSubagentWaitTool,
} from "./subagentAdapters";

export function stallBannerCopy(health: ActivityHealth, opts: {
  midTurn: boolean;
  openToolTitle?: string | null;
  /** The open tool runs a nested agent — different failure mode, different advice. */
  openToolIsSubagent?: boolean;
  ago?: string;
}): { title: string; body: string } | null {
  // Expected subagent silence: no red banner while still "live".
  if (health === "idle" || health === "live") return null;

  const ago = opts.ago ? ` (last update ${opts.ago})` : "";
  const toolBit = opts.openToolTitle
    ? ` Last open tool: ${opts.openToolTitle}.`
    : "";

  // Quiet under a nested agent is normal — explain once, don't alarm.
  if (opts.openToolIsSubagent && health === "quiet") {
    return {
      title: "Subagent running silently",
      body:
        `OpenCode/Claude nested agents do not stream their inner turns over ACP${ago}.${toolBit} ` +
        `You will only see this tool flip to completed when the child finishes. ` +
        `If it never returns, it may be waiting on a permission dialog inside the agent process ` +
        `(not forwarded to Marionette) — interrupt with Esc×2 / ■ and run the step here instead.`,
    };
  }

  // A silent subagent is almost never "thinking" — name the real cause.
  if (opts.openToolIsSubagent && (health === "stalled" || health === "stuck")) {
    return {
      title: "Subagent has gone silent too long",
      body:
        `No parent-ACP updates${ago}.${toolBit} Nested agents run inside the agent process; their ` +
        `permission prompts are not forwarded over ACP — if it touched a path needing approval, ` +
        `it is waiting on a dialog that can never reach you. ` +
        `Interrupt with Esc×2 or ■, then either do the step in this dialog, use Marionette @-delegate ` +
        `(full child stream), or pre-approve paths in the agent's own config.`,
    };
  }

  if (health === "stuck") {
    return {
      title: "Agent appears stuck",
      body: opts.midTurn
        ? `No stream updates for ${silenceLabel(ACTIVITY_THRESHOLDS.stuckMs)}${ago}.${toolBit} The turn may be hung inside a tool or model call. Interrupt to regain control, then send again.`
        : `No stream updates for ${silenceLabel(ACTIVITY_THRESHOLDS.stuckMs)}${ago}. Interrupt if you need to send a new message.`,
    };
  }
  if (health === "stalled") {
    return {
      title: "No updates for a while",
      body: opts.midTurn
        ? `Stream has been silent for ${silenceLabel(ACTIVITY_THRESHOLDS.stalledMs)}${ago}.${toolBit} It may still be working, or it may be stuck. Interrupt anytime with Esc×2 or ■.`
        : `Still waiting for the first chunk${ago}. Interrupt if this hangs.`,
    };
  }
  // quiet
  return {
    title: opts.midTurn ? "Stream quiet" : "Still waiting",
    body: opts.midTurn
      ? `No new thinking / tool / reply updates recently${ago}.${toolBit} Long tools can be silent — if it feels frozen, interrupt.`
      : `Message sent. Waiting for thinking / tools / reply${ago}.`,
  };
}

