import { cleanImages, promptTarget, visiblePaths } from "./promptMetadata";
import { navigationPrompt } from "./promptPresentation";
import type { RelayMeta } from "./links";
import { cleanAssistantText, stripSectionMarkers } from "./markdownText";
import { renderToolCompactText } from "./acpTranscript";
import { readCompactionState, compactionTitle, compactionText } from "./compaction";
import type { SessionEvent } from "./types";
import { parseWebReply } from "./webReply";
import { t } from "./i18n";

const PERSISTABLE = new Set([
  "user_message",
  "assistant_message",
  "notice",
  "thought",
  "tool_call",
  "handoff_prepared",
  "file_change",
  "subtask_started",
  "subtask_result",
  "plan_prompt",
  "ask_prompt",
]);

export function isPersistableEvent(event: SessionEvent): boolean {
  return PERSISTABLE.has(event.type);
}

/**
 * 引用稳定缓存：
 * 1. 外层 `persistableCache` 缓存同一 events 数组引用的整体结果；
 * 2. 内层 `persistableEventCache` 按单个事件对象缓存清洗后的结果（且未改字
 *    时直接返回原对象引用）。这样当新事件追加产生新数组时，未变动的前缀
 *    元素仍保持 `events[i] === lastPersisted[i]`，让 `planTranscriptPersist`
 *    的纯追加快路径真正命中，不再把截断头历史整段拉回内存或每 450ms 全量重写。
 */
const persistableCache = new WeakMap<object, { sessionId: string; result: SessionEvent[] }>();
const persistableEventCache = new WeakMap<SessionEvent, SessionEvent>();

export function persistableEventsForSession(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  const cached = persistableCache.get(events);
  if (cached && cached.sessionId === sessionId) return cached.result;
  const result = computePersistableEvents(events, sessionId);
  persistableCache.set(events, { sessionId, result });
  return result;
}

function normalizePersistableEvent(event: SessionEvent): SessionEvent {
  const cached = persistableEventCache.get(event);
  if (cached) return cached;
  let normalized: SessionEvent = event;
  if (event.type === "user_message" && (event.attachments?.length || event.promptTargets?.length ||
      event.text.includes("<marionette-session-reference ") || event.text.includes("[Marionette subagent targets"))) {
    // Persist just the visible search projection for rich prompts. Do not load
    // this derived field into live turns or replay it to an agent. The index
    // reads at most 8k Unicode scalars; avoid duplicating a whole long paste.
    const display = navigationPrompt(event);
    if (display !== event.text) {
      const searchText = display.length <= 8000 ? display : Array.from(display.slice(0, 16000)).slice(0, 8000).join("");
      const indexed = { ...event, searchText };
      normalized = indexed;
    }
  } else if (event.type === "assistant_message") {
    const cleaned = cleanAssistantText(event.text);
    if (cleaned !== event.text) normalized = { ...event, text: cleaned };
  } else if (event.type === "thought") {
    const cleaned = stripSectionMarkers(event.text);
    if (cleaned !== event.text) normalized = { ...event, text: cleaned };
  } else if (event.type === "tool_call" && event.images && event.images.length > 0) {
    let hasInvalid = false;
    for (const src of event.images) {
      if (!src || src.startsWith("data:")) {
        hasInvalid = true;
        break;
      }
    }
    if (hasInvalid) {
      const images = event.images.filter((src) => src && !src.startsWith("data:"));
      normalized = { ...event, images: images.length > 0 ? images : undefined };
    }
  }
  persistableEventCache.set(event, normalized);
  return normalized;
}

function computePersistableEvents(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  const out: SessionEvent[] = [];
  for (const event of events) {
    if (event.sessionId === sessionId && isPersistableEvent(event)) {
      out.push(normalizePersistableEvent(event));
    }
  }
  return out;
}

/** Best-effort revive of a persisted turnStats blob; null when unusable. */
function parseTurnStats(raw: unknown): import("./types").TurnStats | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const stats: import("./types").TurnStats = {};
  for (const key of [
    "input",
    "output",
    "cached",
    "reasoning",
    "total",
    "ttftMs",
    "durationMs",
    "outputTps",
    "ppTps",
  ] as const) {
    const n = num(e[key]);
    if (n != null) stats[key] = n;
  }
  return Object.keys(stats).length > 0 ? stats : null;
}

