import { Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../lib/i18n";
import type { LinkStopReason, SessionLink } from "../../lib/links";
import "./links.css";

const MIN_ROUNDS = 1;
const MAX_ROUNDS = 20;

const clampRounds = (value: number) =>
  Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, Math.round(value) || MIN_ROUNDS));

type WatchingPatch = {
  auto?: boolean;
  paused?: boolean;
  goal?: string;
  maxRounds?: number;
};

export type WatchingStripProps = {
  link: SessionLink;
  sourceLabel: string;
  asleep: boolean;
  onOpenSource(): void;
  onReview(): void;
  onUpdate(patch: WatchingPatch): void;
  onRemove(): void;
};

function stopLabel(reason: LinkStopReason, t: ReturnType<typeof useT>): string {
  switch (reason) {
    case "done":
      return t("links.stopDone");
    case "needs_user":
      return t("links.stopNeedsUser");
    case "no_verdict":
      return t("links.stopNoVerdict");
    case "round_limit":
      return t("links.stopRoundLimit");
    case "repeated":
      return t("links.stopRepeated");
    case "send_failed":
      return t("links.stopSendFailed");
  }
}

/** The dialog that watches another: one 26px line above its composer. */
export function WatchingStrip({
  link,
  sourceLabel,
  asleep,
  onOpenSource,
  onReview,
  onUpdate,
  onRemove,
}: WatchingStripProps) {
  const t = useT();
  const [planOpen, setPlanOpen] = useState(false);
  const [goal, setGoal] = useState(link.goal);
  const [maxRounds, setMaxRounds] = useState(() => clampRounds(link.maxRounds));
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!planOpen) return;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setPlanOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Esc also interrupts a turn; here it only closes this.
      event.stopPropagation();
      setPlanOpen(false);
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onDown);
      document.addEventListener("keydown", onKey, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [planOpen]);

  const openPlan = () => {
    setGoal(link.goal);
    setMaxRounds(clampRounds(link.maxRounds));
    setPlanOpen(true);
  };

  const startAuto = () => {
    onUpdate({ auto: true, goal, maxRounds: clampRounds(maxRounds), paused: false });
    setPlanOpen(false);
  };

  let status: ReactNode = null;
  // Waiting on a click outranks why the loop last stopped.
  if (!link.paused && asleep && link.pendingRounds > 0) {
    status = (
      <span className="link-strip__status">
        <span className="link-strip__status-text">
          {t("links.pendingRounds", { count: link.pendingRounds })}
        </span>
        <button type="button" className="link-strip__text-btn" onClick={onReview}>
          {t("links.reviewNow")}
        </button>
      </span>
    );
  } else if (link.stopReason) {
    const warn = link.stopReason !== "done";
    status = (
      <span className={`link-strip__status${warn ? " is-warn" : ""}`}>
        <span className="link-strip__status-text">{stopLabel(link.stopReason, t)}</span>
      </span>
    );
  } else if (link.paused) {
    status = (
      <span className="link-strip__status">
        <span className="link-strip__status-text">{t("links.paused")}</span>
      </span>
    );
  } else if (link.pendingRounds > 0) {
    status = (
      <span className="link-strip__status">
        <span className="link-strip__status-text">
          {t("links.pendingRounds", { count: link.pendingRounds })}
        </span>
      </span>
    );
  } else if (link.auto) {
    status = (
      <span className="link-strip__status">
        <span className="link-strip__status-text">
          {t("links.autoProgress", { rounds: link.rounds, max: link.maxRounds })}
        </span>
      </span>
    );
  }

  return (
    <div className="link-strip-wrap" ref={boxRef}>
      {planOpen && (
        <div className="link-popover" role="dialog" aria-label={t("links.autoSend")}>
          <input
            type="text"
            className="link-popover__goal"
            placeholder={t("links.goalPlaceholder")}
            aria-label={t("links.goalPlaceholder")}
            value={goal}
            autoFocus
            onChange={(event) => setGoal(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                startAuto();
              }
            }}
          />
          <div className="link-popover__rounds">
            <span className="link-popover__rounds-label">
              {t("links.maxRounds", { count: maxRounds })}
            </span>
            <button
              type="button"
              className="link-popover__step"
              title={t("links.decreaseRounds")}
              aria-label={t("links.decreaseRounds")}
              disabled={maxRounds <= MIN_ROUNDS}
              onClick={() => setMaxRounds((value) => clampRounds(value - 1))}
            >
              −
            </button>
            <button
              type="button"
              className="link-popover__step"
              title={t("links.increaseRounds")}
              aria-label={t("links.increaseRounds")}
              disabled={maxRounds >= MAX_ROUNDS}
              onClick={() => setMaxRounds((value) => clampRounds(value + 1))}
            >
              +
            </button>
          </div>
          <div className="link-popover__actions">
            <button type="button" className="link-popover__start" onClick={startAuto}>
              {t("links.start")}
            </button>
          </div>
        </div>
      )}
      <div className={`link-strip link-strip--watching${link.paused ? " is-paused" : ""}`}>
        <button
          type="button"
          className="link-strip__source"
          title={t("links.watchingSource", { label: sourceLabel })}
          onClick={onOpenSource}
        >
          {t("links.watchingSource", { label: sourceLabel })}
        </button>
        {status}
        <div className="link-strip__actions">
          {link.auto ? (
            <button
              type="button"
              className="link-strip__text-btn"
              onClick={() => onUpdate({ auto: false })}
            >
              {t("links.switchToManual")}
            </button>
          ) : (
            <button
              type="button"
              className="link-strip__text-btn"
              onClick={() => (planOpen ? setPlanOpen(false) : openPlan())}
            >
              {t("links.autoSend")}
            </button>
          )}
          <button
            type="button"
            className="link-strip__icon-btn"
            title={link.paused ? t("links.resume") : t("links.pause")}
            aria-label={link.paused ? t("links.resume") : t("links.pause")}
            onClick={() => onUpdate({ paused: !link.paused })}
          >
            {link.paused ? (
              <Play size={12} strokeWidth={1.5} aria-hidden />
            ) : (
              <Pause size={12} strokeWidth={1.5} aria-hidden />
            )}
          </button>
          <button
            type="button"
            className="link-strip__icon-btn"
            title={t("links.remove")}
            aria-label={t("links.remove")}
            onClick={onRemove}
          >
            <X size={12} strokeWidth={1.5} aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

