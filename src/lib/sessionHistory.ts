import type { SessionEvent } from "./types";

const MAX_CHARS = 28_000;
export const HISTORY_TURN_LIMIT = 40;
const MAX_MSG_CHARS = 2_400;

/**
 * Bold cards Marionette writes about itself rather than about the agent:
 * `**已挂起。**`, `**Interrupted.**`, `**The agent did not answer the cancel.**`.
 *
 * They narrate a process lifecycle the freshly spawned agent never lived
 * through. Replayed as conversation they teach it to expect interruptions it
 * did not cause, and they cost context budget the real turns need.
 */
const SELF_NOTICES = /^(已挂起|Parked\.|Interrupted\.|The agent did not answer the cancel)/;

function clip(text: string, max = MAX_MSG_CHARS): string {
  const t = text.trim();
  if (t.length <= max) return t;
  // Preserve late corrections as well as the beginning. Never split a UTF-16 pair.
  const tail = Math.floor(max / 3);
  const head = max - tail - 1;
  const before = /[\uD800-\uDBFF]/.test(t[head - 1]!) ? head - 1 : head;
  const after = /[\uDC00-\uDFFF]/.test(t[t.length - tail]!) ? tail - 1 : tail;
  return `${t.slice(0, before)}…${t.slice(-after)}`;
}

/** The bold heading of a `**Heading**\n\nbody` card, or "" for anything else. */
function cardHeading(text: string): string {
  if (!text.startsWith("**")) return "";
  const close = text.indexOf("**", 2);
  return close < 0 ? "" : text.slice(2, close);
}

/** Only conversation and tool summaries are eligible for replay. */
function historyLine(e: SessionEvent): string | null {
  switch (e.type) {
    case "user_message":
      return `User:\n${clip(e.text)}`;
    case "assistant_message":
      if (e.text.startsWith("**") && /error|Agent error|Sign in/i.test(e.text.slice(0, 80))) return null;
      if (SELF_NOTICES.test(cardHeading(e.text))) return null;
      return `Assistant:\n${clip(e.text)}`;
    case "tool_call":
      return `Tool: ${clip(e.title || e.text.split("\n", 1)[0] || "tool", 200)}${e.status ? ` (${e.status})` : ""}`;
    case "plan_prompt":
      return `Plan (${clip(e.decisionLabel || e.status, 200)}):\n${e.planMarkdown.trim()
        ? clip(e.planMarkdown, 1600) : "(plan body not attached)"}`;
    case "ask_prompt": {
      const answers = (e.answers ?? []).map(a => {
        const picked = a.selected.filter(Boolean).join(", ");
        return picked ? `${a.question} → ${picked}` : a.question;
      }).join("; ");
      return `Question (${e.status}): ${clip(answers || e.questions.map(q => q.question).join("; "), 800)}`;
    }
    default:
      return null;
  }
}

const EARLIER = "…(earlier turns omitted)";
const MIDDLE = "…(intermediate activity omitted)";

/**
 * Fresh ACP processes use session/new. Include recent local turns once, before
 * the next prompt. The caller supplies events preceding that prompt.
 */
export function buildHistoryInjection(
  events: SessionEvent[],
  sessionId: string,
): string | null {
  // Walk backwards by user turns so reaching the limit cannot drop the latest
  // prompt or its reply. A paged transcript may begin partway through a turn.
  const turns: string[] = [];
  let end = events.length;
  let remaining = MAX_CHARS - EARLIER.length - MIDDLE.length - 4;
  let omitted = false;
  for (let i = end - 1; i >= -1; i--) {
    const first = events[i];
    if (first && (first.sessionId !== sessionId || first.type !== "user_message")) continue;
    const question = first ? historyLine(first) : null;
    const recent: string[] = [];
    let size = question?.length ?? 0;
    for (let j = end - 1; j > i; j--) {
      const event = events[j]!;
      if (event.sessionId !== sessionId) continue;
      const line = historyLine(event);
      if (!line) continue;
      size += line.length + (size ? 2 : 0);
      if (size > remaining) break;
      recent.push(line);
    }
    if (size === 0) break;
    if (turns.length >= HISTORY_TURN_LIMIT || (size > remaining && turns.length)) {
      omitted = true;
      break;
    }
    // A tool-heavy turn can exceed the whole budget by itself. Retain its
    // user request and the latest activity without slicing through messages.
    if (size > remaining) recent.push(MIDDLE);
    if (question) recent.push(question);
    turns.push(recent.reverse().join("\n\n"));
    if (size > remaining) break;
    remaining -= size + 2;
    end = i;
  }
  if (!turns.length) return null;
  if (omitted) turns.push(EARLIER);
  const body = turns.reverse().join("\n\n");

  return [
    "[Marionette — prior conversation in this dialog]",
    "The UI has history from earlier in this thread. Your ACP session was freshly started",
    "(e.g. app restart), so you do NOT have this context yet. Treat the following as",
    "what already happened. Continue naturally; do not claim the history is empty.",
    "",
    body,
    "",
    "[End of prior conversation. The user's new message follows.]",
    "",
  ].join("\n");
}

/** Prefix user text with history injection when non-null. */
export function withHistoryInjection(
  historyPrefix: string | null,
  userText: string,
): string {
  if (!historyPrefix) return userText;
  return `${historyPrefix}${userText}`;
}

export type PendingHandoff = {
  prompt: string;
  handoffPath: string;
  targetAgentId: string;
};

/**
 * Handoff notes written by an agent switch, still waiting to be sent.
 *
 * Switching harness must not dump a wall of text into the composer — the notes
 * ride along with whatever the user types next. A handoff is pending while no
 * user message follows it in this dialog, which also means it survives an app
 * restart (the transcript is the source of truth, not in-memory state).
 */
export function pendingHandoff(
  events: SessionEvent[],
  sessionId: string,
): PendingHandoff | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.sessionId !== sessionId) continue;
    if (event.type === "user_message") return null;
    if (event.type === "handoff_prepared") {
      const prompt = event.prompt.trim();
      if (!prompt) return null;
      return {
        prompt,
        handoffPath: event.handoffPath,
        targetAgentId: event.targetAgentId,
      };
    }
  }
  return null;
}

/**
 * Send the pending handoff together with the user's own message.
 *
 * `compact` is for the send that also carries recent local history: the
 * agent is already getting the conversation, so repeating the handoff summary
 * would just spend context twice — a pointer to the notes file is enough.
 */
export function withHandoffAttachment(
  handoff: PendingHandoff | null,
  userText: string,
  opts?: { compact?: boolean },
): string {
  if (!handoff) return userText;
  if (opts?.compact) {
    return [
      `[Marionette — you are taking over this dialog from another agent. Full handoff notes: \`${handoff.handoffPath}\`]`,
      "",
      userText,
    ].join("\n");
  }
  return [
    "[Marionette — handoff from the previous agent in this dialog]",
    handoff.prompt,
    "[End of handoff. The user's new message follows.]",
    "",
    userText,
  ].join("\n\n");
}
