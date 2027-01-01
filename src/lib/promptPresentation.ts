import { appendSubagentTargetHints, SUBAGENT_HINT_HEADER, type SubagentMentionBinding } from "./delegate";
import { stripForceWebSearchPrefix } from "./forceWebSearch";
import { LOCALES, translateFor } from "./i18n";
import { formatImageMarksForSend } from "./imageAttachments";
import type { SessionEvent } from "./types";

export type UserPrompt = Extract<SessionEvent, { type: "user_message" }>;

export type PromptParts = {
  body: string;
  annotations: string;
  references: { title: string; text: string }[];
  hint: string;
  targets: SubagentMentionBinding[];
};

const referenceStart = "<marionette-session-reference ";
const referenceEnd = "</marionette-session-reference>";
const hintStart = "\n\n" + SUBAGENT_HINT_HEADER + "\n";

/** Only fold a complete generated suffix. Never interpret user markup as a tool
 * invocation. Every folded reference and exact routing block remains inspectable. */
export function promptParts(event: Pick<UserPrompt, "text" | "attachments" | "promptTargets">): PromptParts {
  let body = stripForceWebSearchPrefix(event.text);
  const references: PromptParts["references"] = [];
  let annotations = "", hint = "";
  const targets: SubagentMentionBinding[] = [];
  if (event.attachments?.some(a => a.marks?.length)) {
    // The old on-disk representation contains a localized annotation block.
    // Remove only an exact reproduction from the attachment metadata.
    for (const locale of LOCALES) {
      let block: string;
      try { block = formatImageMarksForSend(event.attachments, locale); }
      catch { break; }
      if (block && (body === block || body.startsWith(block + "\n\n"))) {
        annotations = block;
        body = body.slice(block.length + 2);
        break;
      }
    }
  }
  const start = body.endsWith("]") ? body.lastIndexOf(hintStart) : -1;
  if (start >= 0) {
    const suffix = body.slice(start);
    const bindings = event.promptTargets;
    if (bindings?.length && appendSubagentTargetHints("", bindings) === suffix) {
      targets.push(...bindings);
      hint = suffix.trimStart();
    } else if (!bindings?.length) {
      // Legacy clients saved the hints but not their original @ aliases.
      const lines = suffix.slice(hintStart.length, -1).split("\n");
      const parsed = lines.map(line => /^- (.+) -> agentId: "([^"]+)"(?: \(use default model\)|, model: "([^"]+)")$/.exec(line));
      if (parsed.length && parsed.every(row => !!row)) {
        hint = suffix.trimStart();
        for (const row of parsed) {
          if (row && !row[3] && body.slice(0, start).includes("@" + row[2])) {
            targets.push({ alias: row[2]!, agentId: row[2]!, agentLabel: row[1]!,
              modelId: null, modelLabel: null, sourceLabel: null });
          }
        }
      }
    }
    if (hint) body = body.slice(0, start);
  }
  while (body.endsWith(referenceEnd) && references.length < 8) {
    const pos = body.lastIndexOf(referenceStart);
    if (pos < 0 || (pos !== 0 && body.slice(pos - 2, pos) !== "\n\n")) break;
    const text = body.slice(pos);
    const head = /^<marionette-session-reference version="\d+" session="([^"\n]+)">\n\n## Session reference - ([^\n]+)\n- Session ID: ([^\n]+)\n/.exec(text);
    if (!head || head[1] !== head[3] || text.indexOf(referenceEnd) !== text.length - referenceEnd.length) break;
    references.unshift({ title: head[2]!, text });
    body = pos ? body.slice(0, pos - 2) : "";
  }
  return { body, hint, targets, references, annotations };
}

/** Removing a structured @ from the edit also removes that routing instruction.
 * Old prompts without stored aliases keep their visible, inspectable suffix. */
export function editedPrompt(event: UserPrompt, text: string, keepLegacyHint = true) {
  const parts = promptParts(event);
  const body = [parts.annotations, text.trim(), ...parts.references.map(ref => ref.text)].filter(Boolean).join("\n\n");
  const targets = parts.hint && event.promptTargets?.length
    ? parts.targets.filter(target => hasAlias(text, target.alias)) : [];
  const composed = keepLegacyHint && parts.hint && !event.promptTargets?.length
    ? body + "\n\n" + parts.hint
    : appendSubagentTargetHints(body, targets);
  return {
    composed,
    targets,
    filePaths: event.filePaths?.filter(path => text.includes(path)) ?? [],
    attachments: event.attachments ?? [],
  };
}