export type WatchedStripProps = {
  watchers: { linkId: string; sessionId: string; label: string; paused: boolean }[];
  onOpen(sessionId: string): void;
};

/** The dialog being watched: everyone watching it, one line above its composer. */
export function WatchedStrip({ watchers, onOpen }: WatchedStripProps) {
  const t = useT();
  if (watchers.length === 0) return null;
  return (
    <div className="link-strip link-strip--watchers">
      {watchers.map((watcher) => (
        <button
          key={watcher.linkId}
          type="button"
          className={`link-strip__watcher${watcher.paused ? " is-paused" : ""}`}
          title={
            watcher.paused
              ? t("links.watcherPaused", { label: watcher.label })
              : t("links.watcherLooking", { label: watcher.label })
          }
          onClick={() => onOpen(watcher.sessionId)}
        >
          {watcher.paused
            ? t("links.watcherPaused", { label: watcher.label })
            : t("links.watcherLooking", { label: watcher.label })}
        </button>
      ))}
    </div>
  );
}

export type LinkHintProps = {
  sourceLabel: string;
  onFollow(): void;
  onDismiss(): void;
};

/** Paste hint: "from X — follow it?" shown once above the composer. */
export function LinkHint({ sourceLabel, onFollow, onDismiss }: LinkHintProps) {
  const t = useT();
  return (
    <div className="link-strip link-strip--hint">
      <span className="link-strip__hint-text" title={sourceLabel}>{t("links.relaySend", { label: sourceLabel })}</span>
      <button type="button" className="link-strip__text-btn is-accent" onClick={onFollow}
        title={t("links.hint", { label: sourceLabel })}>
        {t("links.follow")}
      </button>
      <button
        type="button"
        className="link-strip__icon-btn"
        title={t("links.dismiss")}
        aria-label={t("links.dismiss")}
        onClick={onDismiss}
      >
        <X size={12} strokeWidth={1.5} aria-hidden />
      </button>
    </div>
  );
}
