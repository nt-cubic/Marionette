import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { DialogShell } from "./DialogShell";
import { useT } from "../lib/i18n";
import { prettyModelLabel } from "../lib/modelLabel";
import { previewDelegationSnapshot } from "../lib/scene/delegationScene";

type AgentRule = {
  agentId: string;
  disabled: boolean;
  allowedModels: string[] | null;
  preferredModel: string | null;
  maxModelCallsPerTask: number;
  maxCostPerTaskUsd: number;
};

type RoutingSettings = {
  agents: AgentRule[];
  disabledSources: string[];
  disabledSourceModels: Record<string, string[]>;
  allowUnknownQuota: boolean;
  maxConcurrentDelegations: number;
};

type RoutingSnapshot = {
  settings: RoutingSettings;
  agents: {
    agentId: string;
    label: string;
    enabled: boolean;
    models: { id: string; label: string; sourceId?: string | null }[];
  }[];
  sources: { id: string; ids: string[]; label: string | null; host: string | null }[];
};

function sourceLabels(
  sources: RoutingSnapshot["sources"],
  t: ReturnType<typeof useT>,
) {
  const rows = sources.map((source) => ({
    ...source, name: source.label ?? source.host ?? t("delegationRouting.unnamedSource"),
  }));
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return rows.map((row) => {
    const sameName = rows.filter((other) => other.name.toLowerCase() === row.name.toLowerCase());
    if (sameName.length === 1) return row;
    const hosts = new Set(sameName.map((other) => other.host));
    const name = row.host && hosts.size > 1 && row.host.toLowerCase() !== row.name.toLowerCase()
      ? t("delegationRouting.sourceHost", { label: row.name, host: row.host })
      : row.name;
    const sameHost = hosts.size > 1 && row.host
      ? sameName.filter((other) => other.host === row.host)
      : sameName;
    return {
      ...row,
      name: sameHost.length > 1
        ? t("delegationRouting.sourceAccount", {
          label: name, n: sameHost.findIndex((other) => other.id === row.id) + 1,
        })
        : name,
    };
  });
}

type Selection = { kind: "agent" | "source"; id: string };

function RoutingSwitch({ checked, label, onChange, disabled }: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" className="model-library-dialog__switch"
      aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
      <i aria-hidden="true" />
    </button>
  );
}

