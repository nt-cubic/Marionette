import type { SessionEvent } from "./types";
import { t } from "./i18n";
import {
  extractAgentTranscript,
  nestedSubagentParentId,
  opencodeChildSession,
  opencodeChildToolStatus,
  parseCodexGoalUpdate,
  parseCompactionUpdate,
  parseGrokSubagentUpdate,
  parseLiveNotice,
  type SessionNotice,
} from "./acpMeta";
import { ansiToPlainText } from "./ansi";
import { isSubagentTool, isToolInProgress } from "./activityHealth";
import { stripSectionMarkers } from "./markdownText";
import { repairUtf8Mojibake, repairUtf8MojibakeValue } from "./utf8Mojibake";
import { looksLikeUnifiedDiff } from "./toolBody";
import { isImagePath, stripFileUri } from "./imageAttachments";
import { inferToolNameFromMeta } from "./toolCallNormalize";
import { parseWebReply, type WebReply } from "./webReply";
import {
  parseCodeBuddyTeamMembers,
  parseCodexCollabSnapshot,
  parseCodexSubagentActivity,
  looksLikeCommandExecutionInput,
  recoverSubagentToolName,
} from "./subagentAdapters";

export type AcpTextPart = {
  role: "assistant" | "thought" | "tool" | "other" | "system";
  text: string;
  /** True when this looks like a streaming delta (append). False ≈ full snapshot (replace). */
  isDelta: boolean;
  sessionUpdate: string;
  messageId?: string;
  webReply?: WebReply;
  /** Explicit complete text from a web bridge, including revisions and deletions. */
  textSnapshot?: boolean;
  toolCallId?: string;
  toolStatus?: string;
  toolTitle?: string;
  /** Normalized tool name (aliases / x.ai kind). */
  toolName?: string;
  /** First `locations[]` entry — what file the tool is working on. */
  toolPath?: string;
  /** Rendered `content[]` / `rawOutput` — what the tool actually produced. */
  toolDetail?: string;
  /** Clipped `rawInput` — only useful until real output arrives. */
  toolInput?: string;
  /** File / http(s) srcs from ACP image content blocks (no data-URLs). */
  toolImages?: string[];
  /**
   * Nested subagent stream: Claude parentToolUseId or OpenCode child session id.
   * Applied onto the parent Task/Agent tool card, not the main Reply rail.
   */
  parentToolCallId?: string;
  /** Append toolDetail instead of replace (subagent stream). */
  toolDetailAppend?: boolean;
  /**
   * Append only onto a card that already exists (command output chunks).
   * A chunk that outlived its `tool_call` (truncated head, replay gap) must not
   * mint a shell card titled "Agent" — dropping it is the honest outcome.
   */
  toolDetailAppendToExisting?: boolean;
  /** Replace the parent card body (Grok subagent_finished / wait MultiResult). */
  toolDetailReplace?: boolean;
  /** Split wait-tool MultiResult onto the matching spawn cards. */
  subagentResults?: SubagentResultPatch[];
  /** ACP/local advisory rendered as a conversation notice card. */
  notice?: SessionNotice;
};

/** A user prompt echo carried by an ACP session/update notification. */
export type AcpUserTextPart = {
  text: string;
  isDelta: boolean;
  sessionUpdate: string;
  messageId?: string;
};

export type SubagentResultPatch = {
  id: string;
  title?: string;
  status: string;
  output: string;
};

type UpdateObj = Record<string, unknown>;

function asRecord(value: unknown): UpdateObj | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UpdateObj)
    : null;
}

/** Pull the ACP `update` object from a session/update notification payload. */
export function getSessionUpdate(data: unknown): UpdateObj | null {
  const root = asRecord(data);
  if (!root) return null;
  const params = asRecord(root.params) ?? root;
  const update = asRecord(params.update) ?? params;
  return update;
}

export function getSessionUpdateKind(update: UpdateObj): string {
  return String(update.sessionUpdate ?? update.type ?? update.kind ?? "");
}

