import { useLayoutEffect, useRef, type RefObject } from "react";
import { getEditorState } from "../lib/composerEditor";
import type { DraftRange } from "../lib/draftUndo";
import { useLatestCallback } from "../lib/useLatestCallback";

/** WebView2 handles Ctrl+Z for text nodes only. A pill or a replacement from
 * the clipboard breaks that native history, so all editor edits use one stack. */
export function useDraftHistory(
  editorRef: RefObject<HTMLDivElement | null>,
  composing: RefObject<boolean>,
  restore: (redo: boolean) => void,
) {
  const apply = useLatestCallback(restore);
  const before = useRef<DraftRange | undefined>(undefined);
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const capture = () => {
      const { caretStart: start, caretEnd: end } = getEditorState(el);
      before.current = { start, end };
    };
    const beforeInput = (event: InputEvent) => {
      if (event.isComposing || composing.current) return;
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (!event.cancelable) return;
        event.preventDefault();
        event.stopPropagation();
        before.current = undefined;
        apply(event.inputType === "historyRedo");
      } else {
        capture();
      }
    };
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.isComposing || event.keyCode === 229 ||
          composing.current || !(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      event.stopPropagation();
      before.current = undefined;
      apply(key === "y" || event.shiftKey);
    };
    el.addEventListener("compositionstart", capture);
    el.addEventListener("beforeinput", beforeInput);
    el.addEventListener("keydown", keys);
    return () => {
      el.removeEventListener("compositionstart", capture);
      el.removeEventListener("beforeinput", beforeInput);
      el.removeEventListener("keydown", keys);
    };
  }, [apply, composing, editorRef]);
  return before;
}
