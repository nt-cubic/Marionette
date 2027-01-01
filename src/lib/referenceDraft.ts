import type { ReferencePart, SessionReferenceSnapshot } from "./sessionReference";

/** Hard cap of chips per composer; keeps the send payload bounded in number too. */
export const SESSION_REFERENCE_MAX_CHIPS = 8;

export type SessionReferenceTarget = {
  sessionId: string;
  projectId?: string | null;
  agentId?: string | null;
  label?: string | null;
};

export type SessionReferenceChipError =
  | "desktop_required"
  | "not_found"
  | "read_failed"
  | "empty"
  | "needs_reload";

export type SessionReferenceChipState = {
  target: SessionReferenceTarget;
  status: "loading" | "ready" | "error";
  snapshot: ReferenceExcerpt | null;
  error: SessionReferenceChipError | null;
  errorDetail: string | null;
};

// Preserve exactly the quoted text plus display metadata. The source turns
// and tool outcomes duplicate the excerpt and must not fill draft storage.
type ReferenceExcerpt = Pick<SessionReferenceSnapshot, "sessionId" | "text" | "preview"> & {
  metadata: Pick<SessionReferenceSnapshot["metadata"], "label">;
  truncation: Pick<SessionReferenceSnapshot["truncation"], "bytes" | "truncated" | "turnsKept" | "toolOutcomesKept">;
};

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export function cleanId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SESSION_ID_RE.test(trimmed) ? trimmed : null;
}

export function cleanOptional(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

/** Validate/normalize a paste, drop or event payload. */
export function normalizeSessionReferenceTarget(input: unknown): SessionReferenceTarget | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const sessionId = cleanId(record.sessionId ?? record.id);
  if (!sessionId) return null;
  return {
    sessionId,
    projectId: cleanId(record.projectId),
    agentId: cleanOptional(record.agentId, 120),
    label: cleanOptional(record.label, 160),
  };
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/** Older drafts or malformed display hints still have an exact text view.
 * Never re-read later messages merely to rebuild a preview. */
function restorePreview(raw: unknown, length: number): ReferencePart[] | undefined {
  if (!Array.isArray(raw) || raw.length > 81 || !raw.length) return;
  const parts: ReferencePart[] = [];
  let end = 0;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") return;
    const { kind, from, to, time } = entry as ReferencePart;
    if (!["initial", "earliest", "question", "answer", "tool", "outside"].includes(kind)
      || !Number.isInteger(from) || !Number.isInteger(to)
      || from < end || to <= from || to > length) return;
    parts.push({ kind, from, to, ...(typeof time === "string" ? { time: time.slice(0, 40) } : {}) });
    end = to;
  }
  return parts;
}

/** A crash during a read cannot restore its promise. Keep the user's explicit
 * choice but never load a new snapshot, or send without it, on their behalf. */
export function draftReferences(raw: unknown): SessionReferenceChipState[] {
  if (!Array.isArray(raw)) return [];
  const out: SessionReferenceChipState[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, SESSION_REFERENCE_MAX_CHIPS)) {
    if (!item || typeof item !== "object") continue;
    const { target: original, status, snapshot } = item as Partial<SessionReferenceChipState>;
    const target = normalizeSessionReferenceTarget(original);
    if (!target || seen.has(target.sessionId)) continue;
    seen.add(target.sessionId);
    if (status === "ready" && snapshot?.sessionId === target.sessionId
        && typeof snapshot.text === "string" && snapshot.text.trim() && snapshot.text.length <= 32768) {
      const { text, sessionId, truncation } = snapshot;
      const label = cleanOptional(snapshot.metadata?.label, 160) || target.label || sessionId;
      out.push({ target, status: "ready", error: null, errorDetail: null, snapshot: {
        sessionId, text, metadata: { label }, preview: restorePreview(snapshot.preview, text.length),
        truncation: {
          bytes: new TextEncoder().encode(text).length, truncated: truncation?.truncated === true,
          turnsKept: count(truncation?.turnsKept), toolOutcomesKept: count(truncation?.toolOutcomesKept),
        },
      } });
    } else {
      out.push({ target, status: "error", snapshot: null, error: "needs_reload", errorDetail: null });
    }
  }
  return out;
}

export function readyReference(chip: SessionReferenceChipState) {
  return chip.status === "ready" && !!chip.snapshot?.text.trim()
    && chip.snapshot.sessionId === chip.target.sessionId;
}
