/**
 * What a worker handed back, taken apart for its card: the answer itself, and
 * the counts the backend folds into words (`broker.rs::finish_completed`).
 */

/** The sentence the backend puts before an answer when tool steps failed. */
const FAILED_STEPS = /^完成，但有 (\d+) 个工具步骤失败——请核对。\s*/;
/** The artifact line with the totals. */
const TOOL_TOTALS = /^工具调用 (\d+) 次（失败 (\d+)）$/;

export type WorkerResult = {
  /** Markdown; empty when the worker said nothing. */
  text: string;
  /** null = not known, which is not zero. */
  toolCalls: number | null;
  failedSteps: number;
};

export function readWorkerResult(input: {
  summary: string | null | undefined;
  artifacts?: readonly string[] | null;
  /** The worker's last reply, when its conversation is loaded. */
  finalReply?: string | null;
  toolCount?: number;
}): WorkerResult {
  const summary = (input.summary ?? "").trim();
  const prefix = summary.match(FAILED_STEPS);
  let toolCalls = input.toolCount ? input.toolCount : null;
  let failedSteps = prefix ? Number(prefix[1]) : 0;
  for (const line of input.artifacts ?? []) {
    const totals = line.match(TOOL_TOTALS);
    if (!totals) continue;
    toolCalls = Number(totals[1]) || toolCalls;
    failedSteps = Number(totals[2]);
  }
  const rest = prefix ? summary.slice(prefix[0].length).trim() : summary;
  return {
    text: input.finalReply?.trim() || (rest === "完成。" ? "" : rest),
    toolCalls,
    failedSteps,
  };
}
