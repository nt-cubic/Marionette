/**
 * Rebindable global shortcuts (plan-t3code-adoption 4C).
 *
 * A small registry of the window-level chords App listens for, with
 * per-user overrides in localStorage. Recording rejects bare keys and
 * conflicts, naming the command that already owns the chord.
 *
 * Regression: `npx tsx scripts/verify-prompt-draft-history.mts`.
 */

export type KeybindingId =
  | "palette"
  | "settings"
  | "find"
  | "newChat"
  | "closeTab"
  | "reopenTab"
  | "nextTab"
  | "prevTab"
  | "prevNeedsYou"
  | "nextNeedsYou"
  | "prevPrompt"
  | "nextPrompt"
  | "jumpMessage";

export type KeybindingGroup = "general" | "tabs" | "navigate";

export type KeybindingDef = {
  id: KeybindingId;
  defaultChord: string;
  /** i18n key describing the command (also used in conflict messages). */
  labelKey: string;
  group: KeybindingGroup;
};

export const KEYBINDING_DEFS: readonly KeybindingDef[] = [
  { id: "palette", defaultChord: "Ctrl+K", labelKey: "capture.conflict.palette", group: "general" },
  { id: "settings", defaultChord: "Ctrl+,", labelKey: "palette.openSettings", group: "general" },
  { id: "find", defaultChord: "Ctrl+F", labelKey: "capture.conflict.find", group: "general" },
  { id: "newChat", defaultChord: "Ctrl+T", labelKey: "capture.conflict.newChat", group: "tabs" },
  { id: "closeTab", defaultChord: "Ctrl+W", labelKey: "capture.conflict.closeTab", group: "tabs" },
  { id: "reopenTab", defaultChord: "Ctrl+Shift+T", labelKey: "capture.conflict.reopenTab", group: "tabs" },
  { id: "nextTab", defaultChord: "Ctrl+Tab", labelKey: "capture.conflict.nextTab", group: "tabs" },
  { id: "prevTab", defaultChord: "Ctrl+Shift+Tab", labelKey: "capture.conflict.prevTab", group: "tabs" },
  { id: "prevNeedsYou", defaultChord: "Ctrl+Alt+ArrowUp", labelKey: "nav.prevNeedsYou", group: "navigate" },
  { id: "nextNeedsYou", defaultChord: "Ctrl+Alt+ArrowDown", labelKey: "nav.nextNeedsYou", group: "navigate" },
  { id: "prevPrompt", defaultChord: "Ctrl+Alt+ArrowLeft", labelKey: "nav.prevPrompt", group: "navigate" },
  { id: "nextPrompt", defaultChord: "Ctrl+Alt+ArrowRight", labelKey: "nav.nextPrompt", group: "navigate" },
  { id: "jumpMessage", defaultChord: "Ctrl+Alt+J", labelKey: "nav.jumpToMessage", group: "navigate" },
];

const STORAGE_KEY = "marionette-keybindings:v1";

export type KeybindingOverrides = Partial<Record<KeybindingId, string>>;

const MOD_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;
const MOD_ALIASES: Record<string, (typeof MOD_ORDER)[number]> = {
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  win: "Meta",
};

const KEY_ALIASES: Record<string, string> = {
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  enter: "Enter",
  return: "Enter",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  up: "ArrowUp",
  arrowup: "ArrowUp",
  down: "ArrowDown",
  arrowdown: "ArrowDown",
  left: "ArrowLeft",
  arrowleft: "ArrowLeft",
  right: "ArrowRight",
  arrowright: "ArrowRight",
  comma: ",",
  period: ".",
  slash: "/",
};

function normalizeKeyToken(raw: string): string | null {
  const token = raw.trim();
  if (!token) return null;
  const lower = token.toLowerCase();
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower]!;
  if (/^f([1-9]|1[0-2])$/i.test(token)) return token.toUpperCase();
  // Punctuation like , . / ; ' [ ] - = ` use the raw single character.
  if (token.length === 1) {
    if (/^[a-z]$/i.test(token)) return token.toUpperCase();
    return token;
  }
  return null;
}

/** Canonicalize a chord like "shift+ctrl+t" -> "Ctrl+Shift+T"; null if unusable. */
export function normalizeChord(chord: string): string | null {
  const parts = chord.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const mods = new Set<string>();
  let key: string | null = null;
  for (const part of parts) {
    const mod = MOD_ALIASES[part.toLowerCase()];
    if (mod) {
      mods.add(mod);
      continue;
    }
    if (key != null) return null; // two non-modifier keys
    key = normalizeKeyToken(part);
    if (!key) return null;
  }
  if (!key) return null;
  const ordered = MOD_ORDER.filter((mod) => mods.has(mod));
  return [...ordered, key].join("+");
}

/** A chord is safe to bind globally only with Ctrl/Alt/Meta (or a function key). */
export function isUsableGlobalChord(chord: string): boolean {
  const normalized = normalizeChord(chord);
  if (!normalized) return false;
  const parts = normalized.split("+");
  const key = parts[parts.length - 1] ?? "";
  const hasStrongModifier = parts.slice(0, -1).some((mod) => mod === "Ctrl" || mod === "Alt" || mod === "Meta");
  return hasStrongModifier || /^F([1-9]|1[0-2])$/.test(key);
}

