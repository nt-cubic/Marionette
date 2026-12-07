import { agentInkStyle } from "./agentInk";
import type { SubagentMentionBinding } from "./delegate";

/** Unicode Object Replacement Character representing one inline pill in `draft`. */
export const PILL_CHAR = "\uFFFC";

export type InlineSubagentPill = SubagentMentionBinding & {
  uid: string;
};

let uidCounter = 1;
export function nextPillUid(): string {
  uidCounter += 1;
  return `sp-${Date.now().toString(36)}-${uidCounter}`;
}

export type EditorDomState = {
  text: string;
  pillUids: string[];
  caretStart: number;
  caretEnd: number;
};

function isBlockElement(el: HTMLElement): boolean {
  return el.tagName === "DIV" || el.tagName === "P" || el.tagName === "LI";
}

/**
 * Serialize a `contenteditable` composer root into plain `text` (with `PILL_CHAR`
 * for inline pills and `\n` for line breaks) plus exact selection offsets.
 */
export function getEditorState(root: HTMLElement): EditorDomState {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  const hasSel =
    sel != null &&
    sel.rangeCount > 0 &&
    root.contains(sel.anchorNode) &&
    root.contains(sel.focusNode);
  const anchorNode = hasSel ? sel!.anchorNode : null;
  const anchorOffset = hasSel ? sel!.anchorOffset : 0;
  const focusNode = hasSel ? sel!.focusNode : null;
  const focusOffset = hasSel ? sel!.focusOffset : 0;

  let text = "";
  const pillUids: string[] = [];
  let startOut = -1;
  let endOut = -1;

  const markPoint = (node: Node, offset: number, currentLen: number) => {
    if (node === anchorNode && offset === 0 && startOut < 0) startOut = currentLen;
    if (node === focusNode && offset === 0 && endOut < 0) endOut = currentLen;
  };

  const walk = (container: Node) => {
    const children = container.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      if (container === anchorNode && i === anchorOffset) startOut = text.length;
      if (container === focusNode && i === focusOffset) endOut = text.length;

      const node = children[i]!;
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.textContent ?? "";
        const clean = raw.replace(/\u200B/g, "");
        if (node === anchorNode) {
          const prefix = raw.slice(0, anchorOffset).replace(/\u200B/g, "");
          startOut = text.length + prefix.length;
        }
        if (node === focusNode) {
          const prefix = raw.slice(0, focusOffset).replace(/\u200B/g, "");
          endOut = text.length + prefix.length;
        }
        text += clean;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.dataset.sentinel === "1") {
          markPoint(el, 0, text.length);
          continue;
        }
        const pillUid = el.dataset.pillUid;
        if (pillUid) {
          if (anchorNode && el.contains(anchorNode)) startOut = text.length + 1;
          if (focusNode && el.contains(focusNode)) endOut = text.length + 1;
          pillUids.push(pillUid);
          text += PILL_CHAR;
          continue;
        }
        if (el.tagName === "BR") {
          markPoint(el, 0, text.length);
          text += "\n";
          continue;
        }
        if (isBlockElement(el)) {
          if (text.length > 0 && !text.endsWith("\n")) {
            text += "\n";
          }
          // Empty block placeholder `<div><br></div>` should only emit the newline above
          if (el.childNodes.length === 1 && el.firstChild?.nodeName === "BR") {
            markPoint(el, 0, text.length);
            markPoint(el.firstChild, 0, text.length);
          } else {
            walk(el);
          }
          continue;
        }
        walk(el);
      }
    }
    if (container === anchorNode && children.length === anchorOffset) {
      startOut = text.length;
    }
    if (container === focusNode && children.length === focusOffset) {
      endOut = text.length;
    }
  };

  walk(root);

  if (startOut < 0) startOut = text.length;
  if (endOut < 0) endOut = startOut;
  const caretStart = Math.min(startOut, endOut);
  const caretEnd = Math.max(startOut, endOut);

  return { text, pillUids, caretStart, caretEnd };
}

function locateOffset(
  root: HTMLElement,
  target: number,
): { node: Node; offset: number } {
  const clamped = Math.max(0, target);
  let pos = 0;
  const children = root.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i]!;
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.textContent ?? "").length;
      if (pos + len >= clamped) {
        return { node, offset: clamped - pos };
      }
      pos += len;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.dataset.sentinel === "1") continue;
      if (el.dataset.pillUid) {
        if (pos === clamped) {
          return { node: root, offset: i };
        }
        if (pos + 1 === clamped) {
          const next = children[i + 1];
          if (next && next.nodeType === Node.TEXT_NODE) {
            return { node: next, offset: 0 };
          }
          return { node: root, offset: i + 1 };
        }
        pos += 1;
      } else if (el.tagName === "BR") {
        if (pos + 1 >= clamped) {
          return { node: root, offset: i + 1 };
        }
        pos += 1;
      }
    }
  }
  return { node: root, offset: children.length };
}

