import { t } from "./i18n";
import type { SessionEvent } from "./types";

type Obj = Record<string, unknown>;
export type CompactionState = {
  id?: string;
  status: "in_progress" | "completed" | "failed" | "cancelled" | "unknown";
  trigger: "manual" | "auto" | "unknown";
  tokensBefore?: number;
  tokensAfter?: number;
  error?: string;
};

export type CompactionMarker = {
  state: CompactionState;
  summary: string;
  chunk: boolean;
};

const record = (v: unknown): Obj | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Obj : undefined;
const label = (v: unknown) => typeof v === "string" ? v.trim() || undefined : undefined;
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;

function statusOf(value: unknown): CompactionState["status"] {
  switch (value) {
    case "running": case "started": case "in_progress": return "in_progress";
    case "completed": case "success": return "completed";
    case "failed": case "error": return "failed";
    case "canceled": case "cancelled": return "cancelled";
    default: return "unknown";
  }
}

function blockText(v: unknown): string {
  if (typeof v === "string") return v;
  const block = record(v);
  return block?.type === "text" && typeof block.text === "string" ? block.text : "";
}

/** ACP summary deltas carry significant spaces. A final summary is a snapshot. */
export function parseCompactionUpdate(update: Obj): CompactionMarker | null {
  const kind = String(update.sessionUpdate ?? update.type ?? update.kind ?? "").toLowerCase();
  const meta = record(update._meta) ?? record(update.meta);
  const nested = record(meta?.compaction) ?? record(meta?.contextCompaction)
    ?? record(update.compaction) ?? record(update.contextCompaction);
  if (!nested && !kind.includes("compact")) return null;

  const chunk = kind === "compaction_summary_chunk";
  const id = label(nested?.compactionId) ?? label(nested?.id) ?? label(update.compactionId);
  const body = nested?.summary ?? update.summary;
  const summary = chunk ? blockText(update.content)
    : (Array.isArray(body) ? body.map(blockText).filter(Boolean).join("\n") : blockText(body)).trim()
      || label(update.message) || label(update.text) || "";
  if (chunk && (!id || !summary)) return null;
  const trigger = String(nested?.trigger ?? nested?.source ?? nested?.reason
    ?? update.trigger ?? meta?.trigger ?? kind);
  const error = label(nested?.error) ?? label(update.error);
  const status = nested?.status ?? update.status;
  const phase = statusOf(status);
  return {
    chunk, summary,
    state: {
      id,
      trigger: /manual|user|command|slash/i.test(trigger) ? "manual"
        : /auto|threshold|limit|window/i.test(trigger) ? "auto" : "unknown",
      status: chunk ? "in_progress" : phase === "cancelled" ? phase : error ? "failed"
        : status == null && summary ? "completed" : phase,
      tokensBefore: count(nested?.tokensBefore ?? update.tokensBefore ?? meta?.tokensBefore),
      tokensAfter: count(nested?.tokensAfter ?? update.tokensAfter ?? meta?.tokensAfter),
      error,
    },
  };
}

/** Old files are snapshots. A saved "running" marker has no proof of liveness. */
export function readCompactionState(raw: unknown): CompactionState | undefined {
  const v = record(raw);
  if (!v || typeof v.status !== "string" || typeof v.trigger !== "string") return;
  const status = statusOf(v.status);
  return {
    id: label(v.id),
    status: status === "in_progress" ? "unknown" : status,
    trigger: v.trigger === "manual" || v.trigger === "auto" ? v.trigger : "unknown",
    tokensBefore: count(v.tokensBefore),
    tokensAfter: count(v.tokensAfter),
    error: label(v.error),
  };
}

export function compactionTitle(state: CompactionState, live = true): string {
  const status = !live && state.status === "in_progress" ? "unknown" : state.status;
  const title = status === "completed" ? t("transcript.compaction")
    : status === "in_progress" ? t("transcript.compacting")
    : status === "failed" ? t("transcript.compactFailed")
    : status === "cancelled" ? t("transcript.compactCancelled")
    : t("transcript.compactUnconfirmed");
  const trigger = state.trigger === "manual" ? t("transcript.compactionManual")
    : state.trigger === "auto" ? t("transcript.compactionAuto") : "";
  const before = state.tokensBefore?.toLocaleString("en-US");
  const after = state.tokensAfter?.toLocaleString("en-US");
  const sizes = before && after ? `${before} → ${after} tokens`
    : before ? t("transcript.compactBefore", { count: before })
    : after ? t("transcript.compactAfter", { count: after }) : "";
  return [title, trigger, sizes].filter(Boolean).join(" · ");
}

export function compactionText(state: CompactionState, summary: string): string {
  return [`**${compactionTitle(state)}**`, state.error, summary].filter(Boolean).join("\n\n");
}

type Notice = Extract<SessionEvent, { type: "notice" }>;

/** Only patch the same operation in this turn, even across intervening tool output. */
export function applyCompaction(events: SessionEvent[], sessionId: string, marker: CompactionMarker): SessionEvent[] {
  let { state, summary } = marker;
  let previous: Notice | undefined;
  let index = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const row = events[i]!;
    if (row.sessionId !== sessionId) continue;
    if (row.type === "user_message") break;
    if (row.type !== "notice" || !row.compaction || row.compaction.id !== state.id) continue;
    const old = row.compaction;
    const closed = old.status !== "in_progress" && old.status !== "unknown";
    if (closed && !state.id) {
      // A legacy provider may replay an identical snapshot on session_info_update.
      if (i === events.length - 1 && row.text === compactionText(state, summary)) return events;
      break;
    }
    if (closed && state.status !== old.status) return events;
    index = i;
    previous = row;
    state = {
      ...state,
      trigger: state.trigger === "unknown" ? old.trigger : state.trigger,
      tokensBefore: state.tokensBefore ?? old.tokensBefore,
      tokensAfter: state.tokensAfter ?? old.tokensAfter,
      error: state.error ?? old.error,
    };
    summary = marker.chunk ? row.description + summary : summary || row.description;
    break;
  }
  const text = compactionText(state, summary);
  if (previous?.text === text && previous.description === summary) return events;
  const next: Notice = {
    type: "notice", sessionId, text,
    compaction: state, title: compactionTitle(state), description: summary,
    severity: state.status === "failed" ? "warning" : "info",
    createdAt: previous?.createdAt ?? new Date().toISOString(),
  };
  if (index < 0) return [...events, next];
  const result = [...events];
  result[index] = next;
  return result;
}
