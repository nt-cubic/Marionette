import { Pencil, Pin, PinOff, Plus, RefreshCw, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ShareHeading, useShareGroup } from "./ShareHeading";
import { entryScope } from "./MemoryScope";
import { MemoryReview } from "./MemoryReview";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  memoryDelete,
  memoryGet,
  memoryPin,
  memoryRestore,
  memoryImportPreview,
  memorySetEntryEnabled,
  memoryUpdate,
  type MemoryEntry,
  type MemoryImportSource,
  type MemoryStore,
} from "../lib/api";
import { t, useT } from "../lib/i18n";

const SOURCE_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  opencode: "OpenCode",
  zcode: "ZCode",
};

function sourceLabel(source: string): string {
  if (source === "manual") return t("share.manual");
  if (source === "session") return t("share.session");
  if (source === "claude-auto") return t("memory.claudeMemory");
  if (source === "codex-mem") return t("memory.codexMemory");
  return SOURCE_LABELS[source] ?? source;
}

/**
 * 跨 agent 共享记忆面板。
 * 打开即同步各家全局记忆；勾选 = 注入新会话；保留「从会话提炼」。
 */
type NoteEdit = Pick<MemoryEntry, "id" | "title" | "text" | "updatedAtMs">;

export const MemorySection = memo(function MemorySection({
  activeSessionId, spaceRevision,
  embedded = false,
  onCount,
}: {
  activeSessionId?: string | null;
  spaceRevision?: number;
  embedded?: boolean;
  /** Reports how many entries are lent (enabled) — feeds the rail's shared-group summary. */
  onCount?: (count: number) => void;
}) {
  const t = useT();
  const [loaded, setStore] = useState<{ key: string; data: MemoryStore } | null>(null);
  const sid = activeSessionId ?? null;
  const scopeKey = JSON.stringify([sid, spaceRevision]);
  const store = loaded?.key === scopeKey ? loaded.data : null;
  const current = useRef(scopeKey);
  current.current = scopeKey;
  const [manual, setManual] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Keep the text and its original optimistic-lock timestamp together.
  // Switching conversations must neither expose the edit nor block the next row.
  const [edits, setEdits] = useState<ReadonlyMap<string, NoteEdit>>(new Map());
  const owner = JSON.stringify([sid, store?.active?.projectId, store?.active?.spaceId]);
  const savedEdit = edits.get(owner);
  const edit = savedEdit && store?.entries.some(e => e.id === savedEdit.id) ? savedEdit : undefined;
  const editId = edit?.id ?? null;
  const changeEdit = (value?: NoteEdit) => setEdits(previous => {
    const next = new Map(previous);
    if (value) next.set(owner, value);
    else next.delete(owner);
    return next;
  });
  const [review, setReview] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MemoryEntry | null>(null);
  const [locations, setLocations] = useState(false);
  const memory = useShareGroup("memory");
  const expanded = !embedded || memory.open;
  const generation = useRef(0);
  const saving = useRef(false);
  const [refreshing, setRefreshing] = useState(false);
  const [probed, setProbed] = useState<MemoryImportSource[] | null>(null);

  useEffect(() => {
    if (!locations || !expanded || !store || store.entries.length > 0) {
      setProbed(null);
      return;
    }
    let alive = true;
    memoryImportPreview()
      .then(({ sources }) => {
        if (alive) setProbed(sources);
      })
      .catch((error) => {
        if (alive) setNote(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
  }, [locations, expanded, store]);

  const refresh = useCallback(async () => {
    if (current.current !== scopeKey) return;
    const key = ++generation.current;
    setRefreshing(true);
    try {
      const result = await memoryGet(sid);
      if (key !== generation.current) return;
      if (result.active && (result.active.sessionId ?? null) !== sid) throw Error(t("share.changedSession"));
      setStore({ key: scopeKey, data: result });
      setNote(null);
    } catch (error) {
      if (key === generation.current) setNote(error instanceof Error ? error.message : String(error));
    } finally {
      if (key === generation.current) setRefreshing(false);
    }
  }, [scopeKey, sid, t]);

  useEffect(() => {
    setNote(null);
    setDeleting(null);
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);

  const run = async (action: () => Promise<void>) => {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (error) {
      if (current.current === scopeKey) setNote(error instanceof Error ? error.message : String(error));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  const blocked = (entry: MemoryEntry) => entry.source === "claude-auto" && !entry.projectId;
  const skipped = (entry: MemoryEntry) => Boolean(entry.projectId && !entry.spaceId && store?.active?.skipProjectMemory);
  const priority = (entry: MemoryEntry) => (entry.spaceId ? 0 : entry.projectId ? 2 : 4) + (entry.pinned ? 0 : 1);
  const entries = [...(store?.entries ?? [])].sort((a, b) => priority(a) - priority(b));
  const lentCount = entries.filter(entry => entry.enabled && !blocked(entry) && !skipped(entry)).length;
  const receipt = store?.injection;
  useEffect(() => {
    onCount?.(lentCount);
  }, [lentCount, onCount]);

  return (
    <section className="context-card" id={embedded ? "context-memory" : undefined}>
      {embedded ? <ShareHeading group={memory} label={t("memory.title")} summary={note ? t("share.unavailable")
        : !store ? t("share.checking") : entries.length ? t("share.on", { count: lentCount, total: entries.length })
        : t("share.empty")} /> : <div className="context-card__heading"><span>{t("memory.title")}</span></div>}
      <div id={memory.bodyId} hidden={!expanded} className="share-details">
      {note ? (
        <p className="share-message share-error" role="alert">
          {note}
        </p>
      ) : null}

      {receipt && (receipt.eligible > 0 || receipt.unreadable) && <p className="share-message memory-receipt">
        {receipt.unreadable ? t("notes.missed") : t("notes.receipt", { used: receipt.included, total: receipt.eligible, tokens: receipt.tokens })}
        {!!(receipt.eligible - receipt.included) && " · " + t("notes.omitted", { count: receipt.eligible - receipt.included })}
      </p>}
      {store?.active?.skipProjectMemory && <p className="share-message">{t("notes.skipProject")}</p>}
      {entries.length === 0 ? (
        store && <>
          <p className="share-message">{t("share.noMemory")}</p>
          <details className="memory-locations" onToggle={e => setLocations(e.currentTarget.open)}>
            <summary>{t("share.foundPaths")}</summary>
            {locations && !probed && !note && <p role="status">{t("share.checking")}</p>}
            {probed && (probed.length > 0 ? <ul>
              {probed.map(source => <li key={source.source + ":" + source.path}>
                <span>{source.title}</span>
                <p className="memory-location">{source.path}</p>
              </li>)}
            </ul> : <p>{t("share.empty")}</p>)}
          </details>
        </>
      ) : (
        <ul className="context-lend__list custom-scrollbar scrollbar-autohide">
          {entries.map((entry) => (
            <MemoryRow
              key={entry.id}
              entry={entry}
            scope={store?.active ? entryScope(entry, store) : undefined}
            blocked={blocked(entry)}
            skipped={skipped(entry)}
            onPin={() => void run(() => memoryPin(entry.id, !entry.pinned, entry.updatedAtMs))}
            onRestore={() => void run(async () => {
              await memoryRestore(entry.id, edit?.updatedAtMs ?? entry.updatedAtMs);
              changeEdit();
            })}
              busy={busy || refreshing || (!!editId && editId !== entry.id)}
              edit={edit}
              onEditTitle={title => { if (edit) changeEdit({ ...edit, title }); }}
              onEditText={text => { if (edit) changeEdit({ ...edit, text }); }}
              onEdit={() => changeEdit({ id: entry.id, title: entry.title, text: entry.text, updatedAtMs: entry.updatedAtMs })}
              onCancelEdit={() => changeEdit()}
              onSaveEdit={() =>
                void run(async () => {
                  if (!edit || entry.id !== edit.id) return;
                  await memoryUpdate(entry.id, edit.title, edit.text, edit.updatedAtMs);
                  changeEdit();
                })
              }
              onToggle={(enabled) =>
                void run(() => memorySetEntryEnabled(entry.id, enabled, entry.updatedAtMs))
              }
              onDelete={() => setDeleting(entry)}
            />
          ))}
        </ul>
      )}

      <div className="panel-actions">
        {activeSessionId && !activeSessionId.startsWith("session-empty-") && (
          <button className="pill-action" type="button" disabled={busy || !!editId || refreshing || !store}
            title={t("rail.memoryDistillTitle")} onClick={() => setReview(activeSessionId)}>
            <Sparkles size={12} />{t("memory.distill")}
          </button>
        )}
        <button className="pill-action pill-action--icon pill-action--sm" type="button" title={t("notes.new")}
          aria-label={t("notes.new")} disabled={busy || !!editId || refreshing || !store}
          onClick={() => setManual(activeSessionId ?? "")}><Plus size={13} /></button>
        <button className="pill-action pill-action--icon pill-action--sm" type="button"
          title={t("rail.memoryRefresh")} aria-label={t("rail.memoryRefresh")}
          disabled={busy || refreshing || !!editId} onClick={() => void refresh()}>
          <RefreshCw size={12} className={refreshing ? "is-spinning" : undefined} />
        </button>
      </div>
      </div>
      {manual !== null && <MemoryReview manual session={manual} current={activeSessionId ?? ""} store={store ?? undefined}
        onClose={() => setManual(null)} onSaved={() => void refresh()} />}
      {review && <MemoryReview session={review} current={activeSessionId} store={store ?? undefined}
        onClose={() => setReview(null)} onSaved={() => void refresh()} />}
      {deleting && <ConfirmDialog title={t("share.deleteTitle")} itemName={deleting.title || t("share.untitled")}
        description={t("share.deleteHint")} onCancel={() => setDeleting(null)}
        onConfirm={() => {
          setDeleting(null);
          void run(() => memoryDelete(deleting.id, deleting.updatedAtMs));
        }} />}
    </section>
  );
});

function MemoryRow({
  entry, onPin, onRestore, scope, blocked, skipped,
  busy,
  edit,
  onEditTitle,
  onEditText,
  onEdit,
  onCancelEdit,
  onSaveEdit,
  onToggle,
  onDelete,
}: {
  entry: MemoryEntry;
  scope?: string;
  blocked: boolean;
  skipped: boolean;
  onPin: () => void;
  onRestore: () => void;
  busy: boolean;
  edit?: NoteEdit;
  onEditTitle: (v: string) => void;
  onEditText: (v: string) => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onToggle: (enabled: boolean) => void;
  onDelete: () => void;
}) {
  const t = useT();
  if (edit?.id === entry.id) {
    const { title: editTitle, text: editText } = edit;
    const conflict = entry.updatedAtMs !== edit.updatedAtMs;
    return (
      <li>
        <div className="panel-form">
          <input
            className="panel-form__input"
            aria-label={t("share.memoryTitle")} readOnly={busy}
            value={editTitle}
            onChange={(e) => onEditTitle(e.target.value)}
          />
          <textarea
            className="panel-form__input panel-form__input--area"
            aria-label={t("share.memoryBody")} readOnly={busy}
            value={editText}
            onChange={(e) => onEditText(e.target.value)}
          />
          {conflict && <p role="alert" className="share-message share-error">{t("notes.editConflict")}</p>}
          {entry.hasPrevious && !conflict && <button type="button" className="pill-action" disabled={busy || editTitle !== entry.title || editText !== entry.text}
            onClick={onRestore}><RotateCcw size={12} />{t("notes.restore")}</button>}
          <div className="panel-form__actions">
            <button className="pill-action" type="button" disabled={busy} onClick={onCancelEdit}>
              {t("common.cancel")}
            </button>
            <button className="pill-action" type="button" disabled={busy || conflict || !editText.trim()} onClick={onSaveEdit}>
              {t("common.save")}
            </button>
          </div>
        </div>
      </li>
    );
  }

  const excerpt = entry.text.trim().split(/\r?\n/).find((l) => l.trim()) ?? "";
  return (
    <li className="memory-entry">
      <label
        className="context-lend__row"
        title={[entry.originPath, entry.originPath && t("share.sourceHint"), entry.text.slice(0, 900)].filter(Boolean).join("\n")}
      >
        <input
          type="checkbox"
          checked={entry.enabled && !blocked}
          disabled={busy || blocked}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span className="context-lend__name">{entry.title || t("share.untitled")}
          {scope && <small className="memory-entry__scope" title={scope}>{scope}{skipped && " · " + t("notes.skipped")}</small>}
        </span>
        {entry.originPath && <span className="memory-entry__origin">{sourceLabel(entry.source)}</span>}
        {!entry.originPath && <span className="context-lend__meta">
          {sourceLabel(entry.source)}
          {excerpt ? ` · ${excerpt.slice(0, 48)}${excerpt.length > 48 ? "…" : ""}` : ""}
        </span>}
      </label>
      {(!entry.originPath || (scope && entry.projectId)) && !blocked && <div className="panel-entry__foot memory-entry__actions">
        {scope && <button className={"pill-action pill-action--icon pill-action--sm" + (entry.pinned ? " is-pinned" : "")}
          type="button" title={entry.pinned ? t("notes.unpin") : t("notes.pin")}
          aria-label={entry.pinned ? t("notes.unpin") : t("notes.pin")}
          disabled={busy} onClick={onPin}>{entry.pinned ? <PinOff size={11} /> : <Pin size={11} />}</button>}
        {!entry.originPath && <>
        <button
          className="pill-action pill-action--icon pill-action--sm"
          type="button"
          title={t("rail.memoryEdit")}
          aria-label={t("rail.memoryEditNamed", { name: entry.title })}
          disabled={busy}
          onClick={onEdit}
        >
          <Pencil size={11} />
        </button>
        <button
          className="pill-action pill-action--icon pill-action--sm"
          type="button"
          title={t("rail.memoryDelete")}
          aria-label={t("rail.memoryDeleteNamed", { name: entry.title })}
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 size={11} />
        </button>
        </>}
      </div>}
    </li>
  );
}
