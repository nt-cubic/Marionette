import { Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale, useT } from "../lib/i18n";
import { navigationPrompt, type UserPrompt } from "../lib/promptPresentation";
import { filterJumpItems, nextListIndex, promptSummary, type JumpItem } from "../lib/sessionNav";

export type PromptUnit = { key: string; index: number; event: UserPrompt };

type OutlineProps = {
  units: PromptUnit[];
  pinned: boolean;
  onPin: (open: boolean) => void;
  onLoadOlder?: () => Promise<boolean>;
  olderLoading?: boolean;
  onJump: (index: number, key: string) => void;
};

/** Hover for a glance. Click or use the Jump shortcut to search the same list.
 * Closed outlines never format dates, parse prompts or mount offscreen rows. */
export function MessageOutline({ units, pinned, onPin, onJump, onLoadOlder, olderLoading }: OutlineProps) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<number>();
  const [preview, setPreview] = useState(false);
  const open = pinned || preview;
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  useEffect(() => {
    if (!preview) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      cancel();
      setPreview(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [preview]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (root.current?.contains(event.target as Node)) return;
      cancel();
      setPreview(false);
      onPin(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, onPin]);

  const showRail = units.length >= 2 || !!onLoadOlder;
  if (!pinned && !showRail) return null;

  return (
    <div ref={root} className={open ? "message-outline is-open" : "message-outline"}
      onMouseEnter={() => {
        cancel();
        if (!open) timer.current = window.setTimeout(() => setPreview(true), 180);
      }}
      onMouseLeave={() => {
        cancel();
        if (!pinned) timer.current = window.setTimeout(() => setPreview(false), 160);
      }}>
      {showRail && (
        <button className="message-outline__rail" type="button" aria-haspopup="dialog"
          aria-expanded={open} aria-label={t("v2chrome.outlineAria")}
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            cancel();
            setPreview(false);
            onPin(!pinned);
          }}>
          {!units.length && <span aria-hidden className="message-outline__rail-dot" />}
          {units.slice(-8).map(item =>
            <span key={item.key} aria-hidden className="message-outline__rail-dot" />)}
        </button>
      )}
      {open && (
        <PromptPicker units={units} pinned={pinned} onJump={onJump}
          onLoadOlder={onLoadOlder} olderLoading={olderLoading}
          onPin={next => { cancel(); setPreview(false); onPin(next); }}
          dismiss={() => { cancel(); setPreview(false); onPin(false); }} />
      )}
    </div>
  );
}

