import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, Check, Clock, KeyRound, Layers, Monitor, Search, Settings2, X } from "lucide-react";
import { t } from "../lib/i18n";
import { matchesModel, menuModelName, sharedRecentKey, splitModelMeta, type MenuGroup, type MenuRow } from "../lib/modelMenu";
import { getRecentModels } from "../lib/recentModels";
import { BrandMark } from "./BrandMark";

type CustomSource = { entryId: string; label: string };
type Props = {
  agent: string;
  agentId: string;
  customId?: string;
  groups: MenuGroup[];
  customSources: CustomSource[];
  selected?: string;
  initialQuery: string;
  note: string | null;
  sharedUnavailable?: boolean;
  onPick: (row: MenuRow) => void;
  onCustom: (entryId: string, modelId: string) => void;
  onUseNative?: () => void;
  onConfigure?: () => void;
  onAddKey?: () => void;
};

type Source = MenuGroup & { custom?: CustomSource };
type Option = { row: MenuRow; source: Source; lastUsed?: number };
const RECENT = "@recent";
const ALL = "@all";

function recentTime(time: number) {
  const diff = Date.now() - time;
  if (diff < 60_000) return t("composer.justNow");
  if (diff < 3_600_000) return t("common.minutesAgo", { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t("common.hoursAgo", { n: Math.floor(diff / 3_600_000) });
  return t("common.daysAgo", { n: Math.floor(diff / 86_400_000) });
}

/** The executor never changes here. A source can contain native and shared
 * routes, so keep the original row through filtering, recents and selection. */
export function ComposerModelPicker({
  agent, agentId, groups, customSources, selected, customId, initialQuery, note, onPick, onCustom,
  onUseNative, onConfigure, onAddKey, sharedUnavailable = false,
}: Props) {
  const id = useId();
  const search = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [chosen, setChosen] = useState<string>();
  const [cursor, setCursor] = useState<string>();
  const [hasFocus, setHasFocus] = useState(false);
  const [custom, setCustom] = useState({ key: selected ?? "", text: customId ?? "" });
  const term = query.trim();

  const sources = useMemo(() => {
    const all: Source[] = [
      ...groups.map(g => g.label === "Models" ? { ...g, label: agent } : g),
      ...customSources.map(item => ({ key: "custom:" + item.entryId, label: item.label, rows: [], custom: item })),
    ];
    return all;
  }, [groups, customSources, agent]);

  const recent = useMemo(() => {
    const keys = new Map<string, Option>();
    for (const source of sources) {
      for (const row of source.rows) {
        if (row.native) keys.set(row.native.id, { row, source });
        if (row.bridge) keys.set(sharedRecentKey(agentId, row.bridge), {
          row: row.native ? { ...row, native: undefined } : row, source,
        });
      }
    }
    const used = new Set<string>();
    return getRecentModels(new Set(keys.keys())).flatMap(item => {
      const entry = keys.get(item.modelId);
      if (!entry || used.has(entry.row.key)) return [];
      used.add(entry.row.key);
      return [{ ...entry, lastUsed: item.lastUsedAt }];
    });
  }, [agentId, sources]);

  const visible = useMemo(() => !term ? sources : sources.flatMap(source => {
    const rows = source.rows.filter(row => matchesModel(source, row, term));
    const customMatch = source.custom && source.label.toLowerCase().includes(term.toLowerCase());
    return rows.length || customMatch ? [{ ...source, rows }] : [];
  }), [sources, term]);
  const bound = sources.find(source => source.key === selected || source.rows.some(row => row.key === selected));
  const tabs: Source[] = [...visible];
  if (term && visible.length > 1) tabs.unshift({ key: ALL, label: t("route.all"), rows: [] });
  if (!term && recent.length && sources.length > 1) {
    tabs.unshift({ key: RECENT, label: t("composer.recentlyUsed"), rows: [] });
  }
  const current = tabs.find(tab => tab.key === chosen) ?? (term ? tabs[0] : bound ?? visible[0]);
  const options: Option[] = current?.key === RECENT ? recent
    : (current?.key === ALL ? visible : current ? [current] : [])
        .flatMap(source => source.rows.map(row => ({ source, row })));
  const withOrigin = current?.key === RECENT || current?.key === ALL;
  const selectedIndex = options.findIndex(option => option.row.key === selected);
  const activeIndex = options.findIndex(option => option.row.key === cursor);
  const highlight = activeIndex >= 0 ? activeIndex : term && options.length ? 0 : -1;
  const preview = highlight >= 0 ? highlight : selectedIndex;
  const showRail = sources.length > 1 && tabs.length > 0;
  // Keep the anchor stable while searching and changing source, with enough
  // vertical room (up to 10 compact rows) so users scan models at a glance
  // instead of peering through a narrow letterbox slit.
  const pageRows = Math.min(10, sources.reduce((rows, source) => Math.max(rows, source.rows.length),
    Math.max(5, sources.length + (recent.length ? 1 : 0), recent.length)));
  const customSource = current?.custom;
  const customText = custom.key === current?.key ? custom.text : "";
  const resultsName = current && !withOrigin
    ? t("route.sourceList", { source: current.label }) : t("route.menu", { agent });

  useLayoutEffect(() => { search.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    rail.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current?.key, showRail, term]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [current?.key, term]);
  useLayoutEffect(() => {
    if (preview >= 0) list.current?.children[preview]?.scrollIntoView({ block: "nearest" });
  }, [current?.key, preview, term, pageRows]);

  const unavailable = (row: MenuRow) => sharedUnavailable && !!row.bridge && !row.native;
  function browse(source: Source) {
    setChosen(source.key);
    setCursor(undefined);
  }
  function change(value: string) {
    setChosen(undefined);
    setCursor(undefined);
    setQuery(value);
  }
  function move(event: KeyboardEvent, delta: number) {
    if (!options.length) return;
    event.preventDefault();
    event.stopPropagation();
    const n = options.length;
    const from = highlight < 0 ? selectedIndex : highlight;
    const next = from < 0 ? (delta > 0 ? 0 : n - 1) : (from + delta + n) % n;
    setCursor(options[next]!.row.key);
  }
  function searchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      move(event, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (highlight >= 0 && !unavailable(options[highlight]!.row)) onPick(options[highlight]!.row);
      else if (current?.custom) list.current?.parentElement?.querySelector("input")?.focus();
    } else if (event.key === "ArrowLeft" && !query && showRail) {
      event.preventDefault();
      rail.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }
  }
  function sourceKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      if (current?.custom) list.current?.parentElement?.querySelector("input")?.focus();
      else {
        setCursor(options[Math.max(0, selectedIndex)]?.row.key);
        search.current?.focus();
      }
      return;
    }
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === "ArrowDown" ? (index + 1) % tabs.length
      : event.key === "ArrowUp" ? (index + tabs.length - 1) % tabs.length : -1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    browse(tabs[next]!);
    (rail.current?.children[next] as HTMLButtonElement | undefined)?.focus();
  }

  return (
    <>
      <div className="model-picker__head">
        <div className="composer-menu__search">
          <Search size={14} aria-hidden />
          <input ref={search} type="search" role="combobox" aria-expanded="true"
            aria-controls={id} aria-autocomplete="list" autoComplete="off" spellCheck={false}
            aria-activedescendant={highlight >= 0 ? id + "-" + highlight : undefined}
            value={query} placeholder={t("route.search")} aria-label={t("route.search")}
            onFocus={() => setHasFocus(true)} onBlur={() => setHasFocus(false)}
            onChange={event => change(event.target.value)} onKeyDown={searchKey} />
          {query && <button type="button" aria-label={t("route.clear")} title={t("route.clear")}
            onClick={() => { change(""); search.current?.focus(); }}><X size={13} /></button>}
        </div>
        {onAddKey && <button type="button" title={t("composer.addApiKeyTitle")} aria-label={t("composer.addApiKeyMenu")}
          onClick={onAddKey}><KeyRound size={14} /></button>}
        {onConfigure && <button type="button" title={t("composer.configureModelsTitle")} aria-label={t("composer.configureModels")}
          onClick={onConfigure}><Settings2 size={14} /></button>}
      </div>
      <div className="model-picker__body" style={{ height: 10 + pageRows * 28 }}>
        {showRail && <div className="model-picker__sources" ref={rail} role="group" aria-label={t("route.sources")}>
          {tabs.map((source, index) => {
            const count = source.key === RECENT ? recent.length
              : source.key === ALL ? visible.reduce((sum, item) => sum + item.rows.length, 0)
              : source.rows.length;
            return (
              <button type="button" key={source.key} title={source.label} aria-label={source.label}
                tabIndex={current?.key === source.key ? 0 : -1} aria-pressed={current?.key === source.key}
                onKeyDown={event => sourceKey(event, index)} onClick={() => browse(source)}>
                {source.key === RECENT ? <Clock size={14} aria-hidden />
                  : source.key === ALL ? <Layers size={14} aria-hidden />
                  : source.key.startsWith("local:") ? <Monitor size={14} aria-hidden />
                  : <BrandMark label={source.label} tone="mono" size={15} />}
                <span className="model-picker__source-name">{source.label}</span>
                {count > 0 && <span className="model-picker__source-count">{count}</span>}
              </button>
            );
          })}
        </div>}
        <div className="model-picker__content">
          <div className="model-picker__list" ref={list} role="listbox" aria-label={resultsName} id={id}>
            {options.map(({ row, source, lastUsed }, index) => {
              const label = menuModelName(row);
              const { name, meta } = splitModelMeta(label);
              const facts = row.hint ? meta.split(/,\s*/).filter(part => !/^local$/i.test(part)).join(", ") : meta;
              const info = [withOrigin && source.label, row.hint, lastUsed ? recentTime(lastUsed) : facts]
                .filter(Boolean).join(" · ");
              const picked = selected === row.key;
              const description = [...new Set([source.label, row.label, row.hint, row.modelId, row.native?.id, row.native?.description])]
                .filter(Boolean).join("\n");
              return (
                <button key={row.key} type="button" role="option" tabIndex={-1} id={id + "-" + index}
                  aria-selected={picked} title={description} disabled={unavailable(row)}
                  className={hasFocus && highlight === index ? "is-cursor" : undefined}
                  onMouseDown={event => event.preventDefault()} onClick={() => onPick(row)}>
                  <span className="model-picker__name">{name}</span>
                  {info && <span className="model-picker__meta">{info}</span>}
                  {picked && <Check size={13} strokeWidth={2.2} aria-hidden />}
                </button>
              );
            })}
          </div>
          {!options.length && !customSource && (
            <div className="model-picker__empty" role="status">
              {term ? t("composer.noModelMatches", { query: term }) : t("composer.noVisibleModels")}
            </div>
          )}
          {customSource && (
            <div className="model-picker__custom">
              <label htmlFor={id + "-custom"}>{t("composer.sourceNoPresetList", { label: customSource.label })}</label>
              <div>
                <input type="text" id={id + "-custom"} disabled={sharedUnavailable} value={customText} autoComplete="off" spellCheck={false}
                  placeholder={t("composer.customModelPlaceholder", { sample: "provider-model-id" })}
                  aria-label={t("composer.customModelAria")}
                  onChange={event => setCustom({ key: current!.key, text: event.target.value })}
                  onKeyDown={event => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!sharedUnavailable && customText.trim()) onCustom(customSource.entryId, customText.trim());
                  }} />
                <button type="button" title={t("route.customApply")} aria-label={t("route.customApply")}
                  disabled={sharedUnavailable || !customText.trim()} onClick={() => onCustom(customSource.entryId, customText.trim())}>
                  <ArrowRight size={15} aria-hidden />
                </button>
              </div>
            </div>
          )}
          {onUseNative && !term && (
            <button className="model-picker__native" type="button" onClick={onUseNative}>
              {t("composer.useAgentOwnModels", { agent })}
            </button>
          )}
        </div>
      </div>
      {note && <div className="composer-menu__bridge-note">{note}</div>}
    </>
  );
}
