import { Check, ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useT } from "../lib/i18n";
import { SPEC_ACTION_EVENT, type SpecSpec } from "../lib/specSchema";
import "../styles/conversation-canvas.css";

type CanvasSpec = Extract<SpecSpec, { type: "canvas" }>;

// Virtual rows unmount. Remember only views that the reader actually changed.
// Weak keys share the lifetime of a reply, even across same-titled reports.
export const CanvasOwner = createContext<object | null>(null);
type CanvasView = {
  contents: string; open: boolean; query: string; offset: number;
  selectedIds: Set<string>; collapsedGroupIds: Set<string>;
};
const views = new WeakMap<object, Map<string, CanvasView>>();

export function ConversationCanvas({ spec, position }: { spec: CanvasSpec; position?: string }) {
  const t = useT();
  const owner = useContext(CanvasOwner);
  const [initial] = useState(() => {
    const old = owner && position ? views.get(owner)?.get(position) : undefined;
    return old && old.contents === JSON.stringify(spec) ? old : undefined;
  });
  const [open, setOpen] = useState(initial?.open ?? true);
  const [query, setQuery] = useState(initial?.query ?? "");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => initial?.selectedIds ?? new Set());
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(() => initial?.collapsedGroupIds ?? new Set());
  const contents = useRef<string | undefined>(initial?.contents);
  const groups = useRef<HTMLDivElement>(null);
  const offset = useRef(initial?.offset ?? 0);
  const previousQuery = useRef(query);
  function remember() {
    if (!owner || !position) return;
    if (open && !query && !selectedIds.size && !collapsedGroupIds.size && !offset.current) {
      views.get(owner)?.delete(position);
      return;
    }
    contents.current ??= JSON.stringify(spec);
    const saved = views.get(owner) ?? new Map<string, CanvasView>();
    saved.set(position, { contents: contents.current, open, query, offset: offset.current, selectedIds, collapsedGroupIds });
    views.set(owner, saved);
  }
  // A filter starts at its first match. Closing the report or recycling a
  // transcript row should instead return to the same point inside the list.
  useLayoutEffect(() => {
    if (previousQuery.current !== query) offset.current = 0;
    previousQuery.current = query;
    if (groups.current) groups.current.scrollTop = offset.current;
  }, [open, query]);
  useLayoutEffect(remember, [owner, position, spec, open, query, selectedIds, collapsedGroupIds]);
  const search = useRef<HTMLInputElement>(null);
  const normalizedQuery = query.trim().normalize("NFKC").toLocaleLowerCase();

  const visibleGroups = useMemo(() => {
    if (!normalizedQuery) return spec.groups;
    return spec.groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          [group.title, item.title, item.text ?? "", ...item.tags]
            .join("\n")
            .normalize("NFKC").toLocaleLowerCase()
            .includes(normalizedQuery),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [normalizedQuery, spec.groups]);

  const selectedItems = useMemo(
    () => spec.groups.flatMap((group) => group.items.filter((item) => selectedIds.has(item.id))),
    [selectedIds, spec.groups],
  );

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleGroup = (id: string) => {
    setCollapsedGroupIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hiddenSelection = selectedItems.length - visibleGroups.reduce((count, group) =>
    count + (collapsedGroupIds.has(group.id) ? 0 : group.items.filter(item => selectedIds.has(item.id)).length), 0);

  const quoteSelected = (event: MouseEvent<HTMLButtonElement>) => {
    if (selectedItems.length === 0) return;
    const selectedText = selectedItems
      .map((item) => `- ${item.title}${item.text ? `\n  ${item.text}` : ""}`)
      .join("\n");
    const heading = spec.title ? t("canvas.quoteFrom", { title: spec.title }) : t("canvas.quoteText");
    const prompt = `${heading}\n\n${selectedText}`;
    event.currentTarget.dispatchEvent(new CustomEvent<string>(SPEC_ACTION_EVENT, { detail: prompt, bubbles: true }));
  };

  return (
    <section className="md-canvas" data-spec-canvas="" aria-label={t("canvas.region")}>
      <header className="md-canvas__header">
        <div className="md-canvas__heading">
          <span className="md-canvas__eyebrow">{t("canvas.label")}</span>
          {spec.title ? <strong className="md-canvas__title">{spec.title}</strong> : null}
        </div>
        <button
          type="button"
          className="md-canvas__toggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? t("canvas.collapse") : t("canvas.open")}
        </button>
      </header>
      {open && <div className="md-canvas__body">
        <div className="md-canvas__toolbar">
          <div className="md-canvas__search">
            <Search aria-hidden="true" size={14} />
            <input
              aria-label={t("canvas.search")}
              ref={search}
              type="search"
              spellCheck={false}
              onKeyDown={event => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing || !query) return;
                event.stopPropagation();
                event.preventDefault();
                setQuery("");
              }}
              value={query}
              placeholder={t("canvas.searchHint")}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query && <button type="button" className="md-canvas__clear"
              aria-label={t("canvas.clearFilter")} title={t("canvas.clearFilter")}
              onClick={() => { setQuery(""); search.current?.focus({ preventScroll: true }); }}>
              <X aria-hidden="true" size={14} />
            </button>}
          </div>
        </div>

        {visibleGroups.length === 0 ? (
          <div className="md-canvas__empty" role="status">{t("canvas.noMatches")}</div>
        ) : (
          <div className="md-canvas__groups" ref={groups} onScroll={event => {
            offset.current = event.currentTarget.scrollTop;
            remember();
          }}>
            {visibleGroups.map((group) => {
              const collapsed = collapsedGroupIds.has(group.id);
              return (
                <section className="md-canvas__group" key={group.id}>
                  <button
                    type="button"
                    className="md-canvas__group-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => toggleGroup(group.id)}
                  >
                    {collapsed ? <ChevronRight aria-hidden="true" size={14} /> : <ChevronDown aria-hidden="true" size={14} />}
                    <span>{group.title}</span>
                    <span className="md-canvas__count">{group.items.length}</span>
                  </button>
                  {!collapsed ? (
                    <div className="md-canvas__items">
                      {group.items.map((item) => {
                        const selected = selectedIds.has(item.id);
                        return (
                          <article className={`md-canvas__item${selected ? " is-selected" : ""}`} key={item.id}>
                            <button
                              type="button"
                              className="md-canvas__select"
                              role="checkbox"
                              aria-checked={selected}
                              aria-label={`${t("canvas.select")}: ${item.title}`}
                              onClick={() => toggleSelected(item.id)}
                            >
                              {selected && <Check aria-hidden="true" size={13} strokeWidth={2.5} />}
                            </button>
                            <div className="md-canvas__item-copy">
                              <div className="md-canvas__item-title">{item.title}</div>
                              {item.text ? <div className="md-canvas__item-text">{item.text}</div> : null}
                              {item.tags.length > 0 ? (
                                <div className="md-canvas__tags">
                                  {item.tags.map((tag) => (
                                    <button
                                      type="button"
                                      className="md-canvas__tag"
                                      key={tag}
                                      onClick={() => setQuery(tag)}
                                      aria-label={t("canvas.filterTag", { tag })}
                                    >
                                      {tag}
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        <footer className="md-canvas__footer">
          <span className="md-canvas__selection" aria-live="polite">
            {t("canvas.selected", { count: selectedIds.size })}
            {hiddenSelection > 0 && <button type="button" className="md-canvas__reveal" onClick={() => {
              setQuery("");
              setCollapsedGroupIds(current => {
                const next = new Set(current);
                for (const group of spec.groups) if (group.items.some(item => selectedIds.has(item.id))) next.delete(group.id);
                return next;
              });
              search.current?.focus({ preventScroll: true });
            }}>{t("canvas.showHidden", { count: hiddenSelection })}</button>}
          </span>
          <div className="md-canvas__footer-actions">
            {selectedIds.size > 0 ? (
              <button type="button" className="md-canvas__quiet-button" onClick={() => setSelectedIds(new Set())}>
                {t("canvas.clearSelection")}
              </button>
            ) : null}
            <button
              type="button"
              className="md-canvas__quote"
              disabled={selectedIds.size === 0}
              onClick={quoteSelected}
            >
              {t("canvas.quoteSelection")}
            </button>
          </div>
        </footer>
      </div>}
    </section>
  );
}
