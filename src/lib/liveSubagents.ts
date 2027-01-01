/**
 * Live nested-agent cards that still own the parent process.
 *
 * Grok's `spawn_subagent` completes immediately with "Subagent started in
 * background" while the child keeps running inside the same ACP process.
 * OpenCode/Claude Task cards stay `in_progress`. Either shape means the
 * dialog is still working — auto-park must leave it alone, and the
 * background-task panel should show a running row.
 */
import { eventTimeMs } from "./sessionOrder";
import { t } from "./i18n";
import type { SessionEvent } from "./types";
import { isSubagentTool, isToolInProgress } from "./activityHealth";
import { parseBackgroundSubagentStart } from "./acpTranscript";
import {
  extractNestedAgentId,
  isSubagentWaitTool,
  parseCodexCollabSnapshot,
} from "./subagentAdapters";
import { toolMainText } from "./turnActivity";

export type LiveSubagent = {
  sessionId: string;
  key: string;
  title: string;
  detail?: string;
  startedAtMs: number;
};

export function sessionProcessAlive(status: string | null | undefined): boolean {
  return (
    status === "starting" ||
    status === "running" ||
    status === "waiting" ||
    status === "error"
  );
}

function backgroundStub(event: Extract<SessionEvent, { type: "tool_call" }>): boolean {
  // A rejected/cancelled call can still carry the original launch text.
  if (/fail|cancel|error|reject|abort|denied|timeout|stopped|timed[_ -]?out/i.test(event.status ?? "")) return false;
  return Boolean(
    parseBackgroundSubagentStart(event.detail) ||
      parseBackgroundSubagentStart(event.text) ||
      parseBackgroundSubagentStart(event.input) ||
      parseBackgroundSubagentStart(event.title),
  );
}

type ToolEvent = Extract<SessionEvent, { type: "tool_call" }>;

// Both answers parse the tool's whole input, and a streaming turn asks again
// on every chunk. Events are replaced, never edited, so one parse each is enough.
// A launch announcement is meaningful only in the process that produced it.
// Keep provenance off the persisted transcript. ACP replaces events on live
// updates, so a new observation (even with the same tool ID) stands on its own.
const history = new WeakMap<ToolEvent, "restored" | "ended">();

export function noteWorkerHistory(events: readonly SessionEvent[], sessionId: string, processAlive: boolean) {
  for (const event of events) {
    if (event.type !== "tool_call" || event.sessionId !== sessionId) continue;
    if (!processAlive) history.set(event, "ended");
    else if (!history.has(event)) history.set(event, "restored");
  }
}

export function isCurrentOpenTool(event: ToolEvent): boolean {
  return isToolInProgress(event.status) && history.get(event) !== "ended";
}

const liveByEvent = new WeakMap<ToolEvent, boolean>();
const collabByEvent = new WeakMap<ToolEvent, ReturnType<typeof parseCodexCollabSnapshot>>();

function collabOf(event: ToolEvent): ReturnType<typeof parseCodexCollabSnapshot> {
  let collab = collabByEvent.get(event);
  if (collab === undefined) {
    collab = parseCodexCollabSnapshot(event.input);
    collabByEvent.set(event, collab);
  }
  return collab;
}

