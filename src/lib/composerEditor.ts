import { agentInkStyle } from "./agentInk";
import { newAttachmentId, type ImageAttachment } from "./imageAttachments";
import type { SubagentMentionBinding } from "./delegate";

/** Unicode Object Replacement Character representing one inline pill in `draft`. */
export const PILL_CHAR = "\uFFFC";

/** A single editor position, kept separate from @ routing bindings.
 * Only draft storage / the DOM adapter may see this private marker. */
export const IMAGE_CHAR = "\uFFF9";

export function cleanEditorText(text: string): string {
  return text.replace(/[\uFFF9\uFFFC]/g, "");
}

/** Pre-inline drafts have images but no anchors. Recover them in attachment order. */
export function withImageAnchors(text: string, count: number): string {
  let left = count;
  const cleaned = text.replace(/\uFFF9/g, () => {
    if (left <= 0) return "";
    left -= 1;
    return IMAGE_CHAR;
  });
  return cleaned + IMAGE_CHAR.repeat(left);
}

export type EditorFragment = { text: string; images: ImageAttachment[]; pills: InlineSubagentPill[] };

/** Keep the last rich selection window-local. Only the plain labels and a lookup
 * token reach the clipboard. No client-supplied paths or routing data are trusted. */
const clipboardFlavor = "application/x-marionette-editor";
let clipboard: { key: string; fragment: EditorFragment; plain: string } | undefined;

export function copyEditorRange(
  data: DataTransfer, { text, caretStart: start, caretEnd: end }: EditorDomState,
  pills: InlineSubagentPill[], images: ImageAttachment[], imageLabel: (n: number) => string,
): boolean {
  const selection = text.slice(start, end);
  if (!selection.includes(IMAGE_CHAR) && !selection.includes(PILL_CHAR)) return false;
  let image = text.slice(0, start).split(IMAGE_CHAR).length - 1;
  const pill = text.slice(0, start).split(PILL_CHAR).length - 1;
  const fragment = {
    text: selection,
    images: images.slice(image, image + selection.split(IMAGE_CHAR).length - 1),
    pills: pills.slice(pill, pill + selection.split(PILL_CHAR).length - 1),
  };
  const plain = serializeDraftPlain(selection.replace(/\uFFF9/g, () => "[" + imageLabel(++image) + "]"), fragment.pills);
  data.setData("text/plain", plain);
  clipboard = { key: crypto.randomUUID(), fragment, plain };
  data.setData(clipboardFlavor, clipboard.key);
  return true;
}

export function readEditorRange(data: DataTransfer): EditorFragment | null {
  if (!clipboard || data.getData(clipboardFlavor) !== clipboard.key ||
      data.getData("text/plain").replace(/\r\n/g, "\n") !== clipboard.plain) return null;
  const { text, images, pills } = clipboard.fragment;
  return {
    text,
    images: images.map(image => ({ ...image, id: newAttachmentId() })),
    pills: pills.map(binding => ({ ...binding, uid: nextPillUid() })),
  };
}

/** Replace one editor range, removing exactly the bindings covered by the selection.
 * File order must agree with the ACP image block order, including middle inserts. */
