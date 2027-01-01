import type { SubagentMentionBinding } from "./delegate";
import type { ImageAttachment, ImageMark } from "./imageAttachments";

const stringField = (value: unknown) => typeof value === "string" ? value : null;

/** Draft pills also have a DOM uid. A sent message stores only its routing
 * choice, so a round trip through the transcript must not require that uid. */
export function promptTarget(raw: unknown): SubagentMentionBinding | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const alias = stringField(row.alias);
  const agentId = stringField(row.agentId);
  const agentLabel = stringField(row.agentLabel);
  if (!alias || !agentId || !agentLabel) return null;
  return {
    alias, agentId, agentLabel, modelId: stringField(row.modelId),
    modelLabel: stringField(row.modelLabel), sourceLabel: stringField(row.sourceLabel),
  };
}

export function visiblePaths(raw: unknown, text: string): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === "string" && !!v && text.includes(v)))];
}

function validMark(item: unknown): item is ImageMark {
  if (!item || typeof item !== "object") return false;
  const m = item as Record<string, unknown>;
  return typeof m.id === "string" && typeof m.comment === "string" &&
    Number.isFinite(m.nx) && Number.isFinite(m.ny) &&
    (m.kind === "point" || (m.kind === "rect" && Number.isFinite(m.nw) && Number.isFinite(m.nh)));
}

export function cleanImages(raw: unknown): ImageAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ImageAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = stringField(row.id);
    const path = stringField(row.path);
    const name = stringField(row.name);
    const mimeType = stringField(row.mimeType);
    if (!id || !path || !name || !mimeType) continue;
    const marks = Array.isArray(row.marks) ? row.marks.filter(validMark) : [];
    out.push({ id, path, name, mimeType, marks });
  }
  return out;
}