export function DelegationRoutingBody({ onClose, embedded = false, onBusyChange }: {
  onClose: () => void;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useT();
  const [data, setData] = useState<RoutingSnapshot | null>(null);
  const [settings, setSettings] = useState<RoutingSettings | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [query, setQuery] = useState("");
  const [savedSettings, setSavedSettings] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    const preview = previewDelegationSnapshot<RoutingSnapshot>();
    void (preview ? Promise.resolve(preview) : invoke<RoutingSnapshot>("delegation_routing_settings")).then((result) => {
      if (!alive) return;
      const agents = [...result.settings.agents];
      for (const row of result.agents) {
        if (!agents.some((rule) => rule.agentId === row.agentId)) {
          agents.push({
            agentId: row.agentId, disabled: false, allowedModels: null, preferredModel: null,
            maxModelCallsPerTask: 0, maxCostPerTaskUsd: 0,
          });
        }
      }
      setData(result);
      const draft = { ...result.settings, agents, disabledSourceModels: result.settings.disabledSourceModels ?? {} };
      setSettings(draft);
      setSavedSettings(JSON.stringify(draft));
      const first = agents.find((rule) => result.agents.some((row) =>
        row.enabled && row.agentId === rule.agentId)) ?? agents[0];
      if (first) setSelected({ kind: "agent", id: first.agentId });
      else if (result.sources[0]) setSelected({ kind: "source", id: result.sources[0].id });
    }).catch((cause: unknown) => {
      if (alive) setError(String(cause));
    });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const currentIndex = selected?.kind === "agent"
    ? settings?.agents.findIndex((rule) => rule.agentId === selected.id) ?? -1 : -1;
  const current = settings?.agents[currentIndex];
  const agentRows = new Map(data?.agents.map((row) => [row.agentId, row]));
  const currentAgent = current && agentRows.get(current.agentId);
  const modelOptions = new Map(currentAgent?.models.map((row) => [row.id, prettyModelLabel(row)]));
  const sources = sourceLabels(data?.sources ?? [], t);
  const currentSource = selected?.kind === "source" ? sources.find((source) => source.id === selected.id) : undefined;
  const sourceAllowed = (source: RoutingSnapshot["sources"][number]) =>
    !source.ids.some((id) => settings?.disabledSources.includes(id));
  const blockedSourceModels = new Map(Object.entries(settings?.disabledSourceModels ?? {}));
  const sourceModelAllowed = (source: RoutingSnapshot["sources"][number], model: string) =>
    !source.ids.some((id) => blockedSourceModels.get(id)?.includes(model));
  const sourceModels = new Map<string, string>();
  if (currentSource) {
    for (const agent of data?.agents ?? []) {
      for (const model of agent.models) {
        if (model.sourceId && currentSource.ids.includes(model.sourceId)) {
          sourceModels.set(model.id.slice(model.sourceId.length + 1), prettyModelLabel(model));
        }
      }
    }
  }
  const q = query.trim().toLocaleLowerCase();
  const visibleAgents = settings?.agents.filter((rule) =>
    (agentRows.get(rule.agentId)?.label ?? rule.agentId).toLocaleLowerCase().includes(q)) ?? [];
  const visibleSources = sources.filter((source) =>
    [source.name, source.host].some((value) => value?.toLocaleLowerCase().includes(q)));
  const changed = settings !== null && JSON.stringify(settings) !== savedSettings;

  function select(selection: Selection) {
    setSelected(selection);
    setModelInput("");
  }

  function setSourceAllowed(source: RoutingSnapshot["sources"][number], allowed: boolean) {
    setSettings((previous) => {
      if (!previous) return previous;
      const otherIds = previous.disabledSources.filter((id) => !source.ids.includes(id));
      return { ...previous, disabledSources: allowed ? otherIds : [...otherIds, ...source.ids] };
    });
  }

  function setSourceModelAllowed(source: RoutingSnapshot["sources"][number], model: string, allowed: boolean) {
    setSettings((previous) => {
      if (!previous) return previous;
      const disabled = new Map(Object.entries(previous.disabledSourceModels));
      for (const id of source.ids) {
        const others = (disabled.get(id) ?? []).filter((item) => item !== model);
        if (!allowed) others.push(model);
        if (others.length) disabled.set(id, others);
        else disabled.delete(id);
      }
      return { ...previous, disabledSourceModels: Object.fromEntries(disabled) };
    });
  }

  function editAgent(agentId: string, patch: Partial<AgentRule>) {
    setSettings((previous) => previous && ({
      ...previous,
      agents: previous.agents.map((rule) => rule.agentId === agentId ? { ...rule, ...patch } : rule),
    }));
  }

  function move(index: number, by: number) {
    setSettings((previous) => {
      if (!previous) return previous;
      const agents = [...previous.agents];
      const target = index + by;
      const row = agents[index];
      const other = agents[target];
      if (!row || !other) return previous;
      agents[index] = other;
      agents[target] = row;
      return { ...previous, agents };
    });
  }

  function addAllowedModel() {
    const model = modelInput.trim();
    if (!model || !current?.allowedModels) return;
    editAgent(current.agentId, { allowedModels: [...new Set([...current.allowedModels, model])] });
    setModelInput("");
  }

  function moveModel(index: number, by: number) {
    if (!current?.allowedModels) return;
    const allowed = [...current.allowedModels];
    const target = index + by;
    const model = allowed[index];
    const other = allowed[target];
    if (!model || !other) return;
    allowed[index] = other;
    allowed[target] = model;
    editAgent(current.agentId, { allowedModels: allowed });
  }

  async function save() {
    if (!settings || busy) return;
    const agents = settings.agents.map((rule) => ({
      ...rule, preferredModel: rule.preferredModel?.trim() || null,
    }));
    setBusy(true);
    setError("");
    try {
      await invoke("save_delegation_routing_settings", { settings: { ...settings, agents } });
      onClose();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  const currentName = currentAgent?.label ?? current?.agentId ?? "";

  // Embedded: the 设置 page already names it; show the strip only while it has news.
  const header = embedded ? (
    busy || (!settings && !error) ? (
      <div className="model-library-dialog__header">
        <span className="model-library-dialog__status" role="status">
          {busy ? t("delegationRouting.saving") : t("delegationRouting.loading")}
        </span>
      </div>
    ) : null
  ) : (
    <div className="model-library-dialog__header">
      <strong className="model-library-dialog__title" id="delegation-routing-title">
        {t("palette.delegationRouting")}
      </strong>
      <span className="model-library-dialog__status" role="status">
        {busy ? t("delegationRouting.saving") : !settings && !error ? t("delegationRouting.loading") : ""}
      </span>
      <span className="model-library-dialog__spacer" />
      <button className="model-library-dialog__close" type="button" onClick={onClose}
        disabled={busy} aria-label={t("common.close")}><X size={14} /></button>
    </div>
  );

  const panel = (
    <>
      {error && <p className="model-library-dialog__error model-library-dialog__strip" role="alert">{error}</p>}
      {settings && (
        <fieldset disabled={busy} className="model-library-dialog__body delegation-routing-dialog__body">
          <div className="model-library-dialog__sources">
            <label className="model-library-dialog__search">
              <Search size={13} aria-hidden="true" />
              <input type="search" aria-label={t("delegationRouting.search")}
                placeholder={t("delegationRouting.search")} value={query}
                onChange={(event) => setQuery(event.target.value)} />
            </label>
            <div className="model-library-dialog__source-list delegation-routing-dialog__list">
              {visibleAgents.length > 0 && <section>
                <div className="model-library-dialog__section-title">{t("delegationRouting.priority")}</div>
                {visibleAgents.map((rule) => {
                  const agent = agentRows.get(rule.agentId);
                  const name = agent?.label ?? rule.agentId;
                  const active = current?.agentId === rule.agentId;
                  return (
                    <div key={rule.agentId} className={"model-library-dialog__share" + (active ? " is-selected" : "")}>
                      <button type="button" className="model-library-dialog__share-pick"
                        aria-current={active || undefined} onClick={() => select({ kind: "agent", id: rule.agentId })}>
                        <span className="model-library-dialog__share-text">
                          <span className="model-library-dialog__share-name" title={name}>{name}</span>
                          <span className="model-library-dialog__share-sub">
                            {agent?.enabled
                              ? t(rule.disabled ? "delegationRouting.disabled" : "delegationRouting.allowed")
                              : t("delegationRouting.unavailable")}
                          </span>
                        </span>
                      </button>
                      <RoutingSwitch checked={!rule.disabled} label={t("delegationRouting.allowTarget", { name })}
                        onChange={(checked) => editAgent(rule.agentId, { disabled: !checked })} />
                    </div>
                  );
                })}
              </section>}
              {visibleSources.length > 0 && <section>
                <div className="model-library-dialog__section-title">{t("delegationRouting.sharedSources")}</div>
                {visibleSources.map((source) => {
                  const active = currentSource?.id === source.id;
                  const allowed = sourceAllowed(source);
                  return (
                    <div key={source.id} className={"model-library-dialog__share" + (active ? " is-selected" : "")}>
                      <button type="button" className="model-library-dialog__share-pick"
                        aria-current={active || undefined} onClick={() => select({ kind: "source", id: source.id })}>
                        <span className="model-library-dialog__share-text">
                          <span className="model-library-dialog__share-name" title={source.name}>{source.name}</span>
                          <span className="model-library-dialog__share-sub">
                            {t(allowed ? "delegationRouting.allowed" : "delegationRouting.disabled")}
                          </span>
                        </span>
                      </button>
                      <RoutingSwitch checked={allowed} label={t("delegationRouting.allowTarget", { name: source.name })}
                        onChange={(checked) => setSourceAllowed(source, checked)} />
                    </div>
                  );
                })}
              </section>}
              {q && visibleAgents.length === 0 && visibleSources.length === 0 &&
                <p className="model-library-dialog__empty">{t("delegationRouting.noMatches")}</p>}
            </div>
            <div className="delegation-routing-dialog__quota">
              <span>{t("delegationRouting.unknownQuota")}</span>
              <RoutingSwitch checked={settings.allowUnknownQuota} label={t("delegationRouting.unknownQuota")}
                onChange={(checked) => setSettings({ ...settings, allowUnknownQuota: checked })} />
            </div>
            <label className="delegation-routing-dialog__field">
              <span>{t("delegationRouting.maxConcurrent")}</span>
              <input
                type="number"
                min={0}
                max={10000}
                value={settings.maxConcurrentDelegations}
                onChange={(event) => setSettings({
                  ...settings,
                  maxConcurrentDelegations: Math.max(0, Number(event.target.value) || 0),
                })}
              />
              <small className="model-library-dialog__faint">
                {t("delegationRouting.maxConcurrentHint")}
              </small>
            </label>
          </div>
          <div className="model-library-dialog__detail delegation-routing-dialog__detail">
            {current && <>
              <div className="model-library-dialog__detail-head delegation-routing-dialog__detail-head">
                <div className="model-library-dialog__detail-title">
                  <strong className="model-library-dialog__detail-name">{currentName}</strong>
                  <span className="model-library-dialog__spacer" />
                  <span className="model-library-dialog__faint">{t("delegationRouting.allowDispatch")}</span>
                  <RoutingSwitch checked={!current.disabled} label={t("delegationRouting.allowTarget", { name: currentName })}
                    onChange={(checked) => editAgent(current.agentId, { disabled: !checked })} />
                </div>
                <div className="delegation-routing-dialog__priority">
                  <span>{t("delegationRouting.position", { n: currentIndex + 1, total: settings.agents.length })}</span>
                  <div className="model-library-dialog__order">
                    <button type="button" disabled={currentIndex === 0}
                      aria-label={t("delegationRouting.moveUp", { agent: currentName })}
                      onClick={() => move(currentIndex, -1)}><ArrowUp size={13} /></button>
                    <button type="button" disabled={currentIndex === settings.agents.length - 1}
                      aria-label={t("delegationRouting.moveDown", { agent: currentName })}
                      onClick={() => move(currentIndex, 1)}><ArrowDown size={13} /></button>
                  </div>
                </div>
              </div>
              <div className="delegation-routing-dialog__section">
                <div className="delegation-routing-dialog__section-head">
                  <strong>{t("delegationRouting.models")}</strong>
                  <span className="model-library-dialog__spacer" />
                  <span className="model-library-dialog__faint">{t("delegationRouting.restrict")}</span>
                  <RoutingSwitch checked={current.allowedModels !== null} label={t("delegationRouting.restrict")}
                    onChange={(checked) => editAgent(current.agentId, {
                      allowedModels: checked
                        ? (current.preferredModel?.trim() ? [current.preferredModel.trim()] : [])
                        : null,
                    })} />
                </div>
                <label className="delegation-routing-dialog__field">
                  <span>{t("delegationRouting.defaultModel")}</span>
                  <input value={current.preferredModel ?? ""} list="delegation-routing-model-options"
                    placeholder={t("delegationRouting.autoModel")}
                    onChange={(event) => editAgent(current.agentId, { preferredModel: event.target.value })} />
                </label>
                <datalist id="delegation-routing-model-options">
                  {[...modelOptions].map(([id, label]) => <option key={id} value={id} label={label} />)}
                </datalist>
                {current.allowedModels !== null && (
                  <div className="delegation-routing-dialog__field">
                    <label htmlFor="delegation-routing-model">{t("delegationRouting.modelId")}</label>
                    <input id="delegation-routing-model" value={modelInput} list="delegation-routing-model-options"
                      onChange={(event) => setModelInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") { event.preventDefault(); addAllowedModel(); }
                      }} />
                    <button type="button" className="model-library-dialog__btn" disabled={!modelInput.trim()}
                      onClick={addAllowedModel}>{t("delegationRouting.add")}</button>
                  </div>
                )}
              </div>
              {current.allowedModels?.map((id, index, allowed) => {
                const name = modelOptions.get(id) ?? prettyModelLabel({ id, label: id });
                return (
                  <div className="model-library-dialog__model is-on" key={id}>
                    <span className="model-library-dialog__name" title={name}>{name}</span>
                    <span className="model-library-dialog__spacer" />
                    <div className="model-library-dialog__order">
                      <button type="button" disabled={index === 0}
                        aria-label={t("delegationRouting.moveUp", { agent: name })}
                        onClick={() => moveModel(index, -1)}><ArrowUp size={13} /></button>
                      <button type="button" disabled={index === allowed.length - 1}
                        aria-label={t("delegationRouting.moveDown", { agent: name })}
                        onClick={() => moveModel(index, 1)}><ArrowDown size={13} /></button>
                      <button type="button" aria-label={t("delegationRouting.remove", { model: name })}
                        onClick={() => editAgent(current.agentId, { allowedModels: allowed.filter((model) => model !== id) })}>
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
              <div className="delegation-routing-dialog__section">
                <div className="delegation-routing-dialog__section-head">
                  <strong>{t("delegationRouting.budget")}</strong>
                  <span className="model-library-dialog__faint">{t("delegationRouting.budgetHint")}</span>
                </div>
                <label className="delegation-routing-dialog__field">
                  <span>{t("delegationRouting.maxModelCalls")}</span>
                  <input
                    type="number"
                    min={0}
                    max={100000}
                    value={current.maxModelCallsPerTask}
                    onChange={(event) => editAgent(current.agentId, {
                      maxModelCallsPerTask: Math.max(0, Number(event.target.value) || 0),
                    })}
                  />
                </label>
                <label className="delegation-routing-dialog__field">
                  <span>{t("delegationRouting.maxCost")}</span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={current.maxCostPerTaskUsd}
                    onChange={(event) => editAgent(current.agentId, {
                      maxCostPerTaskUsd: Math.max(0, Number(event.target.value) || 0),
                    })}
                  />
                </label>
              </div>
            </>}
            {currentSource && <>
              <div className="model-library-dialog__detail-head delegation-routing-dialog__detail-head">
                <div className="model-library-dialog__detail-title">
                  <strong className="model-library-dialog__detail-name">{currentSource.name}</strong>
                  <span className="model-library-dialog__spacer" />
                  <span className="model-library-dialog__faint">{t("delegationRouting.allowDispatch")}</span>
                  <RoutingSwitch checked={sourceAllowed(currentSource)}
                    label={t("delegationRouting.allowTarget", { name: currentSource.name })}
                    onChange={(checked) => setSourceAllowed(currentSource, checked)} />
                </div>
                {currentSource.host && currentSource.host !== currentSource.name &&
                  <span className="model-library-dialog__faint">{currentSource.host}</span>}
              </div>
              <div className="delegation-routing-dialog__section delegation-routing-dialog__section-head">
                <strong>{t("delegationRouting.sourceModels")}</strong>
                <span className="model-library-dialog__faint">{sourceModels.size}</span>
              </div>
              {sourceModels.size === 0 && <p className="model-library-dialog__empty">{t("delegationRouting.noModels")}</p>}
              {[...sourceModels].map(([id, name]) => {
                const enabled = sourceAllowed(currentSource);
                const allowed = enabled && sourceModelAllowed(currentSource, id);
                return (
                  <div className={"model-library-dialog__model" + (allowed ? " is-on" : "")} key={id}>
                    <span className="model-library-dialog__name" title={name}>{name}</span>
                    <span className="model-library-dialog__spacer" />
                    <RoutingSwitch checked={allowed} disabled={!enabled}
                      label={t("delegationRouting.allowModel", { model: name })}
                      onChange={(checked) => setSourceModelAllowed(currentSource, id, checked)} />
                  </div>
                );
              })}
            </>}
          </div>
        </fieldset>
      )}
      {!settings && <div className="model-library-dialog__body" />}
      <div className="model-library-dialog__footer">
        {settings && (
          <span className="model-library-dialog__sum">
            {t("delegationRouting.allowedCount", {
              count: settings.agents.filter((rule) => !rule.disabled && agentRows.get(rule.agentId)?.enabled).length,
              total: settings.agents.length,
            })}
          </span>
        )}
        <span className="model-library-dialog__spacer" />
        {!embedded && (
          <button type="button" className="model-library-dialog__btn" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </button>
        )}
        <button type="button" className="model-library-dialog__btn model-library-dialog__btn--primary"
          disabled={!changed || busy} onClick={() => void save()}>{t("common.save")}</button>
      </div>
    </>
  );

  if (embedded) {
    return (
      <div className="model-library-dialog delegation-routing-dialog is-embedded">
        {header}
        {panel}
      </div>
    );
  }
  return (
    <>
      {header}
      {panel}
    </>
  );
}

export function DelegationRoutingDialog({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <DialogShell
      className="project-dialog-backdrop"
      dialogClassName="project-dialog model-library-dialog delegation-routing-dialog"
      labelledBy="delegation-routing-title"
      onClose={() => { if (!busy) onClose(); }}
    >
      <DelegationRoutingBody onClose={onClose} onBusyChange={setBusy} />
    </DialogShell>
  );
}