function PromptPicker({ units, pinned, onPin, onJump, onLoadOlder, olderLoading, dismiss }: OutlineProps & { dismiss: () => void }) {
  const t = useT();
  const locale = useLocale();
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [origin] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const [query, setQuery] = useState("");
  const beforePage = useRef<string>();
  const [pageFailed, setPageFailed] = useState(false);
  const partial = !!onLoadOlder;
  const [selected, setSelected] = useState<string | undefined>();
  const [scrollable, setScrollable] = useState(false);
  useLayoutEffect(() => {
    const box = list.current;
    if (pinned || !box) return;
    const measure = () => setScrollable(box.scrollHeight > box.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [pinned, units]);
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    ...(pinned ? { month: "numeric", day: "numeric" } as const : {}),
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }), [locale, pinned]);
  const entries = useMemo<JumpItem[]>(() => units.map(({ key, index, event }) => {
    const value = pinned || partial ? Date.parse(event.createdAt) : NaN;
    return {
      key, index, text: navigationPrompt(event), createdAt: event.createdAt,
      timeLabel: Number.isFinite(value) ? date.format(value) : "",
    };
  }), [units, date, pinned, partial]);
  const results = useMemo(() => filterJumpItems(entries, query), [entries, query]);
  const loadEarlier = async () => {
    if (olderLoading || !onLoadOlder) return;
    // The first visible batch can contain no user messages (long tool turns).
    // Keep the query alive and never steal focus from a hovered composer.
    beforePage.current = query.trim() ? undefined : units[0]?.key;
    if (pinned) input.current?.focus({ preventScroll: true });
    setPageFailed(false);
    if (!await onLoadOlder()) {
      beforePage.current = undefined;
      setPageFailed(true);
    }
  };
  const found = selected ? results.findIndex(row => row.key === selected) : -1;
  const active = found >= 0 ? found : query.trim() ? 0 : Math.max(0, results.length - 1);
  const current = results[active];
  const close = () => {
    dismiss();
    if (origin?.isConnected) origin.focus({ preventScroll: true });
  };
  const choose = (item: JumpItem) => {
    close();
    onJump(item.index, item.key);
  };
  useLayoutEffect(() => {
    if (pinned) input.current?.focus({ preventScroll: true });
  }, [pinned]);
  useLayoutEffect(() => {
    const box = list.current;
    const row = box?.children[active];
    if (!box || !row) return;
    const bounds = box.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    if (item.bottom > bounds.bottom) box.scrollTop += item.bottom - bounds.bottom + 4;
    else if (item.top < bounds.top) box.scrollTop -= bounds.top - item.top + 4;
  }, [active, current?.key, query, pinned, scrollable]);
  useLayoutEffect(() => {
    const key = beforePage.current;
    if (!key || query.trim() || results[0]?.key === key) return;
    beforePage.current = undefined;
    // Show the last newly revealed question just above the old page boundary,
    // even when the list had been scrolled all the way to the latest entry.
    const at = results.findIndex(row => row.key === key) - 1;
    const box = list.current;
    const row = box?.children[at];
    if (!box || !row) return;
    setSelected(results[at]!.key);
    box.scrollTop += row.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 4;
  }, [results, query]);

  return (
    <div className={pinned ? "message-outline__panel" : "message-outline__panel is-preview"}
      role="dialog" aria-label={t("nav.jumpTitle")}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          event.preventDefault();
          close();
        }
      }}>
      {!pinned ? (
        <button type="button" className="message-outline__panel-head" title={t("nav.jumpPlaceholder")}
          onMouseDown={event => event.preventDefault()} onClick={() => onPin(true)}>
          <strong>{t("v2chrome.outlineYou")}</strong>
          <Search size={13} aria-hidden />
          <span>{t(onLoadOlder ? "v2chrome.outlineLoaded" : "v2chrome.outlineCount", { count: String(units.length) })}</span>
        </button>
      ) : (
        <div className="jump-bar">
          <Search size={14} aria-hidden />
          <input className="find-bar__input" type="text" ref={input} value={query}
            placeholder={t(onLoadOlder ? "v2chrome.outlineFilterLoaded" : "nav.jumpPlaceholder")} aria-label={t("nav.jumpPlaceholder")}
            role="combobox" aria-expanded aria-controls={id} aria-autocomplete="list"
            aria-activedescendant={current ? id + "-" + active : undefined}
            spellCheck={false}
            onChange={event => { beforePage.current = undefined; setQuery(event.target.value); setSelected(undefined); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (current) choose(current);
              } else if (event.key === "ArrowUp" || event.key === "ArrowDown" ||
                         event.key === "Home" || event.key === "End") {
                event.preventDefault();
                setSelected(results[nextListIndex(results.length, active, event.key)]?.key);
              }
            }}
          />
          <span className="find-bar__count" title={t("nav.jumpHint")} role="status">
            {current ? t("find.counter", { i: active + 1, n: results.length }) : ""}
          </span>
          <button type="button" className="find-bar__btn" title={t("common.close")}
            aria-label={t("common.close")} onClick={close}><X size={13} /></button>
        </div>
      )}
      <div id={id} className="jump-list custom-scrollbar" ref={list} role="listbox" aria-label={t("nav.jumpAria")}>
        {results.map((item, index) => (
          <button key={item.key} id={id + "-" + index} type="button" tabIndex={-1}
            role="option" aria-selected={pinned && index === active}
            className={pinned && index === active ? "jump-list__row is-active" : "jump-list__row"}
            title={promptSummary(item.text, 200)} onMouseDown={event => event.preventDefault()}
            onClick={() => choose(item)}>
            {/* Earlier records may include tools, so their line count cannot tell us the prompt number. */}
            {!pinned && <span className="message-outline__idx">{partial ? item.timeLabel : index + 1}</span>}
            <span className="jump-list__text">{promptSummary(item.text) || t("v2chrome.outlineEmpty")}</span>
            {pinned && <time dateTime={item.createdAt} className="jump-list__time">{item.timeLabel}</time>}
          </button>
        ))}
      </div>
      {!current && <p className="jump-list__empty" role="status">
        {t(onLoadOlder ? "v2chrome.outlineNoLoadedMatch" : units.length ? "nav.jumpEmpty" : "nav.jumpEmptyList")}
      </p>}
      {onLoadOlder ? (
        <button type="button" className="message-outline__panel-foot message-outline__earlier"
          aria-controls={id} disabled={olderLoading} onMouseDown={event => event.preventDefault()}
          title={pageFailed ? t("history.pageFailed") : undefined} onClick={loadEarlier}>
          <span role="status">{t(olderLoading ? "transcript.loadingOlder"
            : pageFailed ? "v2chrome.outlineRetry" : "v2chrome.outlineEarlier")}</span>
        </button>
      ) : !pinned && scrollable && (
        <div className="message-outline__panel-foot">{t("v2chrome.outlineScrollMore")}</div>
      )}
    </div>
  );
}
