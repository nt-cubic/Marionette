import { lazy, Suspense, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArchiveRestore, ChevronRight, Folder, FolderInput, FolderPlus, MoreHorizontal, Plus } from "lucide-react";
import { TabMenu, type TabMenuItem } from "../SplitBesideMenu";
import type { ProjectSpaces } from "../../app/useProjectSpaces";
import type { AgentConfig, Project, Session } from "../../lib/types";
import { showToast } from "../../lib/toast";
import { useT } from "../../lib/i18n";
import { orderedSpaces, parseSpaceFolds, spaceIdFor, spaceKey, type Space, type SpaceBook, type SpaceMutation, type SpaceSlice } from "../../lib/projectSpaces";
import type { SpaceEditor } from "./SpaceDialog";

const SpaceDialog = lazy(() => import("./SpaceDialog"));
const foldsKey = "marionette.space-folds.v1";
const loadFolds = () => {
  try { return parseSpaceFolds(localStorage.getItem(foldsKey)); } catch { return new Set<string>(); }
};
const canMove = (row: Session) => !row.parentSessionId && !row.lineage &&
  !["agent-worker", "chief", "chief-worker", "delegate", "worker", "staff", "subagent"].includes(row.origin ?? "");

export function useSpaceShelf(
  state: ProjectSpaces, visible: Project[], currentId: string, agents: AgentConfig[],
  create: (space: Space) => void, openProject: (id: string) => void,
) {
  const t = useT();
  const [editor, setEditor] = useState<SpaceEditor | null>(null);
  const [folds, setFolds] = useState(loadFolds);
  const [menu, setMenu] = useState<{ x: number; y: number; trigger?: HTMLElement; items: TabMenuItem[] } | null>(null);
  // Opening an unrelated group must not reveal one the user just folded.
  const [closedHere, setClosedHere] = useState<ReadonlySet<string>>(() => new Set());
  const drag = useRef<(() => void) | null>(null);
  useEffect(() => () => drag.current?.(), []);
  useEffect(() => { setClosedHere(last => last.size ? new Set() : last); }, [currentId]);
  useEffect(() => {
    for (const p of visible) {
      if (p.shelf === "library") state.ensure(p.id);
    }
  }, [visible, state]);
  const report = (error: unknown) => showToast({ text: t("space.saveFailed"), detail: String(error), tone: "error" });
  const fold = (space: Space, closed: boolean) => {
    const key = spaceKey(space);
    setClosedHere(last => {
      const next = new Set(last);
      if (closed) next.add(key);
      else next.delete(key);
      return next;
    });
    const next = new Set(folds);
    if (closed) next.add(spaceKey(space));
    else next.delete(spaceKey(space));
    setFolds(next);
    try { localStorage.setItem(foldsKey, JSON.stringify([...next])); } catch { /* window only */ }
  };
  const save = async (book: SpaceBook, patch: SpaceMutation) => {
    const next = await state.mutate(book, patch);
    if (patch.kind === "save" && !patch.space.archived) {
      const id = patch.space.id || next.spaces.find(s => !book.spaces.some(old => old.id === s.id))?.id;
      const created = next.spaces.find(s => s.id === id);
      if (created) fold(created, false);
      openProject(book.projectId);
    }
    return next;
  };
  const move = (book: SpaceBook, session: Session, destination: string | null) => {
    if (destination === spaceIdFor(book, session)) return;
    void save(book, { kind: "move", sessionId: session.id, spaceId: destination }).then(next => {
      const group = next.spaces.find(s => s.id === destination);
      if (group) fold(group, false);
      openProject(book.projectId);
    }).catch(report);
  };
  const working = (p: string) => state.issues.has(p) ? undefined : state.books.get(p);

  const projectItems = (project: Project): TabMenuItem[] => {
    const book = working(project.id);
    if (!book) return state.issues.has(project.id) ? [{
      key: "retry", label: t("space.retry"), run: () => { void state.refresh(project.id); },
    }] : [];
    const items: TabMenuItem[] = [{ key: "new-space", label: t("space.new"), icon: <FolderPlus size={13} aria-hidden />,
      run: () => setEditor({ book, project }) }];
    if (book.spaces.some(s => s.archived)) items.push({
      key: "restore", label: t("space.archived"), icon: <ArchiveRestore size={13} aria-hidden />,
      run: () => setEditor({ book, project, archived: true }),
    });
    return items;
  };

  const sessionItems = (row: Session): TabMenuItem[] => {
    const project = visible.find(p => p.id === row.projectId);
    const book = working(row.projectId);
    if (!project || !book || !canMove(row)) return [];
    const items: TabMenuItem[] = [];
    if (orderedSpaces(book).length) items.push({
      key: "move-space", label: t("space.move"), icon: <FolderInput size={13} aria-hidden />,
      run: () => setEditor({ book, project, moving: row }),
    });
    items.push({ key: "capture", label: t("space.capture"), icon: <FolderPlus size={13} aria-hidden />,
      run: () => setEditor({ book, project, source: row }) });
    return items;
  };
  const openMenu = (space: Space, x: number, y: number, trigger?: HTMLElement) => {
    const project = visible.find(p => p.id === space.projectId);
    const book = working(space.projectId);
    if (!book || !project) return;
    const ids = orderedSpaces(book).map(s => s.id);
    const index = ids.indexOf(space.id);
    const swap = (by: number) => {
      const next = ids.slice();
      next.splice(index, 1);
      next.splice(index + by, 0, space.id);
      void save(book, { kind: "reorder", ids: next }).catch(report);
    };
    const items: TabMenuItem[] = [
      { key: "edit", label: t("space.edit"), run: () => setEditor({ book, project, space }) },
    ];
    if (ids.length > 1) items.push(
      { key: "up", label: t("space.up"), disabled: index === 0, run: () => swap(-1) },
      { key: "down", label: t("space.down"), disabled: index === ids.length - 1, run: () => swap(1) },
    );
    items.push({ key: "archive", label: t("space.archive"), separatorBefore: true,
      run: () => setEditor({ book, project, space, archiving: true }) });
    setMenu({ x, y, trigger, items });
  };

  // WebView2 can reserve native drop events for file imports. Keep pointer
  // movement inside the shelf and leave the original click/double click intact.
  const startDrag = (e: ReactPointerEvent, row: Session) => {
    if (e.button !== 0 || !e.isPrimary || !canMove(row)) return;
    const book = working(row.projectId);
    if (!book || !orderedSpaces(book).length) return;
    drag.current?.();
    const origin = e.currentTarget as HTMLElement;
    const { clientX, clientY, pointerId } = e;
    let target: HTMLElement | null = null;
    let armed = false;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    const cleanup = () => {
      target?.classList.remove("is-space-drop");
      origin.classList.remove("is-space-drag");
      events.abort();
      drag.current = null;
      if (origin.hasPointerCapture(pointerId)) origin.releasePointerCapture(pointerId);
    };
    const over = (event: PointerEvent) => {
      if (pointerId !== event.pointerId) return;
      if (!armed && Math.hypot(event.clientX - clientX, event.clientY - clientY) < 6) return;
      if (!armed) {
        armed = true;
        origin.classList.add("is-space-drag");
        if (origin.isConnected) origin.setPointerCapture(pointerId);
      }
      const el = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-space-drop]");
      target?.classList.remove("is-space-drop");
      target = el && el.closest<HTMLElement>("[data-project-id]")?.dataset.projectId === row.projectId ? el : null;
      target?.classList.add("is-space-drop");
    };
    drag.current = cleanup;
    window.addEventListener("pointermove", over, options);
    window.addEventListener("pointerup", event => {
      if (pointerId !== event.pointerId) return;
      cleanup();
      if (!armed) return;
      const block = (ev: MouseEvent) => { ev.stopImmediatePropagation(); ev.preventDefault(); };
      window.addEventListener("click", block, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", block, true), 0);
      if (target) move(book, row, target.dataset.spaceDrop || null);
    }, options);
    window.addEventListener("keydown", event => { if (event.key === "Escape") cleanup(); }, options);
    window.addEventListener("blur", cleanup, { signal: events.signal });
    window.addEventListener("pointercancel", cleanup, options);
  };
  return {
    startDrag, projectItems, sessionItems, fold, openMenu,
    closed: (space: Space, active: boolean) => folds.has(spaceKey(space)) && (!active || closedHere.has(spaceKey(space))),
    create: (s: Space) => { fold(s, false); create(s); },
    overlay: <>
      {menu && <TabMenu {...menu} align={menu.trigger ? "end" : "start"} onClose={() => setMenu(null)} />}
      {editor && <Suspense fallback={null}><SpaceDialog editor={editor} latest={state.books.get(editor.project.id)} agents={agents} save={save}
        onClose={() => setEditor(null)} /></Suspense>}
    </>,
  };
}