export function parseChord(chord: string): { mods: Set<string>; key: string } | null {
  const normalized = normalizeChord(chord);
  if (!normalized) return null;
  const parts = normalized.split("+");
  const key = parts.pop()!;
  return { mods: new Set(parts), key };
}

export type ChordEventLike = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

export function chordFromEvent(event: ChordEventLike): string | null {
  if (["Control", "Shift", "Alt", "Meta", "OS", "CapsLock"].includes(event.key)) return null;
  const rawKey = event.key;
  let key: string | null = null;
  if (rawKey === " " || rawKey === "Spacebar") key = "Space";
  else if (rawKey.length === 1) key = /^[a-z]$/i.test(rawKey) ? rawKey.toUpperCase() : rawKey;
  else key = normalizeKeyToken(rawKey);
  if (!key) return null;
  const mods: string[] = [];
  if (event.ctrlKey) mods.push("Ctrl");
  if (event.altKey) mods.push("Alt");
  if (event.shiftKey) mods.push("Shift");
  if (event.metaKey) mods.push("Meta");
  return [...mods, key].join("+");
}

export function chordMatchesEvent(chord: string, event: ChordEventLike): boolean {
  const parsed = parseChord(chord);
  if (!parsed) return false;
  if (event.ctrlKey !== parsed.mods.has("Ctrl")) return false;
  if (event.altKey !== parsed.mods.has("Alt")) return false;
  if (event.shiftKey !== parsed.mods.has("Shift")) return false;
  if (event.metaKey !== parsed.mods.has("Meta")) return false;
  return chordFromEvent(event) === normalizeChord(chord);
}

export function sanitizeOverrides(raw: unknown): KeybindingOverrides {
  if (!raw || typeof raw !== "object") return {};
  const known = new Set(KEYBINDING_DEFS.map((def) => def.id));
  const out: KeybindingOverrides = {};
  const seenChords = new Set<string>();
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(id as KeybindingId) || typeof value !== "string") continue;
    const chord = normalizeChord(value);
    if (!chord || !isUsableGlobalChord(chord)) continue;
    if (seenChords.has(chord)) continue;
    seenChords.add(chord);
    out[id as KeybindingId] = chord;
  }
  return out;
}

export function readKeybindingOverrides(): KeybindingOverrides {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return sanitizeOverrides(JSON.parse(raw));
  } catch {
    return {};
  }
}

const listeners = new Set<(overrides: KeybindingOverrides) => void>();

let cachedOverrides: KeybindingOverrides | null = null;

function currentOverrides(): KeybindingOverrides {
  if (cachedOverrides == null) cachedOverrides = readKeybindingOverrides();
  return cachedOverrides;
}

export function saveKeybindingOverrides(overrides: KeybindingOverrides): void {
  const clean = sanitizeOverrides(overrides);
  cachedOverrides = clean;
  try {
    if (typeof window !== "undefined") {
      if (Object.keys(clean).length === 0) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    /* ignore */
  }
  for (const listener of listeners) listener(clean);
}

export function subscribeKeybindingOverrides(
  listener: (overrides: KeybindingOverrides) => void,
): () => void {
  listeners.add(listener);
  listener(currentOverrides());
  return () => {
    listeners.delete(listener);
  };
}

export function effectiveChord(id: KeybindingId, overrides = currentOverrides()): string {
  const def = KEYBINDING_DEFS.find((row) => row.id === id);
  return overrides[id] ?? def?.defaultChord ?? "";
}

export function effectiveChordMap(overrides = currentOverrides()): Record<KeybindingId, string> {
  const out = {} as Record<KeybindingId, string>;
  for (const def of KEYBINDING_DEFS) out[def.id] = overrides[def.id] ?? def.defaultChord;
  return out;
}

export type BindResult =
  | { ok: true; overrides: KeybindingOverrides; chord: string }
  | { ok: false; error: "invalid" | "weak" | "conflict"; conflictId?: KeybindingId; chord?: string };

export function bindKeybinding(
  overrides: KeybindingOverrides,
  id: KeybindingId,
  rawChord: string,
): BindResult {
  const chord = normalizeChord(rawChord);
  if (!chord) return { ok: false, error: "invalid" };
  if (!isUsableGlobalChord(chord)) return { ok: false, error: "weak", chord };
  const def = KEYBINDING_DEFS.find((row) => row.id === id);
  if (!def) return { ok: false, error: "invalid" };
  for (const other of KEYBINDING_DEFS) {
    if (other.id === id) continue;
    if (effectiveChord(other.id, overrides) === chord) {
      return { ok: false, error: "conflict", conflictId: other.id, chord };
    }
  }
  const next: KeybindingOverrides = { ...overrides };
  if (chord === def.defaultChord) delete next[id];
  else next[id] = chord;
  return { ok: true, overrides: next, chord };
}

export function resetKeybinding(
  overrides: KeybindingOverrides,
  id: KeybindingId,
): KeybindingOverrides {
  const next: KeybindingOverrides = { ...overrides };
  delete next[id];
  return next;
}

/** Test hook: forget the in-memory cache so a fresh read hits storage. */
export function _resetKeybindingCacheForTest(): void {
  cachedOverrides = null;
}