function parseRelay(raw: unknown): RelayMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.kind !== "send" && r.kind !== "round" && r.kind !== "feedback") return null;
  if (typeof r.fromSessionId !== "string") return null;
  return {
    kind: r.kind,
    fromSessionId: r.fromSessionId,
    fromLabel: typeof r.fromLabel === "string" ? r.fromLabel : r.fromSessionId,
    ...(typeof r.fromAgentId === "string" ? { fromAgentId: r.fromAgentId } : {}),
    ...(typeof r.rounds === "number" ? { rounds: r.rounds } : {}),
    ...(r.auto === true ? { auto: true } : {}),
  };
}

/** Best-effort revive of JSONL rows written by write_transcript. */
export function parseTranscriptEvents(raw: unknown[]): SessionEvent[] {
  const out: SessionEvent[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const e = row as Record<string, unknown>;
    const type = typeof e.type === "string" ? e.type : "";
    const sessionId = typeof e.sessionId === "string" ? e.sessionId : "";
    const createdAt = typeof e.createdAt === "string" ? e.createdAt : new Date().toISOString();
    if (!sessionId || !PERSISTABLE.has(type)) continue;

    if (type === "user_message" || type === "assistant_message" || type === "thought") {
      const rawText = typeof e.text === "string" ? e.text : "";
      const text =
        type === "user_message"
          ? rawText
          : type === "assistant_message"
            ? cleanAssistantText(rawText)
            : stripSectionMarkers(rawText);
      if (type !== "user_message" && !text.trim()) continue;
      const messageId = typeof e.messageId === "string" ? e.messageId : undefined;
      out.push({
        type,
        sessionId,
        text,
        createdAt,
        ...(messageId ? { messageId } : {}),
        // Optional metadata — old transcripts won't have them, new ones will restore correctly
        ...(typeof e.agentId === "string" ? { agentId: e.agentId } : {}),
        ...(typeof e.agentLabel === "string" ? { agentLabel: e.agentLabel } : {}),
        ...(typeof e.modelId === "string" ? { modelId: e.modelId } : {}),
        ...(typeof e.modelLabel === "string" ? { modelLabel: e.modelLabel } : {}),
        ...(typeof e.providerLabel === "string" ? { providerLabel: e.providerLabel } : {}),
        ...(typeof e.modeLabel === "string" ? { modeLabel: e.modeLabel } : {}),
        ...(typeof e.effortLabel === "string" ? { effortLabel: e.effortLabel } : {}),
        ...(typeof e.durationMs === "number" ? { durationMs: e.durationMs } : {}),
        ...(typeof e.endedAt === "string" ? { endedAt: e.endedAt } : {}),
        ...(type === "user_message" && typeof e.sentAt === "string" ? { sentAt: e.sentAt } : {}),
        ...(type === "assistant_message"
          ? { turnStats: parseTurnStats(e.turnStats), webReply: parseWebReply(e.webReply) }
          : {}),
        ...(type === "user_message" && Array.isArray(e.attachments)
          ? { attachments: cleanImages(e.attachments) }
          : {}),
        ...(type === "user_message" && Array.isArray(e.promptTargets)
          ? { promptTargets: e.promptTargets.map(promptTarget).filter(target => target !== null) }
          : {}),
        ...(type === "user_message" && Array.isArray(e.filePaths)
          ? { filePaths: visiblePaths(e.filePaths, text) }
          : {}),
        ...(type === "user_message" && e.forceWebSearch === true
          ? { forceWebSearch: true }
          : {}),
        ...(type === "user_message" && e.synthetic === "delegate_goal"
          ? { synthetic: "delegate_goal" }
          : {}),
        ...(type === "user_message" && parseRelay(e.relay) ? { relay: parseRelay(e.relay)! } : {}),
      } as SessionEvent);
      continue;
    }
    if (type === "notice") {
      const compaction = readCompactionState(e.compaction);
      const severity =
        e.severity === "error" || e.severity === "warning" ? e.severity : "info";
      const title = typeof e.title === "string" ? e.title.trim() : "";
      const description =
        typeof e.description === "string" ? e.description.trim() : "";
      const text =
        (typeof e.text === "string" && e.text.trim()) ||
        [title ? `**${title}**` : "", description].filter(Boolean).join("\n\n");
      if (!text.trim()) continue;
      out.push({
        type: "notice",
        ...(compaction ? { compaction } : e.localAction === "stop" && severity === "info" ? { localAction: "stop" as const } : {}),
        sessionId,
        text: compaction ? compactionText(compaction, description) : text,
        severity,
        title: compaction ? compactionTitle(compaction) : title,
        description,
        createdAt,
      });
      continue;
    }
    if (type === "tool_call") {
      const title = typeof e.title === "string" ? e.title : undefined;
      const status = typeof e.status === "string" ? e.status : undefined;
      const path = typeof e.path === "string" ? e.path : undefined;
      const detail = typeof e.detail === "string" ? e.detail : undefined;
      const input = typeof e.input === "string" ? e.input : undefined;
      // 2026-12-14: the background-announcement heuristic used to scan any tool
      // output, so reading/editing `acpTranscript.ts` (which contains the
      // trigger sentence) made its own card a "spawn_subagent" stuck at
      // in_progress. A real id is a plain token — the artifacts were regex
      // fragments (`\s*(\S+)/i)?.[1]?.trim()`), a lone backtick, `${…}`.
      const falseSpawn =
        e.toolName === "spawn_subagent" &&
        typeof input === "string" &&
        input.startsWith("subagent_id:") &&
        !/^subagent_id:\s*[A-Za-z0-9._-]+$/.test(input);
      const toolName = falseSpawn
        ? undefined
        : typeof e.toolName === "string"
          ? e.toolName
          : undefined;
      const repairedStatus =
        falseSpawn && status === "in_progress" && detail ? "completed" : status;
      const rawText = typeof e.text === "string" ? e.text : "";
      // Older JSONL rows duplicated `detail` (up to 200K chars) into `text`.
      // Drop the duplicate copy on load while preserving legacy rows without `detail`.
      const text =
        detail && rawText.length > 512
          ? renderToolCompactText({ title, status: repairedStatus, path, input, detail })
          : rawText;
      out.push({
        type: "tool_call",
        sessionId,
        text,
        createdAt,
        toolCallId: typeof e.toolCallId === "string" ? e.toolCallId : undefined,
        status: repairedStatus,
        title,
        toolName,
        // Older transcripts only have `text`; the card falls back to it.
        path,
        detail,
        input,
        ...(typeof e.completedAt === "string" ? { completedAt: e.completedAt } : {}),
        ...(Array.isArray(e.images)
          ? (() => {
              const images = e.images.filter(
                (src): src is string =>
                  typeof src === "string" && src.length > 0 && !src.startsWith("data:"),
              );
              return images.length > 0 ? { images } : {};
            })()
          : {}),
      });
      continue;
    }
    if (type === "handoff_prepared") {
      out.push({
        type: "handoff_prepared",
        sessionId,
        ...(typeof e.sourceAgentId === "string" ? { sourceAgentId: e.sourceAgentId } : {}),
        ...(typeof e.sourceAgentLabel === "string" ? { sourceAgentLabel: e.sourceAgentLabel } : {}),
        ...(typeof e.targetAgentLabel === "string" ? { targetAgentLabel: e.targetAgentLabel } : {}),
        targetAgentId: typeof e.targetAgentId === "string" ? e.targetAgentId : "",
        handoffPath: typeof e.handoffPath === "string" ? e.handoffPath : "",
        prompt: typeof e.prompt === "string" ? e.prompt : "",
        createdAt,
      });
      continue;
    }
    if (type === "file_change") {
      const changeType = e.changeType;
      if (
        changeType === "added" ||
        changeType === "modified" ||
        changeType === "deleted" ||
        changeType === "untracked"
      ) {
        out.push({
          type: "file_change",
          sessionId,
          path: typeof e.path === "string" ? e.path : "",
          changeType,
          createdAt,
          ...(typeof e.revision === "number" ? { revision: e.revision } : {}),
          ...(typeof e.oldPath === "string" && e.oldPath ? { oldPath: e.oldPath } : {}),
          ...(typeof e.add === "number" ? { add: e.add } : {}),
          ...(typeof e.del === "number" ? { del: e.del } : {}),
          ...(e.binary === true ? { binary: true } : {}),
        });
      }
      continue;
    }
    if (type === "subtask_started") {
      out.push({
        type: "subtask_started",
        sessionId,
        childSessionId: typeof e.childSessionId === "string" ? e.childSessionId : "",
        agentId: typeof e.agentId === "string" ? e.agentId : "",
        agentLabel: typeof e.agentLabel === "string" ? e.agentLabel : "",
        modelId: typeof e.modelId === "string" ? e.modelId : undefined,
        displayModel: typeof e.displayModel === "string" ? e.displayModel : undefined,
        providerLabel: typeof e.providerLabel === "string" ? e.providerLabel : undefined,
        modelLabel: typeof e.modelLabel === "string" ? e.modelLabel : undefined,
        effortLabel: typeof e.effortLabel === "string" ? e.effortLabel : undefined,
        prompt: typeof e.prompt === "string" ? e.prompt : "",
        ...(typeof e.taskTitle === "string" && e.taskTitle ? { taskTitle: e.taskTitle } : {}),
        createdAt,
        ...(e.initiatedBy === "agent" ? { initiatedBy: "agent" as const } : {}),
        ...(typeof e.taskId === "string" && e.taskId ? { taskId: e.taskId } : {}),
      });
      continue;
    }
    if (type === "subtask_result") {
      const st = e.status;
      const status =
        st === "done" || st === "failed" || st === "cancelled" || st === "timeout"
          ? st
          : "failed";
      out.push({
        type: "subtask_result",
        sessionId,
        childSessionId: typeof e.childSessionId === "string" ? e.childSessionId : "",
        agentId: typeof e.agentId === "string" ? e.agentId : "",
        status,
        summary: typeof e.summary === "string" ? e.summary : "",
        displayModel: typeof e.displayModel === "string" ? e.displayModel : undefined,
        providerLabel: typeof e.providerLabel === "string" ? e.providerLabel : undefined,
        modelLabel: typeof e.modelLabel === "string" ? e.modelLabel : undefined,
        effortLabel: typeof e.effortLabel === "string" ? e.effortLabel : undefined,
        durationMs: typeof e.durationMs === "number" ? e.durationMs : undefined,
        error: typeof e.error === "string" ? e.error : undefined,
        createdAt,
        ...(e.initiatedBy === "agent" ? { initiatedBy: "agent" as const } : {}),
        ...(typeof e.taskId === "string" && e.taskId ? { taskId: e.taskId } : {}),
        ...(typeof e.checkpointBase === "string" && e.checkpointBase
          ? { checkpointBase: e.checkpointBase }
          : {}),
      });
      continue;
    }
    if (type === "plan_prompt") {
      const source = e.source === "permission" ? "permission" : "plan_approval";
      const st = e.status;
      const status =
        st === "answered" || st === "declined" || st === "timeout" ? st : "pending";
      const options = Array.isArray(e.options)
        ? e.options.flatMap((row) => {
            if (!row || typeof row !== "object") return [];
            const o = row as Record<string, unknown>;
            const optionId = typeof o.optionId === "string" ? o.optionId : "";
            if (!optionId) return [];
            return [
              {
                optionId,
                name: typeof o.name === "string" ? o.name : optionId,
                kind: typeof o.kind === "string" ? o.kind : "",
              },
            ];
          })
        : undefined;
      out.push({
        type: "plan_prompt",
        sessionId,
        requestId: typeof e.requestId === "string" ? e.requestId : "",
        source,
        ...(typeof e.title === "string" && e.title ? { title: e.title } : {}),
        planMarkdown: typeof e.planMarkdown === "string" ? e.planMarkdown : "",
        ...(options && options.length > 0 ? { options } : {}),
        status,
        ...(status === "timeout" && e.endReason === "process_exit" ? {endReason: "process_exit" as const} : {}),
        ...(typeof e.decision === "string" ? { decision: e.decision } : {}),
        ...(typeof e.decisionLabel === "string" ? { decisionLabel: e.decisionLabel } : {}),
        ...(typeof e.feedback === "string" ? { feedback: e.feedback } : {}),
        createdAt,
        ...(typeof e.answeredAt === "string" ? { answeredAt: e.answeredAt } : {}),
      });
      continue;
    }
    if (type === "ask_prompt") {
      const st = e.status;
      const status =
        st === "answered" || st === "declined" || st === "timeout" ? st : "pending";
      const questions = Array.isArray(e.questions)
        ? e.questions.flatMap((row) => {
            if (!row || typeof row !== "object") return [];
            const q = row as Record<string, unknown>;
            const question = typeof q.question === "string" ? q.question : "";
            const optionsRaw = Array.isArray(q.options) ? q.options : [];
            const options = optionsRaw.flatMap((opt) => {
              if (!opt || typeof opt !== "object") return [];
              const o = opt as Record<string, unknown>;
              const label = typeof o.label === "string" ? o.label : "";
              if (!label) return [];
              return [
                {
                  label,
                  ...(typeof o.description === "string" && o.description
                    ? { description: o.description }
                    : {}),
                },
              ];
            });
            if (!question && options.length === 0) return [];
            return [
              {
                question: question || t("transcript.pleaseSelect"),
                ...(typeof q.header === "string" && q.header ? { header: q.header } : {}),
                ...(q.multiSelect === true || q.multi_select === true
                  ? { multiSelect: true }
                  : {}),
                options,
              },
            ];
          })
        : [];
      const answers = Array.isArray(e.answers)
        ? e.answers.flatMap((row) => {
            if (!row || typeof row !== "object") return [];
            const a = row as Record<string, unknown>;
            const question = typeof a.question === "string" ? a.question : "";
            const selected = Array.isArray(a.selected)
              ? a.selected.filter((s): s is string => typeof s === "string")
              : [];
            return [{ question, selected }];
          })
        : undefined;
      out.push({
        type: "ask_prompt",
        sessionId,
        requestId: typeof e.requestId === "string" ? e.requestId : "",
        ...(typeof e.mode === "string" ? { mode: e.mode } : {}),
        questions,
        status,
        ...(status === "timeout" && e.endReason === "process_exit" ? {endReason: "process_exit" as const} : {}),
        ...(answers && answers.length > 0 ? { answers } : {}),
        createdAt,
        ...(typeof e.answeredAt === "string" ? { answeredAt: e.answeredAt } : {}),
      });
    }
  }
  return out;
}

