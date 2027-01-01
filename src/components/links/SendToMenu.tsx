import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useT } from "../../lib/i18n";
import type { ReviewAgent, ReviewModel } from "../../lib/reviewTargets";
import { BrandMark } from "../BrandMark";
import { useModalFocus } from "../DialogShell";
import "./links.css";

export type SendTarget = {
  sessionId: string;
  label: string;
  agentLabel: string;
  model?: string | null;
  modelId?: string | null;
  beside: boolean;
  canWatch: boolean;
};

export type SendToMenuProps = {
  x: number;
  y: number;
  targets: readonly SendTarget[];
  agents: readonly ReviewAgent[];
  canSend: boolean;
  onSend(sessionId: string): void;
  onSendNew(agentId: string, model?: ReviewModel): void;
  onWatchNew(agentId: string, model?: ReviewModel): void;
  onWatchExisting(sessionId: string): void;
  onClose(): void;
};

export function SendToMenu({
  x, y, targets, agents, canSend, onSend, onSendNew, onWatchNew, onWatchExisting, onClose,
}: SendToMenuProps) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const visible = pos !== null;
  const [follow, setFollow] = useState(!canSend);
  const [query, setQuery] = useState("");
  const [create, setCreate] = useState(false);
  const [choosing, setChoosing] = useState<string>();
  const picking = agents.find(a => a.id === choosing);
  const term = query.trim().toLowerCase();
  const usable = useMemo(() => targets.filter(s => !follow || s.canWatch), [follow, targets]);
  const fresh = create || !usable.length;
  const matches = (...parts: (string | null | undefined)[]) => parts.join(" ").toLowerCase().includes(term);
  const matchingModels = (agent: ReviewAgent) =>
    agent.models.filter(m => matches(m.label, m.id, agent.label, agent.id));
  const shownTargets = fresh ? [] : usable.filter(s => matches(s.label, s.agentLabel, s.model, s.modelId));
  const choices = useMemo(() => {
    const rows: { agent: ReviewAgent; model?: ReviewModel; alternative?: boolean }[] = [];
    if (picking) {
      for (const model of matchingModels(picking)) rows.push({ agent: picking, model });
    } else if (fresh || (term && !shownTargets.length)) {
      for (const agent of agents) {
        if (matches(agent.label, agent.id, agent.selected?.label, agent.selected?.id)) {
          rows.push({ agent, model: agent.selected, alternative: agent.models.some(m => m.id !== agent.selected?.id) });
        } else {
          // A search for a specific model must never submit to the agent's default.
          for (const model of matchingModels(agent)) rows.push({ agent, model });
        }
      }
    }
    return rows;
  }, [agents, fresh, picking, term, shownTargets.length]);

  const goBack = () => {
    setChoosing(undefined);
    setQuery("");
  };
  useModalFocus(menuRef, picking ? goBack : onClose);

  // Position once. An IME candidate window, a narrower search or another page
  // should never move a send button under a stationary pointer.
  useLayoutEffect(() => {
    const rect = menuRef.current?.getBoundingClientRect();
    if (!rect) return;
    const clamp = (n: number, max: number) => Math.max(8, Math.min(n, max - 8));
    const top = y + rect.height + 8 > innerHeight && y - rect.height >= 8 ? y - rect.height : y;
    setPos({ left: clamp(x, innerWidth - rect.width), top: clamp(top, innerHeight - rect.height) });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    if (visible) search.current?.focus({ preventScroll: true });
  }, [visible, fresh, follow, picking?.id]);

  useLayoutEffect(() => {
    menuRef.current?.querySelector(".send-to-menu__list")?.scrollTo(0, 0);
  }, [term, fresh, follow, picking?.id]);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const active = document.activeElement;
    if (event.key === "ArrowLeft" && picking && active !== search.current) {
      event.preventDefault();
      goBack();
      return;
    }
    if (event.key === "ArrowRight" && active?.classList.contains("send-to-menu__main")) {
      event.preventDefault();
      active.parentElement?.querySelector<HTMLButtonElement>(".send-to-menu__models")?.click();
      return;
    }
    const enter = event.key === "Enter";
    if (enter && event.repeat) { event.preventDefault(); return; }
    if (!(enter && active === search.current) && event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(".send-to-menu__main") ?? []);
    if (!buttons.length) return;
    // Searching never authorizes sending to the first result. Enter focuses it.
    const current = buttons.indexOf(active as HTMLElement);
    const step = event.key === "ArrowUp" ? -1 : 1;
    const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1)
      : (current + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const switchMode = (next: boolean) => {
    setFollow(next);
    setCreate(false);
    goBack();
    search.current?.focus();
  };
  const freshLabel = t(follow ? "links.newWatcherTitle" : "links.newReview");
  const existingLabel = t(follow ? "links.existingTitle" : "links.sendTitle");
  const searchLabel = t(picking ? "links.searchModel" : "links.findTarget");
  return createPortal(
    <div
      ref={menuRef} className="split-beside-menu send-to-menu"
      style={{ left: pos?.left ?? x, top: pos?.top ?? y, visibility: visible ? "visible" : "hidden" }}
      role="dialog" aria-modal="true" tabIndex={-1} aria-label={t("links.footerSendTitle")}
      onKeyDown={onMenuKeyDown} onMouseDown={event => event.stopPropagation()}
    >
      {canSend && (
        <div className="send-to-menu__mode">
          <button type="button" aria-pressed={!follow} onClick={() => switchMode(false)}>{t("links.reviewOnce")}</button>
          <button type="button" aria-pressed={follow} onClick={() => switchMode(true)}>{t("links.reviewOngoing")}</button>
        </div>
      )}
      <p>{t(follow ? "links.followHelp" : "links.onceHelp")}</p>
      <input type="search" value={query} ref={search} onChange={event => setQuery(event.target.value)}
        placeholder={searchLabel} aria-label={searchLabel} />
      <div className="send-to-menu__title">
        {picking ? (
          <button type="button" onClick={goBack} aria-label={t("links.backToAgents")}>
            <ChevronLeft size={14} aria-hidden /> {picking.label}
          </button>
        ) : <>
          <span>{fresh || choices.length ? freshLabel : existingLabel}</span>
          {!!usable.length && !!agents.length && (fresh || !choices.length) && (
            <button type="button" onClick={() => { setCreate(!fresh); setQuery(""); }}>
              {fresh ? existingLabel : freshLabel}
            </button>
          )}
        </>}
      </div>
      <div className="send-to-menu__list custom-scrollbar">
        {choices.map(({ agent, model, alternative }) => {
          const modelName = model?.label || t("mention.defaultModel");
          const pickLabel = t("links.chooseModel", { agent: agent.label });
          return (
            <div key={JSON.stringify([agent.id, model?.id])} className="send-to-menu__row">
              <button type="button" className="send-to-menu__main"
                aria-label={[agent.label, modelName].join(" · ")} title={[agent.label, modelName].join(" · ")}
                onClick={() => follow ? onWatchNew(agent.id, model) : onSendNew(agent.id, model)}>
                {picking ? <span className="send-to-menu__label">{modelName}</span> : <>
                  <BrandMark id={agent.id} label={agent.label} size={15} tone="mono" />
                  <span className="send-to-menu__label">{agent.label}</span>
                  {!alternative && <span className="send-to-menu__agent">{modelName}</span>}
                </>}
              </button>
              {alternative && (
                <button type="button" className="send-to-menu__models" title={pickLabel} aria-label={pickLabel}
                  onClick={() => { setCreate(true); setChoosing(agent.id); setQuery(""); }}>
                  <span className="send-to-menu__label">{modelName}</span>
                  <ChevronRight size={14} aria-hidden />
                </button>
              )}
            </div>
          );
        })}
        {shownTargets.slice(0, 50).map(target => (
          <button key={target.sessionId} type="button" className="send-to-menu__main"
            onClick={() => follow ? onWatchExisting(target.sessionId) : onSend(target.sessionId)}>
            <span className="send-to-menu__label" title={target.label}>{target.label}</span>
            <span className="send-to-menu__agent" title={target.model || target.agentLabel}>
              {[target.beside && t("links.currentWork"), target.agentLabel, target.model].filter(Boolean).join(" · ")}
            </span>
          </button>
        ))}
        {!choices.length && !shownTargets.length && <p role="status">{t("links.noResult")}</p>}
      </div>
    </div>,
    document.body,
  );
}
