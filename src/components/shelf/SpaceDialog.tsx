import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder, Sparkles } from "lucide-react";
import { readSpaceInstructions, scanProjectContext, spaceFromSession, type GroupDraft } from "../../lib/api";
import { emptySpace, orderedSpaces, spaceIdFor, type Space, type SpaceBook, type SpaceMutation } from "../../lib/projectSpaces";
import { useT } from "../../lib/i18n";
import type { AgentConfig, Project, ProjectContext, Session } from "../../lib/types";
import { ConfirmDialog } from "../ConfirmDialog";
import { DialogShell } from "../DialogShell";
import { SpaceModel, spaceModelName } from "./SpaceModel";
import { SpaceEffort } from "./SpaceEffort";
import { MemoryReview } from "../MemoryReview";

export type SpaceEditor = {
  book: SpaceBook;
  project: Project;
  space?: Space;
  source?: Session;
  moving?: Session;
  archived?: boolean;
  archiving?: boolean;
};
type Props = {
  editor: SpaceEditor;
  latest?: SpaceBook;
  agents: AgentConfig[];
  save: (book: SpaceBook, patch: SpaceMutation) => Promise<SpaceBook>;
  onClose: () => void;
};
const stringify = (error: unknown) => error instanceof Error ? error.message : String(error);
const lines = (text: string) => text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