export function replaceEditorRange(
  text: string, pills: InlineSubagentPill[], images: ImageAttachment[],
  start: number, end: number, insert: string | EditorFragment, added: ImageAttachment[] = [],
) {
  const before = text.slice(0, start);
  const removed = text.slice(start, end);
  const prefix = before + (typeof insert === "string"
    ? IMAGE_CHAR.repeat(added.length) + cleanEditorText(insert)
    : insert.text);
  function splice<T>(items: T[], char: string, extra: T[] = []) {
    if (!removed.includes(char) && !extra.length) return items;
    const i = before.split(char).length - 1;
    const n = removed.split(char).length - 1;
    return [...items.slice(0, i), ...extra, ...items.slice(i + n)];
  }
  return {
    text: prefix + text.slice(end),
    caret: prefix.length,
    pills: splice(pills, PILL_CHAR, typeof insert === "string" ? [] : insert.pills),
    images: splice(images, IMAGE_CHAR, typeof insert === "string" ? added : insert.images),
  };
}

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
  imageIds: string[];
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
  const imageIds: string[] = [];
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
        const clean = cleanEditorText(raw.replace(/\u200B/g, ""));
        if (node === anchorNode) {
          const prefix = raw.slice(0, anchorOffset).replace(/\u200B/g, "");
          startOut = text.length + cleanEditorText(prefix).length;
        }
        if (node === focusNode) {
          const prefix = raw.slice(0, focusOffset).replace(/\u200B/g, "");
          endOut = text.length + cleanEditorText(prefix).length;
        }
        text += clean;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.dataset.sentinel === "1") {
          markPoint(el, 0, text.length);
          continue;
        }
        const { pillUid, imageId } = el.dataset;
        if (pillUid || imageId) {
          if (anchorNode && el.contains(anchorNode)) startOut = text.length + 1;
          if (focusNode && el.contains(focusNode)) endOut = text.length + 1;
          if (imageId) imageIds.push(imageId);
          else pillUids.push(pillUid!);
          text += imageId ? IMAGE_CHAR : PILL_CHAR;
          continue;
        }
        if (el.tagName === "BR") {
          markPoint(el, 0, text.length);
          // Chromium leaves a lone <br> after Select All → Delete. Composer
          // inserts actual line breaks as text, including on an empty line.
          if (container !== root || children.length !== 1) text += "\n";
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

  return { text, pillUids, imageIds, caretStart, caretEnd };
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
      if (el.dataset.pillUid || el.dataset.imageId) {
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

export type InlineImage = {
  id: string;
  label: string;
  title: string;
  removeLabel: string;
  marks: number;
};

function imageChip(image: InlineImage): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.contentEditable = "false";
  chip.dataset.imageId = image.id;
  chip.className = "composer-image";
  const open = document.createElement("button");
  open.type = "button";
  open.className = "composer-image__open";
  open.title = image.title;
  open.setAttribute("aria-label", image.label + " · " + image.title);
  open.setAttribute("aria-haspopup", "dialog");
  // Static line icon. Pasting a screenshot should never decode the full-size bitmap.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const stroke = document.createElementNS(svg.namespaceURI, "path");
  stroke.setAttribute("d", "M3 2h10q1 0 1 1v10q0 1-1 1H3q-1 0-1-1V3q0-1 1-1Z M2 12l4-4 2.5 2.5L11 8l3 3 M11.2 5.5a.85.85 0 1 1-1.7 0 .85.85 0 1 1 1.7 0");
  svg.append(stroke);
  open.append(svg, document.createTextNode(image.label));
  if (image.marks) {
    const badge = document.createElement("span");
    badge.className = "composer-image__marks";
    badge.setAttribute("aria-hidden", "true");
    const mark = svg.cloneNode(false) as SVGSVGElement;
    const comment = document.createElementNS(svg.namespaceURI, "path");
    comment.setAttribute("d", "M3 2.5h10q1 0 1 1v7q0 1-1 1H7l-3.8 2.6.5-2.6H3q-1 0-1-1v-7q0-1 1-1Z");
    mark.append(comment);
    badge.append(mark, document.createTextNode(String(image.marks)));
    open.append(badge);
  }
  const remove = document.createElement("button");
  remove.className = "composer-image__remove";
  remove.type = "button";
  remove.title = image.removeLabel;
  remove.setAttribute("aria-label", image.removeLabel);
  remove.textContent = "×";
  chip.append(open, remove);
  return chip;
}

/** Render `text` + inline image and subagent pills into `root` without touching React children on typing. */
export function renderEditorContent(
  root: HTMLElement,
  text: string,
  pills: InlineSubagentPill[],
  opts: {
    images?: InlineImage[];
    pillTag: string;
    defaultModel: string;
    removeLabel: (name: string) => string;
  },
): void {
  const frag = document.createDocumentFragment();
  let pillIdx = 0;
  let imageIdx = 0;
  let buffer = "";

  const flushText = () => {
    if (!buffer) return;
    frag.appendChild(document.createTextNode(buffer));
    buffer = "";
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === IMAGE_CHAR) {
      const img = opts.images?.[imageIdx++];
      if (img) {
        flushText();
        frag.appendChild(imageChip(img));
      }
      continue;
    }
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
  text = text.split(IMAGE_CHAR).join("");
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
  return cleanEditorText(text).trim().length > 0;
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
