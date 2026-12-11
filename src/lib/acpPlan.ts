import { getSessionUpdate, getSessionUpdateKind } from "./acpTranscript";

/**
 * ACP `sessionUpdate: "plan"` entry — agent-maintained task list for the turn.
 * Full-replace semantics: each update is the entire table, not a delta.
 */
export type PlanEntry = {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "high" | "medium" | "low";
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function normalizeStatus(raw: unknown): PlanEntry["status"] {
  const s = typeof raw === "string" ? raw.trim().toLowerCase().replace(/-/g, "_") : "";
  if (s === "in_progress" || s === "inprogress" || s === "doing" || s === "active") {
    return "in_progress";
  }
  if (s === "completed" || s === "complete" || s === "done" || s === "finished") {
    return "completed";
  }
  return "pending";
}

function normalizePriority(raw: unknown): PlanEntry["priority"] | undefined {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (s === "high" || s === "medium" || s === "low") return s;
  return undefined;
}

/**
 * Windows-1252 (CP1252) reverse map for the 27 code points that differ from
 * ISO-8859-1 in the `0x80..0x9F` byte range. Upstream agent tool-call
 * serializers (e.g. Grok Build `plan` / todo entries) occasionally decode
 * UTF-8 bytes as CP1252/Latin-1 and re-encode as UTF-8 (`用` -> `ç”¨`,
 * `，` -> `ï¼Œ`, `、` -> `ã€ `).
 */
const CP1252_TO_BYTE: ReadonlyMap<number, number> = new Map([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
]);

const CJK_OR_FULLWIDTH = /[\u3000-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", { fatal: true });

/**
 * Repair UTF-8 text that was mistakenly decoded as Latin-1 / CP1252 and
 * re-encoded as UTF-8. Strictly guarded: returns `text` unchanged unless every
 * character maps cleanly to a CP1252 byte, strict UTF-8 decoding succeeds with
 * a shorter result, and the repaired string contains CJK / fullwidth characters
 * (so valid English / European Latin text is never altered).
 */
export function repairUtf8Mojibake(text: string): string {
  if (!text || CJK_OR_FULLWIDTH.test(text)) return text;
  let hasLeadByte = false;
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const cp = text.charCodeAt(i);
    let b: number | undefined;
    if (cp <= 0xff) {
      b = cp;
    } else {
      b = CP1252_TO_BYTE.get(cp);
    }
    if (b === undefined) return text;
    if (b >= 0xc2) hasLeadByte = true;
    bytes[i] = b;
  }
  if (!hasLeadByte) return text;
  try {
    const decoded = UTF8_STRICT_DECODER.decode(bytes);
    if (decoded.length < text.length && CJK_OR_FULLWIDTH.test(decoded)) {
      return decoded;
    }
  } catch {
    /* not valid UTF-8 — keep original */
  }
  return text;
}

/**
 * Parse `plan` from an ACP session/update payload.
 * Returns `null` when this update is not a plan (same contract as
 * `parseAvailableCommandsUpdate`). Returns `[]` for an empty plan wipe.
 */
export function parseAcpPlanUpdate(data: unknown): PlanEntry[] | null {
  const update = getSessionUpdate(data);
  if (!update) return null;
  const kind = getSessionUpdateKind(update);
  if (kind !== "plan" && kind !== "plan_update") {
    return null;
  }
  const raw =
    update.entries ??
    update.plan ??
    update.items ??
    update.tasks;
  if (!Array.isArray(raw)) return [];
  const out: PlanEntry[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawContent =
      (typeof rec.content === "string" && rec.content.trim()) ||
      (typeof rec.text === "string" && rec.text.trim()) ||
      (typeof rec.title === "string" && rec.title.trim()) ||
      (typeof rec.description === "string" && rec.description.trim()) ||
      "";
    const content = repairUtf8Mojibake(rawContent);
    if (!content) continue;
    const entry: PlanEntry = {
      content,
      status: normalizeStatus(rec.status ?? rec.state),
    };
    const priority = normalizePriority(rec.priority);
    if (priority) entry.priority = priority;
    out.push(entry);
  }
  return out;
}
