import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Settings2, UserRound, X } from "lucide-react";
import type { AgentConfig, Project } from "../lib/types";
import { useT } from "../lib/i18n";
import { chiefStaffProjectLimits, type StaffProjectLimit } from "../lib/api";
import { awaitingAgentCatalog, canSelectAgent, firstLocalAgentId, useAgentEnvironment } from "../lib/agentEnvironment";
import {
  staffNumbers, staffProjectAccess, validPrivateChat, validQuietHours,
  type StaffHireDraft, type StaffProjectDraftPolicy,
} from "../lib/staffEditor";
import { BrandMark } from "./BrandMark";
import { DialogShell, useDialogRequestClose } from "./DialogShell";
import { ConfirmDialog } from "./ConfirmDialog";
import { StaffProjectAccess } from "./staff/StaffProjectAccess";

function CloseStaffEditor({ disabled, icon }: { disabled?: boolean; icon?: boolean }) {
  const t = useT();
  const requestClose = useDialogRequestClose();
  return <button type="button" disabled={disabled} onClick={requestClose ?? undefined}
    aria-label={icon ? t("common.close") : undefined}>
    {icon ? <X size={16} /> : t("common.cancel")}
  </button>;
}

type Props = {
  agents: AgentConfig[];
  projects: Project[];
  defaultProjectId?: string;
  initial?: StaffHireDraft;
  busy?: boolean;
  bindingBusy?: boolean;
  error?: string | null;
  settingsOpen: boolean;
  onManage: () => void;
  onClose: () => void;
  onSave: (draft: StaffHireDraft) => void | Promise<void>;
};

