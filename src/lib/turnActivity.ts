import { eventTimeMs } from "./sessionOrder";
import type { SessionEvent } from "./types";
import { isSubagentTool, isToolInProgress } from "./activityHealth";
import { collectToolImageSrcs } from "./imageAttachments";
import { normalizeToolName } from "./toolCallNormalize";
import { looksLikeCommandExecutionInput } from "./subagentAdapters";

/**
 * Per-tool-call classification + Claude-Code-style labels ("Read",
 * "Ran a command"). Pure data — no UI. Works for every ACP agent because tool
 * calls already arrive as normalized `tool_call` events with `toolName`/`path`.
 */

export type ToolActivityKind =
  | "read"
  | "edit"
  | "write"
  | "command"
  | "search"
  | "web"
  | "agent"
  | "other";

export type ToolCallEvent = Extract<SessionEvent, { type: "tool_call" }>;

/**
 * Leading identifier of a normalized name. Grok titles land as
 * `bash: ls d:/…` (kind + command in one string); matching the whole
 * string missed every known kind and dumped the run into `other`.
 */
function nameHead(name: string): string {
  return /^[a-z][a-z0-9_]*/.exec(name)?.[0] ?? name;
}

/** Map a normalized tool name to a display bucket. */
function classifyName(name: string): ToolActivityKind {
  if (!name) return "other";
  const key = nameHead(name);
  // `view image` / `view_image` is Codex's picture read — bucket it with reads
  // so the row says "Read · shot.png" instead of echoing the whole path.
  if (key === "read" || key.startsWith("read_") || key === "view" || key.startsWith("view_")) {
    return "read";
  }
  if (
    key === "edit" ||
    key === "write" ||
    key === "multi_edit" ||
    key === "apply_patch" ||
    key === "replace" ||
    key.startsWith("edit") ||
    key.startsWith("write") ||
    key.startsWith("patch") ||
    key.startsWith("change")
  ) {
    return key.startsWith("write") ? "write" : "edit";
  }
  if (
    key === "bash" ||
    key === "shell" ||
    key === "cmd" ||
    key === "powershell" ||
    key === "pwsh" ||
    key === "terminal" ||
    key.startsWith("exec") ||
    (key.startsWith("run") && !/agent|task/.test(key)) ||
    key.startsWith("command")
  ) {
    return "command";
  }
  if (
    key === "grep" ||
    key === "glob" ||
    key.startsWith("search") ||
    key.startsWith("find") ||
    key.startsWith("list")
  ) {
    return "search";
  }
  if (
    key === "web_fetch" ||
    key === "web_search" ||
    key.startsWith("web") ||
    key.startsWith("browser") ||
    key.startsWith("http")
  ) {
    return "web";
  }
  if (
    key === "task" ||
    key === "agent" ||
    key === "subagent" ||
    /(task|agent|delegate|spawn)/.test(key)
  ) {
    return "agent";
  }
  return "other";
}

/** Grok bash/etc. stamp identity in `rawInput.variant` (`{"variant":"Bash",…}`). */
function inputVariant(input: string | undefined): string {
  if (!input) return "";
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    if (typeof parsed.variant === "string" && parsed.variant.trim()) {
      return parsed.variant.trim();
    }
  } catch {
    const clipped = /"variant"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(input);
    if (clipped?.[1]?.trim()) return clipped[1].trim();
  }
  return "";
}

/** Stable bucket for a tool-call event (normalized name, title, then variant). */
export function classifyToolCall(event: ToolCallEvent): ToolActivityKind {
  // A shell payload remains a command even in legacy rows whose toolName was
  // previously polluted to `agent` by a title containing "subagent".
  if (looksLikeCommandExecutionInput(event.input)) return "command";
  const fromName = classifyName(normalizeToolName(event.toolName || event.title));
  if (fromName !== "other") return fromName;
  const variant = inputVariant(event.input);
  if (variant) {
    const fromVariant = classifyName(normalizeToolName(variant));
    if (fromVariant !== "other") return fromVariant;
  }
  return "other";
}

/** Claude-Code-style verb for the tool row: Read / Edited / Ran a command… */
export function toolKindVerb(kind: ToolActivityKind): string {
  switch (kind) {
    case "read":
      return "Read";
    case "edit":
      return "Edited";
    case "write":
      return "Wrote";
    case "command":
      return "Ran a command";
    case "search":
      return "Searched";
    case "web":
      return "Fetched";
    case "agent":
      return "Task";
    default:
      return "Tool";
  }
}

