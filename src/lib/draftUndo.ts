import type { EditorFragment } from "./composerEditor";
import type { SessionReferenceChipState } from "./sessionReferenceChip";

export type ComposerMessage = EditorFragment & { references: SessionReferenceChipState[] };
export type DraftRange = { start: number; end: number };
export type DraftInput = {
  type: string;
  before?: DraftRange;
  after: DraftRange;
};
type Frame = { message: ComposerMessage; selection: DraftRange; paths: string[]; size: number };
type Group = { type: string; end: number; at: number };

const LIMIT = 80;
const CHAR_BUDGET = 1_000_000;

function sizeOf(m: ComposerMessage) {
  // Entries share attachment metadata. Charge conservatively, and never
  // retain decoded images, DOM nodes or a live Selection.
  let size = m.text.length + 128 + m.pills.length * 512 + m.references.length * 16384;
  for (const image of m.images) {
    size += image.path.length + 128;
    for (const mark of image.marks) size += mark.comment.length + 64;
  }
  return size;
}
const equal = <T>(a: T[], b: T[]) => a === b || (a.length === b.length && a.every((item, i) => item === b[i]));
const bounded = ({ start, end }: DraftRange, n: number) =>
  ({ start: Math.max(0, Math.min(start, n)), end: Math.max(0, Math.min(end, n)) });

/**
 * WebView2's history refers to nodes that cease to exist when we replace an
 * image or @ chip. Track immutable draft states, including the bindings that
 * will be sent. Only adjacent ordinary keystrokes can share an undo step.
 */
export class DraftUndo {
  private past: Frame[] = [];
  private future: Frame[] = [];
  private group?: Group;
  private selection?: DraftRange;

  select(range: DraftRange) {
    this.selection = range;
  }

  reset() {
    this.past = [];
    this.future = [];
    this.group = undefined;
    this.selection = undefined;
  }

  /** Stop merging keystrokes across a tab switch. Inactive histories share
   * one budget, independent of the number of open conversations. */
  pause() {
    this.group = undefined;
    let size = 0;
    for (const list of [this.past, this.future]) for (const frame of list) size += frame.size;
    return size;
  }

  private save(list: Frame[], message: ComposerMessage, range?: DraftRange, dropped?: ReadonlySet<string>) {
    const n = message.text.length;
    list.push({
      message, size: sizeOf(message), paths: dropped ? [...dropped].filter(path => message.text.includes(path)) : [],
      selection: bounded(range ?? this.selection ?? { start: n, end: n }, n),
    });
    let total = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      total += list[i]!.size;
      if (total > CHAR_BUDGET || list.length - i > LIMIT) {
        list.splice(0, i + 1);
        break;
      }
    }
  }

  record(prev: ComposerMessage, next: ComposerMessage, input?: DraftInput, now = Date.now(), dropped?: ReadonlySet<string>): boolean {
    const changedObjects = !equal(prev.pills, next.pills) || !equal(prev.images, next.images) ||
      !equal(prev.references, next.references);
    if (!changedObjects && prev.text === next.text) return false;
    const before = input?.before ?? this.selection;
    const type = input?.type;
    const groupable = !changedObjects && before && before.start === before.end && input &&
      input.after.start === input.after.end &&
      (type === "insertText" || type === "deleteContentBackward" || type === "deleteContentForward");
    if (!groupable || !this.group || this.group.type !== type || this.group.end !== before.start ||
        now - this.group.at > 850 || now < this.group.at) {
      this.save(this.past, prev, before, dropped);
    }
    this.group = groupable ? { type, at: now, end: input.after.end } : undefined;
    this.selection = input?.after;
    this.future = [];
    return true;
  }

  restore(current: ComposerMessage, redo: boolean, dropped?: ReadonlySet<string>): Frame | undefined {
    const frame = (redo ? this.future : this.past).pop();
    if (!frame) return;
    this.save(redo ? this.past : this.future, current, this.selection, dropped);
    this.selection = frame.selection;
    this.group = undefined;
    return frame;
  }

  /** A reference can finish loading while it is undone. A later insertion
   * of the same session has a distinct object and its own read. */
  resolveReference(from: SessionReferenceChipState, to: SessionReferenceChipState) {
    for (const list of [this.past, this.future]) {
      for (const frame of list) {
        const refs = frame.message.references;
        if (refs.includes(from)) {
          frame.message = { ...frame.message, references: refs.map(ref => ref === from ? to : ref) };
        }
      }
    }
  }
}