/** Place the DOM selection inside `root` using character offsets into `getEditorState(root).text`. */
export function setEditorCaret(root: HTMLElement, start: number, end = start): void {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel) return;
  const from = locateOffset(root, Math.min(start, end));
  const to = locateOffset(root, Math.max(start, end));
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

/** Render `text` + inline subagent pills into `root` without touching React children on typing. */
export function renderEditorContent(
  root: HTMLElement,
  text: string,
  pills: InlineSubagentPill[],
  opts: {
    pillTag: string;
    defaultModel: string;
    removeLabel: (name: string) => string;
  },
): void {
  const frag = document.createDocumentFragment();
  let pillIdx = 0;
  let buffer = "";

  const flushText = () => {
    if (!buffer) return;
    frag.appendChild(document.createTextNode(buffer));
    buffer = "";
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch !== PILL_CHAR) {
      buffer += ch;
      continue;
    }
    const pill = pills[pillIdx];
    pillIdx += 1;
    if (!pill) continue;

    flushText();

    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.className = "composer-inline-pill";
    chip.dataset.pillUid = pill.uid;
    const inkStyle = agentInkStyle(pill.agentId) as Record<string, string>;
    for (const [k, v] of Object.entries(inkStyle)) {
      chip.style.setProperty(k, v);
    }
    const primary = pill.modelLabel ?? pill.agentLabel;
    const secondary = pill.modelLabel ? pill.agentLabel : null;
    chip.title = [
      opts.pillTag,
      pill.agentLabel,
      pill.modelId ?? opts.defaultModel,
    ].join(" · ");

    const kindEl = document.createElement("span");
    kindEl.className = "composer-inline-pill__kind";
    kindEl.textContent = opts.pillTag;
    chip.appendChild(kindEl);

    const nameEl = document.createElement("span");
    nameEl.className = "composer-inline-pill__name";
    nameEl.textContent = primary;
    chip.appendChild(nameEl);

    if (secondary) {
      const agentEl = document.createElement("span");
      agentEl.className = "composer-inline-pill__agent";
      agentEl.textContent = secondary;
      chip.appendChild(agentEl);
    }

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "composer-inline-pill__x";
    removeBtn.dataset.pillRemove = "1";
    removeBtn.dataset.pillUid = pill.uid;
    const label = opts.removeLabel(primary);
    removeBtn.title = label;
    removeBtn.setAttribute("aria-label", label);
    removeBtn.textContent = "✕";
    chip.appendChild(removeBtn);

    frag.appendChild(chip);
  }
  flushText();

  if (text.endsWith("\n") && root.tagName !== "TEXTAREA") {
    const br = document.createElement("br");
    br.dataset.sentinel = "1";
    frag.appendChild(br);
  }

  root.replaceChildren(frag);
}

/** Replace inline `PILL_CHAR` sentinels with `@alias` for transcript display / memo export. */
export function serializeDraftPlain(
  text: string,
  pills: SubagentMentionBinding[],
): string {
  if (!text.includes(PILL_CHAR)) return text;
  let idx = 0;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === PILL_CHAR) {
      const pill = pills[idx];
      idx += 1;
      if (pill) out += `@${pill.alias}`;
    } else {
      out += text[i];
    }
  }
  return out;
}

/** True when the user wrote actual prompt text (ignoring lone subagent pills/spaces). */
export function hasSubstantialPromptText(text: string): boolean {
  return text.split(PILL_CHAR).join("").trim().length > 0;
}

/** Remove the `pillIndex`-th `PILL_CHAR` (and a redundant adjacent space if helpful). */
export function removePillCharAt(
  text: string,
  pillIndex: number,
): string {
  let seen = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === PILL_CHAR) {
      if (seen === pillIndex) {
        const before = text.slice(0, i);
        let after = text.slice(i + 1);
        if (after.startsWith(" ") && (!before || before.endsWith(" ") || before.endsWith("\n"))) {
          after = after.slice(1);
        }
        return before + after;
      }
      seen += 1;
    }
  }
  return text;
}