/**
 * Human-readable command/query text from a tool card's `input`.
 * Claude/Codex wrap the real command in JSON (`{"command": "…"}`); Grok and
 * some adapters send it as a plain string. Input is already clipped upstream.
 */
export function extractCommandText(event: ToolCallEvent): string {
  const input = (event.input ?? "").trim();
  if (!input) return "";
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    for (const key of [
      "command",
      "cmd",
      "script",
      "prompt",
      "pattern",
      "query",
      "path",
      "filePath",
      "file_path",
      "url",
    ]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    const values = Object.values(parsed).filter(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    );
    if (values.length === 1) return values[0]!.trim();
  } catch {
    // Not JSON, or JSON clipped mid-string upstream (`{"variant":"Bash","command":"powershell -NoProfi`).
    const clipped = /"(?:command|cmd|script|query|pattern|path|filePath|file_path|url)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(input);
    if (clipped?.[1]?.trim()) {
      return clipped[1].replace(/\\(["\\/])/g, "$1").replace(/\\[nrt]/g, " ").trim();
    }
  }
  return input.replace(/^\{|\}$/g, "").trim();
}

/**
 * Count changed lines from an edit/write `detail` that carries a unified diff
 * (Claude-Code-style "+27 −4"). Header lines (`---` / `+++`) are skipped.
 * Returns null when the detail holds no diff.
 */
export function extractDiffStats(
  detail: string | null | undefined,
): { add: number; del: number } | null {
  if (!detail) return null;
  let add = 0;
  let del = 0;
  for (const line of detail.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("+++") || trimmed.startsWith("---")) continue;
    if (trimmed.startsWith("+")) add += 1;
    else if (trimmed.startsWith("-")) del += 1;
  }
  if (add === 0 && del === 0) return null;
  return { add, del };
}

/** Basename of a tool path (`D:\\a\\b.ts` → `b.ts`). */
export function toolFileName(path: string | null | undefined): string {
  if (!path) return "";
  return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
}

export function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function clipTeaser(s: string, max = 72): string {
  const t = oneLine(s);
  if (!t) return "";
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * One-line subject for a tool row: filename, command, query, or title.
 * Matches the Clean View card teaser (verb lives separately).
 */
export function toolMainText(event: ToolCallEvent): string {
  const kind = classifyToolCall(event);
  const fileName = toolFileName(event.path);
  const commandText = extractCommandText(event);
  const titleText = event.title ? oneLine(String(event.title)) : "";
  if (kind === "read" || kind === "edit" || kind === "write") {
    return fileName || commandText || titleText;
  }
  if (kind === "command" || kind === "search" || kind === "web") {
    return commandText || titleText || fileName;
  }
  return titleText || fileName || commandText;
}

export type ActivityKindBucket = ToolActivityKind | "thought";

export type ActivityDetailItem = {
  event: SessionEvent;
  index: number;
};

export type ActivityKindGroup = {
  bucket: ActivityKindBucket;
  items: ActivityDetailItem[];
};

export type ActivitySummary = {
  title: string;
  /**
   * The title as tally segments in canonical order (a command sits before
   * reads whatever ran first), so the row can let a later segment travel right
   * when an earlier one is inserted — Rune's layout travel. Absent when the
   * title is not a tally (a live verb, "Thought").
   */
  segments?: ActivityTallySegment[];
  preview: string;
  /** Wall time of a finished run (`3m 33s`); empty while live or untimed. */
  elapsed?: string;
  /** Tool calls in the run that ended `failed` — shown in red, never only as color. */
  failed?: number;
  diff: { add: number; del: number } | null;
  /** Pictures read in this run — folded rows show tiny thumbnails (max 3). */
  images?: string[];
};

export function activityBucket(event: SessionEvent): ActivityKindBucket | null {
  if (event.type === "thought") return "thought";
  if (event.type === "tool_call") return classifyToolCall(event);
  return null;
}

export function isActivityEvent(event: SessionEvent): boolean {
  return activityBucket(event) != null;
}

export type ActivityClusterUnit =
  | { kind: "row"; key: string; event: SessionEvent; index: number }
  | { kind: "activity"; key: string; items: ActivityDetailItem[] }
;

export function isSubagentEvent(event: SessionEvent): boolean {
  return (
    event.type === "tool_call" &&
    isSubagentTool(event.toolName, event.title, event.input)
  );
}

/**
 * Keep the end nearest the original page. Live runs grow forward, earlier
 * pages grow backward, and a run spanning both keeps index zero.
 */
export function activityAnchorIndex(items: readonly { index: number }[], origin: number) {
  const first = items[0]!.index + origin;
  const last = items[items.length - 1]!.index + origin;
  return Math.max(first, Math.min(last, 0));
}

/**
 * Consecutive thought + tool_call runs become one activity fold.
 * Even the first step is a group, with a stable key as the live run grows.
 */
export function clusterActivityRuns(
  units: { key: string; event: SessionEvent; index: number }[],
  indexOrigin = 0,
): ActivityClusterUnit[] {
  const clustered: ActivityClusterUnit[] = [];
  let i = 0;
  while (i < units.length) {
    const unit = units[i]!;
    // Nested agents stay their own cards (Codeg agent-row): folding them
    // into a thought/read tally hides the fact that a subagent was spawned.
    if (!isActivityEvent(unit.event) || isSubagentEvent(unit.event)) {
      clustered.push({ kind: "row", ...unit });
      i += 1;
      continue;
    }
    const start = i;
    i += 1;
    while (
      i < units.length &&
      isActivityEvent(units[i]!.event) &&
      !isSubagentEvent(units[i]!.event)
    ) {
      i += 1;
    }
    const slice = units.slice(start, i);
    clustered.push({
      kind: "activity",
      key: `act-${activityAnchorIndex(slice, indexOrigin)}`,
      items: slice.map(({ event, index }) => ({ event, index })),
    });
  }
  return clustered;
}

/** Minimal unit shape needed to find the trailing run (no event payload). */
export type ActivityTailUnit = {
  kind: "row" | "activity" | "delivery" | "staff_task";
  key: string;
};

/** How long a newly started run waits before its live trace unfolds. */
export const LIVE_TRACE_AFTER_MS = 900;

/** Shared timing for the activity disclosure / live-trace fold. */
export const ACTIVITY_FOLD_MS = 260;

/**
 * Default detail-fold state for one activity run. Details stay closed while
 * the run is live and after it finishes; only an explicit user choice opens
 * them.
 */
export function activityFoldOpen(pinned: boolean | undefined): boolean {
  return pinned === true;
}

/**
 * Remaining startup grace for a live trace. A group already older than 900ms
 * (returning to a tab/window or draining a hidden-window backlog) returns 0,
 * so it renders on the first paint instead of unfolding later and moving the
 * transcript under the reader.
 */
export function liveTraceDelayMs(
  firstStepMs: number | null | undefined,
  now = Date.now(),
): number {
  if (firstStepMs == null || !Number.isFinite(firstStepMs)) return LIVE_TRACE_AFTER_MS;
  return Math.max(0, LIVE_TRACE_AFTER_MS - Math.max(0, now - firstStepMs));
}

/**
 * Key of the activity run at the very end of the rail, skipping delivery cards
 * and employee task cards anchored after it. Its time chart stays visible
 * between steps while the turn is running; the detail fold underneath stays
 * closed by default.
 */
export function tailActivityFoldKey(units: readonly ActivityTailUnit[]): string | null {
  for (let i = units.length - 1; i >= 0; i -= 1) {
    const unit = units[i];
    if (!unit || unit.kind === "delivery" || unit.kind === "staff_task") continue;
    return unit.kind === "activity" ? unit.key : null;
  }
  return null;
}

/** Consecutive same-kind runs (Read, Read, Edit → two groups). */
export function groupConsecutiveByKind(items: ActivityDetailItem[]): ActivityKindGroup[] {
  const groups: ActivityKindGroup[] = [];
  for (const item of items) {
    const bucket = activityBucket(item.event);
    if (!bucket) continue;
    const last = groups[groups.length - 1];
    if (last && last.bucket === bucket) last.items.push(item);
    else groups.push({ bucket, items: [item] });
  }
  return groups;
}

export function sumDiffStats(items: ActivityDetailItem[]): { add: number; del: number } | null {
  let add = 0;
  let del = 0;
  let any = false;
  for (const { event } of items) {
    if (event.type !== "tool_call") continue;
    const stats = extractDiffStats(event.detail);
    if (!stats) continue;
    any = true;
    add += stats.add;
    del += stats.del;
  }
  return any ? { add, del } : null;
}

function kindCountPhrase(bucket: ActivityKindBucket, count: number): string {
  switch (bucket) {
    case "thought":
      return count > 1 ? `Thought · ${count}` : "Thought";
    case "read":
      return `Read ${count} files`;
    case "edit":
      return `Edited ${count} files`;
    case "write":
      return `Wrote ${count} files`;
    case "command":
      return `Ran ${count} commands`;
    case "search":
      return `Searched ${count} times`;
    case "web":
      return `Fetched ${count} pages`;
    case "agent":
      return count === 1 ? "Task" : `${count} tasks`;
    default:
      return count === 1 ? "Tool" : `${count} tools`;
  }
}

/** Inline headline for a kind run: "Read foo.ts" / "Ran 3 commands". */
export function kindGroupTitle(group: ActivityKindGroup): string {
  const { bucket, items } = group;
  if (items.length === 1) {
    const event = items[0]!.event;
    if (event.type === "thought") return "Thought";
    if (event.type === "tool_call") {
      const verb = toolKindVerb(bucket === "thought" ? "other" : bucket);
      const main = toolMainText(event);
      return main ? `${verb} ${main}` : verb;
    }
  }
  return kindCountPhrase(bucket, items.length);
}

const IMAGE_HINT = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)\b/i;

/**
 * Unique image srcs read by the tools in `items` (collapsed-row thumbnails).
 *
 * Skips tools with no direct image path and no image-looking input: parsing
 * every shell command's JSON on each stream tick would make long runs crawl.
 */
function summaryImages(items: ActivityDetailItem[], max = 8): string[] {
  const srcs: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.event.type !== "tool_call") continue;
    const event = item.event;
    const direct = (event.images?.length ?? 0) > 0 || Boolean(event.path);
    if (!direct && !IMAGE_HINT.test(event.input ?? "")) continue;
    for (const src of collectToolImageSrcs(event)) {
      const key = src.replace(/\\/g, "/").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      srcs.push(src);
      if (srcs.length >= max) return srcs;
    }
  }
  return srcs;
}

