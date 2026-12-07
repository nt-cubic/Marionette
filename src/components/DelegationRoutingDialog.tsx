import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Search, X } from "lucide-react";
import { DialogShell } from "./DialogShell";
import { useT } from "../lib/i18n";
import { previewDelegationSnapshot } from "../lib/scene/delegationScene";
import {
  DELEGATION_PRESETS_CHANGED_EVENT,
  fetchDelegationSnapshot,
  newPresetId,
  saveDelegationRoutingSettings,
  splitModelDisplay,
  suggestPresetAlias,
  type RoutingSettings,
  type RoutingSnapshot,
  type WorkerPreset,
} from "../lib/subagentPresets";

function sourceLabels(
  sources: RoutingSnapshot["sources"],
  t: ReturnType<typeof useT>,
) {
  const rows = sources.map((source) => ({
    ...source,
    name: source.label ?? source.host ?? t("delegationRouting.unnamedSource"),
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
            label: name,
            n: sameHost.findIndex((other) => other.id === row.id) + 1,
          })
        : name,
    };
  });
}

function RoutingSwitch({
  checked,
  label,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className={checked ? "prefs-switch is-on" : "prefs-switch"}
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="prefs-switch__thumb" aria-hidden="true" />
    </button>
  );
}

export function DelegationRoutingBody({
  onClose,
  embedded = false,
  onBusyChange,
}: {
  onClose: () => void;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useT();
  const [data, setData] = useState<RoutingSnapshot | null>(null);
  const [settings, setSettings] = useState<RoutingSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Inline preset creator state
  const [adding, setAdding] = useState(false);
  const [draftAgentId, setDraftAgentId] = useState("");
  const [draftModelId, setDraftModelId] = useState<string>("");
  const [draftAlias, setDraftAlias] = useState("");
  const [aliasEdited, setAliasEdited] = useState(false);
  const [modelQuery, setModelQuery] = useState("");
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);

  // Collapsed advanced restrictions
  const [advancedOpen, setAdvancedOpen] = useState(false);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const load = () => {
    let alive = true;
    const preview = previewDelegationSnapshot<RoutingSnapshot>();
    void (preview ? Promise.resolve(preview) : fetchDelegationSnapshot(true))
      .then((result) => {
        if (!alive) return;
        const agents = [...result.settings.agents];
        for (const row of result.agents) {
          if (!agents.some((rule) => rule.agentId === row.agentId)) {
            agents.push({
              agentId: row.agentId,
              disabled: false,
              allowedModels: null,
              preferredModel: null,
              maxModelCallsPerTask: 0,
              maxCostPerTaskUsd: 0,
            });
          }
        }
        const normalized: RoutingSettings = {
          ...result.settings,
          agents,
          disabledSourceModels: result.settings.disabledSourceModels ?? {},
          presets: Array.isArray(result.settings.presets) ? result.settings.presets : [],
          defaultPresetId: result.settings.defaultPresetId ?? null,
        };
        setData({ ...result, settings: normalized });
        setSettings(normalized);
      })
      .catch((cause: unknown) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
    };
  };

  useEffect(() => {
    const cancel = load();
    const onChanged = () => {
      void load();
    };
    window.addEventListener(DELEGATION_PRESETS_CHANGED_EVENT, onChanged);
    return () => {
      cancel();
      window.removeEventListener(DELEGATION_PRESETS_CHANGED_EVENT, onChanged);
    };
  }, []);

  const persist = async (next: RoutingSettings) => {
    setSettings(next);
    if (previewDelegationSnapshot()) return;
    setBusy(true);
    setError("");
    try {
      await saveDelegationRoutingSettings(next);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };

  const agentMap = useMemo(
    () => new Map((data?.agents ?? []).map((a) => [a.agentId, a])),
    [data?.agents],
  );
  const sources = useMemo(() => sourceLabels(data?.sources ?? [], t), [data?.sources, t]);
  const sourceLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sources) {
      map.set(s.id, s.name);
      for (const alias of s.ids) map.set(alias, s.name);
    }
    return map;
  }, [sources]);

  const enabledAgents = useMemo(
    () => (data?.agents ?? []).filter((a) => a.enabled),
    [data?.agents],
  );

  const openCreator = () => {
    const firstAgent = enabledAgents[0]?.agentId ?? data?.agents[0]?.agentId ?? "";
    setDraftAgentId(firstAgent);
    setDraftModelId("");
    setDraftAlias(suggestPresetAlias(firstAgent, null));
    setAliasEdited(false);
    setModelQuery("");
    setModelDropdownOpen(false);
    setAdding(true);
  };

  const handleAgentPick = (agentId: string) => {
    setDraftAgentId(agentId);
    setDraftModelId("");
    setModelQuery("");
    if (!aliasEdited) {
      setDraftAlias(suggestPresetAlias(agentId, null));
    }
  };

  const handleModelPick = (modelId: string) => {
    setDraftModelId(modelId);
    setModelDropdownOpen(false);
    setModelQuery("");
    if (!aliasEdited) {
      setDraftAlias(suggestPresetAlias(draftAgentId, modelId || null));
    }
  };

  const selectedDraftAgent = agentMap.get(draftAgentId);
  const filteredDraftModels = useMemo(() => {
    const list = selectedDraftAgent?.models ?? [];
    const needle = modelQuery.trim().toLowerCase();
    if (!needle) return list;
    const tokens = needle.split(/\s+/).filter(Boolean);
    return list.filter((m) => {
      const hay = `${m.id} ${m.label} ${m.sourceId ?? ""} ${m.sourceId ? sourceLabelMap.get(m.sourceId) ?? "" : ""}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [selectedDraftAgent?.models, modelQuery, sourceLabelMap]);

  const addPreset = () => {
    if (!settings || !draftAgentId) return;
    const alias = draftAlias.trim() || suggestPresetAlias(draftAgentId, draftModelId || null);
    const preset: WorkerPreset = {
      id: newPresetId(),
      alias,
      agentId: draftAgentId,
      modelId: draftModelId || null,
    };
    const next: RoutingSettings = {
      ...settings,
      presets: [...settings.presets, preset],
      defaultPresetId: settings.defaultPresetId ?? preset.id,
    };
    setAdding(false);
    void persist(next);
  };

  const setDefaultPreset = (presetId: string | null) => {
    if (!settings || settings.defaultPresetId === presetId) return;
    void persist({ ...settings, defaultPresetId: presetId });
  };

  const movePreset = (index: number, delta: -1 | 1) => {
    if (!settings) return;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= settings.presets.length) return;
    const presets = [...settings.presets];
    const [moved] = presets.splice(index, 1);
    presets.splice(nextIndex, 0, moved!);
    void persist({ ...settings, presets });
  };

  const deletePreset = (presetId: string) => {
    if (!settings) return;
    const presets = settings.presets.filter((p) => p.id !== presetId);
    const defaultPresetId =
      settings.defaultPresetId === presetId ? null : settings.defaultPresetId;
    void persist({ ...settings, presets, defaultPresetId });
  };

  const toggleAgentDisabled = (agentId: string, allow: boolean) => {
    if (!settings) return;
    const agents = settings.agents.map((rule) =>
      rule.agentId === agentId ? { ...rule, disabled: !allow } : rule,
    );
    void persist({ ...settings, agents });
  };

  const toggleSourceDisabled = (ids: string[], allow: boolean) => {
    if (!settings) return;
    const nextDisabled = new Set(settings.disabledSources);
    for (const id of ids) {
      if (allow) nextDisabled.delete(id);
      else nextDisabled.add(id);
    }
    void persist({ ...settings, disabledSources: [...nextDisabled] });
  };

  const setMaxConcurrent = (value: number) => {
    if (!settings) return;
    const clamped = Math.max(0, Math.min(10_000, Math.floor(Number.isFinite(value) ? value : 0)));
    void persist({ ...settings, maxConcurrentDelegations: clamped });
  };

  const presets = settings?.presets ?? [];
  const defaultPresetId = settings?.defaultPresetId ?? null;
  const followSessionActive = !defaultPresetId || !presets.some((p) => p.id === defaultPresetId);

  const selectedModelDisplay = useMemo(() => {
    if (!draftModelId) return t("delegationRouting.presetModelDefault");
    const { modelText, sourceText } = splitModelDisplay(draftModelId, sourceLabelMap);
    return sourceText ? `${modelText} · ${sourceText}` : (modelText ?? draftModelId);
  }, [draftModelId, sourceLabelMap, t]);

  return (
    <div className={embedded ? "subagent-minimal is-embedded" : "subagent-minimal"}>
      {!embedded && (
        <header className="model-library-dialog__head">
          <div>
            <h2 className="model-library-dialog__title">{t("palette.delegationRouting")}</h2>
            <p className="model-library-dialog__sub">{t("delegationRouting.defaultTargetHint")}</p>
          </div>
          <button
            type="button"
            className="model-library-dialog__close"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <X size={16} strokeWidth={1.7} />
          </button>
        </header>
      )}

      {error && <div className="delegation-routing__error" role="alert">{error}</div>}

      {!settings || !data ? (
        <div className="delegation-routing__empty">{t("delegationRouting.loading")}</div>
      ) : (
        <div className={embedded ? "subagent-minimal__body is-embedded" : "subagent-minimal__body custom-scrollbar scrollbar-autohide"}>
          <section className="prefs-sec subagent-minimal__section">
            <div className="prefs-sec__title">{t("delegationRouting.defaultTargetTitle")}</div>
            <p className="prefs-note subagent-minimal__section-hint">
              {t("delegationRouting.defaultTargetHint")}
            </p>

            <div className="subagent-minimal__list" role="radiogroup" aria-label={t("delegationRouting.defaultTargetTitle")}>
              {presets.map((preset, index) => {
                const isDefault = defaultPresetId === preset.id;
                const agentLabel = agentMap.get(preset.agentId)?.label ?? preset.agentId;
                const { modelText, sourceText } = splitModelDisplay(preset.modelId, sourceLabelMap);
                const detailParts = [
                  agentLabel,
                  modelText ?? t("delegationRouting.presetModelDefault"),
                  sourceText,
                ].filter(Boolean);
                return (
                  <div
                    key={preset.id}
                    className={`prefs-row subagent-minimal__row ${isDefault ? "is-default" : ""}`}
                    onClick={() => setDefaultPreset(preset.id)}
                  >
                    <span
                      className={`subagent-minimal__radio ${isDefault ? "is-checked" : ""}`}
                      role="radio"
                      aria-checked={isDefault}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDefaultPreset(preset.id);
                        }
                      }}
                    />
                    <div className="prefs-row__text">
                      <div className="prefs-row__title subagent-minimal__alias">@{preset.alias}</div>
                      <div className="prefs-row__hint">{detailParts.join(" · ")}</div>
                    </div>
                    <div className="prefs-row__control subagent-minimal__row-actions" onClick={(e) => e.stopPropagation()}>
                      {isDefault ? (
                        <span className="subagent-minimal__default-tag">
                          {t("delegationRouting.defaultBadge")}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="prefs-link subagent-minimal__text-btn"
                          onClick={() => setDefaultPreset(preset.id)}
                        >
                          {t("delegationRouting.setDefault")}
                        </button>
                      )}
                      {presets.length > 1 && (
                        <>
                          <button
                            type="button"
                            className="subagent-minimal__icon-btn subagent-minimal__order-btn"
                            disabled={index === 0}
                            title={t("delegationRouting.moveUp", { agent: preset.alias })}
                            aria-label={t("delegationRouting.moveUp", { agent: preset.alias })}
                            onClick={() => movePreset(index, -1)}
                          >
                            <ArrowUp size={13} strokeWidth={1.7} />
                          </button>
                          <button
                            type="button"
                            className="subagent-minimal__icon-btn subagent-minimal__order-btn"
                            disabled={index === presets.length - 1}
                            title={t("delegationRouting.moveDown", { agent: preset.alias })}
                            aria-label={t("delegationRouting.moveDown", { agent: preset.alias })}
                            onClick={() => movePreset(index, 1)}
                          >
                            <ArrowDown size={13} strokeWidth={1.7} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="subagent-minimal__icon-btn"
                        aria-label={t("delegationRouting.presetDelete", { name: preset.alias })}
                        onClick={() => deletePreset(preset.id)}
                      >
                        <X size={13} strokeWidth={1.7} />
                      </button>
                    </div>
                  </div>
                );
              })}

              <div
                className={`prefs-row subagent-minimal__row ${followSessionActive ? "is-default" : ""}`}
                onClick={() => setDefaultPreset(null)}
              >
                <span
                  className={`subagent-minimal__radio ${followSessionActive ? "is-checked" : ""}`}
                  role="radio"
                  aria-checked={followSessionActive}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDefaultPreset(null);
                    }
                  }}
                />
                <div className="prefs-row__text">
                  <div className="prefs-row__title subagent-minimal__alias">
                    {t("delegationRouting.followSession")}
                  </div>
                  <div className="prefs-row__hint">{t("delegationRouting.followSessionDesc")}</div>
                </div>
                <div className="prefs-row__control subagent-minimal__row-actions">
                  {followSessionActive && (
                    <span className="subagent-minimal__default-tag">
                      {t("delegationRouting.defaultBadge")}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {!adding ? (
              <div className="prefs-inline-actions">
                <button
                  type="button"
                  className="prefs-btn"
                  onClick={openCreator}
                >
                  <Plus size={13} strokeWidth={1.8} />
                  <span>{t("delegationRouting.addPreset")}</span>
                </button>
              </div>
            ) : (
              <div className="subagent-minimal__creator">
                <div className="subagent-minimal__creator-grid">
                  <label className="subagent-minimal__field">
                    <span>{t("delegationRouting.presetHarness")}</span>
                    <select
                      className="prefs-input subagent-minimal__select"
                      value={draftAgentId}
                      onChange={(e) => handleAgentPick(e.target.value)}
                    >
                      {(enabledAgents.length > 0 ? enabledAgents : data.agents).map((a) => (
                        <option key={a.agentId} value={a.agentId}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="subagent-minimal__field subagent-minimal__field--model">
                    <span>{t("delegationRouting.presetModel")}</span>
                    <div className="subagent-minimal__model-picker">
                      <button
                        type="button"
                        className="prefs-input subagent-minimal__model-trigger"
                        onClick={() => setModelDropdownOpen((open) => !open)}
                      >
                        <span className="subagent-minimal__model-trigger-text">{selectedModelDisplay}</span>
                        <ChevronDown size={13} strokeWidth={1.7} />
                      </button>
                      {modelDropdownOpen && (
                        <div className="subagent-minimal__model-menu">
                          <div className="subagent-minimal__model-search">
                            <Search size={12} strokeWidth={1.7} />
                            <input
                              type="text"
                              value={modelQuery}
                              autoFocus
                              placeholder={t("delegationRouting.presetModelSearch")}
                              onChange={(e) => setModelQuery(e.target.value)}
                            />
                          </div>
                          <div className="subagent-minimal__model-list custom-scrollbar scrollbar-autohide">
                            <button
                              type="button"
                              className={`subagent-minimal__model-opt ${!draftModelId ? "is-selected" : ""}`}
                              onClick={() => handleModelPick("")}
                            >
                              <span>{t("delegationRouting.presetModelDefault")}</span>
                            </button>
                            {filteredDraftModels.map((m) => {
                              const { modelText, sourceText } = splitModelDisplay(m.id, sourceLabelMap);
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`subagent-minimal__model-opt ${draftModelId === m.id ? "is-selected" : ""}`}
                                  onClick={() => handleModelPick(m.id)}
                                >
                                  <span className="subagent-minimal__model-opt-name">
                                    {modelText ?? m.label}
                                  </span>
                                  {sourceText && (
                                    <span className="subagent-minimal__model-opt-source">
                                      {sourceText}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <label className="subagent-minimal__field subagent-minimal__field--alias">
                    <span>{t("delegationRouting.presetAlias")}</span>
                    <input
                      type="text"
                      className="prefs-input subagent-minimal__input"
                      value={draftAlias}
                      placeholder={t("delegationRouting.presetAliasPlaceholder")}
                      onChange={(e) => {
                        setDraftAlias(e.target.value);
                        setAliasEdited(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addPreset();
                        } else if (e.key === "Escape") {
                          setAdding(false);
                        }
                      }}
                    />
                  </label>
                </div>

                <div className="subagent-minimal__creator-actions">
                  <button
                    type="button"
                    className="prefs-btn"
                    onClick={() => setAdding(false)}
                  >
                    {t("delegationRouting.presetCancel")}
                  </button>
                  <button
                    type="button"
                    className="prefs-btn is-primary"
                    disabled={!draftAgentId || busy}
                    onClick={addPreset}
                  >
                    {t("delegationRouting.presetSave")}
                  </button>
                </div>
              </div>
            )}
          </section>

          <section className="prefs-sec subagent-minimal__advanced">
            <button
              type="button"
              className="subagent-minimal__advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((open) => !open)}
            >
              {advancedOpen ? <ChevronDown size={13} strokeWidth={1.7} /> : <ChevronRight size={13} strokeWidth={1.7} />}
              <span>{t("delegationRouting.advancedTitle")}</span>
            </button>

            {advancedOpen && (
              <div className="subagent-minimal__advanced-body">
                <div className="subagent-minimal__adv-group">
                  <div className="subagent-minimal__adv-label">{t("delegationRouting.advancedAgents")}</div>
                  <div className="subagent-minimal__adv-list">
                    {data.agents.map((agent) => {
                      const rule = settings.agents.find((r) => r.agentId === agent.agentId);
                      const allowed = agent.enabled && !rule?.disabled;
                      return (
                        <div key={agent.agentId} className="prefs-row subagent-minimal__adv-row">
                          <div className="prefs-row__text">
                            <div className="prefs-row__title">{agent.label}</div>
                          </div>
                          <div className="prefs-row__control">
                            <RoutingSwitch
                              checked={allowed}
                              disabled={!agent.enabled}
                              label={t("delegationRouting.allowTarget", { name: agent.label })}
                              onChange={(checked) => toggleAgentDisabled(agent.agentId, checked)}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {sources.length > 0 && (
                  <div className="subagent-minimal__adv-group">
                    <div className="subagent-minimal__adv-label">{t("delegationRouting.advancedSources")}</div>
                    <div className="subagent-minimal__adv-list">
                      {sources.map((source) => {
                        const disabled = source.ids.some((id) => settings.disabledSources.includes(id));
                        return (
                          <div key={source.id} className="prefs-row subagent-minimal__adv-row">
                            <div className="prefs-row__text">
                              <div className="prefs-row__title">{source.name}</div>
                            </div>
                            <div className="prefs-row__control">
                              <RoutingSwitch
                                checked={!disabled}
                                label={t("delegationRouting.allowTarget", { name: source.name })}
                                onChange={(checked) => toggleSourceDisabled(source.ids, checked)}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="prefs-row subagent-minimal__adv-row subagent-minimal__adv-row--concurrency">
                  <div className="prefs-row__text">
                    <div className="prefs-row__title">{t("delegationRouting.maxConcurrent")}</div>
                    <div className="prefs-row__hint">{t("delegationRouting.maxConcurrentHint")}</div>
                  </div>
                  <div className="prefs-row__control">
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      className="prefs-input subagent-minimal__num-input"
                      value={settings.maxConcurrentDelegations}
                      onChange={(e) => setMaxConcurrent(Number(e.target.value))}
                    />
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function DelegationRoutingDialog({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <DialogShell
      className="delegation-routing-dialog subagent-minimal-dialog"
      onClose={() => !busy && onClose()}
    >
      <DelegationRoutingBody onClose={onClose} onBusyChange={setBusy} />
    </DialogShell>
  );
}