export function SpaceSection({ space, status, closed, empty, tools, children, transient }: {
  space: Space | null; status: SpaceSlice["status"]; closed: boolean; empty: boolean;
  tools: ReturnType<typeof useSpaceShelf>; children: ReactNode; transient: boolean;
}) {
  const t = useT();
  if (!space) return <>{children}</>;
  const message = status === "waiting" ? t("space.attention") : status === "running" ? t("shelf.running") :
    status === "error" ? t("shelf.errorDot") : t("shelf.done");
  const indicator = (closed || empty) && status &&
    <i className={"space-state is-" + status} role="img" title={message} aria-label={message} />;
  return <div className="space-section" data-space-drop={space.id}>
    <div className="space-section__head" onContextMenu={event => {
      event.preventDefault(); event.stopPropagation(); tools.openMenu(space, event.clientX, event.clientY);
    }}>
      {empty ? (
        <span className="space-section__title is-empty" title={t("space.emptyGroup", { name: space.name })}>
          <Folder size={13} aria-hidden /><span>{space.name}</span>{indicator}
        </span>
      ) : (
        <button type="button" className="space-section__title" aria-expanded={!closed}
          onClick={() => tools.fold(space, !closed)} title={space.name} disabled={transient}>
          <ChevronRight size={13} aria-hidden /><span>{space.name}</span>{indicator}
        </button>
      )}
      {!transient && <>
        <button type="button" aria-label={t("space.newChat", { name: space.name })} title={t("space.newChat", { name: space.name })}
          onClick={() => tools.create(space)}><Plus size={14} aria-hidden /></button>
        <button type="button" aria-label={t("space.more", { name: space.name })} title={t("shelf.more")} aria-haspopup="menu"
          onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            tools.openMenu(space, rect.right, rect.bottom + 3, e.currentTarget);
          }}><MoreHorizontal size={14} aria-hidden /></button>
      </>}
    </div>
    {!closed && !empty && <div className="space-section__body">{children}</div>}
  </div>;
}
