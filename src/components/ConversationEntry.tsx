import { AtSign, MessagesSquare, Paperclip } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../lib/i18n";

// The start page and editor are siblings. Give each pane its own outlet so a
// shortcut can only invoke its own editor, including after a split or tear-off.
const Outlet = createContext<HTMLElement | null>(null);
const Register = createContext<((outlet: HTMLElement | null) => void) | null>(null);

export function ConversationEntry({ children }: { children: ReactNode }) {
  const [outlet, setOutlet] = useState<HTMLElement | null>(null);
  return (
    <Register.Provider value={setOutlet}>
      <Outlet.Provider value={outlet}>{children}</Outlet.Provider>
    </Register.Provider>
  );
}

export function EntryTarget() {
  return <div className="conversation-entry" ref={useContext(Register)} />;
}

export function compactParent(parent: string, leaf: string) {
  if (parent.length + leaf.length <= 40) return parent;
  // Preserve the drive or host/share, and the nearest folder where possible.
  const root = parent.match(/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]|[~/][/]?)/i)?.[0] ?? "";
  const rest = parent.slice(root.length);
  const last = rest.match(/[^\\/]+[\\/]$/)?.[0] ?? "";
  if (!last || last === rest) return parent;
  const head = root + "…" + last.slice(-1);
  return head.length + last.length + leaf.length <= 40 ? head + last : head;
}

export function EntryActions({ delegate, reference, open, attach }: {
  delegate: boolean;
  reference: boolean;
  open: (reference: boolean) => void;
  attach: () => void;
}) {
  const target = useContext(Outlet);
  const t = useT();
  if (!target) return null;
  return createPortal(
    <>
      {delegate && (
        <button type="button" onClick={() => open(false)} aria-haspopup="listbox" title={t("mention.doHint")}>
          <AtSign size={14} aria-hidden />{t("mention.do")}
        </button>
      )}
      {reference && (
        <button type="button" onClick={() => open(true)} aria-haspopup="listbox" title={t("mention.referenceHint")}>
          <MessagesSquare size={14} aria-hidden />{t("mention.reference")}
        </button>
      )}
      <button type="button" onClick={attach} title={t("entry.attachHint")}>
        <Paperclip size={14} aria-hidden />{t("entry.attach")}
      </button>
    </>, target,
  );
}

/** A click starts a private search. It never inserts '@' or the query into
 * the draft, undo stack, or autosave. Typed @ still uses the inline token. */
export function useEntryFilter() {
  const [filter, setFilter] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = filter != null;
  const target = useContext(Outlet);
  useLayoutEffect(() => {
    if (!active) return;
    const field = input.current;
    const menu = field?.closest(".composer-mention");
    if (!target || !field || !menu) {
      setFilter(null);
      return;
    }
    field.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) setFilter(null);
    };
    document.addEventListener("focusin", dismiss);
    document.addEventListener("pointerdown", dismiss, true);
    return () => {
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("pointerdown", dismiss, true);
    };
  }, [active, target]);
  return { filter, setFilter, input, active, hasEntry: !!target };
}
