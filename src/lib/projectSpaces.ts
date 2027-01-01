import type { BridgeSelection } from "./api";
import type { Session } from "./types";
import { shelfActivity, urgentActivity, type ShelfActivity } from "./shelfActivity";

export type Space = {
  id: string;
  projectId: string;
  name: string;
  slug: string;
  order: number;
  archived: boolean;
  instructions: string;
  instructionFile?: string | null;
  focusPaths: string[];
  referenceFiles: string[];
  defaultAgentId: string | null;
  defaultModel: string | null;
  defaultEffortId: string | null;
  defaultEffort: number | null;
  bridge: BridgeSelection | null;
  skillOverrides: Record<string, boolean>;
  mcpOverrides: Record<string, boolean>;
  skipProjectMemory: boolean;
  memoryTokens: number;
};

export type SpaceBook = {
  version: 1;
  revision: number;
  projectId: string;
  spaces: Space[];
  members: Record<string, string>;
};

export type SpaceMutation =
  | { kind: "save"; space: Space; sessionId?: string }
  | { kind: "move"; sessionId: string; spaceId: string | null }
  | { kind: "reorder"; ids: string[] };

export const emptySpace = (projectId: string): Space => ({
  projectId, id: "", name: "", slug: "", order: 0, archived: false, instructions: "",
  focusPaths: [], referenceFiles: [], defaultAgentId: null, defaultModel: null,
  defaultEffortId: null, defaultEffort: null, bridge: null, skillOverrides: {}, mcpOverrides: {},
  skipProjectMemory: false, memoryTokens: 2000,
});

export function orderedSpaces(book?: SpaceBook): Space[] {
  return book?.spaces.filter(s => s.projectId === book.projectId && !s.archived)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)) ?? [];
}

export function spaceIdFor(book: SpaceBook, row: Session): string | null {
  if (book.projectId !== row.projectId) return null;
  for (const key of [row.id, row.parentSessionId, row.lineage?.parentSessionId, row.lineage?.rootSessionId]) {
    if (!key || !Object.prototype.hasOwnProperty.call(book.members, key)) continue;
    const id = book.members[key];
    return book.spaces.some(s => s.id === id && !s.archived && s.projectId === book.projectId) ? id ?? null : null;
  }
  return null;
}

export function reflectSpaces(rows: Session[], book: SpaceBook): Session[] {
  let changed = false;
  const next = rows.map(row => {
    if (row.projectId !== book.projectId) return row;
    const id = spaceIdFor(book, row);
    if ((row.spaceId ?? null) === id) return row;
    changed = true;
    return { ...row, spaceId: id };
  });
  return changed ? next : rows;
}

export type SpaceSlice = {
  space: Space | null;
  sessions: Session[];
  workers: Session[];
  status: ShelfActivity | null;
};

/** Partition already filtered rows. A library project must never gain hidden siblings
 * just because one of its temporary conversations has a group. */
export function spaceSlices(
  book: SpaceBook, sessions: readonly Session[], workers: readonly Session[],
  attention: ReadonlySet<string>, unread: ReadonlySet<string>, omitEmpty: boolean,
): SpaceSlice[] {
  const make = (space: Space | null): SpaceSlice => ({ space, sessions: [], workers: [], status: null });
  const groups = new Map(orderedSpaces(book).map(s => [s.id, make(s)]));
  const direct = make(null);
  const assign = (row: Session, type: "sessions" | "workers") => {
    if (row.projectId !== book.projectId) return;
    const slice = groups.get(spaceIdFor(book, row) ?? "") ?? direct;
    slice[type].push(row);
    slice.status = urgentActivity(slice.status, shelfActivity(row, attention.has(row.id), unread.has(row.id)));
  };
  sessions.forEach(row => assign(row, "sessions"));
  workers.forEach(row => assign(row, "workers"));
  return [...groups.values(), direct].filter(s =>
    (s.space && !omitEmpty) || s.sessions.length || (!omitEmpty && s.workers.some(w =>
      attention.has(w.id) || w.status === "starting" || w.status === "running")));
}

export const spaceKey = (space: Space) => space.projectId + "/" + space.id;
export function parseSpaceFolds(raw: string | null): Set<string> {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(value)) return new Set(value.filter(k => typeof k === "string" && k.includes("/")));
  } catch { /* local UI preferences are optional */ }
  return new Set();
}
