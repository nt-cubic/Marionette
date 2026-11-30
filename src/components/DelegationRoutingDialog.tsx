import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { DialogShell } from "./DialogShell";
import { useT } from "../lib/i18n";

type AgentRule = {
  agentId: string;
  disabled: boolean;
  allowedModels: string[] | null;
  preferredModel: string | null;
};

type RoutingSettings = {
  agents: AgentRule[];
  disabledSources: string[];
  allowUnknownQuota: boolean;
};

type RoutingSnapshot = {
  settings: RoutingSettings;
  agents: {
    agentId: string;
    label: string;
    enabled: boolean;
    models: { id: string; label: string }[];
  }[];
  sources: { id: string; label: string }[];
};

export function DelegationRoutingDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [data, setData] = useState<RoutingSnapshot | null>(null);
  const [settings, setSettings] = useState<RoutingSettings | null>(null);
  const [selected, setSelected] = useState("");
  const [modelInput, setModelInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    void invoke<RoutingSnapshot>("delegation_routing_settings").then((result) => {
      if (!alive) return;
      const agents = [...result.settings.agents];
      for (const row of result.agents) {
        if (!agents.some((rule) => rule.agentId === row.agentId)) {
          agents.push({
            agentId: row.agentId, disabled: false, allowedModels: null, preferredModel: null,
          });
        }
      }
      setData(result);
      setSettings({ ...result.settings, agents });
      setSelected(agents.find((rule) => result.agents.some((row) =>
        row.enabled && row.agentId === rule.agentId))?.agentId ?? agents[0]?.agentId ?? "");
    }).catch((cause: unknown) => {
      if (alive) setError(String(cause));
    });
    return () => { alive = false; };
  }, []);

  const current = settings?.agents.find((rule) => rule.agentId === selected);
  const currentAgent = data?.agents.find((row) => row.agentId === selected);
  const modelOptions = new Map(currentAgent?.models.map((row) => [row.id, row.label]));
  const labels = new Map(data?.agents.map((row) => [row.agentId, row.label]));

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

  return (
    <DialogShell
      className="project-dialog-backdrop"
      dialogClassName="project-dialog delegation-routing-dialog"
      labelledBy="delegation-routing-title"
      onClose={() => { if (!busy) onClose(); }}
    >
      <div className="project-dialog__header">
        <div>
          <strong id="delegation-routing-title">{t("palette.delegationRouting")}</strong>
          <span>{t("delegationRouting.hint")}</span>
        </div>
        <button className="project-dialog__close" type="button" onClick={onClose}
          disabled={busy} aria-label={t("delegationRouting.cancel")}><X size={14} /></button>
      </div>
      {error && <p className="staff-dialog__error" role="alert">{error}</p>}
      {!settings && !error && <p className="panel-note" role="status">{t("delegationRouting.loading")}</p>}
      {settings && (
        <div className="delegation-routing-dialog__body">
          <label>
            <input type="checkbox" checked={settings.allowUnknownQuota}
              onChange={(event) => setSettings({
                ...settings, allowUnknownQuota: event.target.checked,
              })} />
            {t("delegationRouting.unknownQuota")}
          </label>
          <fieldset>
            <legend>{t("delegationRouting.priority")}</legend>
            {settings.agents.map((rule, index) => (
              <div className="delegation-routing-dialog__row" key={rule.agentId}>
                <label>
                  <input type="checkbox" checked={!rule.disabled}
                    onChange={(event) => editAgent(rule.agentId, { disabled: !event.target.checked })} />
                  {labels.get(rule.agentId) ?? rule.agentId}
                </label>
                <button className="pill-action" type="button" disabled={index === 0}
                  aria-label={t("delegationRouting.moveUp", { agent: labels.get(rule.agentId) ?? rule.agentId })}
                  onClick={() => move(index, -1)}><ArrowUp size={13} /></button>
                <button className="pill-action" type="button" disabled={index === settings.agents.length - 1}
                  aria-label={t("delegationRouting.moveDown", { agent: labels.get(rule.agentId) ?? rule.agentId })}
                  onClick={() => move(index, 1)}><ArrowDown size={13} /></button>
              </div>
            ))}
          </fieldset>
          {current && (
            <fieldset>
              <legend>{t("delegationRouting.models")}</legend>
              <label className="project-dialog__field">
                <span>{t("delegationRouting.agent")}</span>
                <select value={selected} onChange={(event) => {
                  setSelected(event.target.value);
                  setModelInput("");
                }}>
                  {settings.agents.map((rule) => (
                    <option key={rule.agentId} value={rule.agentId}>
                      {labels.get(rule.agentId) ?? rule.agentId}
                    </option>
                  ))}
                </select>
              </label>
              <label className="project-dialog__field">
                <span>{t("delegationRouting.defaultModel")}</span>
                <input value={current.preferredModel ?? ""} list="delegation-routing-model-options"
                  onChange={(event) => editAgent(current.agentId, { preferredModel: event.target.value })} />
              </label>
              <datalist id="delegation-routing-model-options">
                {[...modelOptions].map(([id, label]) => <option key={id} value={id} label={label} />)}
              </datalist>
              <label>
                <input type="checkbox" checked={current.allowedModels !== null}
                  onChange={(event) => editAgent(current.agentId, {
                    allowedModels: event.target.checked
                      ? (current.preferredModel?.trim() ? [current.preferredModel.trim()] : [])
                      : null,
                  })} />
                {t("delegationRouting.restrict")}
              </label>
              {current.allowedModels !== null && <>
                <div className="delegation-routing-dialog__row">
                  <label className="project-dialog__field">
                    <span>{t("delegationRouting.modelId")}</span>
                    <input value={modelInput} list="delegation-routing-model-options"
                      onChange={(event) => setModelInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") { event.preventDefault(); addAllowedModel(); }
                      }} />
                  </label>
                  <button type="button" className="pill-action" disabled={!modelInput.trim()}
                    onClick={addAllowedModel}>{t("delegationRouting.add")}</button>
                </div>
                {current.allowedModels.map((id, index, allowed) => (
                  <div className="delegation-routing-dialog__row" key={id}>
                    <span>{modelOptions.get(id) ?? id}</span>
                    <button type="button" className="pill-action" disabled={index === 0}
                      aria-label={t("delegationRouting.moveUp", { agent: id })}
                      onClick={() => moveModel(index, -1)}><ArrowUp size={13} /></button>
                    <button type="button" className="pill-action" disabled={index === allowed.length - 1}
                      aria-label={t("delegationRouting.moveDown", { agent: id })}
                      onClick={() => moveModel(index, 1)}><ArrowDown size={13} /></button>
                    <button type="button" className="pill-action"
                      aria-label={t("delegationRouting.remove", { model: id })}
                      onClick={() => editAgent(current.agentId, {
                        allowedModels: current.allowedModels?.filter((model) => model !== id),
                      })}><X size={13} /></button>
                  </div>
                ))}
              </>}
            </fieldset>
          )}
          {!!data?.sources.length && (
            <fieldset>
              <legend>{t("delegationRouting.sources")}</legend>
              {data.sources.map((source) => (
                <label key={source.id}>
                  <input type="checkbox" checked={!settings.disabledSources.includes(source.id)}
                    onChange={(event) => setSettings({
                      ...settings,
                      disabledSources: event.target.checked
                        ? settings.disabledSources.filter((id) => id !== source.id)
                        : [...settings.disabledSources, source.id],
                    })} />
                  {source.label}
                </label>
              ))}
            </fieldset>
          )}
        </div>
      )}
      <div className="project-dialog__actions">
        <button type="button" className="pill-action" disabled={busy} onClick={onClose}>
          {t("delegationRouting.cancel")}
        </button>
        <button type="button" className="pill-action is-primary" disabled={!settings || busy}
          onClick={() => void save()}>{t("delegationRouting.save")}</button>
      </div>
    </DialogShell>
  );
}