export function summarizeKindGroup(group: ActivityKindGroup): ActivitySummary {
  const title = kindGroupTitle(group);
  let preview = "";
  if (group.items.length === 1 && group.items[0]!.event.type === "tool_call") {
    // Title already has verb+main; keep preview empty so the row stays one phrase.
    preview = "";
  } else if (group.bucket === "command" && group.items.length > 1) {
    const last = group.items[group.items.length - 1]!.event;
    if (last.type === "tool_call") preview = toolMainText(last);
  }
  return {
    title,
    preview,
    failed: countFailed(group.items),
    diff: sumDiffStats(group.items),
    images: summaryImages(group.items),
  };
}

/** Plural of `tallyWord` for counts above one (`3 commands`, `2 searches`). */
function tallyPlural(bucket: ActivityKindBucket): string {
  const word = tallyWord(bucket);
  return /(ch|sh|s|x)$/.test(word) ? `${word}es` : `${word}s`;
}

/** Short type word for the closed activity tally (`1 thought, 2 reads`). */
export function tallyWord(bucket: ActivityKindBucket): string {
  switch (bucket) {
    case "thought":
      return "thought";
    case "read":
      return "read";
    case "edit":
      return "edit";
    case "write":
      return "write";
    case "command":
      return "command";
    case "search":
      return "search";
    case "web":
      return "fetch";
    case "agent":
      return "task";
    default:
      return "tool";
  }
}