export function StaffHireDialog({
  agents, projects, defaultProjectId, initial, busy, bindingBusy, error, settingsOpen,
  onManage, onClose, onSave,
}: Props) {
  const t = useT();
  const env = useAgentEnvironment();
  const pending = awaitingAgentCatalog(env);
  const available = useMemo(() => agents.filter(agent =>
    agent.enabled && agent.transport === "acp" && canSelectAgent(agent.id, env)
  ), [agents, env]);
  const [draft, setDraft] = useState<StaffHireDraft>(() => initial ?? {
    name: "",
    title: "",
    persona: "",
    agentId: firstLocalAgentId(available, env) ?? "",
    model: "",
    telegramChatId: "",
    autonomy: "assisted",
    maxActiveTasks: 1,
    maxTurnsPerTask: 30,
    maxWallMinutesPerTask: 120,
    maxModelCallsPerTask: 0,
    maxCostPerTaskUsd: 0,
    maxReportsPerHour: 4,
    notificationCooldownMinutes: 30,
    quietHours: "23:00-08:00",
    allowBackgroundWork: true,
    allowTelegram: false,
    allowedProjectIds: defaultProjectId && projects.some(row => row.id === defaultProjectId) ? [defaultProjectId] : [],
    projectPolicies: {},
  });
  const original = useRef(draft);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);
  const [managing, setManaging] = useState(false);
  const [limits, setLimits] = useState<Map<string, StaffProjectLimit> | null>(null);
  const [limitsFailed, setLimitsFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const saving = useRef(false);
  const models = useRef(new Map<string, string>());
  const selected = available.find(agent => agent.id === draft.agentId);
  const editing = !!initial;
  const unavailable = Boolean(draft.agentId && !selected);
  const hidden = managing && settingsOpen;

  useEffect(() => {
    if (!settingsOpen) setManaging(false);
  }, [settingsOpen]);
  useEffect(() => {
    if (hidden) return;
    let active = true;
    setLimitsFailed(false);
    setLimits(null);
    void chiefStaffProjectLimits().then(items => {
      if (!active) return;
      const next = new Map(items.map(row => [row.projectId, row]));
      setLimits(next);
      setProblem(current => current?.id === "projects" ? null : current);
      // The current project is a suggestion on create. Never silently alter a saved profile.
      const id = original.current.allowedProjectIds[0];
      if (!editing && id && !staffProjectAccess(undefined, next.get(id))) {
        original.current = { ...original.current, allowedProjectIds: [] };
        setDraft(prev => ({ ...prev, allowedProjectIds: prev.allowedProjectIds.filter(value => value !== id) }));
      }
    }).catch(() => {
      if (active) setLimitsFailed(true);
    });
    return () => { active = false; };
  }, [attempt, hidden, editing]);
  useEffect(() => {
    if (draft.agentId || editing || pending) return;
    const local = firstLocalAgentId(available, env);
    if (local) {
      if (!original.current.agentId) original.current = { ...original.current, agentId: local };
      setDraft(prev => prev.agentId ? prev : { ...prev, agentId: local });
    }
  }, [available, draft.agentId, editing, env, pending]);

  const set = <K extends keyof StaffHireDraft>(key: K, value: StaffHireDraft[K]) =>
    setDraft(current => ({ ...current, [key]: value }));
  const chooseAgent = (id: string) => {
    models.current.set(draft.agentId, draft.model);
    setDraft(current => ({ ...current, agentId: id, model: models.current.get(id) ?? "" }));
  };
  const invalid = (id: string, message: string) => setProblem({ id, message });
  useLayoutEffect(() => {
    if (!problem || hidden) return;
    // Measure after the error row has taken its place above the fixed footer.
    const { id } = problem;
    const target = panel.current?.querySelector<HTMLElement>(id === "projects" ? ".staff-dialog__access > summary" : "[name=" + id + "]");
    const fold = target?.closest("details");
    if (fold) fold.open = true;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
  }, [problem, hidden]);
  const beforeClose = () => {
    if (busy || saving.current || confirmLeave) return false;
    const changed = JSON.stringify(draft) !== JSON.stringify(original.current)
      || staffNumbers.some(([key]) => numbers[key] != null && numbers[key] !== String(original.current[key]));
    if (changed) setConfirmLeave(true);
    return !changed;
  };
  const submit = async () => {
    if (busy || saving.current || hidden || confirmLeave) return;
    const value: StaffHireDraft = {
      ...draft, name: draft.name.trim(), title: draft.title.trim() || t("staff.defaultTitle"),
      persona: draft.persona.trim() || (editing ? "" : t("hire.persona")),
      model: draft.model.trim(), projectPolicies: Object.create(null) as Record<string, StaffProjectDraftPolicy>,
    };
    if (!value.name) return invalid("name", t("staff.nameRequired"));
    for (const key of ["name", "title", "persona"] as const) {
      if (new TextEncoder().encode(value[key]).length > 16384) return invalid(key, t("hire.tooLong"));
    }
    if (!selected && (!editing || draft.agentId !== initial.agentId)) return invalid("agent", t("hire.needAgent"));
    if (bindingBusy && editing && draft.agentId !== initial.agentId) return invalid("agent", t("hire.running"));
    if (value.allowedProjectIds.length && !limits) return invalid("projects", t("hire.loadLimits"));
    for (const id of value.allowedProjectIds) {
      const policy = staffProjectAccess(draft.projectPolicies[id], limits?.get(id));
      if (!policy) return invalid("projects", t("hire.disabledProject"));
      value.projectPolicies[id] = policy;
    }
    for (const [key, label, min, max] of staffNumbers) {
      const raw = numbers[key] ?? String(value[key]);
      const n = Number(raw);
      if (!raw.trim() || !Number.isFinite(n) || n < min || n > max || (key !== "maxCostPerTaskUsd" && !Number.isInteger(n))) {
        return invalid(key, t("hire.range", { name: t(label), min, max }));
      }
      value[key] = n;
    }
    if (!validQuietHours(draft.quietHours)) return invalid("quietHours", t("hire.invalidTime"));
    if (!validPrivateChat(draft.telegramChatId)) return invalid("telegramChatId", t("hire.invalidChat"));
    saving.current = true;
    setProblem(null);
    try {
      await onSave(value);
    } catch (cause) {
      setProblem({ id: "agent", message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      saving.current = false;
    }
  };
  const aria = (field: string) => ({
    name: field,
    "aria-invalid": problem?.id === field || undefined,
    "aria-describedby": problem?.id === field ? "staff-error" : undefined,
  });

  if (hidden) return null;
  return (
    <DialogShell className="project-dialog-backdrop staff-backdrop" dialogClassName="project-dialog staff-dialog"
      labelledBy="staff-dialog-title" returnFocusTo={trigger} beforeClose={beforeClose} onClose={() => { if (!saving.current && !busy) onClose(); }}>
      <div className="staff-dialog__panel" ref={panel} aria-busy={busy}
        onChange={() => setProblem(null)}
        onKeyDown={e => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          e.stopPropagation();
          void submit();
        }}>
        <header className="staff-dialog__head">
          <h2 id="staff-dialog-title">{t(editing ? "staff.editTitle" : "staff.hireTitle")}</h2>
          <CloseStaffEditor disabled={busy} icon />
        </header>
        <fieldset className="staff-dialog__body custom-scrollbar scrollbar-autohide" disabled={busy}>
          <div className="staff-dialog__identity">
            <span className="staff-dialog__avatar" aria-hidden><UserRound size={22} strokeWidth={1.6} /></span>
            <div>
              <label><span>{t("staff.name")}</span>
                <input {...aria("name")} autoFocus required autoComplete="off"
                  value={draft.name} onChange={e => set("name", e.target.value)} placeholder={t("hire.nameHint")} />
              </label>
              <label><span>{t("staff.title")}</span>
                <input {...aria("title")} autoComplete="off" value={draft.title}
                  onChange={e => set("title", e.target.value)} placeholder={t("hire.roleHint", { role: t("staff.defaultTitle") })} />
              </label>
            </div>
          </div>
          <div className="staff-dialog__duties">
            <label htmlFor="staff-duties">{t("hire.duties")}</label>
            <textarea id="staff-duties" rows={3} {...aria("persona")} value={draft.persona} placeholder={t("hire.example")}
              onChange={e => set("persona", e.target.value)} />
            {!editing && !draft.persona.trim() ? (
              <span className="staff-dialog__duties-hint">
                {t("hire.ifEmpty")}{" "}
                <button className="staff-dialog__link" type="button"
                  onClick={() => set("persona", t("hire.persona"))}>{t("hire.showDefault")}</button>
              </span>
            ) : <span className="staff-dialog__duties-hint">{t("hire.dutiesHint")}</span>}
          </div>
          <div className="staff-dialog__binding">
            <div className="staff-dialog__line">
              <label htmlFor="staff-agent">{t("staff.agent")}</label>
              <button className="staff-dialog__link" type="button" onClick={() => { setManaging(true); onManage(); }}>{t("agents.manage")}</button>
            </div>
            <div className="staff-dialog__agent">
              {selected && <BrandMark id={selected.id} label={selected.label} size={18} tone="mono" />}
              <select id="staff-agent" {...aria("agent")} disabled={bindingBusy || !available.length} value={draft.agentId}
                onChange={e => chooseAgent(e.target.value)}>
                {!selected && <option disabled value={draft.agentId}>
                  {pending ? t("composer.preparing") : unavailable
                    ? t("hire.unavailable", { label: agents.find(a => a.id === draft.agentId)?.label ?? draft.agentId })
                    : available.length ? t("hire.choose") : t("hire.noAgent")}
                </option>}
                {available.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden />
            </div>
            {bindingBusy ? <p>{t("hire.running")}</p>
              : !selected && !pending ? <p>{t(available.length ? "hire.needAgent" : "hire.installHint")}</p>
              : selected?.id.startsWith("web-") ? <p>{t("hire.browser")}</p> : null}
          </div>
          <StaffProjectAccess projects={projects} draft={draft} setDraft={setDraft} limits={limits}
            failed={limitsFailed} retry={() => setAttempt(n => n + 1)} />
          <details className="staff-dialog__fold staff-dialog__advanced">
            <summary>
              <Settings2 size={15} aria-hidden />
              <span>{t("staff.advanced")}</span>
              <span className="staff-dialog__hint">{t("hire.advanced")}</span>
              <ChevronRight size={14} aria-hidden />
            </summary>
            <section>
              <label>{t("staff.model")}
                <input {...aria("model")} value={draft.model} autoComplete="off" spellCheck={false}
                  placeholder={t("staff.modelPlaceholder")} onChange={e => set("model", e.target.value)} />
              </label>
              <label>{t("staff.autonomy")}
                <select value={draft.autonomy} onChange={e => set("autonomy", e.target.value as StaffHireDraft["autonomy"])}>
                  <option value="manual">{t("staff.autonomyManual")}</option>
                  <option value="assisted">{t("staff.autonomyAssisted")}</option>
                  <option value="autonomous">{t("staff.autonomyAutonomous")}</option>
                </select>
              </label>
              <label className="staff-dialog__check">
                <input type="checkbox" checked={draft.allowBackgroundWork} onChange={e => set("allowBackgroundWork", e.target.checked)} />
                {t("staff.allowBackgroundWork")}
              </label>
            </section>
            <section>
              <h3>{t("hire.limits")}</h3>
              <div className="staff-dialog__grid">
                {staffNumbers.map(([key, label, min, max]) => (
                  <label key={key}>{t(label)}
                    <input type="number" {...aria(key)} min={min} max={max} step={key === "maxCostPerTaskUsd" ? "any" : 1}
                      value={numbers[key] ?? String(draft[key])}
                      onChange={e => { const raw = e.target.value; setNumbers(values => ({ ...values, [key]: raw })); }} />
                  </label>
                ))}
                <label>{t("staff.quietHours")}
                  <input {...aria("quietHours")} value={draft.quietHours} onChange={e => set("quietHours", e.target.value)}
                    placeholder="23:00-08:00" autoComplete="off" />
                </label>
              </div>
              <p>{t("hire.limitsHint")}</p>
            </section>
            <section>
              <label>{t("staff.telegramChatId")}
                <input {...aria("telegramChatId")} value={draft.telegramChatId} inputMode="numeric" autoComplete="off"
                  placeholder={t("staff.telegramChatIdPlaceholder")} onChange={e => set("telegramChatId", e.target.value)} />
              </label>
              <label className="staff-dialog__check">
                <input type="checkbox" checked={draft.allowTelegram} onChange={e => set("allowTelegram", e.target.checked)} />
                {t("staff.allowTelegram")}
              </label>
            </section>
          </details>
        </fieldset>
        {(problem || error) && <p id="staff-error" className="staff-dialog__error custom-scrollbar" role="alert">{problem?.message || error}</p>}
        <footer className="staff-dialog__footer">
          <CloseStaffEditor disabled={busy} />
          <button type="button" className="staff-dialog__save" onClick={() => void submit()} aria-keyshortcuts="Control+Enter Meta+Enter"
            disabled={busy || (!editing && !selected) || (!!draft.allowedProjectIds.length && !limits && !limitsFailed)}>
            {t(busy ? "staff.saving" : editing ? "staff.save" : "hire.create")}
            {!busy && <kbd aria-hidden>Ctrl ↵</kbd>}
          </button>
        </footer>
      </div>
      {confirmLeave && <ConfirmDialog title={t("hire.discardTitle")}
        itemName={draft.name.trim() || undefined}
        confirmLabel={t("workbench.discard")} cancelLabel={t("workbench.keepEditing")}
        onCancel={() => setConfirmLeave(false)} onConfirm={onClose} />}
    </DialogShell>
  );
}
