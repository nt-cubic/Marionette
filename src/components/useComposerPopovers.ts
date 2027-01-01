import { useEffect, useLayoutEffect, type RefObject } from "react";

export type ComposerMenu = "mode" | "model" | "effort" | "permission" | "speed" | "agent" | "send" | "tools" | "hub" | "info" | null;
type Picker = "slash" | "mention" | "history" | null;

const GUTTER = 8;
const MODEL_MENU_MAX_HEIGHT = 460;

function fitPopover(root: HTMLElement, popup: HTMLElement, picker: boolean) {
  const anchor = popup.offsetParent;
  if (!(anchor instanceof HTMLElement)) return;

  // The tab strip overlays the center workspace. A split can contribute an
  // additional clip inside it. Neither the viewport nor the toolbar is enough.
  const bar = root.closest(".workspace-grid")?.querySelector(".workspace-titlebar");
  const clips: HTMLElement[] = [];
  for (let el = anchor.parentElement; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.overflowY !== "visible" || s.overflowX !== "visible") clips.push(el);
  }

  const fit = () => {
    if (!popup.isConnected) return;
    let top = Math.max(0, bar?.getBoundingClientRect().bottom ?? 0);
    let floor = window.innerHeight;
    let left = 0;
    let right = window.innerWidth;
    for (const clip of clips) {
      const r = clip.getBoundingClientRect();
      top = Math.max(top, r.top);
      floor = Math.min(floor, r.bottom);
      left = Math.max(left, r.left);
      right = Math.min(right, r.right);
    }

    // Measure the anchored bottom (including the CSS gap), not a nominal menu
    // height. Scroll inside the menu instead of losing the first or last item.
    const box = anchor.getBoundingClientRect();
    if (picker) {
      const space = Math.floor(box.top - top - GUTTER - 5);
      let overlap = Math.max(0, Math.min(box.height - 40, 146 - space));
      let available = space + overlap;
      const selection = document.getSelection();
      const editor = root.querySelector(".composer__editor");
      const caret = overlap && selection?.rangeCount && editor?.contains(selection.focusNode)
        ? selection.getRangeAt(0).getBoundingClientRect() : null;
      // A tall draft can leave no room above it. If the suggestions would
      // cover the line being edited, anchor beneath that line instead.
      const below = caret && caret.height > 0 && caret.top < box.top + overlap + 3 &&
        floor - caret.bottom > 124;
      popup.classList.toggle("is-below", !!below);
      if (below) {
        popup.style.setProperty("--picker-top", Math.ceil(caret.bottom + 6 - box.top) + "px");
        available = Math.floor(floor - caret.bottom - 6 - GUTTER);
        overlap = 0;
      }
      popup.style.setProperty("--picker-overlap", overlap + "px");
      popup.style.setProperty("--picker-space", Math.max(0, available) + "px");
      popup.classList.toggle("is-short", available < 166);
      return;
    }
    const bottom = box.top + anchor.clientTop + anchor.clientHeight - (parseFloat(getComputedStyle(popup).bottom) || 0);
    const space = Math.floor(bottom - top - GUTTER);
    popup.style.maxHeight = Math.max(0, Math.min(space, popup.classList.contains("composer-menu--models")
      ? MODEL_MENU_MAX_HEIGHT : Infinity)) + "px";
    popup.style.left = popup.style.right = popup.style.maxWidth = popup.style.minWidth = "";
    const width = Math.max(0, right - left - GUTTER * 2);
    if (popup.offsetWidth > width) {
      popup.style.maxWidth = width + "px";
      popup.style.minWidth = "0";
    }
    const x = box.left + anchor.clientLeft + popup.offsetLeft;
    const target = Math.max(left + GUTTER, Math.min(x, right - GUTTER - popup.offsetWidth));
    if (target !== x) {
      popup.style.left = (target - box.left - anchor.clientLeft) + "px";
      popup.style.right = "auto";
    }
  };

  fit();
  const observer = new ResizeObserver(fit);
  for (const el of [popup, root, anchor, bar, ...clips]) if (el) observer.observe(el);
  window.addEventListener("resize", fit);
  const editor = picker ? root.querySelector(".composer__editor") : null;
  if (editor) {
    editor.addEventListener("scroll", fit);
    document.addEventListener("selectionchange", fit);
  }
  return () => {
    editor?.removeEventListener("scroll", fit);
    if (editor) document.removeEventListener("selectionchange", fit);
    observer.disconnect();
    window.removeEventListener("resize", fit);
  };
}

function findTrigger(root: HTMLElement): HTMLElement | null {
  const active = root.querySelectorAll<HTMLElement>(".composer-menu-anchor button[aria-expanded=true]:not(:disabled)");
  const triggers = [...active].filter(el => el.getClientRects().length);
  return triggers.find(el => el.classList.contains("send-button--options")) ?? triggers[0] ??
    root.querySelector<HTMLElement>(".composer-compact-hub");
}

export function useComposerPopovers(
  rootRef: RefObject<HTMLElement | null>,
  editorRef: RefObject<HTMLElement | null>,
  menu: ComposerMenu,
  setMenu: (value: ComposerMenu) => void,
  compact: boolean,
  picker: Picker,
) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    const popup = root?.querySelector<HTMLElement>(".composer-menu:not(.is-closing)");
    if (root && popup && menu) return fitPopover(root, popup, false);
  }, [rootRef, menu, compact]);
  useLayoutEffect(() => {
    const root = rootRef.current;
    const popup = root?.querySelector<HTMLElement>(".composer-slash");
    if (root && popup && picker) return fitPopover(root, popup, true);
  }, [rootRef, picker, compact]);

  useEffect(() => {
    const root = rootRef.current;
    if (!menu || !root) return;
    const popup = root.querySelector<HTMLElement>(".composer-menu:not(.is-closing)");
    const dismiss = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !root.contains(target) || !target.closest(".composer-menu-anchor")) setMenu(null);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          document.querySelector('[aria-modal="true"]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        const trigger = findTrigger(root);
        setMenu(null);
        (trigger?.getClientRects().length ? trigger : editorRef.current)?.focus({ preventScroll: true });
        return;
      }
      if (!popup || menu === "model" || menu === "effort" || menu === "info" ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) ||
          (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true]"))) return;
      const items = [...popup.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter(el => el.getClientRects().length);
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        index < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1) :
        (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };
    if (menu === "agent" && popup) {
      (popup.querySelector<HTMLElement>('[aria-selected="true"]') ??
        popup.querySelector<HTMLElement>("button"))?.focus();
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", keys, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menu, setMenu, compact, rootRef, editorRef]);
}