export function titleFromUserText(text: string): string {
  const oneLine = stripInjectedPromptText(text).replace(/\s+/g, " ").trim();
  if (!oneLine) return t("app.newConversation");
  if (oneLine.length <= 48) return oneLine;
  // Keep emoji (including joined emoji) and combining marks intact. Older
  // WebViews without Intl.Segmenter still iterate by complete code points.
  const Segmenter = (Intl as typeof Intl & {
    Segmenter?: new () => { segment: (s: string) => Iterable<{ segment: string }> };
  }).Segmenter;
  const units = Segmenter ? new Segmenter().segment(oneLine) : oneLine;
  let prefix = "", count = 0;
  for (const unit of units) {
    count++;
    if (count <= 46) prefix += typeof unit === "string" ? unit : unit.segment;
    if (count > 48) return prefix + "…";
  }
  return oneLine;
}

/**
 * Marionette prefixes three prompts of its own: the rehydrated-history header
 * (`sessionHistory.ts`), the project skills list (`context_inventory.rs`), and
 * the shared-memory card that opens every agent process's first prompt
 * (`memory.rs`). An agent that titles a conversation from its first prompt
 * hands one back, so shelves read "[Marionette — …" or
 * "<marionette-memory> 以下是用户的长期偏好…". Titles and labels derived from
 * that scaffolding are refused.
 */
