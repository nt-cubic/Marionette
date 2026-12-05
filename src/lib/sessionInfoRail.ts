import type { SessionStats } from "./sessionStats";
import {
  averageTtftMs,
  cacheHitPercent,
  hasTokenActivity,
  outputTokensPerSecond,
  prefillTokensPerSecond,
} from "./sessionStats";
import type {
  SessionInfoContext,
  SessionInfoEnvironment,
  SessionInfoStats,
} from "./scene/sessionInfoScene";

/**
 * Live data for the right rail's 当前 info blocks (docs/design/soft-theme/
 * current-tab-info.md). Same sources as the composer ring's popover; anything
 * we do not know stays null so the rail prints "—" instead of a guess.
 */

export function railEnvironment(input: {
  projectName: string | null;
  rootPath: string | null;
  isChat: boolean;
  branch: string | null;
  changeCount: number;
}): SessionInfoEnvironment | null {
  if (input.isChat || !input.rootPath) return null;
  return {
    projectName: input.projectName,
    path: input.rootPath,
    branch: input.branch,
    changeCount: input.branch ? input.changeCount : null,
    worktree: null,
    devServers: [],
  };
}

export function railContext(used: number | null, size: number | null): SessionInfoContext | null {
  if (used == null && size == null) return null;
  // No agent reports a per-category split yet: show the total only.
  return { used, size, categories: null };
}

export function railStats(
  stats: SessionStats | null,
  lines: { add: number; del: number } | null,
  labels: { agent: string | null; model: string | null },
): SessionInfoStats {
  const active = stats != null && hasTokenActivity(stats);
  const hit = stats ? cacheHitPercent(stats) : null;
  const hitNum = hit == null ? null : Number.parseFloat(hit);
  return {
    agentLabel: labels.agent,
    modelLabel: labels.model,
    decodeTps: stats ? outputTokensPerSecond(stats) : null,
    prefillTps: stats ? prefillTokensPerSecond(stats) : null,
    firstTokenMs: stats ? averageTtftMs(stats) : null,
    cacheHit: hitNum != null && Number.isFinite(hitNum) ? hitNum : null,
    turns: stats && (stats.turns > 0 || stats.steps > 0) ? stats.turns : null,
    steps: stats && (stats.turns > 0 || stats.steps > 0) ? stats.steps : null,
    added: lines?.add ?? null,
    removed: lines?.del ?? null,
    tokenDetail: active
      ? {
          input: stats!.uncachedInputTokens,
          output: stats!.outputTokens + stats!.liveOutputTokens,
          cacheRead: stats!.cacheReadTokens > 0 ? stats!.cacheReadTokens : null,
          cacheWrite: stats!.cacheWriteTokens > 0 ? stats!.cacheWriteTokens : null,
        }
      : null,
  };
}
