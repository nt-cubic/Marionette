import { useEffect, useRef, useState } from "react";
import { OPEN_SETTINGS_EVENT, type SettingsSection } from "../lib/shellActions";
import { useLatestCallback } from "../lib/useLatestCallback";

/** One exit path for the tab, dock, shortcuts and deep links. Never discard
 * pending model choices by clicking another part of the workspace. */
export function useSettingsNavigation(detached: boolean) {
  const [section, setSection] = useState<SettingsSection | null>(null);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const unsaved = useRef(false);
  const origin = useRef<HTMLElement | null>(null);
  const active = useRef(false);
  active.current = !!section;
  const onUnsavedChange = useLatestCallback((dirty: boolean) => { unsaved.current = dirty; });
  const navigate = useLatestCallback((next: SettingsSection | null, after?: () => void) => {
    if (detached || pending) return;
    if (next === section) { after?.(); return; }
    const apply = () => {
      unsaved.current = false;
      setPending(null);
      if (!section) origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSection(next);
      if (after) after();
      else if (!next) {
        requestAnimationFrame(() => {
          if (active.current || document.querySelector('[aria-modal="true"]')) return;
          const target = origin.current;
          if (target?.isConnected && target !== document.body && target.getClientRects().length) {
            target.focus({ preventScroll: true });
          } else {
            document.querySelector<HTMLElement>(".app-dock__settings")?.focus({ preventScroll: true });
          }
        });
      }
    };
    if (section === "models" && unsaved.current) {
      setPending(() => apply);
    } else apply();
  });
  const close = useLatestCallback(() => navigate(null));
  const leave = useLatestCallback((action: () => void) => navigate(null, action));
  const cancel = useLatestCallback(() => setPending(null));
  useEffect(() => {
    if (detached) return;
    const open = (event: Event) => navigate((event as CustomEvent<SettingsSection>).detail ?? "general");
    window.addEventListener(OPEN_SETTINGS_EVENT, open);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, open);
  }, [detached, navigate]);

  return { section, active, navigate, onUnsavedChange, close, leave, pending, cancel };
}