function clip(text: string, max: number): string {
  const raw = text.replace(/\s+/g, " ").trim();
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

type CodexChildMeta = {
  title?: string;
  prompt?: string;
  startedAtMs: number;
  detail?: string;
};

/**
 * Codex's spawnAgent call completes as soon as the child thread is registered;
 * the child keeps running while a separate collab `wait` tool is in progress.
 * Use that wait's receiverThreadIds as the live child roster and recover labels
 * from the still-present spawn cards.
 */
function codexCollabLiveRows(
  events: readonly SessionEvent[],
  sessionId: string,
): LiveSubagent[] {
  const meta = new Map<string, CodexChildMeta>();
  for (const event of events) {
    if (event.type !== "tool_call" || event.sessionId !== sessionId) continue;
    const collab = collabOf(event);
    if (!collab) continue;
    const startedAtMs = eventTimeMs(event.createdAt);
    for (const threadId of collab.receiverThreadIds) {
      const state = collab.agentsStates[threadId];
      const prior = meta.get(threadId);
      const prompt = collab.prompt || prior?.prompt;
      meta.set(threadId, {
        title: prompt ? clip(prompt.split(/\r?\n/, 1)[0] || prompt, 72) : prior?.title,
        prompt,
        startedAtMs: prior?.startedAtMs ?? (Number.isFinite(startedAtMs) ? startedAtMs : Date.now()),
        detail: state?.message || prior?.detail,
      });
    }
  }

  const active = new Map<string, number>();
  for (const event of events) {
    if (event.type !== "tool_call" || event.sessionId !== sessionId) continue;
    if (!isCurrentOpenTool(event)) continue;
    if (!isSubagentWaitTool(event.toolName, event.title)) continue;
    const collab = collabOf(event);
    if (!collab || collab.receiverThreadIds.length === 0) continue;
    const startedAtMs = eventTimeMs(event.createdAt);
    for (const threadId of collab.receiverThreadIds) {
      if (!active.has(threadId)) {
        active.set(threadId, Number.isFinite(startedAtMs) ? startedAtMs : Date.now());
      }
    }
  }

  return [...active.entries()].map(([threadId, fallbackStartedAt]) => {
    const child = meta.get(threadId);
    return {
      sessionId,
      key: `codex:${threadId}`,
      title: child?.title || t("subagents.fallbackTitle"),
      detail: child?.detail || clip(child?.prompt || `thread: ${threadId}`, 180),
      startedAtMs: child?.startedAtMs ?? fallbackStartedAt,
    };
  });
}

/** True while this card still represents a nested agent that has not finished. */
export function isLiveSubagentEvent(
  event: SessionEvent,
  opts?: { processAlive?: boolean },
): boolean {
  if (event.type !== "tool_call") return false;
  if (opts?.processAlive === false) return false;
  if (history.has(event) && !isCurrentOpenTool(event)) return false;
  return workerCandidate(event);
}

function workerCandidate(event: ToolEvent): boolean {
  let live = liveByEvent.get(event);
  if (live === undefined) {
    live =
      isSubagentTool(event.toolName, event.title, event.input) &&
      (isToolInProgress(event.status) || backgroundStub(event));
    liveByEvent.set(event, live);
  }
  return live;
}

export function listLiveSubagents(
  events: readonly SessionEvent[],
  sessionId: string,
  opts?: { processAlive?: boolean },
): LiveSubagent[] {
  if (opts?.processAlive === false) return [];
  const rows: LiveSubagent[] = [];
  const seen = new Set<string>();
  rows.push(...codexCollabLiveRows(events, sessionId));
  for (const row of rows) seen.add(row.key);
  for (const event of events) {
    if (event.sessionId !== sessionId) continue;
    if (event.type !== "tool_call") continue;
    if (!isLiveSubagentEvent(event, opts)) continue;
    const stub = parseBackgroundSubagentStart(event.detail);
    const agentId =
      stub?.id ||
      extractNestedAgentId(event.input) ||
      extractNestedAgentId(event.detail) ||
      event.toolCallId ||
      event.createdAt;
    if (seen.has(agentId) || seen.has(`codex:${agentId}`)) continue;
    seen.add(agentId);
    const startedAtMs = eventTimeMs(event.createdAt);
    rows.push({
      sessionId,
      key: event.toolCallId || event.createdAt,
      title: (event.title && event.title.trim()) || toolMainText(event) || stub?.description || t("subagents.fallbackTitle"),
      detail: stub?.description || stub?.id || event.input?.split("\n")[0],
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
    });
  }
  return rows;
}

export function sessionHasLiveSubagents(
  events: readonly SessionEvent[],
  sessionId: string,
  opts?: { processAlive?: boolean },
): boolean {
  if (opts?.processAlive === false) return false;
  if (codexCollabLiveRows(events, sessionId).length > 0) return true;
  for (const event of events) {
    if (event.sessionId !== sessionId) continue;
    if (isLiveSubagentEvent(event, opts)) return true;
    // A window may reload while its ACP process keeps running. Until we see
    // it exit, a restored announcement still protects the process from
    // automatic parking, without advertising an unverified running count.
    if (event.type === "tool_call" && history.get(event) === "restored" && workerCandidate(event)) return true;
  }
  return false;
}