/** Mirror the composer's mention boundaries, including CJK without spaces.
 * Addresses, @@ escapes, suffixes of another alias and dotted domains are text. */
export function matchesPromptAlias(text: string, at: number, alias: string): boolean {
  if (!alias || text[at] !== "@" || !text.startsWith(alias, at + 1)) return false;
  if (at > 0 && /[A-Za-z0-9._@%+-]/.test(text[at - 1]!)) return false;
  const end = at + 1 + alias.length;
  const next = text[end] ?? "";
  return !/[A-Za-z0-9_-]/.test(next) &&
    !(next === "." && /[A-Za-z0-9_]/.test(text[end + 1] ?? ""));
}

export function hasAlias(text: string, alias: string) {
  const label = "@" + alias;
  for (let i = text.indexOf(label); i >= 0; i = text.indexOf(label, i + label.length)) {
    if (matchesPromptAlias(text, i, alias)) return true;
  }
  return false;
}

/** Labels for built-in aliases and explicit presets are already human chosen.
 * Only project an opaque custom id when there is exactly one reversible name.
 * Wire text and stored routing hints retain the alias from the original turn. */
export function editablePrompt(parts: PromptParts) {
  const names = new Map<string, string>();
  for (const item of parts.targets) {
    const name = item.agentLabel;
    if (!item.agentId.startsWith("custom-") || item.alias !== item.agentId ||
        !/^[\p{L}\p{N}_-]{1,36}$/u.test(name) || parts.body.includes("@" + name) ||
        parts.targets.some(row => row.alias === name ||
          (row.agentId !== item.agentId && row.agentLabel === name))) continue;
    names.set(item.alias, name);
  }
  const convert = (text: string, labels: Map<string, string>) => {
    if (!labels.size || !text.includes("@")) return text;
    let output = "", offset = 0;
    for (const hit of text.matchAll(/@/g)) {
      const at = hit.index!;
      if (at < offset) continue;
      for (const [from, to] of labels) {
        if (!matchesPromptAlias(text, at, from)) continue;
        output += text.slice(offset, at) + "@" + to;
        offset = at + from.length + 1;
        break;
      }
    }
    return output + text.slice(offset);
  };
  const original = new Map([...names].map(([alias, name]) => [name, alias]));
  return { display: convert(parts.body, names), wire: (text: string) => convert(text, original) };
}

/** Sent image markers can outlive the current UI language. */
export function isImageMarker(match: string, n: number) {
  return LOCALES.some(locale => "[" + translateFor(locale, "composer.inlineImage", { n }) + "]" === match);
}

/** No routing parameters or live attachments in recalled text. Keep the
 * visible names and positions so "compare [image #1] and [image #2]"
 * doesn't turn into "compare and" in the sidebar and history picker. */
function summaryBody(event: Pick<UserPrompt, "attachments">, parts: PromptParts) {
  const display = editablePrompt(parts).display;
  return event.attachments?.length
    ? display.replace(/\[[^\]\r\n]{1,16} #(\d+)\]/g, (match, n) =>
      event.attachments?.[Number(n) - 1] && isImageMarker(match, Number(n)) ? match.slice(1, -1) : match)
    : display;
}

export function promptSummary(event: Pick<UserPrompt, "text" | "attachments" | "promptTargets">): string {
  const parts = promptParts(event);
  const display = summaryBody(event, parts);
  return display.trim() ? display : parts.references.map(ref => ref.title).join(" · ");
}

/** Visible content for the message list and in-conversation search. Tool
 * parameters and the full text of a cited conversation stay in its details. */
export function navigationPrompt(event: Pick<UserPrompt, "text" | "attachments" | "promptTargets">) {
  const parts = promptParts(event);
  const display = editablePrompt(parts).display.trim();
  const references = parts.references.map(ref => ref.title).filter(Boolean);
  const annotations = event.attachments?.flatMap(file => file.marks?.map(mark => mark.comment) ?? []) ?? [];
  return [display, ...references, ...annotations].filter(Boolean).join(" · ") ||
    event.attachments?.map(file => file.name).join(" · ") || "";
}