const INJECTED_PREAMBLES: RegExp[] = [
  /^\[\s*Marionette\s*[—–-]/,
  /^<marionette-memory>/,
  /^# AGENTS\.md instructions for /,
  /^<environment_context>/,
  /^<recommended_plugins>/,
  /^<user_info>/,
  /^<rules>/,
  /^<system-reminder>/,
  /^<user_query>/,
];

/** True when `text` is, or begins with, a prompt Marionette injected itself. */
export function isInjectedPromptText(text: string): boolean {
  const trimmed = text.trim();
  return INJECTED_PREAMBLES.some((pattern) => pattern.test(trimmed));
}

const INJECTED_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ["# AGENTS.md instructions for ", "</INSTRUCTIONS>"],
  ["<environment_context>", "</environment_context>"],
  ["<marionette-memory>", "</marionette-memory>"],
  ["<recommended_plugins>", "</recommended_plugins>"],
  ["<user_info>", "</user_info>"],
  ["<rules>", "</rules>"],
  ["<system-reminder>", "</system-reminder>"],
];

/** Return only the user-authored tail after any known injected blocks. */
export function stripInjectedPromptText(text: string): string {
  let value = text.replace(/^\uFEFF/, "").trim();
  for (;;) {
    value = value
      .trim()
      .replace(/<\/(?:user_query|user_info|rules|system-reminder)>\s*$/, "")
      .trim();
    if (!value) return "";

    if (value.startsWith("<user_query>")) {
      value = value.slice("<user_query>".length).trim();
      continue;
    }

    if (/^\[\s*Marionette\s*[\u2014\u2013-]/.test(value)) {
      const end = value.indexOf("[End of skills list]");
      if (end < 0) return "";
      value = value.slice(end + "[End of skills list]".length).trim();
      continue;
    }

    const block = INJECTED_BLOCKS.find(([open]) => value.startsWith(open));
    if (!block) return value;
    const end = value.indexOf(block[1]);
    if (end < 0) return "";
    value = value.slice(end + block[1].length).trim();
  }
}

export function shouldAutoRenameLabel(label: string): boolean {
  const t = label.trim();
  return (
    t === "" ||
    t === "New session" ||
    t === "New conversation" ||
    t === "新对话" ||
    t === "新会话" ||
    t === "Chat" ||
    t.startsWith("Chat · ") ||
    /^session-\d+$/i.test(t)
  );
}