export default function SpaceDialog({ editor, latest, agents, save, onClose }: Props) {
  const t = useT();
  const id = useId();
  const { project, source, moving, archived, archiving } = editor;
  const [copying, setCopying] = useState(false);
  const space = copying ? undefined : editor.space;
  // Membership changes in other conversations should not strand an open
  // editor. A concurrent change to this preset must never be overwritten.
  const book = latest?.projectId === project.id && latest.revision > editor.book.revision ? latest : editor.book;
  const remote = space && book.spaces.find(s => s.id === space.id);
  const conflict = !!space && book !== editor.book &&
    (!remote || JSON.stringify({ ...space, order: remote.order }) !== JSON.stringify(remote));
  const [draft, setDraft] = useState(() => space ?? emptySpace(project.id));
  const [focus, setFocus] = useState(draft.focusPaths.join("\n"));
  const [references, setReferences] = useState(draft.referenceFiles.join("\n"));
  const [tokens, setTokens] = useState(String(draft.memoryTokens));
  const [file, setFile] = useState(draft.instructionFile ?? "INSTRUCTIONS.md");
  const [candidate, setCandidate] = useState<{ path: string; text: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [extract, setExtract] = useState(false);
  const [moveSource, setMoveSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(source));
  const [reload, setReload] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const original = moving ? spaceIdFor(book, moving) : null;
  const [target, setTarget] = useState(original ?? "");
  const [restoreId, setRestoreId] = useState("");
  const restoring = book.spaces.find(s => s.id === restoreId && s.archived);
  const sourceMoved = !!source && spaceIdFor(book, source) !== spaceIdFor(editor.book, source);
  const missing = !!moving && !!target && !orderedSpaces(book).some(s => s.id === target);
  const renderEditor = !moving && !archiving && !archived;
  const [context, setContext] = useState<ProjectContext | null | undefined>(undefined);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [rescan, setRescan] = useState(0);

  useEffect(() => {
    if (!source) return;
    let ignore = false;
    setLoading(true);
    setError("");
    spaceFromSession(project.id, source.id).then(result => {
      if (ignore) return;
      setDraft(result);
      setFile(result.instructionFile ?? "INSTRUCTIONS.md");
      setFocus(result.focusPaths.join("\n"));
      setReferences(result.referenceFiles.join("\n"));
      setTokens(String(result.memoryTokens));
      setLoading(false);
    }).catch(err => { if (!ignore) setError(stringify(err)); });
    return () => { ignore = true; };
  }, [project.id, source, reload]);

  useEffect(() => {
    if (!toolsOpen) return;
    let ignore = false;
    setContext(undefined);
    void scanProjectContext(project.id).then(result => {
      if (!ignore) setContext(result);
    }).catch(() => { if (!ignore) setContext(null); });
    return () => { ignore = true; };
  }, [toolsOpen, project.id, rescan]);

  const patch = (fields: Partial<Space>) => {
    setDirty(true);
    setError("");
    setDraft(old => ({ ...old, ...fields }));
  };
  const close = () => {
    if (busy.current) return;
    if (dirty && renderEditor) setConfirm(true);
    else onClose();
  };
  const previewInstructions = async () => {
    if (busy.current || !file.trim()) return;
    busy.current = true;
    setWorking(true);
    setError("");
    try {
      const path = file.trim();
      setCandidate({ path, text: await readSpaceInstructions(project.id, path) });
    } catch (error) {
      setError(stringify(error));
    } finally {
      busy.current = false;
      setWorking(false);
    }
  };
  const routeName = useMemo(() => draft.defaultAgentId && draft.defaultModel && !draft.bridge
    ? spaceModelName(draft.defaultAgentId, draft.defaultModel) : draft.bridge?.modelId ?? draft.defaultModel, [draft.defaultAgentId, draft.defaultModel, draft.bridge]);

  if (candidate) {
    return <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog memory-review"
      label={t("space.filePreview")} onClose={() => setCandidate(null)}>
      <h2>{t("space.filePreview")}</h2>
      <p>{candidate.path}</p>
      <textarea className="panel-form__input custom-scrollbar" readOnly value={candidate.text} aria-label={t("space.notes")} />
      <p>{t("space.fileHint")}</p>
      <div className="project-dialog__actions">
        <button type="button" className="project-dialog__cancel" onClick={() => setCandidate(null)}>{t("common.cancel")}</button>
        <button type="button" className="project-dialog__submit" onClick={() => {
          patch({ instructions: candidate.text, instructionFile: candidate.path });
          setCandidate(null);
        }}>{t("space.applyFile")}</button>
      </div>
    </DialogShell>;
  }
  const applyDraft = (suggestion: GroupDraft) => {
    const append = (text: string, items: string[]) => [...new Set([...lines(text), ...items])].join("\n");
    setFocus(append(focus, suggestion.focusPaths));
    setReferences(append(references, suggestion.referenceFiles));
    patch({ instructionFile: null, instructions: [draft.instructions.trim(), suggestion.instructions.trim()].filter(Boolean).join("\n\n") });
    if (suggestion.focusPaths.length || suggestion.referenceFiles.length) setExpanded(true);
    setExtract(false);
  };
  if (source && extract) {
    return <MemoryReview session={source.id} current={source.id} onDraft={applyDraft} onClose={() => setExtract(false)} />;
  }
  const title = moving ? t("space.move") : archived ? t("space.archived") : archiving ? t("space.archive")
    : source ? t("space.capture") : space ? t("space.edit") : t("space.new");
  const heading = title.replace(/…$/, "");
  const saveLabel = moving ? t("space.moveNow") : archived ? t("space.restore") : archiving ? t("space.archiveNow")
    : space ? t("common.save") : t("space.create");
  const name = draft.name.trim();
  const duplicate = book.spaces.some(s => !s.archived && s.id !== draft.id && s.name.toLowerCase() === name.toLowerCase());
  const validBudget = Number.isInteger(Number(tokens)) && Number(tokens) >= 256 && Number(tokens) <= 8000;
  const activeAgent = draft.defaultAgentId;
  const disabled = working || loading || conflict || (sourceMoved && moveSource) ||
    (moving ? missing || target === (original ?? "") : archived ? !restoring
    : renderEditor && (!name || duplicate || !validBudget || Array.from(draft.instructions).length > 8000));
  const submit = async () => {
    if (busy.current || disabled) return;
    busy.current = true;
    setWorking(true);
    setError("");
    try {
      if (moving) {
        await save(book, { kind: "move", sessionId: moving.id, spaceId: target || null });
      } else if (archiving && space) {
        await save(book, { kind: "save", space: { ...space, archived: true } });
      } else if (archived && restoring) {
        await save(book, { kind: "save", space: { ...restoring, archived: false } });
      } else {
        await save(book, {
          kind: "save",
          space: { ...draft, name, memoryTokens: Number(tokens), focusPaths: lines(focus), referenceFiles: lines(references) },
          sessionId: moveSource ? source?.id : undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(stringify(err));
    } finally {
      busy.current = false;
      setWorking(false);
    }
  };
  const resetModel = { defaultModel: null, bridge: null, defaultEffort: null, defaultEffortId: null };
  const matchedAgent = agents.find(a => a.id === activeAgent);
  const route = draft.bridge?.modelId ?? draft.defaultModel;
  if (choosing && activeAgent) return <SpaceModel agentId={activeAgent} label={matchedAgent?.label ?? activeAgent}
    draft={draft} onClose={() => setChoosing(false)} onPick={(model, bridge) => {
      if (model !== draft.defaultModel || bridge?.entryId !== draft.bridge?.entryId ||
        bridge?.modelId !== draft.bridge?.modelId) {
        patch({ ...resetModel, defaultModel: model, bridge });
      }
      setChoosing(false);
    }} />;
  const unavailable = !!activeAgent && !matchedAgent?.enabled;
  const captured = Object.keys(draft.skillOverrides).length + Object.keys(draft.mcpOverrides).length;
  return <>
    <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog space-dialog" labelledBy={id} onClose={close}>
      <header>
        <h2 id={id}>{heading}</h2>
        <span className="space-dialog__path"><Folder size={13} aria-hidden />{project.name}</span>
      </header>
      <form onSubmit={e => { e.preventDefault(); void submit(); }}>
        <div className="space-dialog__body custom-scrollbar">
          {loading && (error ? <button className="project-dialog__cancel" type="button"
            onClick={() => setReload(n => n + 1)}>{t("common.retry")}</button> : <p role="status">{t("share.checking")}</p>)}
          {moving && <>
            <strong>{moving.label}</strong>
            <label>{t("space.destination")}
              <select autoFocus value={target} onChange={e => setTarget(e.target.value)} className="panel-form__input">
                {missing && <option value={target} disabled>{t("space.unavailableGroup")}</option>}
                <option value="">{t("space.ungrouped")}</option>
                {orderedSpaces(book).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <p>{t("space.moveHint")}</p>
          </>}
          {archiving && space && <><strong>{space.name}</strong><p>{t("space.archiveHint")}</p></>}
          {archived && <>
            <label>{t("space.pickArchived")}
              <select autoFocus className="panel-form__input" value={restoring?.id ?? ""}
                onChange={e => setRestoreId(e.target.value)}>
                <option value="">{t("space.choose")}</option>
                {book.spaces.filter(s => s.archived).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            <p>{t("space.restoreHint")}</p>
          </>}
          {renderEditor && !loading && <fieldset disabled={working}>
            {source && <div className="space-dialog__from">
              <span>{t("space.copied", { title: source.label })}</span>
              <button type="button" onClick={() => setExtract(true)}><Sparkles size={13} aria-hidden />{t("space.extract")}</button>
            </div>}
            <label>{t("space.name")}
              <input autoFocus required type="text" value={draft.name} maxLength={60} className="panel-form__input"
                onChange={e => patch({ name: e.target.value })} placeholder={t("space.example")} aria-invalid={duplicate} />
            </label>
            {duplicate && <p role="alert">{t("space.duplicate")}</p>}
            <label>{t("space.notes")}
              <textarea rows={4} className="panel-form__input" value={draft.instructions} placeholder={t("space.notesHint")}
                spellCheck={false} onChange={e => patch({ instructions: e.target.value, instructionFile: null })} />
            </label>
            {Array.from(draft.instructions).length > 8000 && <p role="alert">{t("space.notesLimit")}</p>}
            <div className="space-dialog__pair">
              <label>{t("space.agent")}
                <select className="panel-form__input" value={activeAgent ?? ""}
                  onChange={e => patch({ defaultAgentId: e.target.value || null, ...resetModel })}>
                  <option value="">{t("space.inherit")}</option>
                  {unavailable && <option value={activeAgent ?? ""} disabled>{matchedAgent?.label ?? activeAgent}</option>}
                  {agents.filter(a => a.enabled).map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
              </label>
              <label>{t("space.model")}
                <button type="button" title={route ?? ""} className="panel-form__input space-route"
                  disabled={!activeAgent} onClick={() => setChoosing(true)}>{routeName ?? t("space.nativeDefault")}</button>
              </label>
            </div>
            {activeAgent && <SpaceEffort draft={draft} patch={patch} disabled={working || loading || unavailable} />}
            {unavailable && <p role="alert">{t("space.unavailable")}</p>}
            {source && <label className="space-check"><input type="checkbox" checked={moveSource}
              disabled={source.status === "running" || source.status === "starting"}
              onChange={e => { setDirty(true); setMoveSource(e.target.checked); }} />{t("space.includeSource")}</label>}
            <details open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
              <summary><ChevronRight size={14} aria-hidden />{t("space.details")}</summary>
              <p>{t("space.pathsHint")}</p>
              <div className="space-dialog__pair">
                <label>{t("space.paths")}
                  <textarea className="panel-form__input" rows={2} value={focus} spellCheck={false}
                    placeholder="Assets/UI/" onChange={e => { setDirty(true); setFocus(e.target.value); }} />
                </label>
                <label>{t("space.references")}
                  <textarea className="panel-form__input" rows={2} value={references} spellCheck={false}
                    placeholder="docs/DESIGN.md" onChange={e => { setDirty(true); setReferences(e.target.value); }} />
                </label>
              </div>
              {draft.bridge && <div className="space-dialog__from">
                <span>{t("space.route", { model: route ?? "" })}</span>
                <button type="button" onClick={() => patch(resetModel)}>{t("space.resetRoute")}</button>
              </div>}
              <div className="space-instructions">
                <label>{t("space.bind")}
                  <input className="panel-form__input" type="text" spellCheck={false} placeholder="docs/INSTRUCTIONS.md"
                    value={file} onChange={e => setFile(e.target.value)} />
                </label>
                <button type="button" className="project-dialog__cancel" disabled={!file.trim()}
                  onClick={() => void previewInstructions()}>{t("space.filePreview")}</button>
              </div>
              {draft.instructionFile && <p>{t("space.boundFile", { file: draft.instructionFile })}</p>}
              <label className="space-check"><input type="checkbox" checked={draft.skipProjectMemory}
                onChange={e => patch({ skipProjectMemory: e.target.checked })} />{t("space.onlyMemory")}</label>
              <label className="space-check">{t("space.tokens")}
                <input type="number" className="panel-form__input" value={tokens} min={256} max={8000} step={1}
                  onChange={e => { setDirty(true); setTokens(e.target.value); }} />
              </label>
              {!validBudget && <p role="alert">{t("space.budgetLimit")}</p>}
            </details>
            <details onToggle={e => setToolsOpen(e.currentTarget.open)}>
              <summary><ChevronRight size={14} aria-hidden />{t("space.tools")}
                <span>{captured ? t("space.overrides", { n: captured }) : t("space.inherit")}</span>
              </summary>
              <p>{t("space.toolsHint")}</p>
              {captured > 0 && <button type="button" className="space-reset"
                onClick={() => patch({ skillOverrides: {}, mcpOverrides: {} })}>{t("space.inheritAll")}</button>}
              {toolsOpen && (context === undefined ? <p role="status">{t("share.checking")}</p>
                : context === null ? <button type="button" className="project-dialog__cancel"
                  onClick={() => setRescan(n => n + 1)}>{t("common.retry")}</button>
                : <ToolChoices context={context} draft={draft} patch={patch} />)}
            </details>
          </fieldset>}
        </div>
        {conflict && <div className="space-conflict">
          <p role="alert">{t(archiving ? "space.archivalConflict" : "space.editConflict")}</p>
          {!archiving && <button type="button" className="project-dialog__cancel" disabled={working}
            onClick={() => {
              setCopying(true);
              patch({ id: "", slug: "", archived: false, order: 0, name: draft.name.trim() === space?.name
                ? t("space.copyName", { name: draft.name.trim() }) : draft.name });
            }}>{t("space.keepCopy")}</button>}
        </div>}
        {sourceMoved && moveSource && <p role="alert">{t("space.movedSource")}</p>}
        {error && !conflict && <p role="alert">{error}</p>}
        <footer className="project-dialog__actions">
          {renderEditor && <span>{t("space.private")}</span>}
          <button className="project-dialog__cancel" type="button" disabled={working} onClick={close}>{t("common.cancel")}</button>
          <button className="project-dialog__submit" type="submit" disabled={disabled || (unavailable && renderEditor)}>{saveLabel}</button>
        </footer>
      </form>
    </DialogShell>
    {confirm && <ConfirmDialog title={t("share.discardTitle")} confirmLabel={t("share.discardChanges")}
      cancelLabel={t("share.keepEditing")} onConfirm={onClose} onCancel={() => setConfirm(false)} />}
  </>;
}

function ToolChoices({ context, draft, patch }: { context: ProjectContext; draft: Space; patch: (fields: Partial<Space>) => void }) {
  const t = useT();
  const [filter, setFilter] = useState("");
  const term = filter.trim().toLowerCase();
  const groups = (["mcpServers", "skills"] as const).map(kind => ({
    kind, rows: context.inventory[kind].filter(row => row.name.toLowerCase().includes(term)),
  }));
  return <>
    <input type="search" className="panel-form__input" value={filter} onChange={e => setFilter(e.target.value)}
      placeholder={t("space.findTool")} aria-label={t("space.findTool")} />
    {!groups.some(group => group.rows.length > 0) && <p>{t("space.emptyTools")}</p>}
    {groups.map(({ kind, rows }) => {
      if (!rows.length) return null;
      const mcp = kind === "mcpServers";
      const key = mcp ? "mcpOverrides" : "skillOverrides";
      return <div className="space-tools" key={kind}>
        <strong>{mcp ? "MCP" : t("space.skills")}</strong>
        {rows.map(row => {
          const inherited = context.selection[kind][row.id] ?? !mcp;
          const allowed = !mcp || inherited;
          const choice = draft[key][row.id];
          return <label key={row.id}>
            <span title={row.name}>{row.name}</span>
            <select value={choice === undefined ? "" : choice ? "on" : "off"} className="panel-form__input"
              onChange={e => {
                const next = { ...draft[key] };
                if (e.target.value === "") delete next[row.id];
                else next[row.id] = e.target.value === "on";
                patch({ [key]: next });
              }}>
              <option value="">{inherited ? t("space.projectOn") : t("space.projectOff")}</option>
              <option value="on" disabled={!allowed}>{allowed ? t("space.enable") : t("space.noGrant")}</option>
              <option value="off">{t("space.disable")}</option>
            </select>
          </label>;
        })}
      </div>;
    })}
  </>;
}
