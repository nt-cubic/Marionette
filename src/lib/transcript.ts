import { cleanAssistantText, stripSectionMarkers } from "./markdownText";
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
 * 引用稳定缓存：同一 events 数组（引用相同）+ 同一 sessionId 的二次调用返回
 * 同一结果数组。下面 map 里的 `{ ...event }` 会重建对象，破坏 rails 落盘的
 * 「前缀引用全等」纯追加判定——曾经因此 append 快路径永不生效、每次 flush
 * 都误判为需要全量重写（2026-10-31 实锤）。rails 的更新是不可变替换，数组
 * 引用一旦变化即重算，缓存天然失效，无脏读风险。
 */
const persistableCache = new WeakMap<object, { sessionId: string; result: SessionEvent[] }>();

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

function computePersistableEvents(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  return events
    .filter((e) => e.sessionId === sessionId && isPersistableEvent(e))
    .map((event) => {
      if (event.type === "assistant_message") {
        return { ...event, text: cleanAssistantText(event.text) };
      }
      if (event.type === "thought") {
        return { ...event, text: stripSectionMarkers(event.text) };
      }
      if (event.type === "tool_call" && event.images && event.images.length > 0) {
        const images = event.images.filter((src) => src && !src.startsWith("data:"));
        return { ...event, images: images.length > 0 ? images : undefined };
      }
      return event;
    });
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
          ? { attachments: e.attachments as import("./imageAttachments").ImageAttachment[] }
          : {}),
        ...(type === "user_message" && e.forceWebSearch === true
          ? { forceWebSearch: true }
          : {}),
        ...(type === "user_message" && e.synthetic === "delegate_goal"
          ? { synthetic: "delegate_goal" }
          : {}),
      } as SessionEvent);
      continue;
    }
    if (type === "notice") {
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
        sessionId,
        text,
        severity,
        title,
        description,
        createdAt,
      });
      continue;
    }
    if (type === "tool_call") {
      out.push({
        type: "tool_call",
        sessionId,
        text: typeof e.text === "string" ? e.text : "",
        createdAt,
        toolCallId: typeof e.toolCallId === "string" ? e.toolCallId : undefined,
        status: typeof e.status === "string" ? e.status : undefined,
        title: typeof e.title === "string" ? e.title : undefined,
        toolName: typeof e.toolName === "string" ? e.toolName : undefined,
        // Older transcripts only have `text`; the card falls back to it.
        path: typeof e.path === "string" ? e.path : undefined,
        detail: typeof e.detail === "string" ? e.detail : undefined,
        input: typeof e.input === "string" ? e.input : undefined,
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
  if (!oneLine) return "New session";
  if (oneLine.length <= 48) return oneLine;
  return `${oneLine.slice(0, 46)}…`;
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
