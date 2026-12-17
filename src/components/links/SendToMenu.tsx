import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { useT } from "../../lib/i18n";
import "./links.css";

export type SendTarget = {
  sessionId: string;
  label: string;
  agentLabel: string;
  beside: boolean;
  canWatch: boolean;
};

export type SendToMenuProps = {
  x: number;
  y: number;
  targets: readonly SendTarget[];
  agents: readonly { id: string; label: string }[];
  canSend: boolean;
  onSend(sessionId: string): void;
  onWatchNew(agentId: string): void;
  onWatchExisting(sessionId: string): void;
  onClose(): void;
};

/** "Send to another dialog, or open a new AI to watch it" — floating menu. */
export function SendToMenu({
  x,
  y,
  targets,
  agents,
  canSend,
  onSend,
  onWatchNew,
  onWatchExisting,
  onClose,
}: SendToMenuProps) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const visible = pos !== null;

  const shownTargets = useMemo(() => {
    const usable = canSend ? targets : targets.filter((target) => target.canWatch);
    // Dialogs already on screen come first.
    return [...usable].sort((a, b) => Number(b.beside) - Number(a.beside));
  }, [canSend, targets]);

  // Measure first (hidden), then clamp into the viewport; open upward near the bottom.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = rect.width || 240;
    const height = rect.height || 200;
    const margin = 8;
    const left = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    let top = y;
    if (y + height + margin > window.innerHeight) {
      const above = y - height;
      top =
        above >= margin
          ? above
          : Math.max(margin, window.innerHeight - height - margin);
    }
    setPos({ left, top });
  }, [x, y, shownTargets.length, agents.length, canSend]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    const onResize = () => onClose();
    const timer = window.setTimeout(() => {
      document.addEventListener("keydown", onKey, true);
      document.addEventListener("mousedown", onDown);
      window.addEventListener("resize", onResize);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose]);

  useEffect(() => {
    if (!visible) return;
    const first = menuRef.current?.querySelector<HTMLElement>("button:not(:disabled)");
    first?.focus();
  }, [visible]);

  const items = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = items();
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next =
      current < 0
        ? step > 0
          ? 0
          : buttons.length - 1
        : (current + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const run = (action: () => void) => {
    action();
    onClose();
  };

  const hasAgents = agents.length > 0;
  const hasTargets = shownTargets.length > 0;
  if (!hasAgents && !hasTargets) return null;

  const fresh = hasAgents && (
        <>
          <div className="send-to-menu__title" role="none">
            {t("links.newWatcherTitle")}
          </div>
          <div className={`send-to-menu__list${agents.length > 6 ? " is-scroll" : ""}`} role="none">
            {agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                role="menuitem"
                className="send-to-menu__main"
                onClick={() => run(() => onWatchNew(agent.id))}
              >
                <span className="send-to-menu__label">{agent.label}</span>
              </button>
            ))}
          </div>
        </>
      );
  const existing = hasTargets && (
        <>
          <div className="send-to-menu__title" role="none">
            {t(canSend ? "links.sendTitle" : "links.existingTitle")}
          </div>
          <div
            className={`send-to-menu__list${shownTargets.length > 5 ? " is-scroll" : ""}`}
            role="none"
          >
            {shownTargets.map((target) => (
              <div key={target.sessionId} className="send-to-menu__row" role="none">
                <button
                  type="button"
                  role="menuitem"
                  className="send-to-menu__main"
                  onClick={() =>
                    run(() =>
                      canSend
                        ? onSend(target.sessionId)
                        : onWatchExisting(target.sessionId),
                    )
                  }
                >
                  <span className="send-to-menu__label">{target.label}</span>
                  <span className="send-to-menu__agent">{target.agentLabel}</span>
                </button>
                {canSend && target.canWatch && (
                  <button
                    type="button"
                    role="menuitem"
                    className="send-to-menu__follow"
                    onClick={() => run(() => onWatchExisting(target.sessionId))}
                  >
                    {t("links.letWatch")}
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      );
  // With two dialogs side by side, the other one is who you mean.
  const existingFirst = shownTargets.some((target) => target.beside);

  return createPortal(
    <div
      ref={menuRef}
      className="split-beside-menu send-to-menu"
      style={{
        left: pos?.left ?? x,
        top: pos?.top ?? y,
        visibility: visible ? "visible" : "hidden",
      }}
      role="menu"
      onKeyDown={onMenuKeyDown}
      onMouseDown={(event) => event.stopPropagation()}
    >
      {existingFirst ? existing : fresh}
      {hasAgents && hasTargets && <div className="split-beside-menu__sep" aria-hidden />}
      {existingFirst ? fresh : existing}
    </div>,
    document.body,
  );
}
