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
/**
 * Any character a Latin-1 / CP1252 decode can yield. The 27 CP1252-only ones all
 * map back to bytes `0x80..0x9F` — UTF-8 continuation bytes — so a string with
 * no U+0080..U+00FF character can never be repaired.
 */
const ANY_LATIN1 = /[\u0080-\u00FF]/;
const UTF8_STRICT_DECODER = new TextDecoder("utf-8", { fatal: true });

/**
 * Repair UTF-8 text that was mistakenly decoded as Latin-1 / CP1252 and
 * re-encoded as UTF-8. Strictly guarded: returns `text` unchanged unless every
 * character maps cleanly to a CP1252 byte, strict UTF-8 decoding succeeds with
 * a shorter result, and the repaired string contains CJK / fullwidth characters
 * (so valid English / European Latin text is never altered).
 *
 * Runs on every tool-call argument of every agent, including large file bodies:
 * the `ANY_LATIN1` test keeps pure-ASCII input at the cost of one regex scan.
 */
export function repairUtf8Mojibake(text: string): string {
  if (!text || !ANY_LATIN1.test(text) || CJK_OR_FULLWIDTH.test(text)) return text;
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
 * Repair every string leaf of a parsed-JSON value, returning the same reference
 * when nothing changed. `onlyKeys` narrows it to leaves stored under those keys:
 * a tool's `content` / `rawOutput` mix the echo of what the model asked to write
 * (`newText` / `old_string`…) with genuine output, and only the echo is garbled —
 * a `read` of a file that really is mojibake on disk must stay as it is.
 */
export function repairUtf8MojibakeValue<T>(value: T, onlyKeys?: ReadonlySet<string>): T {
  return repairValue(value, undefined, onlyKeys) as T;
}

function repairValue(value: unknown, key: string | undefined, onlyKeys?: ReadonlySet<string>): unknown {
  if (typeof value === "string") {
    return !onlyKeys || (key !== undefined && onlyKeys.has(key)) ? repairUtf8Mojibake(value) : value;
  }
  if (Array.isArray(value)) {
    let out: unknown[] | null = null;
    for (let i = 0; i < value.length; i += 1) {
      const next = repairValue(value[i], key, onlyKeys);
      if (next === value[i]) continue;
      if (!out) out = value.slice();
      out[i] = next;
    }
    return out ?? value;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    for (const k of Object.keys(record)) {
      // Assigning this key below would swap the clone's prototype, not set a property.
      if (k === "__proto__") continue;
      const next = repairValue(record[k], k, onlyKeys);
      if (next === record[k]) continue;
      if (!out) out = { ...record };
      out[k] = next;
    }
    return out ?? value;
  }
  return value;
}