/**
 * Canonical order of the tally's segments. Not first-seen order: a group that
 * gains a command after six reads reads "1 command, 6 reads", and the read
 * segment travels right to make room (that motion is the point).
 */
const TALLY_ORDER: ActivityKindBucket[] = [
  "command",
  "read",
  "edit",
  "write",
  "search",
  "web",
  "agent",
  "thought",
  "other",
];

export type ActivityTallySegment = { key: ActivityKindBucket; count: number; text: string };

/** The tally as segments: how many of each kind, canonical order. */
export function tallySegments(items: ActivityDetailItem[]): ActivityTallySegment[] {
  const counts = new Map<ActivityKindBucket, number>();
  for (const item of items) {
    const bucket = activityBucket(item.event);
    if (!bucket) continue;
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  return TALLY_ORDER.filter((bucket) => counts.has(bucket)).map((bucket) => {
    const n = counts.get(bucket)!;
    return { key: bucket, count: n, text: `${n} ${n === 1 ? tallyWord(bucket) : tallyPlural(bucket)}` };
  });
}

/**
 * Closed-fold tally: how many times each kind ran, canonical order.
 * `1 command, 2 reads, 3 edits`
 */
export function formatActivityTally(items: ActivityDetailItem[]): string {
  return tallySegments(items)
    .map((segment) => segment.text)
    .join(", ");
}

/**
 * Headline for a consecutive thought/tool run.
 *
 * The title is always the count+type tally (`5 thoughts, 2 reads`), so the
 * panel reads as one group whether it is open or folded. While a step is
 * still streaming its one-line gist rides in the preview slot next to the
 * tally; once every card settles the preview clears and the group folds to
 * the tally alone.
 */
export function summarizeActivity(
  items: ActivityDetailItem[],
  opts?: { liveEvent?: SessionEvent | null; untilMs?: number; startedAtMs?: number },
): ActivitySummary {
  const live = opts?.liveEvent;
  const segments = tallySegments(items);
  const tally = segments.map((segment) => segment.text).join(", ");
  const tallyPart = segments.length > 0 ? { segments } : null;
  if (live?.type === "thought") {
    // The live thought is already represented in the chart above the tally.
    return {
      title: tally || "Thought",
      ...tallyPart,
      preview: "",
      diff: sumDiffStats(items),
      images: summaryImages(items),
    };
  }
  if (live?.type === "tool_call") {
    const verb = toolKindVerb(classifyToolCall(live));
    const main = toolMainText(live);
    return {
      title: tally || verb,
      ...tallyPart,
      preview: main ? `${verb} ${main}` : verb,
      diff: sumDiffStats(items),
      images: summaryImages(items),
    };
  }
  const span = activityTimeline(items, undefined, opts?.untilMs, opts?.startedAtMs);
  return {
    title: tally || "Activity",
    ...tallyPart,
    preview: "",
    elapsed: span && span.durationMs >= 1000 ? formatSpanDuration(span.durationMs) : "",
    failed: countFailed(items),
    diff: sumDiffStats(items),
    images: summaryImages(items),
  };
}

export type ActivitySpan = {
  bucket: ActivityKindBucket;
  /** ms from the run's first event. */
  start: number;
  end: number;
  failed: boolean;
  /** Still open (no terminal status yet). */
  open: boolean;
  event: SessionEvent;
};

/** A measured wait for model/service response, not a ping measurement. */
export type ActivityCommunicationSpan = {
  /** ms from the turn's send anchor. */
  start: number;
  end: number;
  reason: "send" | "tool";
  open: boolean;
};

/** Sub-100ms gaps are scheduling noise, not a visible communication phase. */
export const ACTIVITY_COMMUNICATION_MIN_MS = 100;

/**
 * Minimum visual share of the track for one step bar. Instant tools finish
 * inside the same millisecond (Write/search_replace land at 0–1 ms — measured
 * on real Grok transcripts), so an honest 0% width reads as "the step never
 * happened". Every span still draws a visible tick; the bar may extend a
 * hair past its true end, which is the standard time-chart trade.
 */
export const ACTIVITY_MIN_SPAN_PCT = 0.75;

type ActivityTimeSpan = Pick<ActivitySpan, "start" | "end">;

/** Track-share width of a span, clamped so instant steps stay visible. */
export function activitySpanWidthPct(span: ActivityTimeSpan, durationMs: number): number {
  const total = Math.max(durationMs, 1);
  const raw = ((span.end - span.start) / total) * 100;
  return Math.min(100, Math.max(raw, ACTIVITY_MIN_SPAN_PCT));
}

/**
 * Shared chart ruler (live and frozen). Bars grow left→right into this
 * window; only after the run outgrows it does the axis follow elapsed time
 * (relative compress). 10s filled too fast — a few tool calls later the
 * open thought was already glued to the right edge, which reads as
 * "growing from the right". Dropping the floor on the finished chart
 * stretched a 14s run across the full strip (ticks on a short axis).
 */
export const LIVE_AXIS_FLOOR_MS = 60_000;

/** Axis length for the trajectory chart. Floor keeps short runs from stretching. */
export function liveAxisMs(elapsedMs: number, floorMs = LIVE_AXIS_FLOOR_MS): number {
  return Math.max(elapsedMs, floorMs, 1);
}

/** Left/width on the track. Instant ticks stay inside; growing bars keep their start. */
export function activitySpanLayout(
  span: ActivityTimeSpan,
  axisMs: number,
): { leftPct: number; widthPct: number } {
  const widthPct = activitySpanWidthPct(span, axisMs);
  const startPct = (span.start / Math.max(axisMs, 1)) * 100;
  const leftPct = startPct + widthPct > 100 ? 100 - widthPct : startPct;
  return { leftPct, widthPct };
}

export type ActivityTimelineData = {
  durationMs: number;
  /** Buckets in first-seen order — the same order as the closed tally. */
  lanes: ActivityKindBucket[];
  spans: ActivitySpan[];
  /** Send/response and tool-return/response waits on the same ruler. */
  communication: ActivityCommunicationSpan[];
};

function eventMs(value: string | undefined): number | null {
  if (!value) return null;
  const ms = eventTimeMs(value);
  return Number.isFinite(ms) ? ms : null;
}

/** The user send anchor immediately before this activity run, if loaded. */
export function activityRunStartedMs(
  items: ActivityDetailItem[],
  events: readonly SessionEvent[],
  sessionId: string,
): number | undefined {
  const firstIndex = items[0]?.index;
  if (firstIndex == null) return undefined;
  for (let i = Math.min(firstIndex - 1, events.length - 1); i >= 0; i -= 1) {
    const event = events[i];
    if (!event || event.sessionId !== sessionId) continue;
    if (event.type === "user_message") {
      return eventMs(event.sentAt ?? event.createdAt) ?? undefined;
    }
    // Agent re-entry starts after the Reply that closed the previous segment,
    // not after the original user prompt (which can be hours old).
    if (event.type === "assistant_message") {
      return eventMs(event.endedAt ?? event.createdAt) ?? undefined;
    }
  }
  return undefined;
}

/**
 * Wall time of the first same-session event after this run (usually the
 * Reply that closed it). Thought cards already count that gap as duration;
 * the fold elapsed / historical chart must use the same close, because a
 * trailing thought often has no `endedAt` (turn/complete stamps only the
 * last card, which is the Reply).
 */
export function activityRunUntilMs(
  items: ActivityDetailItem[],
  events: readonly SessionEvent[],
  sessionId: string,
): number | undefined {
  const last = items[items.length - 1];
  if (!last) return undefined;
  for (let j = last.index + 1; j < events.length; j++) {
    const n = events[j]!;
    if (n.sessionId !== sessionId) continue;
    if (
      n.type === "thought" ||
      n.type === "assistant_message" ||
      n.type === "tool_call" ||
      n.type === "user_message"
    ) {
      return eventMs(n.createdAt) ?? undefined;
    }
  }
  return undefined;
}

/**
 * Time layout of one thought/tool run for the trajectory strip.
 *
 * Live and historical charts share occupancy: a step holds the track from
 * when it started until the next step starts. The last step grows to `now`
 * while live, or to `untilMs` (the Reply that closed the run) once frozen.
 * Grok writes/searches often land at 0–1 ms of wall time, so honest
 * `completedAt` would turn every tool into a tick and only thought would
 * appear to grow — then the finished chart would snap back to those ticks
 * on a short axis that fills the strip. One formula keeps the freeze-frame
 * identical to the last live frame. `own` is only the last-resort end when
 * there is no next step, no clock, and no closer. Null when the run carries
 * no usable times.
 */
export function activityTimeline(
  items: ActivityDetailItem[],
  nowMs?: number,
  untilMs?: number,
  startedAtMs?: number,
): ActivityTimelineData | null {
  const starts = items.map((item) => eventMs(item.event.createdAt));
  const first = starts.find((ms): ms is number => ms != null);
  if (first == null) return null;
  const origin = startedAtMs != null && startedAtMs < first ? startedAtMs : first;
  // Next known start per step, filled back to front so the run stays O(n).
  const nextStart: (number | null)[] = new Array(items.length).fill(null);
  for (let i = items.length - 2; i >= 0; i -= 1) nextStart[i] = starts[i + 1]! ?? nextStart[i + 1];
  const lanes: ActivityKindBucket[] = [];
  const spans: ActivitySpan[] = [];
  const rawCommunication: ActivityCommunicationSpan[] = [];
  let last = first;
  if (first - origin >= ACTIVITY_COMMUNICATION_MIN_MS) {
    rawCommunication.push({ start: 0, end: first - origin, reason: "send", open: false });
  }
  items.forEach((item, i) => {
    const bucket = activityBucket(item.event);
    const start = starts[i];
    if (!bucket || start == null) return;
    if (!lanes.includes(bucket)) lanes.push(bucket);
    const ev = item.event;
    const status = ev.type === "tool_call" ? String(ev.status ?? "") : "";
    const own =
      ev.type === "tool_call"
        ? eventMs(ev.completedAt)
        : ev.type === "thought"
          ? eventMs(ev.endedAt)
          : null;
    const next = nextStart[i];
    const live = nowMs != null;
    const liveTail = live && next == null;
    const open =
      ev.type === "tool_call"
        ? isToolInProgress(status) || (liveTail && status !== "failed")
        : ev.type === "thought" && own == null && liveTail;
    // Occupancy for every chart: hold until the next step, else the live
    // clock, else the Reply that closed the run, else the own stamp.
    let end = next ?? nowMs ?? untilMs ?? own ?? start;
    if (end < start) end = start;
    last = Math.max(last, end);
    if (ev.type === "tool_call" && own != null && !isToolInProgress(status)) {
      const waitEnd = next ?? nowMs ?? untilMs;
      if (waitEnd != null && waitEnd - own >= ACTIVITY_COMMUNICATION_MIN_MS) {
        rawCommunication.push({
          start: own - origin,
          end: waitEnd - origin,
          reason: "tool",
          open: nowMs != null && next == null && untilMs == null,
        });
        last = Math.max(last, waitEnd);
      }
    }
    spans.push({ bucket, start: start - origin, end: end - origin, failed: status === "failed", open, event: ev });
  });
  if (spans.length === 0) return null;
  rawCommunication.sort((a, b) => a.start - b.start || a.end - b.end);
  const communication: ActivityCommunicationSpan[] = [];
  for (const span of rawCommunication) {
    const prev = communication[communication.length - 1];
    if (prev && span.start <= prev.end + 1) {
      prev.end = Math.max(prev.end, span.end);
      prev.open = prev.open || span.open;
    } else {
      communication.push({ ...span });
    }
  }
  return { durationMs: last - origin, lanes, spans, communication };
}

export function countFailed(items: ActivityDetailItem[]): number {
  let n = 0;
  for (const item of items) {
    if (item.event.type === "tool_call" && item.event.status === "failed") n += 1;
  }
  return n;
}

/** Only completed replies with evidence from this very turn show wall time.
 * Keep durationMs (generation time) unchanged for streaming, tokens and cost. */
export function replyTiming(events: readonly SessionEvent[], index: number) {
  const reply = events[index];
  if (reply?.type !== "assistant_message") return null;
  const generated = reply.turnStats?.durationMs ?? reply.durationMs;
  if (generated == null || !Number.isFinite(generated) || generated < 0) return null;
  const first = reply.turnStats?.ttftMs;
  if (first != null && Number.isFinite(first) && first >= 0) {
    return { generated, elapsed: generated + first };
  }
  const ended = eventTimeMs(reply.endedAt ?? "");
  const created = eventTimeMs(reply.createdAt);
  if (ended >= created) {
    for (let i = index - 1; i >= 0; i--) {
      const item = events[i]!;
      if (item.sessionId !== reply.sessionId) continue;
      // A later re-entry doesn't belong to an already closed turn.
      if (item.type === "assistant_message" && item.endedAt) break;
      if (item.type !== "user_message") continue;
      const sent = eventTimeMs(item.sentAt ?? "");
      if (!item.synthetic && sent <= created && ended - sent >= generated) {
        return { generated, elapsed: ended - sent };
      }
      break;
    }
  }
  return { generated, elapsed: null };
}

export function formatReplyDuration(ms: number) {
  if (ms < 100) return "<0.1s";
  return ms < 60_000 ? (ms / 1000).toFixed(1) + "s" : formatStepDuration(ms);
}

/** One step's time: `0.4s`, `3.2s` under ten seconds, then the run format. */
export function formatStepDuration(ms: number): string {
  if (ms < 10_000) return `${Math.max(0.1, Math.round(ms / 100) / 10)}s`;
  return formatSpanDuration(ms);
}

/** `48s` under a minute, `2m 10s` after — same unit style as `Thought · 17s`. */
export function formatSpanDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${m}m ${rest}s` : `${m}m`;
}