/** Grok spawn_subagent / ZCode Agent complete immediately while the child still runs. */
export function parseBackgroundSubagentStart(
  text: string | null | undefined,
): { id: string; description: string } | null {
  const full = (text ?? "").trim();
  if (!full) return null;
  // Announcements are short and lead: scan only the opening so a file's
  // contents can never be mistaken for one (reading this module used to make
  // its own read card a "Subagent").
  const raw = full.length > 600 ? full.slice(0, 600) : full;
  const firstLine = raw.split(/\n/)[0]?.trim() ?? "";
  // The trigger words must LEAD. Announcements are messages; a file dump that
  // happens to contain the detector's own source has them lines deep.
  const lead = raw.split(/\n/).slice(0, 2).join("\n");
  if (/^\[background\]/i.test(firstLine)) {
    const description = firstLine.replace(/^\[background\]\s*/i, "").trim();
    const id =
      raw.match(/agentId["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      raw.match(/agent_id["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      raw.match(/taskId["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      "";
    return { id, description };
  }
  if (/Subagent started in background/i.test(lead)) {
    const id = raw.match(/subagent_id:\s*(\S+)/i)?.[1]?.trim() ?? "";
    if (!id) return null;
    const description =
      raw.match(/description:\s*(.+)/i)?.[1]?.trim().split(/\n/)[0]?.trim() ?? "";
    return { id, description };
  }
  // ZCode Agent (run_in_background): "working in the background" + agentId.
  if (/working in the background/i.test(lead)) {
    const id =
      raw.match(/agentId["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      raw.match(/agent_id["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      raw.match(/taskId["\s:=]+([A-Za-z0-9._-]+)/i)?.[1]?.trim() ||
      "";
    if (!id) return null;
    const description =
      raw.match(/description["\s:=]+(.+)/i)?.[1]?.trim().split(/\n/)[0]?.trim() ?? "";
    return { id, description };
  }
  return null;
}

function grokSubagentMetaLine(info: {
  subagentType?: string;
  model?: string;
  durationMs?: number;
  toolCalls?: number;
}): string {
  const bits: string[] = [];
  if (info.subagentType) bits.push(info.subagentType);
  if (info.model) bits.push(info.model);
  if (info.toolCalls != null) bits.push(`${info.toolCalls} tools`);
  if (info.durationMs != null && info.durationMs > 0) {
    const sec = Math.round(info.durationMs / 1000);
    bits.push(sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m${sec % 60}s`);
  }
  return bits.join(" · ");
}

/** Collapse a persisted Grok wait-tool JSON dump so old transcripts stay readable. */
export function compactGrokWaitDetail(detail: string): string | null {
  const start = detail.indexOf("{");
  if (start < 0) return null;
  try {
    const rows = parseGrokTaskOutputResults(JSON.parse(detail.slice(start)) as unknown);
    if (!rows) return null;
    return rows.map((row) => `${row.status}: ${row.title || row.id}`).join("\n");
  } catch (err) {
    // 静默回退要有痕迹，否则坏转录读起来像「没有输出」。
    console.warn("[acpTranscript] compactGrokWaitDetail JSON parse failed", err);
    return null;
  }
}

function parseGrokTaskOutputResults(rawOutput: unknown): SubagentResultPatch[] | null {
  const rec = asRecord(rawOutput);
  if (!rec) return null;
  const multi = asRecord(rec.MultiResult) ?? (String(rec.type ?? "") === "TaskOutput" ? rec : null);
  const resultsRaw = multi && Array.isArray(multi.results) ? multi.results : null;
  if (!resultsRaw || resultsRaw.length === 0) return null;
  const out: SubagentResultPatch[] = [];
  for (const item of resultsRaw) {
    const row = asRecord(item);
    if (!row) continue;
    const id =
      (typeof row.task_id === "string" && row.task_id.trim()) ||
      (typeof row.taskId === "string" && row.taskId.trim()) ||
      (typeof row.subagent_id === "string" && row.subagent_id.trim()) ||
      "";
    if (!id) continue;
    const command = typeof row.command === "string" ? row.command.trim() : "";
    const title = command.replace(/^\[subagent:[^\]]*]\s*/i, "").trim() || undefined;
    const status = typeof row.status === "string" && row.status.trim() ? row.status.trim() : "completed";
    const output = typeof row.output === "string" ? row.output : "";
    out.push({ id, title, status, output });
  }
  return out.length > 0 ? out : null;
}

/**
 * Read an agent-provided conversation title from ACP metadata.
 *
 * `session_info_update.title` is the standard live surface. The ready-shape
 * fallbacks cover agents that put a title in `session/new` (or its metadata)
 * and are deliberately limited to the ready payload so a tool title cannot be
 * mistaken for a conversation title.
 */
export function extractAcpSessionTitle(data: unknown): string | null {
  const root = asRecord(data);
  if (!root) return null;

  const params = asRecord(root.params) ?? root;
  const update = asRecord(params.update) ?? params;
  const normalizedKind = getSessionUpdateKind(update)
    .toLowerCase()
    .replace(/[\s_-]/g, "");
  const firstString = (...values: unknown[]): string | null => {
    for (const value of values) {
      if (typeof value !== "string") continue;
      const title = value.replace(/\s+/g, " ").trim();
      if (title) return title;
    }
    return null;
  };

  if (normalizedKind === "sessioninfoupdate") {
    const info = asRecord(update.sessionInfo) ?? asRecord(update.session_info);
    return firstString(
      update.title,
      update.sessionTitle,
      update.session_title,
      info?.title,
    );
  }

  // `session/ready` is Marionette's local event around the `session/new`
  // response. Only inspect fields that identify that response shape.
  if (
    "contextSize" in root ||
    "capabilities" in root ||
    "configOptions" in root ||
    "modes" in root
  ) {
    const info = asRecord(root.sessionInfo) ?? asRecord(root.session_info);
    const meta = asRecord(root._meta) ?? asRecord(root.meta);
    return firstString(
      root.title,
      root.sessionTitle,
      root.session_title,
      info?.title,
      meta?.title,
    );
  }

  return null;
}

function contentBlockType(content: unknown): string {
  const c = asRecord(content);
  if (!c) return "";
  return typeof c.type === "string" ? c.type.toLowerCase() : "";
}

/** Keep real edit diffs intact; only cap pathological tool payloads. */
const MAX_TOOL_DETAIL = 200_000;

function clipToolDetail(text: string): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= MAX_TOOL_DETAIL) return trimmed;
  const extra = trimmed.length - MAX_TOOL_DETAIL;
  return `${trimmed.slice(0, MAX_TOOL_DETAIL)}\n… (+${extra} more characters)`;
}

function splitDiffLines(text: string): string[] {
  if (!text) return [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Build a readable unified diff when ACP gives us oldText/newText pairs. */
function renderTextDiff(path: string, oldText: string, newText: string): string {
  const oldLines = splitDiffLines(oldText);
  const newLines = splitDiffLines(newText);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
  const newMiddle = newLines.slice(prefix, newLines.length - suffix);
  const operations: string[] = [];
  const cells = (oldMiddle.length + 1) * (newMiddle.length + 1);

  if (cells <= 300_000) {
    const table = Array.from(
      { length: oldMiddle.length + 1 },
      () => new Uint32Array(newMiddle.length + 1),
    );
    for (let i = oldMiddle.length - 1; i >= 0; i -= 1) {
      for (let j = newMiddle.length - 1; j >= 0; j -= 1) {
        table[i]![j] =
          oldMiddle[i] === newMiddle[j]
            ? table[i + 1]![j + 1]! + 1
            : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < oldMiddle.length || j < newMiddle.length) {
      if (i < oldMiddle.length && j < newMiddle.length && oldMiddle[i] === newMiddle[j]) {
        operations.push(` ${oldMiddle[i]}`);
        i += 1;
        j += 1;
      } else if (j < newMiddle.length && (i === oldMiddle.length || table[i]![j + 1]! >= table[i + 1]![j]!)) {
        operations.push(`+${newMiddle[j]}`);
        j += 1;
      } else {
        operations.push(`-${oldMiddle[i]}`);
        i += 1;
      }
    }
  } else {
    // Avoid quadratic memory for very large replacements while still showing
    // every line that changed.
    operations.push(...oldMiddle.map((line) => `-${line}`));
    operations.push(...newMiddle.map((line) => `+${line}`));
  }

  const lines = [
    `--- ${path || "(old)"}`,
    `+++ ${path || "(new)"}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    ...oldLines.slice(0, prefix).map((line) => ` ${line}`),
    ...operations,
    ...oldLines.slice(oldLines.length - suffix).map((line) => ` ${line}`),
  ];
  return lines.join("\n");
}

/** `locations[0].path` — the file a tool is reading/editing (follow-along cue). */
function firstToolLocation(update: UpdateObj): string | undefined {
  const locations = update.locations ?? update.location;
  const list = Array.isArray(locations) ? locations : locations != null ? [locations] : [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim()) return entry.trim();
    const record = asRecord(entry);
    const path = record && typeof record.path === "string" ? record.path.trim() : "";
    if (path) return path;
  }
  return undefined;
}

/** Path from `rawInput` when the agent omitted `locations[]`. */
function pathFromRawInput(rawInput: unknown): string | undefined {
  if (rawInput == null) return undefined;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return pathFromRawInput(JSON.parse(trimmed));
      } catch (err) {
        console.warn("[acpTranscript] pathFromRawInput JSON parse failed", err);
        return undefined;
      }
    }
    // Plain string: a path (`D:\a.png`, `src\app.ts`), not `ls foo.png`.
    if (/[/\\]/.test(trimmed) || (!/\s/.test(trimmed) && /\.\w{1,8}$/.test(trimmed))) {
      return trimmed;
    }
    return undefined;
  }
  const record = asRecord(rawInput);
  if (!record) return undefined;
  for (const key of ["path", "filePath", "file_path", "uri"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * File / http(s) srcs from ACP image content blocks.
 * Skips `data:` payloads so the transcript JSONL stays small.
 */
function extractToolImageSrcs(content: unknown): string[] {
  const srcs: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed || /^data:/i.test(trimmed)) return;
    const src = stripFileUri(trimmed);
    if (!src) return;
    if (srcs.some((existing) => samePath(existing, src))) return;
    srcs.push(src);
  };
  const walk = (node: unknown) => {
    if (node == null) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const record = asRecord(node);
    if (!record) return;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    if (type === "image") {
      add(record.uri);
      add(record.url);
      add(record.path);
      add(record.filePath);
      add(record.file_path);
      return;
    }
    if (record.content != null) walk(record.content);
  };
  walk(content);
  return srcs;
}

/** Windows vs POSIX separators and escaping differ per agent — compare loosely. */
function samePath(a: string, b: string): boolean {
  const normalize = (value: string) =>
    value.replace(/\\\\/g, "\\").replace(/\\/g, "/").trim().toLowerCase();
  return normalize(a) === normalize(b);
}

/** True when rawInput carries nothing beyond the location already on screen. */
function inputIsOnlyPath(rawInput: unknown, path: string | undefined): boolean {
  if (!path) return false;
  const record = asRecord(rawInput);
  if (!record) return typeof rawInput === "string" && samePath(rawInput, path);
  const values = Object.values(record);
  return (
    values.length === 1 && typeof values[0] === "string" && samePath(values[0], path)
  );
}

const RAW_NEW_TEXT_KEYS = [
  "content",
  "contents",
  "newText",
  "new_text",
  "newString",
  "new_string",
] as const;
const RAW_OLD_TEXT_KEYS = [
  "oldText",
  "old_text",
  "oldString",
  "old_string",
  "oldContents",
  "old_contents",
] as const;

/**
 * Keys under a tool's `content` / `rawOutput` that echo what the model asked to
 * write. Everything else there is genuine output and is left exactly as sent.
 */
const TOOL_ARGUMENT_ECHO_KEYS: ReadonlySet<string> = new Set([
  "newText",
  "new_text",
  "newString",
  "new_string",
  "oldText",
  "old_text",
  "oldString",
  "old_string",
  "oldContents",
  "old_contents",
  "diff",
  "patch",
  "unifiedDiff",
  "unified_diff",
]);

function firstStringField(record: UpdateObj, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** ACP `kind: edit` covers write+edit; names catch agents that omit kind. */
function isFileMutationTool(name?: string, kind?: string): boolean {
  if ((kind ?? "").toLowerCase() === "edit") return true;
  return /write|edit|patch|replace/.test((name ?? "").toLowerCase());
}

/**
 * OpenCode write never sends `content: [{type:"diff"}]`. The new file lives in
 * `rawInput.content` (edits may also carry oldText/newText there). Turn that
 * into the same unified diff the card already knows how to render.
 */
function diffFromRawInput(rawInput: unknown, path: string | undefined): string | undefined {
  const record = asRecord(rawInput);
  if (!record) return undefined;
  const newText = firstStringField(record, RAW_NEW_TEXT_KEYS);
  if (newText === undefined) return undefined;
  const oldText = firstStringField(record, RAW_OLD_TEXT_KEYS) ?? "";
  return renderTextDiff(path ?? "", oldText, newText);
}

/**
 * Render ACP `ToolCallContent[]` — text blocks, diffs and terminals.
 *
 * ACP says these collections are *overwritten* by each update, so this is
 * always a full snapshot of what the tool has produced so far.
 */
function renderToolContent(content: unknown): string {
  if (!Array.isArray(content) || content.length === 0) return "";
  const parts: string[] = [];

  for (const block of content) {
    const record = asRecord(block);
    if (!record) {
      const plain = extractTextContent(block);
      if (plain) parts.push(plain);
      continue;
    }
    const blockType = typeof record.type === "string" ? record.type.toLowerCase() : "";

    if (blockType === "diff") {
      const nested = asRecord(record.content);
      const source = nested ?? record;
      const stringField = (...keys: string[]) => {
        for (const key of keys) {
          const value = source[key] ?? record[key];
          if (typeof value === "string") return value;
        }
        return undefined;
      };
      const path = stringField("path", "filePath", "file_path") ?? "";
      const rawDiff = stringField("diff", "patch", "unifiedDiff", "unified_diff");
      const oldText = stringField("oldText", "old_text", "old");
      const newText = stringField("newText", "new_text", "new");
      if (rawDiff?.trim()) {
        parts.push(rawDiff.trim());
      } else if (oldText !== undefined || newText !== undefined) {
        parts.push(renderTextDiff(path, oldText ?? "", newText ?? ""));
      } else {
        parts.push(`[diff] ${path || "(file)"} · no diff payload`);
      }
      continue;
    }
    if (blockType === "terminal") {
      const id =
        (typeof record.terminalId === "string" && record.terminalId) ||
        (typeof record.terminal_id === "string" && record.terminal_id) ||
        "";
      parts.push(id ? `[terminal ${id}]` : "[terminal]");
      continue;
    }

    // `{ type: "content", content: <ContentBlock> }` or a bare content block.
    const inner = record.content ?? record;
    const text = extractTextContent(inner);
    if (text) {
      parts.push(text);
      continue;
    }
    const innerType = contentBlockType(inner);
    if (innerType === "image") {
      const md = imageBlockToMarkdown(inner);
      parts.push(md || "[image]");
    } else if (innerType === "audio") {
      parts.push("[audio]");
    } else if (innerType.startsWith("resource")) {
      const innerRecord = asRecord(inner);
      const uri =
        innerRecord && typeof innerRecord.uri === "string" ? innerRecord.uri : "";
      parts.push(uri ? `[resource ${uri}]` : "[resource]");
    }
  }

  const body = parts.filter(Boolean).join("\n\n").trim();
  return body ? clipToolDetail(body) : "";
}

/** Fallback when a tool reports results only as `rawOutput`. */
function renderToolRawOutput(rawOutput: unknown): string {
  if (rawOutput == null) return "";
  const text = extractTextContent(rawOutput);
  if (text.trim()) return clipToolDetail(text);
  if (typeof rawOutput === "object") {
    try {
      const json = JSON.stringify(rawOutput, null, 2);
      return json && json !== "{}" ? clipToolDetail(json) : "";
    } catch {
      return "";
    }
  }
  return clipToolDetail(String(rawOutput));
}

/**
 * Compose the full tool card body on demand (for expanded cards and exports).
 *
 * Line 1 stays `title · status` — App's stuck-tool cleanup rewrites exactly that
 * line and keeps the rest.
 */
export function renderToolText(fields: {
  title?: string;
  status?: string;
  path?: string;
  input?: string;
  detail?: string;
}): string {
  const title = fields.title || "tool";
  const status = fields.status || "pending";
  const lines = [`${title} · ${status}`];
  if (fields.path) lines.push(ansiToPlainText(fields.path));
  // Input is a placeholder for "what was asked" — real output replaces it.
  if (!fields.detail && fields.input) lines.push(ansiToPlainText(fields.input));
  if (fields.detail) lines.push("", ansiToPlainText(fields.detail));
  return lines.join("\n");
}

/**
 * Compact header stored in `tool_call.text` without duplicating `detail`
 * (which can reach 200K chars). Expanded cards and exports reconstruct the
 * full text lazily via `resolveToolCallBody`.
 */
export function renderToolCompactText(fields: {
  title?: string;
  status?: string;
  path?: string;
  input?: string;
  detail?: string;
}): string {
  const title = fields.title || "tool";
  const status = fields.status || "pending";
  const lines = [`${title} · ${status}`];
  if (fields.path) lines.push(ansiToPlainText(fields.path));
  if (!fields.detail && fields.input) lines.push(ansiToPlainText(fields.input));
  return lines.join("\n");
}

/**
 * Full display body for a `tool_call` event. Uses `detail` when present (so
 * `event.text` never needs to store a second copy of large outputs), and falls
 * back to `event.text` for legacy persisted transcripts without `detail`.
 */
export function resolveToolCallBody(event: {
  title?: string;
  status?: string;
  path?: string;
  input?: string;
  detail?: string;
  text: string;
}): string {
  if (event.detail) {
    return renderToolText(event);
  }
  return event.text;
}

/** ACP tool statuses that mean the call is over. */
const TERMINAL_TOOL_STATUS = /complet|success|fail|error|cancel|reject|denied|abort|timeout/i;
/** …and the subset that means it did not do what it was asked to. */
const FAILED_TOOL_STATUS = /fail|error|cancel|reject|denied|abort|timeout/i;

/** "The file … has been updated successfully. (…no need to Read it back)" */
function isEditSuccessNote(text: string): boolean {
  const trimmed = text.trim();
  return (
    /^The file .+ has been updated successfully\.(?:\s*\([^)]*\))?$/s.test(trimmed) ||
    /^Created file successfully:/i.test(trimmed) ||
    /^Wrote .+ successfully\.?$/i.test(trimmed) ||
    /^Edited .+\(\d+ replacements?\)/i.test(trimmed)
  );
}

/**
 * True when a later update would erase a diff the call already produced.
 *
 * Claude's Edit/Write report their result as plain `rawOutput` text — the diff
 * arrives in an earlier `content: [{type: "diff"}]` update, and the result
 * update carries no content blocks at all. OpenCode write is the same shape
 * after we synthesize a diff from `rawInput.content`: completed then sends
 * only "Created file successfully: …". ACP updates are partial, so a result
 * with nothing to say about content must not drop the diff. A failed call is
 * the exception: there the text *is* the outcome.
 */
function keepsPriorDiff(prevDetail: string, nextDetail: string, status?: string): boolean {
  if (!looksLikeUnifiedDiff(prevDetail)) return false;
  if (looksLikeUnifiedDiff(nextDetail)) return false;
  if (FAILED_TOOL_STATUS.test(status ?? "")) return false;
  return TERMINAL_TOOL_STATUS.test(status ?? "") || isEditSuccessNote(nextDetail);
}

/** Extract human-readable progress from ACP session/update payloads. */
export function extractAcpUpdateText(data: unknown): AcpTextPart | null {
  const update = getSessionUpdate(data);
  if (!update) return null;

  const sessionUpdate = getSessionUpdateKind(update);
  const messageId =
    typeof update.messageId === "string"
      ? update.messageId
      : typeof update.message_id === "string"
        ? update.message_id
        : undefined;

  const webReply = parseWebReply(asRecord(update._meta)?.["marionette.webReply"]);
  if (webReply && sessionUpdate === "agent_message_chunk") {
    return {
      role: "assistant",
      text: extractTextContent(update.content),
      isDelta: false,
      sessionUpdate,
      messageId,
      webReply,
    };
  }
  if (asRecord(update._meta)?.["marionette.textSnapshot"] === true &&
      sessionUpdate === "agent_message_chunk" && messageId) {
    return {
      role: "assistant",
      text: extractTextContent(update.content),
      isDelta: false,
      sessionUpdate,
      messageId,
      textSnapshot: true,
    };
  }

  // Notices (retry / sessionFailure / sessionUpdate:"notice") are conversation
  // rows, never composer overlays. `applyAcpPartToEvents` turns this marker
  // into a dedicated `notice` event, keeping it out of Reply/tool streams.
  const notice = parseLiveNotice(update);
  if (notice) {
    return {
      role: "system",
      text: sessionNoticeText(notice),
      isDelta: false,
      sessionUpdate,
      messageId,
      notice,
    };
  }

  // Grok `_x.ai/session/update` subagent envelopes. Child tokens never share
  // this channel; map spawn/finish onto the parent spawn_subagent card.
  const grokSub = parseGrokSubagentUpdate(update);
  if (grokSub) {
    const title = grokSub.description || "Subagent";
    const meta = grokSubagentMetaLine(grokSub);
    if (grokSub.kind === "spawned") {
      const detail = meta ? `subagent_id: ${grokSub.subagentId}\n${meta}` : `subagent_id: ${grokSub.subagentId}`;
      return {
        role: "tool",
        text: renderToolText({ title, status: "in_progress", detail }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: grokSub.childSessionId,
        toolStatus: "in_progress",
        toolTitle: title,
        toolName: "spawn_subagent",
        toolInput: `subagent_id: ${grokSub.subagentId}`,
        toolDetailAppend: true,
      };
    }
    const failed = FAILED_TOOL_STATUS.test(grokSub.status ?? "");
    const status = failed ? (grokSub.status ?? "failed") : "completed";
    const output = (grokSub.output ?? "").trim();
    const detail = [meta, output].filter(Boolean).join("\n\n");
    return {
      role: "tool",
      text: renderToolCompactText({ title, status, detail: detail || title }),
      isDelta: false,
      sessionUpdate,
      messageId,
      toolCallId: grokSub.childSessionId,
      toolStatus: status,
      toolTitle: title,
      toolName: "spawn_subagent",
      toolDetail: detail || title,
      toolInput: `subagent_id: ${grokSub.subagentId}`,
      toolDetailAppend: true,
      toolDetailReplace: true,
    };
  }

  // ── Codex session_info_update: goal (retry/failure are notices above) ──
  if (
    sessionUpdate === "session_info_update" ||
    sessionUpdate === "sessioninfoupdate" ||
    sessionUpdate.includes("session_info")
  ) {
    const goal = parseCodexGoalUpdate(update);
    if (goal) {
      return {
        role: "tool",
        text: renderToolCompactText({
          title: goal.title,
          status: goal.status === "active" ? "in_progress" : "completed",
          detail: goal.objective,
        }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: goal.toolCallId,
        toolStatus: goal.status === "active" ? "in_progress" : "completed",
        toolTitle: goal.title,
        toolName: goal.toolName,
        toolDetail: goal.objective,
      };
    }
    const codexSub = parseCodexSubagentActivity(update);
    if (codexSub) {
      return {
        role: "tool",
        text: renderToolCompactText({
          title: codexSub.title,
          status: codexSub.status,
          detail: codexSub.detail,
        }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: codexSub.toolCallId,
        toolStatus: codexSub.status,
        toolTitle: codexSub.title,
        toolName: "agent",
        toolDetail: codexSub.detail,
        toolInput: codexSub.threadId ? `threadId: ${codexSub.threadId}` : undefined,
      };
    }
    const team = parseCodeBuddyTeamMembers(update);
    if (team.length > 0) {
      const live = team.find((row) => row.status === "in_progress") ?? team[0]!;
      return {
        role: "tool",
        text: renderToolCompactText({
          title: live.title,
          status: live.status,
          detail: live.detail,
        }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: live.toolCallId,
        toolStatus: live.status,
        toolTitle: live.title,
        toolName: "agent",
        toolDetail: live.detail,
      };
    }
    const compaction = parseCompactionUpdate(update);
    if (compaction) {
      const how =
        compaction.trigger === "manual"
          ? t("transcript.compactionManual")
          : compaction.trigger === "auto"
            ? t("transcript.compactionAuto")
            : t("transcript.compaction");
      return {
        role: "system",
        text: `**${how}**\n\n${compaction.summary}`,
        isDelta: false,
        sessionUpdate,
        messageId,
      };
    }
    return null;
  }

  // Codex native team-of-agents / CodeBuddy teamUpdate on a non-session_info
  // envelope (no spawn tool_call — the card is synthesized from `_meta`).
  if (!sessionUpdate.includes("tool_call")) {
    const codexSubLoose = parseCodexSubagentActivity(update);
    if (codexSubLoose) {
      return {
        role: "tool",
        text: renderToolCompactText({
          title: codexSubLoose.title,
          status: codexSubLoose.status,
          detail: codexSubLoose.detail,
        }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: codexSubLoose.toolCallId,
        toolStatus: codexSubLoose.status,
        toolTitle: codexSubLoose.title,
        toolName: "agent",
        toolDetail: codexSubLoose.detail,
        toolInput: codexSubLoose.threadId ? `threadId: ${codexSubLoose.threadId}` : undefined,
      };
    }
    const teamLoose = parseCodeBuddyTeamMembers(update);
    if (teamLoose.length > 0) {
      const live = teamLoose.find((row) => row.status === "in_progress") ?? teamLoose[0]!;
      return {
        role: "tool",
        text: renderToolCompactText({
          title: live.title,
          status: live.status,
          detail: live.detail,
        }),
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: live.toolCallId,
        toolStatus: live.status,
        toolTitle: live.title,
        toolName: "agent",
        toolDetail: live.detail,
      };
    }
  }

  // OpenCode v2 child_update status (created/running/completed/…) — no inner
  // sessionUpdate. Open a / settle the nested Task card; never a Reply.
  const childStatus = opencodeChildToolStatus(
    typeof update.status === "string" ? update.status : sessionUpdate,
  );
  if (
    childStatus &&
    !sessionUpdate.includes("tool") &&
    !sessionUpdate.includes("chunk") &&
    !sessionUpdate.includes("message") &&
    !sessionUpdate.includes("thought")
  ) {
    const child = opencodeChildSession(update);
    if (child) {
      const title = child.title || "Subagent";
      return {
        role: "tool",
        text: title,
        isDelta: false,
        sessionUpdate,
        messageId,
        toolCallId: child.id,
        toolStatus: childStatus,
        toolTitle: title,
        toolName: "task",
      };
    }
  }

  // Dedicated compaction updates (not nested under session_info_update).
  if (/compact/i.test(sessionUpdate)) {
    const compaction = parseCompactionUpdate(update);
    if (compaction) {
      const how =
        compaction.trigger === "manual"
          ? t("transcript.compactionManual")
          : compaction.trigger === "auto"
            ? t("transcript.compactionAuto")
            : t("transcript.compaction");
      return {
        role: "system",
        text: `**${how}**\n\n${compaction.summary}`,
        isDelta: false,
        sessionUpdate,
        messageId,
      };
    }
  }

  // ── tool_call / tool_call_update ──────────────────────────────────────────
  if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update" || sessionUpdate.includes("tool_call")) {
    const toolCallId = typeof update.toolCallId === "string"
      ? update.toolCallId
      : typeof update.tool_call_id === "string"
        ? update.tool_call_id
        : undefined;
    // Only report what this update actually carried: ACP updates are partial,
    // and a fabricated fallback here would rename a finished tool back to
    // "tool" (or flip "completed" to "updated") on a bare status ping.
    const displayTitle =
      (typeof update.title === "string" && repairUtf8Mojibake(update.title)) ||
      undefined;
    const wireName =
      (typeof update.name === "string" && update.name) ||
      (typeof update.toolName === "string" && update.toolName) ||
      undefined;
    const kindName =
      (typeof update.kind === "string" && update.kind !== "other" && update.kind) ||
      undefined;
    const rawTitle = displayTitle || wireName || kindName || undefined;
    // Prefer vendor `_meta` / wire name over the human title. ZCode and Claude
    // put "Agent" in meta and the task description in title — classifying by
    // title turns the spawn into a Read and folds it into the tally.
    const meta = update._meta ?? update.meta;
    const normalized = inferToolNameFromMeta(wireName || displayTitle, meta);
    const title = rawTitle || (normalized ? normalized : undefined);
    const status =
      (typeof update.status === "string" && update.status) ||
      (sessionUpdate === "tool_call" ? "pending" : undefined);
    // Grok Build echoes the model's tool-call *arguments* (title, rawInput, the
    // text it asked to write) as UTF-8 decoded byte-by-byte as Latin-1: its own
    // history and its ACP output both say `ä»»åŠ¡` for `任务`, while tool output
    // arrives clean and the file on disk is written correctly. Repair those
    // echoes as they come in — before anything clips them, because a cut inside
    // a multi-byte sequence can no longer be repaired.
    const rawInput = repairUtf8MojibakeValue(update.rawInput ?? update.raw_input ?? update.input);
    const normalizedTool = looksLikeCommandExecutionInput(rawInput) ? "bash" : normalized;
    const codexCollab = parseCodexCollabSnapshot(rawInput);
    const inputPreview =
      rawInput == null
        ? ""
        : typeof rawInput === "string"
          ? rawInput
          : Object.keys(rawInput as object).length === 0
            ? ""
            : JSON.stringify(rawInput);
    const clippedInput = inputPreview.length > 200 ? `${inputPreview.slice(0, 200)}…` : inputPreview;
    // Codex collab updates need the complete thread roster after the prompt.
    // The ordinary 200-char raw-input clip cuts receiverThreadIds/agentsStates
    // out of real spawnAgent/wait payloads, leaving the live-task panel blind.
    // Keep a compact, parseable snapshot and cap only the prompt preview.
    const codexCollabInput = codexCollab
      ? JSON.stringify({
          prompt: codexCollab.prompt
            ? codexCollab.prompt.length > 640
              ? `${codexCollab.prompt.slice(0, 640)}…`
              : codexCollab.prompt
            : null,
          senderThreadId: codexCollab.senderThreadId,
          receiverThreadIds: codexCollab.receiverThreadIds,
          agentsStates: codexCollab.agentsStates,
          ...(codexCollab.status ? { status: codexCollab.status } : {}),
          ...(codexCollab.model ? { model: codexCollab.model } : {}),
          ...(codexCollab.reasoningEffort ? { reasoningEffort: codexCollab.reasoningEffort } : {}),
        })
      : "";
    // What the tool is actually doing / produced — agents stream this and the
    // card used to throw it away, which is why long tools looked frozen.
    const imageSrcs = extractToolImageSrcs(update.content);
    const toolPath =
      repairUtf8Mojibake(
        firstToolLocation(update) || pathFromRawInput(rawInput) || imageSrcs[0] || "",
      ) || undefined;
    if (toolPath && isImagePath(toolPath) && !imageSrcs.some((src) => samePath(src, toolPath))) {
      imageSrcs.push(stripFileUri(toolPath));
    }
    const agentTx = extractAgentTranscript(update);
    const contentEcho = repairUtf8MojibakeValue(update.content, TOOL_ARGUMENT_ECHO_KEYS);
    const rawOutputEcho = repairUtf8MojibakeValue(
      update.rawOutput ?? update.raw_output,
      TOOL_ARGUMENT_ECHO_KEYS,
    );
    const grokWaitResults = parseGrokTaskOutputResults(rawOutputEcho);
    let toolDetail =
      (agentTx ? clipToolDetail(agentTx) : "") ||
      renderToolContent(contentEcho) ||
      (grokWaitResults
        ? grokWaitResults
            .map((row) => `${row.status}: ${row.title || row.id}`)
            .join("\n")
        : renderToolRawOutput(rawOutputEcho));
    // Codex streams command output as `_meta.terminal_output_delta` chunks (and
    // whole chunks via `terminal_output` for Zed-style clients), with the exit
    // in `terminal_exit`. Append them to the command card: without this a shell
    // command shows its title and nothing it printed. Non-zero exits get a line
    // of their own; success stays quiet.
    const metaRec = meta && typeof meta === "object" ? (meta as Record<string, unknown>) : null;
    const terminalChunk = (() => {
      const delta = asRecord(metaRec?.terminal_output_delta);
      const whole = asRecord(metaRec?.terminal_output);
      const data = delta?.data ?? whole?.data;
      return typeof data === "string" ? data : "";
    })();
    const terminalEnd = asRecord(metaRec?.terminal_exit);
    const exitCode =
      typeof terminalEnd?.exit_code === "number" ? terminalEnd.exit_code : null;
    let detailAppend = false;
    if (terminalChunk) {
      toolDetail = `${toolDetail ?? ""}${terminalChunk}`;
      detailAppend = true;
    }
    if (exitCode != null && exitCode !== 0) {
      toolDetail = `${toolDetail ?? ""}\n[exit ${exitCode}]`;
      detailAppend = true;
    }
    if (/list_agents/i.test(normalizedTool || title || "")) {
      toolDetail = formatListAgentsRoster(toolDetail);
    }
    // OpenCode write: full file in rawInput, no type:diff block. Synthesize
    // once so the card (and +/− badge) have a unified diff to keep.
    let synthesized = "";
    if (
      !agentTx &&
      !looksLikeUnifiedDiff(toolDetail ?? "") &&
      isFileMutationTool(normalizedTool || title, typeof update.kind === "string" ? update.kind : undefined)
    ) {
      synthesized = diffFromRawInput(rawInput, toolPath) ?? "";
      if (synthesized) toolDetail = clipToolDetail(synthesized);
    }
    // `{"filePath":"…"}` under a line that already shows that path is noise.
    // After a synthesized diff the raw JSON is the file body — hide it.
    const toolInput =
      codexCollabInput || (synthesized || inputIsOnlyPath(rawInput, toolPath) ? "" : clippedInput);

    // Announcement text is only a spawn when the tool already looks like one.
    // Reading this very file used to make its card a "Subagent": the source
    // contains both the trigger sentence and `subagent_id:` (2026-12-14, the
    // read of acpTranscript.ts lines 1000-1080 stayed in_progress forever).
    const recovered = recoverSubagentToolName({
      name: wireName,
      title: displayTitle || title,
      kind: kindName,
      input: inputPreview,
      meta,
    });
    const spawnShaped =
      recovered != null ||
      isSubagentTool(wireName || displayTitle || kindName, displayTitle || title, toolInput);
    const bgStart = spawnShaped
      ? parseBackgroundSubagentStart(toolDetail) ||
        parseBackgroundSubagentStart(displayTitle)
      : null;
    const toolStatus = bgStart ? "in_progress" : status;
    const spawnInput = bgStart?.id ? `subagent_id: ${bgStart.id}` : toolInput;
    const spawnTitle =
      (displayTitle && /^\[background\]/i.test(displayTitle) ? displayTitle : null) ||
      bgStart?.description ||
      displayTitle ||
      title;
    const grokSpawn =
      recovered === "spawn_subagent" ||
      Boolean(
        bgStart && /Subagent started in background/i.test(toolDetail ?? ""),
      );
    const spawnName = grokSpawn ? "spawn_subagent" : recovered || normalizedTool || title;

    return {
      role: "tool",
      text: renderToolCompactText({
        title: spawnTitle,
        status: toolStatus,
        path: toolPath,
        input: spawnInput,
        detail: toolDetail,
      }),
      isDelta: false,
      sessionUpdate,
      messageId,
      toolCallId,
      toolStatus,
      toolTitle: spawnTitle,
      // Stable classification key (aliases applied) for UI/side panels.
      toolName: spawnName,
      toolPath,
      toolDetail,
      toolInput: spawnInput,
      ...(detailAppend
        ? { toolDetailAppend: true, toolDetailAppendToExisting: true }
        : {}),
      ...(imageSrcs.length > 0 ? { toolImages: imageSrcs } : {}),
      ...(grokWaitResults ? { subagentResults: grokWaitResults } : {}),
    };
  }

  // Prefer a single text source (avoid double-reading content + message).
  let textFromContent = "";
  let isDelta = sessionUpdate.includes("chunk");
  let blockType = "";

  if (update.delta != null) {
    textFromContent = extractTextContent(update.delta);
    blockType = contentBlockType(update.delta);
    isDelta = true;
  } else if (update.content != null) {
    textFromContent = extractTextContent(update.content);
    blockType = contentBlockType(update.content);
    isDelta = sessionUpdate.includes("chunk");
  } else if (typeof update.text === "string") {
    textFromContent = update.text;
  } else if (update.thought != null) {
    textFromContent = extractTextContent(update.thought);
    blockType = "thought";
    isDelta = sessionUpdate.includes("chunk");
  } else if (update.message != null) {
    textFromContent = extractTextContent(update.message);
    isDelta = sessionUpdate.includes("chunk");
  }

  if (!textFromContent) return null;

  // Nested subagent stream (Claude parentToolUseId / OpenCode child-session):
  // parented chunks → Task/Agent tool card, never the main Reply/Thought rail.
  const parentToolCallId = nestedSubagentParentId(update);
  if (parentToolCallId) {
    const child = opencodeChildSession(update);
    return {
      role: "tool",
      text: textFromContent,
      isDelta: true,
      sessionUpdate,
      messageId,
      toolCallId: parentToolCallId,
      toolDetail: textFromContent,
      toolDetailAppend: true,
      toolStatus: "in_progress",
      toolTitle: child?.title || "Agent",
      toolName: child ? "task" : "agent",
    };
  }

  // Protocol-level thinking ONLY — never soft-detect from body text (§ etc.).
  // Heuristic mis-tags swallow Reply into Thinking (see codeg-lessons-text-pipeline).
  const isThoughtKind =
    sessionUpdate.includes("thought") ||
    sessionUpdate.includes("reasoning") ||
    sessionUpdate === "agent_thought_chunk" ||
    sessionUpdate === "thought_message_chunk" ||
    blockType === "thought" ||
    blockType === "thinking" ||
    blockType === "reasoning" ||
    blockType === "redacted_thinking";

  if (isThoughtKind) {
    const visibleText = stripSectionMarkers(textFromContent);
    // Pure whitespace deltas (" ", "\n") must survive — Codex/Grok token
    // streams often emit spaces as their own chunk. Dropping them glues
    // words: "candidates" + " " + "Verifying" → "candidatesVerifying".
    if (!visibleText) return null;
    if (!visibleText.trim()) {
      if (!/^\s+$/.test(visibleText)) return null;
      return {
        role: "thought",
        text: visibleText,
        isDelta: true,
        sessionUpdate,
        messageId,
      };
    }
    return {
      role: "thought",
      text: visibleText,
      isDelta: isDelta || isThoughtNoiseToken(visibleText),
      sessionUpdate,
      messageId,
    };
  }

  if (sessionUpdate.includes("user_message")) return null;

  if (
    sessionUpdate.includes("agent_message") ||
    sessionUpdate.includes("assistant") ||
    sessionUpdate.includes("message_chunk") ||
    sessionUpdate === "message" ||
    sessionUpdate.includes("chunk")
  ) {
    const visibleText = stripSectionMarkers(textFromContent);
    if (!visibleText) return null;
    if (!visibleText.trim()) {
      if (!/^\s+$/.test(visibleText)) return null;
      return {
        role: "assistant",
        text: visibleText,
        isDelta: true,
        sessionUpdate,
        messageId,
      };
    }
    // Always prefer append for short chunks (punctuation, tokens) so we never
    // replace a long reply with a single "。" snapshot mis-flagged as non-delta.
    const forceDelta = isDelta || visibleText.length <= 24;
    return {
      role: "assistant",
      text: visibleText,
      isDelta: forceDelta,
      sessionUpdate,
      messageId,
    };
  }

  return { role: "other", text: textFromContent, isDelta, sessionUpdate, messageId };
}

/**
 * Parse a user_message_chunk without widening AcpTextPart's agent-only roles.
 * Worker tee replay needs this path to rebuild a single You card even when
 * the local composer event was not present in the canonical transcript.
 */
export function extractAcpUserText(data: unknown): AcpUserTextPart | null {
  const update = getSessionUpdate(data);
  if (!update) return null;
  const sessionUpdate = getSessionUpdateKind(update);
  if (!sessionUpdate.includes("user_message")) return null;
  const messageId =
    typeof update.messageId === "string"
      ? update.messageId
      : typeof update.message_id === "string"
        ? update.message_id
        : undefined;
  const source = update.delta ?? update.content ?? update.text ?? update.message;
  const text = extractTextContent(source);
  if (!text) return null;
  return {
    text,
    isDelta: sessionUpdate.includes("chunk"),
    sessionUpdate,
    messageId,
  };
}

/**
 * Tokens that are noise *inside a thought stream* (not real prose punctuation).
 * IMPORTANT: 。，、！？ etc. are NOT noise — they belong in Reply when streamed
 * as agent_message_chunk.
 */
export function isThoughtNoiseToken(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // OpenCode / model section markers between reasoning steps
  if (/^§+\d*§*$/u.test(t)) return true;
  if (/^§+$/u.test(t)) return true;
  return false;
}

/** @deprecated use isThoughtNoiseToken — kept for call sites */
export function isThoughtFragment(text: string): boolean {
  return isThoughtNoiseToken(text);
}

/**
 * Merge streaming text without doubling.
 * Never invent spaces or drop punctuation — trust agent bytes.
 */
export function mergeStreamText(previous: string, incoming: string, isDelta: boolean): string {
  if (!incoming) return previous;
  if (!previous) return incoming;
  // Same payload twice is a snapshot resend — except a 1-char token, which is
  // how "1000" and doubled CJK characters actually stream.
  if (incoming === previous && incoming.length >= 2) return previous;

  // Cumulative snapshot (strictly longer — equal strings fall through so a
  // 1-char delta can repeat).
  if (incoming.length > previous.length && incoming.startsWith(previous)) return incoming;
  // Stale shorter snapshot
  if (previous.startsWith(incoming) && incoming.length < previous.length) return previous;
  // Exact tail already applied — only for 2+ code units. A 1-char delta that
  // happens to equal the last character is a real repeat ("0" after "10" is
  // how "1000" streams; "想"+"想" is a doubled character). Dropping those
  // ate numbers and legitimate duplicates.
  if (incoming.length >= 2 && previous.endsWith(incoming)) return previous;

  // Overlap (shared suffix/prefix) — only when substantial to avoid eating "。"
  const maxOverlap = Math.min(previous.length, incoming.length, 64);
  // Require overlap of at least 2 code units so a single "。" match does not
  // strip a legitimate new period delta (previous ends with 。, incoming is 。foo).
  for (let n = maxOverlap; n >= 2; n -= 1) {
    if (previous.endsWith(incoming.slice(0, n))) {
      return previous + incoming.slice(n);
    }
  }

  if (isDelta) return previous + incoming;

  // Non-delta tiny piece: append rather than replace a long message
  if (incoming.length <= 24 || incoming.length < previous.length * 0.5) {
    return previous + incoming;
  }

  return incoming;
}

/** Codex `list_agents` dumps escaped JSON — turn it into a readable roster. */
function formatListAgentsRoster(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const rec = parsed && typeof parsed === "object" ? (parsed as UpdateObj) : null;
    const agents = Array.isArray(parsed)
      ? parsed
      : rec && Array.isArray(rec.agents)
        ? rec.agents
        : rec && Array.isArray(rec.subagents)
          ? rec.subagents
          : null;
    if (!Array.isArray(agents) || agents.length === 0) return text;
    return agents
      .map((item, i) => {        const a = asRecord(item) ?? {};
        const name =
          (typeof a.name === "string" && a.name) ||
          (typeof a.id === "string" && a.id) ||
          (typeof a.agentId === "string" && a.agentId) ||
          `agent ${i + 1}`;
        const status =
          (typeof a.status === "string" && a.status) ||
          (typeof a.outcome === "string" && a.outcome) ||
          "";
        const report =
          (typeof a.report === "string" && a.report) ||
          (typeof a.summary === "string" && a.summary) ||
          (typeof a.result === "string" && a.result) ||
          "";
        const head = status ? `**${name}** · ${status}` : `**${name}**`;
        return report ? `${head}\n${report}` : head;
      })
      .join("\n\n");
  } catch (err) {
    console.warn("[acpTranscript] formatListAgentsRoster JSON parse failed", err);
    return text;
  }
}

function imageBlockToMarkdown(content: unknown): string {
  const c = asRecord(content);
  if (!c) return "";
  const mime =
    (typeof c.mimeType === "string" && c.mimeType) ||
    (typeof c.mime_type === "string" && c.mime_type) ||
    "image/png";
  const uri =
    (typeof c.uri === "string" && c.uri.trim()) ||
    (typeof c.url === "string" && c.url.trim()) ||
    (typeof c.path === "string" && c.path.trim()) ||
    (typeof c.filePath === "string" && c.filePath.trim()) ||
    (typeof c.file_path === "string" && c.file_path.trim()) ||
    "";
  const data = typeof c.data === "string" ? c.data.trim() : "";
  if (uri) {
    const src = /^https?:\/\//i.test(uri) ? uri : stripFileUri(uri);
    return `\n\n![image](${src})\n\n`;
  }
  if (data) {
    return `\n\n![image](data:${mime};base64,${data})\n\n`;
  }
  return "";
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!content || typeof content !== "object") return "";

  if (Array.isArray(content)) {
    return content.map(extractTextContent).filter(Boolean).join("");
  }

  const c = content as UpdateObj;
  if (contentBlockType(c) === "image") {
    return imageBlockToMarkdown(c);
  }

  if (typeof c.text === "string") return c.text;
  if (typeof c.thought === "string") return c.thought;

  if (Array.isArray(c.content)) {
    return c.content.map(extractTextContent).filter(Boolean).join("");
  }
  if (c.content != null && typeof c.content === "object") {
    return extractTextContent(c.content);
  }

  return "";
}

export function userMessageEvent(
  sessionId: string,
  text: string,
  meta?: {
    agentId?: string;
    agentLabel?: string;
    modelId?: string;
    modelLabel?: string;
    providerLabel?: string;
    modeLabel?: string;
    effortLabel?: string;
    attachments?: import("./imageAttachments").ImageAttachment[];
    /** When this prompt goes over the wire — see `SessionEvent` user_message. */
    sentAt?: string;
    /** True while waiting for the live turn to be cancelled before this prompt is wired. */
    queued?: boolean;
  },
): SessionEvent {
  const { attachments, queued, ...rest } = meta ?? {};
  return {
    type: "user_message",
    sessionId,
    text,
    messageId: `um-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    ...rest,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    ...(queued ? { queued: true } : {}),
  };
}

/** DOM / outline id for a user message card. */
export function userMessageAnchorId(event: {
  messageId?: string;
  createdAt: string;
  text: string;
}): string {
  if (event.messageId) return `user-msg-${event.messageId}`;
  // Legacy transcript rows without messageId.
  const slug = `${event.createdAt}-${event.text.slice(0, 24)}`.replace(/[^\w-]+/g, "_");
  return `user-msg-${slug}`;
}

export function assistantMessageEvent(
  sessionId: string,
  text: string,
  messageId?: string,
  meta?: {
    agentId?: string;
    agentLabel?: string;
    modelId?: string;
    modelLabel?: string;
    providerLabel?: string;
    modeLabel?: string;
    effortLabel?: string;
  },
): SessionEvent {
  return {
    type: "assistant_message",
    sessionId,
    text,
    messageId,
    createdAt: new Date().toISOString(),
    ...meta,
  };
}

/** Stable Markdown body for an advisory card (also used by search/export). */
export function sessionNoticeText(notice: SessionNotice): string {
  return [`**${notice.title.trim()}**`, notice.description.trim()]
    .filter(Boolean)
    .join("\n\n");
}

export function sessionNoticeEvent(
  sessionId: string,
  notice: SessionNotice,
): SessionEvent {
  return {
    type: "notice",
    sessionId,
    text: sessionNoticeText(notice),
    severity: notice.severity,
    title: notice.title,
    description: notice.description,
    createdAt: new Date().toISOString(),
  };
}

/** Scan events backward for the last user_message with metadata. */
export function metaFromLastUser(events: SessionEvent[], sessionId: string):
  | { agentId?: string; agentLabel?: string; modelId?: string; modelLabel?: string; providerLabel?: string; modeLabel?: string; effortLabel?: string }
  | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.sessionId === sessionId && e.type === "user_message") {
      if (e.agentId || e.agentLabel || e.modelId || e.modelLabel || e.providerLabel || e.modeLabel || e.effortLabel) {
        return {
          agentId: e.agentId,
          agentLabel: e.agentLabel,
          modelId: e.modelId,
          modelLabel: e.modelLabel,
          providerLabel: e.providerLabel,
          modeLabel: e.modeLabel,
          effortLabel: e.effortLabel,
        };
      }
      return undefined;
    }
  }
  return undefined;
}

export function thoughtEvent(sessionId: string, text: string, messageId?: string): SessionEvent {
  return {
    type: "thought",
    sessionId,
    text,
    messageId,
    createdAt: new Date().toISOString(),
  };
}

function preferStableToolName(
  prev: string | undefined,
  next: string | undefined,
  title?: string,
  input?: string,
): string | undefined {
  if (next && isSubagentTool(next, title, input) && !isSubagentTool(prev, title)) return next;
  return prev ?? next;
}

export function toolCallEvent(
  sessionId: string,
  text: string,
  toolCallId?: string,
  status?: string,
  title?: string,
  extra?: { path?: string; detail?: string; input?: string; toolName?: string; images?: string[] },
): SessionEvent {
  return {
    type: "tool_call",
    sessionId,
    text,
    toolCallId,
    status,
    title,
    // Prefer normalized name; fall back to first title.
    toolName: extra?.toolName ?? title,
    path: extra?.path,
    detail: extra?.detail,
    input: extra?.input,
    ...(extra?.images && extra.images.length > 0 ? { images: extra.images } : {}),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Map an OpenCode child-session stream onto an existing Task/Agent card.
 * Exact toolCallId is tried first by the caller. Then: a subagent tool whose
 * input/detail mentions the child id, else the only in-progress subagent in
 * this turn (safe for one Task; parallel Tasks keep separate child cards).
 */
function findNestedSubagentCard(
  events: SessionEvent[],
  sessionId: string,
  childId: string,
  titleHint?: string,
  fallbackSingle = true,
): number {
  let lastUser = -1;
  for (let i = 0; i < events.length; i += 1) {
    if (events[i]!.sessionId === sessionId && events[i]!.type === "user_message") lastUser = i;
  }
  const open: number[] = [];
  let titled = -1;
  for (let i = lastUser + 1; i < events.length; i += 1) {
    const e = events[i]!;
    if (e.sessionId !== sessionId || e.type !== "tool_call") continue;
    if (!isSubagentTool(e.toolName, e.title, e.input)) continue;
    const hay = `${e.input ?? ""}\n${e.detail ?? ""}\n${e.toolCallId ?? ""}\n${e.title ?? ""}`;
    if (childId && hay.includes(childId)) return i;
    if (titleHint && e.title === titleHint && titled < 0) titled = i;
    if (isToolInProgress(e.status)) open.push(i);
  }
  if (titled >= 0) return titled;
  if (fallbackSingle && open.length === 1) return open[0]!;
  return -1;
}

function applySubagentResultPatches(
  events: SessionEvent[],
  sessionId: string,
  results: SubagentResultPatch[],
): SessionEvent[] {
  let next = events;
  for (const row of results) {
    if (!row.output.trim()) continue;
    const idx = findNestedSubagentCard(next, sessionId, row.id, row.title);
    if (idx < 0) continue;
    const prev = next[idx]!;
    if (prev.type !== "tool_call") continue;
    if (
      prev.detail &&
      prev.detail.length > row.output.length &&
      !parseBackgroundSubagentStart(prev.detail)
    ) {
      continue;
    }
    const failed = FAILED_TOOL_STATUS.test(row.status);
    const status = failed ? row.status : "completed";
    const merged = {
      title: prev.title ?? row.title,
      status,
      path: prev.path,
      detail: clipToolDetail(row.output),
      input: prev.input || `subagent_id: ${row.id}`,
    };
    const copy = [...next];
    copy[idx] = {
      ...prev,
      ...merged,
      ...(prev.completedAt == null ? { completedAt: new Date().toISOString() } : {}),
      text: renderToolCompactText(merged),
    };
    next = copy;
  }
  return next;
}

function sameStreamTarget(
  last: SessionEvent,
  sessionId: string,
  type: "assistant_message" | "thought",
  messageId?: string,
  /** Thoughts often churn message ids mid-stream (OpenCode) — prefer merge. */
  ignoreMessageId = false,
): boolean {
  if (last.sessionId !== sessionId || last.type !== type) return false;
  if (!ignoreMessageId && messageId && "messageId" in last) {
    // New ACP message id → new bubble (do not merge across messages)
    if (last.messageId && last.messageId !== messageId) return false;
  }
  return true;
}

/**
 * Index of the latest event for this session in the shared liveEvents rail.
 * Multi-window / multi-tab streams interleave sessions in one array; merge
 * decisions must ignore other sessions' events sitting at the absolute tail.
 */
export function findLastIndexForSession(
  events: SessionEvent[],
  sessionId: string,
): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]!.sessionId === sessionId) return i;
  }
  return -1;
}

/** Tail event that can be sealed as a turn step; notice cards are advisory. */
export function findLastTurnContentIndexForSession(
  events: SessionEvent[],
  sessionId: string,
): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.sessionId !== sessionId || event.type === "notice") continue;
    return i;
  }
  return -1;
}

/**
 * A finished turn left no Reply card at the tail of its own stream: the agent
 * stopped on its own with nothing to read (empty turn, or tool calls and then
 * silence). Nothing on screen marks that stop, so it gets an audible cue.
 */
export function turnEndedSilently(
  events: SessionEvent[],
  sessionId: string,
): boolean {
  const index = findLastTurnContentIndexForSession(events, sessionId);
  return index < 0 || events[index]!.type !== "assistant_message";
}

/**
 * Open Reply still being streamed: no duration yet. Grok (and some adapters)
 * mint a fresh `messageId` per token — if we honor that, each char becomes its
 * own Reply card with a full Build / model header. Unsealed → always append.
 */
/**
 * Shell-written assistant cards (interrupt, retry, compaction, hang).
 * These are the only rows that should read as "Notification" — a live agent
 * reply missing `agentId` (edit&resend used to drop it) is still a Reply.
 */
export function isAssistantNotice(text: string): boolean {
  const t = text.trim();
  return (
    /^\*\*Interrupted\.\*\*/i.test(t) ||
    /^\*\*Retrying/i.test(t) ||
    /^\*\*(?:上下文压缩|Context compacted)/u.test(t) ||
    // Parked notices are generated per-locale (app.parkedBanner): 已挂起 / Parked.
    /^\*\*(?:已挂起。|Parked\.)\*\*/.test(t) ||
    /^\*\*The agent did not answer the cancel\.\*\*/i.test(t)
  );
}

function isOpenAssistantStream(last: SessionEvent, sessionId: string): boolean {
  if (
    last.type !== "assistant_message" ||
    last.sessionId !== sessionId ||
    last.durationMs != null
  ) {
    return false;
  }
  // Local interrupt/system notes must never absorb late Thinking/Reply tokens.
  if (isAssistantNotice(last.text)) {
    return false;
  }
  return true;
}

/**
 * Index of the open Reply an assistant chunk should append to, or -1.
 * Grok interleaves thought bursts inside ONE model call (message→thought→
 * message): trailing same-session thought cards do not close the Reply, so
 * look across them for the open card (2026-10-24: deleting the thought-glue
 * heuristic without this split grok replies around every thought burst).
 * Tool calls, user messages and sealed Replies are hard boundaries — the
 * chunk opens a new card instead.
 */
function openReplyIndexAcrossThoughts(
  events: SessionEvent[],
  sessionId: string,
  last: SessionEvent | undefined,
  lastIdx: number,
): number {
  if (!last || lastIdx < 0 || last.sessionId !== sessionId) return -1;
  if (isOpenAssistantStream(last, sessionId)) return lastIdx;
  if (last.type !== "thought") return -1;
  for (let i = lastIdx - 1; i >= 0; i -= 1) {
    const e = events[i]!;
    if (e.sessionId !== sessionId) continue; // foreign window interleave
    if (e.type === "thought") continue; // same Reply's thinking burst
    if (e.type === "assistant_message" && e.durationMs == null) return i;
    return -1;
  }
  return -1;
}

/** Index of the latest thought in this session after the last user message. */
function findLastThoughtInTurn(events: SessionEvent[], sessionId: string): number {
  // Single reverse pass: remember the deepest same-session thought, stop at
  // the last user message. (Was two full forward scans; the rail is long.)
  let found = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]!;
    if (e.sessionId !== sessionId) continue;
    if (e.type === "user_message") break;
    if (e.type === "thought") found = i;
  }
  return found;
}

function patchThoughtAt(
  events: SessionEvent[],
  index: number,
  text: string,
  messageId?: string,
): SessionEvent[] {
  const prev = events[index]!;
  if (prev.type !== "thought") return events;
  if (prev.text === text && (!messageId || prev.messageId === messageId)) return events;
  const next = [...events];
  next[index] = {
    ...prev,
    text,
    messageId: messageId ?? prev.messageId,
  };
  return next;
}

/** Apply a streamed ACP part onto the live transcript list. */
export function applyAcpPartToEvents(
  current: SessionEvent[],
  sessionId: string,
  part: AcpTextPart,
): SessionEvent[] {
  if (part.role === "assistant") {
    if (part.textSnapshot) {
      const lastIdx = findLastIndexForSession(current, sessionId);
      const index = openReplyIndexAcrossThoughts(current, sessionId,
        lastIdx >= 0 ? current[lastIdx] : undefined, lastIdx);
      const previous = index >= 0 ? current[index] : undefined;
      if (previous?.type === "assistant_message" && previous.messageId === part.messageId) {
        if (previous.text === part.text) return current;
        const next = [...current];
        next[index] = { ...previous, text: part.text };
        return next;
      }
      if (!part.text.trim()) return current;
      return [...current, assistantMessageEvent(sessionId, part.text, part.messageId, metaFromLastUser(current, sessionId))];
    }
    if (part.webReply) {
      // HTML and text are cumulative snapshots. Replacing them together avoids
      // corrupting text when the website inserts formatting or revises a line.
      const lastIdx = findLastIndexForSession(current, sessionId);
      const last = lastIdx >= 0 ? current[lastIdx] : undefined;
      if (last?.type === "assistant_message" && last.messageId === part.messageId) {
        if (last.durationMs != null || (last.text === part.text &&
            last.webReply?.html === part.webReply.html && last.webReply?.cssPath === part.webReply.cssPath)) return current;
        const next = [...current];
        next[lastIdx] = { ...last, text: part.text, webReply: part.webReply };
        return next;
      }
      const event = assistantMessageEvent(sessionId, part.text, part.messageId, metaFromLastUser(current, sessionId));
      return [...current, { ...event, webReply: part.webReply } as SessionEvent];
    }
    // Keep the raw stream while it is being assembled. Runtime metadata can be
    // split at arbitrary byte/token boundaries; cleaning each delta separately
    // either misses the footer or removes its prefix before the rest arrives.
    // The presentation and transcript boundaries clean the complete text.
    const text = part.text;
    if (!text) return current;
    // Key: use this session's last event, NOT the absolute rail tail. Concurrent
    // multi-window streams interleave sessions; absolute-last made every token
    // after a foreign chunk into its own Reply card (full agent/model header).
    const lastIdx = findLastIndexForSession(current, sessionId);
    const last = lastIdx >= 0 ? current[lastIdx] : undefined;
    // Only append onto an *open* (unsealed) Reply. Grok rotates messageId per
    // token; matching ids made every character its own card with a repeated
    // agent/model header. Sealed bubbles (durationMs set at turn end) start
    // a new card — never absorb the next turn.
    const appendIdx = openReplyIndexAcrossThoughts(current, sessionId, last, lastIdx);
    const appendTarget =
      appendIdx >= 0 && current[appendIdx]!.type === "assistant_message"
        ? current[appendIdx]
        : undefined;
    // Whitespace-only tokens (" ", "\n") must still append onto an open Reply.
    // Dropping them glued "Always" + "approve" → "Alwaysapprove".
    if (!text.trim()) {
      if (!appendTarget || appendIdx < 0) {
        return current;
      }
      const nextText = mergeStreamText(appendTarget.text, text, true);
      if (nextText === appendTarget.text) return current;
      const next = [...current];
      next[appendIdx] = { ...appendTarget, text: nextText };
      return next;
    }
    if (appendTarget && appendIdx >= 0) {
      const nextText = mergeStreamText(appendTarget.text, text, part.isDelta);
      if (
        nextText === appendTarget.text &&
        (!part.messageId || appendTarget.messageId === part.messageId)
      ) {
        return current;
      }
      const next = [...current];
      next[appendIdx] = {
        ...appendTarget,
        text: nextText,
        // Keep the first id of the open bubble so later id churn does not
        // look like a "new message" to any secondary consumer.
        messageId: appendTarget.messageId ?? part.messageId,
      };
      return next;
    }
    const meta = metaFromLastUser(current, sessionId);
    return [...current, assistantMessageEvent(sessionId, text, part.messageId, meta)];
  }

  if (part.role === "thought") {
    const text = stripSectionMarkers(part.text);
    if (!text) return current;

    const lastIdx = findLastIndexForSession(current, sessionId);
    const last = lastIdx >= 0 ? current[lastIdx] : undefined;
    // Whitespace-only tokens must still append onto an open Thought card.
    // Same bug class as Reply "Always" + " " + "approve" → "Alwaysapprove".
    if (!text.trim()) {
      if (!last || last.type !== "thought" || last.sessionId !== sessionId || lastIdx < 0) {
        return current;
      }
      const nextText = mergeStreamText(last.text, text, true);
      if (nextText === last.text) return current;
      return patchThoughtAt(current, lastIdx, nextText, last.messageId);
    }

    const noise = isThoughtNoiseToken(text);
    const asDelta = part.isDelta || noise || text.length <= 32;

    // Protocol thought types are authoritative: a thought chunk after a Reply
    // (open or sealed) is the next reasoning burst — it NEVER glues onto the
    // Reply bubble. The old "mis-tagged short piece" heuristic swallowed whole
    // CJK thinking streams into Reply cards (2026-10-24, grok interleaves
    // message/thought inside one model call and CJK tokens are mostly ≤8
    // chars or carry punctuation).

    // 1) Continuous thought stream — ignore messageId churn.
    if (
      last &&
      lastIdx >= 0 &&
      sameStreamTarget(last, sessionId, "thought", part.messageId, true) &&
      last.type === "thought"
    ) {
      const nextText = mergeStreamText(last.text, text, asDelta);
      return patchThoughtAt(current, lastIdx, nextText, part.messageId ?? last.messageId);
    }

    // 2) § / digit noise — glue to last thought or drop (never open a "§" card).
    if (noise) {
      const thoughtIdx = findLastThoughtInTurn(current, sessionId);
      if (thoughtIdx >= 0) {
        const prev = current[thoughtIdx]!;
        if (prev.type === "thought") {
          const nextText = mergeStreamText(prev.text, text, true);
          return patchThoughtAt(current, thoughtIdx, nextText, part.messageId ?? prev.messageId);
        }
      }
      return current;
    }

    // 3) Substantial new thought (e.g. after a tool) — new card is correct.
    return [...current, thoughtEvent(sessionId, text, part.messageId)];
  }

  if (part.role === "system") {
    if (part.notice) {
      const lastIdx = findLastIndexForSession(current, sessionId);
      const last = lastIdx >= 0 ? current[lastIdx] : undefined;
      // Codex retry meta can update while the notice stays in place. Replace
      // only the adjacent same notice; a later turn gets a fresh card.
      if (
        last?.type === "notice" &&
        last.severity === part.notice.severity &&
        last.title === part.notice.title
      ) {
        const text = sessionNoticeText(part.notice);
        if (last.text === text && last.description === part.notice.description) {
          return current;
        }
        const next = [...current];
        next[lastIdx] = {
          ...last,
          text,
          description: part.notice.description,
        };
        return next;
      }
      return [...current, sessionNoticeEvent(sessionId, part.notice)];
    }
    // Transient banners (Codex retry) — surface as assistant system note, not thought.
    const lastIdx = findLastIndexForSession(current, sessionId);
    const last = lastIdx >= 0 ? current[lastIdx] : undefined;
    if (
      last &&
      lastIdx >= 0 &&
      last.type === "assistant_message" &&
      last.sessionId === sessionId &&
      last.text.startsWith("**Retrying")
    ) {
      const next = [...current];
      next[lastIdx] = { ...last, text: part.text };
      return next;
    }
    return [
      ...current,
      {
        type: "assistant_message",
        sessionId,
        text: part.text,
        createdAt: new Date().toISOString(),
      },
    ];
  }

  if (part.role === "tool") {
    // Do NOT demote a preceding assistant_message into thought when a tool
    // starts — that rewrite is a common "swallowed reply" failure mode.
    // Thinking must arrive as protocol thought chunks, not as reclassified Reply.
    const base = current;

    if (part.toolCallId) {
      // 正在更新的工具卡几乎总在 rail 尾部附近：从尾反向找，别每个分块
      // 都从 0 全量 findIndex（长会话 × 高频分块 = 平方级）。
      let idx = -1;
      for (let i = base.length - 1; i >= 0; i -= 1) {
        const e = base[i]!;
        if (
          e.type === "tool_call" &&
          e.sessionId === sessionId &&
          e.toolCallId === part.toolCallId
        ) {
          idx = i;
          break;
        }
      }
      // OpenCode child streams use the child session id, not the parent Task
      // toolCallId. Grok `_x.ai/session/update` uses child_session_id the same way.
      const nestTitleHint =
        part.toolTitle && !/^(spawn_subagent|task|agent|subagent)$/i.test(part.toolTitle)
          ? part.toolTitle
          : undefined;
      if (
        idx < 0 &&
        !part.toolDetailAppendToExisting &&
        (part.toolDetailAppend || part.toolDetailReplace)
      ) {
        idx = findNestedSubagentCard(base, sessionId, part.toolCallId, nestTitleHint);
      }
      if (idx >= 0) {
        const prev = base[idx]!;
        if (prev.type !== "tool_call") return base;
        // Subagent stream: append; Grok finish / wait MultiResult: replace;
        // normal updates: replace empty/keep prior.
        let detail = prev.detail;
        if (part.toolDetail) {
          const plainDetail = ansiToPlainText(part.toolDetail);
          if (part.toolDetailReplace) {
            detail = clipToolDetail(plainDetail);
          } else if (part.toolDetailAppend && prev.detail) {
            // Token deltas must concatenate like Reply — a newline per chunk
            // turns OpenCode child streams into one character per line.
            detail = mergeStreamText(prev.detail, plainDetail, true);
            // Cap nested stream so a long subagent cannot blow the transcript.
            if (detail.length > 8000) detail = `…${detail.slice(-8000)}`;
          } else if (prev.detail && keepsPriorDiff(prev.detail, plainDetail, part.toolStatus)) {
            // The success note above a diff is noise; anything else is kept
            // in front of it, where the card still shows it as prose.
            detail = isEditSuccessNote(plainDetail)
              ? prev.detail
              : `${plainDetail}\n\n${prev.detail}`;
          } else {
            detail = plainDetail;
          }
        }
        const keepTitle = Boolean(part.toolDetailAppend || part.toolDetailReplace);
        const merged = {
          title: keepTitle ? (prev.title ?? part.toolTitle) : (part.toolTitle ?? prev.title),
          status: part.toolStatus ?? prev.status,
          path: part.toolPath ?? prev.path,
          detail: detail || prev.detail,
          input: part.toolInput || prev.input,
        };
        const images =
          part.toolImages && part.toolImages.length > 0 ? part.toolImages : prev.images;
        let next = [...base];
        next[idx] = {
          ...prev,
          ...merged,
          // First terminal status wins: the session-stats fold pairs it with
          // `createdAt` for tool wall time, so a later duplicate must not move it.
          ...(prev.completedAt == null && merged.status && !isToolInProgress(merged.status)
            ? { completedAt: new Date().toISOString() }
            : {}),
          // Never overwritten by a later summary title. Upgrade a description
          // that was stored as the name once the real spawn identity arrives.
          toolName: preferStableToolName(prev.toolName, part.toolName, part.toolTitle, part.toolInput),
          text: renderToolCompactText(merged),
          ...(images && images.length > 0 ? { images } : {}),
        };
        if (part.subagentResults && part.subagentResults.length > 0) {
          next = applySubagentResultPatches(next, sessionId, part.subagentResults);
        }
        return next;
      }
      // Parented subagent chunk arrived before parent tool card — open a shell card.
      if (
        (part.toolDetailAppend || part.toolDetailReplace) &&
        !part.toolDetailAppendToExisting
      ) {
        const minted = [
          ...base,
          toolCallEvent(
            sessionId,
            part.text,
            part.toolCallId,
            part.toolStatus ?? "in_progress",
            part.toolTitle ?? "Agent",
            {
              detail: part.toolDetail,
              input: part.toolInput,
              toolName: part.toolName ?? "agent",
            },
          ),
        ];
        return part.subagentResults && part.subagentResults.length > 0
          ? applySubagentResultPatches(minted, sessionId, part.subagentResults)
          : minted;
      }
      // Child status for a stream already nested in the parent Task: don't
      // mint a second card or complete the Task early. Parallel Grok
      // spawn_subagent calls each have their own toolCallId — the single-open
      // fallback would swallow the 2nd…Nth spawn into the first card.
      if (isSubagentTool(part.toolName, part.toolTitle, part.toolInput) && part.toolCallId) {
        const allowFallback = !/spawn_subagent/i.test(`${part.toolName ?? ""} ${part.toolTitle ?? ""}`);
        if (
          findNestedSubagentCard(base, sessionId, part.toolCallId, nestTitleHint, allowFallback) >= 0
        ) {
          return base;
        }
      }
    }
    const created = [
      ...base,
      toolCallEvent(
        sessionId,
        part.text,
        part.toolCallId,
        part.toolStatus ?? "pending",
        part.toolTitle ?? "tool",
        {
          path: part.toolPath,
          detail: part.toolDetail,
          input: part.toolInput,
          toolName: part.toolName ?? part.toolTitle,
          images: part.toolImages,
        },
      ),
    ];
    return part.subagentResults && part.subagentResults.length > 0
      ? applySubagentResultPatches(created, sessionId, part.subagentResults)
      : created;
  }

  return current;
}

/**
 * Merge fragment-like thoughts inside a turn (cleanup pass).
 * Same-session adjacency only — other sessions' events in the shared rail are
 * skipped so multi-window interleave cannot leave a Thought card per token.
 * Does not cross tools or user messages for *this* session.
 */
export function coalesceAdjacentThoughts(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  if (events.length < 2) return events;
  const out: SessionEvent[] = [];
  // 本会话最后一个事件在 out 里的下标：增量维护，不再每个 thought 反向扫 out
  //（长 rail + 每次 flush 调用时最坏平方级）。
  let lastSameSession = -1;

  for (const e of events) {
    if (e.sessionId === sessionId && e.type === "thought") {
      const prevIdx = lastSameSession;
      const prev = prevIdx >= 0 ? out[prevIdx] : undefined;
      if (prev && prev.type === "thought") {
        // Adjacent thoughts with no same-session tool between → broken stream.
        // Keep a blank line when both sides look like real prose.
        const a = prev.text;
        const b = e.text;
        const join =
          isThoughtFragment(b) || isThoughtFragment(a)
            ? mergeStreamText(a, b, true)
            : a.endsWith("\n") || b.startsWith("\n")
              ? a + b
              : `${a}\n${b}`;
        out[prevIdx] = {
          ...prev,
          text: join,
          messageId: e.messageId ?? prev.messageId,
        };
        continue;
      }
    }
    out.push(e);
    if (e.sessionId === sessionId) lastSameSession = out.length - 1;
  }
  // 什么都没合并：返回原数组引用，避免无谓的整 rail 复制 + 触发下游重渲。
  if (out.length === events.length) return events;
  return out;
}

/**
 * Glue unsealed Reply cards that a messageId-churning or multi-session-
 * interleaved stream split apart. Other sessions between fragments are
 * ignored; same-session user / tool / sealed assistant / thought still block.
 * Safe at turn end and as a mid-stream cleanup.
 */
export function coalesceAdjacentAssistantFragments(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  if (events.length < 2) return events;
  const out: SessionEvent[] = [];
  // 增量维护本会话最后事件下标（同 coalesceAdjacentThoughts）。
  let lastSameSession = -1;

  for (const e of events) {
    if (
      e.sessionId === sessionId &&
      e.type === "assistant_message" &&
      e.durationMs == null
    ) {
      const prevIdx = lastSameSession;
      const prev = prevIdx >= 0 ? out[prevIdx] : undefined;
      if (
        prev &&
        prev.type === "assistant_message" &&
        !prev.webReply && !e.webReply &&
        prev.durationMs == null
      ) {
        const join = mergeStreamText(prev.text, e.text, true);
        out[prevIdx] = {
          ...prev,
          text: join,
          // Keep the first card's meta/header (agent / model / mode).
          messageId: prev.messageId ?? e.messageId,
        };
        continue;
      }
    }
    out.push(e);
    if (e.sessionId === sessionId) lastSameSession = out.length - 1;
  }
  if (out.length === events.length) return events;
  return out;
}

/**
 * A finished Reply must never be demoted to Thinking.
 *
 * `durationMs` is stamped when the turn completes. We also seal on agent switch
 * so the previous harness's last answer survives the next agent's tool/CoT
 * stream (same dialog, shared transcript).
 */
export function isSealedAssistantReply(event: SessionEvent): boolean {
  return event.type === "assistant_message" && event.durationMs != null;
}

/**
 * Mark open assistant bubbles as finished so later streams cannot fold them
 * into Thinking. Used when the dialog changes agent (or otherwise ends a turn
 * without a turn/complete).
 */
export function sealOpenAssistantReplies(
  events: SessionEvent[],
  sessionId: string,
  endedAtMs: number = Date.now(),
): SessionEvent[] {
  let changed = false;
  const next = events.map((e) => {
    if (e.sessionId !== sessionId || e.type !== "assistant_message") return e;
    if (e.durationMs != null) return e;
    // Notices and open Replies both get a duration so later streams cannot
    // fold them. Missing agentId is not the notice signal (edit&resend used
    // to drop it on the next You card).
    const started = Date.parse(e.createdAt);
    const durationMs =
      Number.isFinite(started) && started > 0
        ? Math.max(0, endedAtMs - started)
        : 0;
    changed = true;
    return { ...e, durationMs, endedAt: new Date(endedAtMs).toISOString() };
  });
  return changed ? next : events;
}

/**
 * @deprecated No longer demotes assistant_message → thought.
 * Type is fixed at stream time (protocol thought vs reply). Call sites may
 * still invoke this; it only coalesces adjacent thought cards.
 *
 * Historical note: OpenCode-era folding rewrote intermediate Replies into
 * Thinking at turn end and swallowed real mid-turn text. Removed per
 * `docs/superpowers/specs/2026-07-29-codeg-lessons-text-pipeline.md`.
 */
export function collapseIntermediateAssistantAsThought(
  events: SessionEvent[],
  sessionId: string,
): SessionEvent[] {
  // Thought glue first, then Reply fragments (Grok token-level messageIds).
  return coalesceAdjacentAssistantFragments(
    coalesceAdjacentThoughts(events, sessionId),
    sessionId,
  );
}
