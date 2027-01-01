import { createContext, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefCallback } from "react";
import { ArrowLeft, PanelLeft, Settings, X } from "lucide-react";
import { useT } from "../lib/i18n";
import { chordMatchesEvent, effectiveChord } from "../lib/keybindings";
import { WindowControls } from "./WindowControls";

// A shortcut may arrive before the settings chunk. React attaches this ref
// when the requested field is mounted, including after a Suspense fallback.
export const SettingsSearchFocus = createContext<RefCallback<HTMLInputElement> | null>(null);

/** A sibling of the mounted workspace. Its title bar stays usable while the
 * lazily loaded settings content starts up or recovers from a failed import. */
export function SettingsWorkspace({ previous, sidebarWidth, onClose, children }: {
  previous: string;
  sidebarWidth: number;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();
  const [collapsed, setCollapsed] = useState(false);
  const [searchRequested, requestSearch] = useState(false);
  const frame = useRef<HTMLElement>(null);
  const back = t("prefs.returnToWorkspace");
  const focusSearch = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    requestSearch(false);
    input.focus({ preventScroll: true });
    input.select();
  }, []);
  useLayoutEffect(() => {
    if (!searchRequested) return;
    // A deliberate move to another control supersedes an early shortcut.
    const cancel = () => requestSearch(false);
    document.addEventListener("focusin", cancel, true);
    document.addEventListener("pointerdown", cancel, true);
    return () => {
      document.removeEventListener("focusin", cancel, true);
      document.removeEventListener("pointerdown", cancel, true);
    };
  }, [searchRequested]);
  useLayoutEffect(() => { frame.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('[aria-modal="true"], [role="menu"], .engine-panel')) return;
      if (chordMatchesEvent(effectiveChord("palette"), event) || chordMatchesEvent(effectiveChord("find"), event)) {
        event.preventDefault();
        setCollapsed(false);
        requestSearch(true);
      } else if (event.key === "Escape" || chordMatchesEvent(effectiveChord("settings"), event) ||
        chordMatchesEvent(effectiveChord("closeTab"), event)) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [onClose]);
  return (
    <section ref={frame} tabIndex={-1} aria-label={t("prefs.title")}
      style={{ "--shelf-width": sidebarWidth + "px" } as CSSProperties}
      className={"settings-workspace prefs-dialog" + (collapsed ? " is-collapsed" : "")}>
      <header className="settings-titlebar">
        <div className="settings-titlebar__brand">
          <span className="shelf-brand" data-tauri-drag-region>Marionette</span>
          <button type="button" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}
            title={t(collapsed ? "palette.expandLeft" : "palette.collapseLeft")}
            aria-label={t(collapsed ? "palette.expandLeft" : "palette.collapseLeft")}>
            <PanelLeft size={15} aria-hidden />
          </button>
        </div>
        <div className="settings-titlebar__tabs">
          <button className="settings-titlebar__return" type="button" title={previous || back}
            aria-label={back} onClick={onClose}>
            <ArrowLeft size={15} aria-hidden /><span>{previous || back}</span>
          </button>
          <div className="settings-tab" aria-current="page">
            <Settings size={14} aria-hidden /><strong>{t("prefs.title")}</strong>
            <button className="prefs-dialog__close" type="button" title={t("common.close")}
              aria-label={t("common.close")} onClick={onClose}><X size={13} aria-hidden /></button>
          </div>
          <div className="settings-titlebar__fill" data-tauri-drag-region />
        </div>
        <WindowControls />
      </header>
      <SettingsSearchFocus.Provider value={searchRequested ? focusSearch : null}>
        {children}
      </SettingsSearchFocus.Provider>
    </section>
  );
}
