import { useEffect, useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { DialogShell, useDialogRequestClose } from "./DialogShell";
import { applyLocale, LOCALE_LABELS, LOCALES, useLocale, useT } from "../lib/i18n";
import {
  getDesktopNotifyState,
  playNotifySound,
  setDesktopNotifyEnabled,
  setNotifyPrefs,
  subscribeDesktopNotify,
  type NotifyKind,
  type NotifyPrefs,
} from "../lib/desktopNotify";
import type { AgentConfig, ProxyConfig, ProxyTestResult } from "../lib/types";
import type { Scheme, Style } from "../lib/appearance";
import {
  readDevServerPreference,
  saveDevServerPreference,
  type DevServerPreference,
} from "../lib/devServer";
import {
  readBrowserIdleMinutes,
  saveBrowserIdleMinutes,
  type BrowserIdleMinutes,
} from "../lib/browserPrefs";
import {
  SCHEME_OPTIONS,
  STYLE_OPTIONS,
  StyleThumb,
  schemeIcon,
  schemeLabel,
  styleLabel,
} from "./AppearanceMenu";
import { ModelSettingsBody } from "./ModelSettingsDialog";
import { DelegationRoutingBody } from "./DelegationRoutingDialog";
import { CheapTextSettingsPanel } from "./CheapTextSettingsDialog";
import { TelegramSettingsBody } from "./TelegramSettings";
import { ComputerShareBody } from "./ComputerShareDialog";
import { Row, Seg, Switch } from "./prefsKit";
import { chiefStopAll, type StaffProfile } from "../lib/api";
import type { SettingsSection } from "../lib/shellActions";

/**
 * 设置: the one place every preference lives (2026-12-05). The gear opens it
 * on 通用; the bell / Telegram footer buttons and Ctrl K open a given page.
 * Pages that used to be their own dialogs (模型设置, 子代理路由, 文本生成,
 * Telegram) render their Body here in embedded mode; the standalone dialogs
 * still exist for the places that open them directly.
 */

export type { SettingsSection };

type ProxyProps = {
  proxyConfig: ProxyConfig | null;
  onSaveProxy?: (config: ProxyConfig) => Promise<void>;
  onTestProxy?: (url: string) => Promise<ProxyTestResult | null>;
};

export type GeneralProps = {
  style: Style;
  scheme: Scheme;
  compactWhenMaximized: boolean;
  onStyleChange: (style: Style) => void;
  onSchemeChange: (scheme: Scheme) => void;
  onCompactWhenMaximizedChange: (value: boolean) => void;
  autoHideOnClose: boolean;
  onToggleAutoHideClose: () => void;
};

type Props = ProxyProps & {
  section: SettingsSection;
  onSectionChange: (section: SettingsSection) => void;
  onClose: () => void;
  agents: AgentConfig[];
  general: GeneralProps;
  delegationOn: boolean;
  onDelegationChange: (on: boolean) => void;
  onExportDiagnostics: () => void;
  onDiagnoseWithAgent: () => void;
  staff: StaffProps;
};

export type StaffProps = {
  profiles: StaffProfile[];
  paused: boolean;
  onTogglePause: () => void;
  onHire: () => void;
  onEdit: (profile: StaffProfile) => void;
};

/** Pages whose content brings its own two-column layout and scrolls itself. */
const EMBED_PAGES = new Set<SettingsSection>(["models", "agents", "computer"]);

export function SettingsDialog({
  section,
  onSectionChange,
  onClose,
  agents,
  general,
  delegationOn,
  onDelegationChange,
  onExportDiagnostics,
  onDiagnoseWithAgent,
  staff,
  ...proxy
}: Props) {
  const t = useT();
  const titleId = useId();
  const nav: { key: SettingsSection; label: string }[] = [
    { key: "general", label: t("prefs.navGeneral") },
    { key: "notify", label: t("prefs.navNotify") },
    { key: "models", label: t("prefs.navModels") },
    { key: "agents", label: t("prefs.navAgents") },
    { key: "staff", label: t("prefs.navStaff") },
    { key: "text", label: t("prefs.navText") },
    { key: "browser", label: t("prefs.navBrowser") },
    { key: "computer", label: t("prefs.navComputer") },
    { key: "remote", label: t("prefs.navRemote") },
    { key: "proxy", label: t("prefs.navProxy") },
    { key: "diagnostics", label: t("prefs.navDiagnostics") },
  ];
  let page: ReactNode;
  switch (section) {
    case "general":
      page = <GeneralPage {...general} />;
      break;
    case "notify":
      page = <NotifyPage />;
      break;
    case "models":
      page = <ModelSettingsBody agents={agents} onClose={onClose} embedded />;
      break;
    case "agents":
      page = (
        <AgentsPage delegationOn={delegationOn} onDelegationChange={onDelegationChange} onClose={onClose} />
      );
      break;
    case "staff":
      page = <StaffPage {...staff} agents={agents} />;
      break;
    case "text":
      page = <CheapTextSettingsPanel />;
      break;
    case "browser":
      page = <BrowserPrefsPage />;
      break;
    case "computer":
      page = <ComputerShareBody onClose={onClose} embedded />;
      break;
    case "remote":
      page = <TelegramSettingsBody />;
      break;
    case "proxy":
      page = <ProxyPage {...proxy} />;
      break;
    case "diagnostics":
      page = (
        <DiagnosticsPage
          onExport={() => {
            onClose();
            onExportDiagnostics();
          }}
          onDiagnose={() => {
            onClose();
            onDiagnoseWithAgent();
          }}
        />
      );
      break;
  }
  return (
    <DialogShell
      className="project-dialog-backdrop"
      dialogClassName="project-dialog prefs-dialog"
      labelledBy={titleId}
      onClose={onClose}
    >
      <PrefsHeader titleId={titleId} onClose={onClose} />
      <div className="prefs-dialog__body">
        <nav className="prefs-dialog__nav" aria-label={t("prefs.title")}>
          {nav.map((item) => (
            <button
              key={item.key}
              type="button"
              className="prefs-dialog__nav-item"
              aria-current={section === item.key ? "page" : undefined}
              onClick={() => onSectionChange(item.key)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div
          className={EMBED_PAGES.has(section) ? "prefs-dialog__page is-embed" : "prefs-dialog__page"}
          data-section={section}
        >
          {page}
        </div>
      </div>
    </DialogShell>
  );
}

function GeneralPage({
  style,
  scheme,
  compactWhenMaximized,
  onStyleChange,
  onSchemeChange,
  onCompactWhenMaximizedChange,
  autoHideOnClose,
  onToggleAutoHideClose,
}: GeneralProps) {
  const t = useT();
  const locale = useLocale();
  return (
    <>
      <section className="prefs-sec is-first">
        <div className="prefs-sec__title">{t("appearance.title")}</div>
        <div className="prefs-styles" role="radiogroup" aria-label={t("appearance.styleAria")}>
          {STYLE_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={style === option}
              className="prefs-style"
              onClick={() => onStyleChange(option)}
            >
              <StyleThumb variant={option} />
              <span className="prefs-style__name">{styleLabel(t, option)}</span>
            </button>
          ))}
        </div>
        <Row title={t("appearance.scheme")}>
          <Seg
            value={scheme}
            label={t("appearance.schemeAria")}
            options={SCHEME_OPTIONS.map((option) => ({
              value: option,
              label: (
                <>
                  {schemeIcon(option)}
                  {schemeLabel(t, option)}
                </>
              ),
            }))}
            onChange={onSchemeChange}
          />
        </Row>
        <Row title={t("appearance.compactWhenMaximized")}>
          <Switch
            on={compactWhenMaximized}
            label={t("appearance.compactToggleAria")}
            onChange={onCompactWhenMaximizedChange}
          />
        </Row>
        <Row title={t("prefs.language")}>
          <Seg
            value={locale}
            label={t("prefs.language")}
            options={LOCALES.map((value) => ({ value, label: LOCALE_LABELS[value] }))}
            onChange={(next) => void applyLocale(next)}
          />
        </Row>
      </section>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.windowTitle")}</div>
        <Row title={t("prefs.closeToTray")} hint={t("prefs.closeToTrayHint")}>
          <Switch on={autoHideOnClose} label={t("prefs.closeToTray")} onChange={() => onToggleAutoHideClose()} />
        </Row>
      </section>
    </>
  );
}

function BrowserPrefsPage() {
  const t = useT();
  const [devServer, setDevServer] = useState<DevServerPreference>(readDevServerPreference);
  const [idle, setIdle] = useState<BrowserIdleMinutes>(readBrowserIdleMinutes);
  return (
      <section className="prefs-sec is-first">
        <Row title={t("prefs.devServer")} hint={t("prefs.devServerHint")}>
          <Seg
            value={devServer}
            label={t("prefs.devServer")}
            options={(["open", "notify", "off"] as const).map((value) => ({
              value,
              label: t(`browser.devServerMode.${value}` as never),
            }))}
            onChange={(next) => {
              saveDevServerPreference(next);
              setDevServer(next);
            }}
          />
        </Row>
        <Row title={t("prefs.idleTabs")} hint={t("prefs.idleTabsHint")}>
          <Seg
            value={idle}
            label={t("prefs.idleTabs")}
            options={([10, 30, 60, 0] as const).map((value) => ({
              value,
              label: value === 0 ? t("prefs.idleNever") : t("browser.idleTabsMinutes", { minutes: value }),
            }))}
            onChange={(next) => {
              saveBrowserIdleMinutes(next);
              setIdle(next);
            }}
          />
        </Row>
      </section>
  );
}

function StaffPage({
  profiles,
  paused,
  onTogglePause,
  onHire,
  onEdit,
  agents,
}: StaffProps & { agents: AgentConfig[] }) {
  const t = useT();
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState<number | null>(null);
  const agentName = (id: string) => agents.find((agent) => agent.id === id)?.label ?? id;
  return (
    <>
      <div className="prefs-master">
        <Row title={t("staff.pauseAll")} hint={t("prefs.staffPauseHint")}>
          <Switch on={paused} label={t("staff.pauseAll")} onChange={() => onTogglePause()} />
        </Row>
      </div>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.staffListTitle")}</div>
        {profiles.length === 0 ? <p className="prefs-note">{t("prefs.staffEmpty")}</p> : null}
        {profiles.map((profile) => (
          <Row
            key={profile.staffId}
            title={profile.title ? `${profile.name} · ${profile.title}` : profile.name}
            hint={[
              agentName(profile.agentId),
              profile.model,
              profile.pausedUntilUserResumes ? t("staff.paused") : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <button type="button" className="prefs-btn" onClick={() => onEdit(profile)}>
              {t("staff.edit")}
            </button>
          </Row>
        ))}
        <div className="prefs-inline-actions">
          <button type="button" className="prefs-btn" onClick={onHire}>
            {t("staff.hire")}
          </button>
        </div>
      </section>
      <section className="prefs-sec">
        <Row
          title={t("prefs.staffStopAll")}
          hint={stopped === null ? t("prefs.staffStopAllHint") : t("prefs.staffStopDone", { count: stopped })}
        >
          <button
            type="button"
            className="prefs-btn"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              void chiefStopAll()
                .then(setStopped)
                .catch(() => setStopped(0))
                .finally(() => setStopping(false));
            }}
          >
            {t("prefs.staffStopAllButton")}
          </button>
        </Row>
      </section>
    </>
  );
}

function AgentsPage({
  delegationOn,
  onDelegationChange,
  onClose,
}: {
  delegationOn: boolean;
  onDelegationChange: (on: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <>
      <div className="prefs-embed-top">
        <Row title={t("prefs.delegation")} hint={t("prefs.delegationHint")}>
          <Switch on={delegationOn} label={t("prefs.delegation")} onChange={onDelegationChange} />
        </Row>
      </div>
      <div className="prefs-embed-fill">
        <DelegationRoutingBody onClose={onClose} embedded />
      </div>
    </>
  );
}

function DiagnosticsPage({ onExport, onDiagnose }: { onExport: () => void; onDiagnose: () => void }) {
  const t = useT();
  return (
    <section className="prefs-sec is-first">
      <Row title={t("palette.exportDiagnostics")} hint={t("palette.exportDiagnosticsHint")}>
        <button type="button" className="prefs-btn" onClick={onExport}>
          {t("prefs.exportDiagnostics")}
        </button>
      </Row>
      <Row title={t("palette.diagnoseWithAgent")} hint={t("palette.diagnoseWithAgentHint")}>
        <button type="button" className="prefs-btn" onClick={onDiagnose}>
          {t("prefs.diagnoseStart")}
        </button>
      </Row>
    </section>
  );
}

function PrefsHeader({ titleId, onClose }: { titleId: string; onClose: () => void }) {
  const t = useT();
  const requestClose = useDialogRequestClose();
  return (
    <div className="prefs-dialog__header">
      <span id={titleId} className="prefs-dialog__title">
        {t("prefs.title")}
      </span>
      <button
        type="button"
        className="prefs-dialog__close"
        aria-label={t("common.close")}
        onClick={() => (requestClose ?? onClose)()}
      >
        <X size={14} />
      </button>
    </div>
  );
}

function NotifyPage() {
  const t = useT();
  const [state, setState] = useState(getDesktopNotifyState);
  useEffect(() => subscribeDesktopNotify(setState), []);
  const { enabled, prefs } = state;
  const set = (patch: Partial<NotifyPrefs>) => setNotifyPrefs({ ...prefs, ...patch });
  const groups: { key: "done" | "action" | "failure"; title: string; hint: string; cue: NotifyKind }[] = [
    { key: "done", title: t("prefs.groupDone"), hint: t("prefs.groupDoneHint"), cue: "reply" },
    { key: "action", title: t("prefs.groupAction"), hint: t("prefs.groupActionHint"), cue: "permission" },
    { key: "failure", title: t("prefs.groupFailure"), hint: t("prefs.groupFailureHint"), cue: "error" },
  ];
  return (
    <>
      <div className="prefs-master">
        <Row title={t("prefs.notifyMaster")} hint={t("prefs.notifyMasterHint")}>
          <Switch on={enabled} label={t("prefs.notifyMaster")} onChange={setDesktopNotifyEnabled} />
        </Row>
      </div>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.howTitle")}</div>
        <Row title={t("prefs.sound")} hint={t("prefs.soundHint")} dim={!enabled}>
          <Switch on={prefs.sound} label={t("prefs.sound")} disabled={!enabled} onChange={(sound) => set({ sound })} />
        </Row>
        <Row title={t("prefs.taskbar")} hint={t("prefs.taskbarHint")} dim={!enabled}>
          <Switch on={prefs.taskbar} label={t("prefs.taskbar")} disabled={!enabled} onChange={(taskbar) => set({ taskbar })} />
        </Row>
        <Row title={t("prefs.whenFocused")} hint={t("prefs.whenFocusedHint")} dim={!enabled || !prefs.sound}>
          <Switch
            on={prefs.whenFocused}
            label={t("prefs.whenFocused")}
            disabled={!enabled || !prefs.sound}
            onChange={(whenFocused) => set({ whenFocused })}
          />
        </Row>
      </section>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.whatTitle")}</div>
        {groups.map((group) => (
          <Row key={group.key} title={group.title} hint={group.hint} dim={!enabled}>
            <button
              type="button"
              className="prefs-link"
              onClick={() => playNotifySound(group.cue)}
            >
              {t("prefs.preview")}
            </button>
            <Switch
              on={prefs[group.key]}
              label={group.title}
              disabled={!enabled}
              onChange={(next) => set({ [group.key]: next } as Partial<NotifyPrefs>)}
            />
          </Row>
        ))}
      </section>
    </>
  );
}

function ProxyPage({ proxyConfig, onSaveProxy, onTestProxy }: ProxyProps) {
  const t = useT();
  const [draft, setDraft] = useState<ProxyConfig>(() =>
    proxyConfig ? { ...proxyConfig } : { enabled: false, url: "" },
  );
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  /** ok draws green, anything else red: a failed test never reads as passed. */
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1600);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const dirty =
    draft.enabled !== (proxyConfig?.enabled ?? false) || draft.url.trim() !== (proxyConfig?.url ?? "").trim();

  const runTest = async () => {
    if (!onTestProxy) return;
    const url = draft.url.trim();
    if (!url) {
      setError(t("shelf.proxyNeedUrlFirst"));
      return;
    }
    setBusy("test");
    setError(null);
    setTest(null);
    try {
      const result = await onTestProxy(url);
      setTest(result ? { ok: result.ok, message: result.message } : { ok: false, message: t("shelf.proxyTestUnavailable") });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!onSaveProxy) return;
    const url = draft.url.trim();
    if (draft.enabled && !url) {
      setError(t("shelf.proxyNeedUrl"));
      return;
    }
    setBusy("save");
    setError(null);
    try {
      await onSaveProxy({ enabled: draft.enabled, url });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="prefs-master">
        <Row title={t("shelf.proxyEnable")} hint={t("prefs.proxyIntro")}>
          <Switch
            on={draft.enabled}
            label={t("shelf.proxyEnable")}
            onChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
          />
        </Row>
      </div>
      <section className="prefs-sec">
        <label className={draft.enabled ? "prefs-field" : "prefs-field is-dim"}>
          <span className="prefs-sec__title">{t("shelf.proxyAddress")}</span>
          <input
            className="prefs-input"
            type="text"
            spellCheck={false}
            placeholder="http://127.0.0.1:7890"
            value={draft.url}
            disabled={!draft.enabled}
            onChange={(event) => {
              // A changed address invalidates the last test verdict.
              setTest(null);
              setDraft((current) => ({ ...current, url: event.target.value }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") void save();
            }}
          />
        </label>
        <p className="prefs-note">{t("shelf.proxyHint")}</p>
        {draft.url.trim().toLowerCase().startsWith("socks") ? (
          <p className="prefs-note">{t("shelf.proxySocksHint")}</p>
        ) : null}
        {test ? (
          <p className={test.ok ? "prefs-result is-ok" : "prefs-result is-err"} role={test.ok ? "status" : "alert"}>
            {test.message}
          </p>
        ) : null}
        {error ? (
          <p className="prefs-result is-err" role="alert">
            {error}
          </p>
        ) : null}
      </section>
      <div className="prefs-actions">
        {saved ? <span className="prefs-actions__saved">{t("prefs.proxySaved")}</span> : null}
        <button
          type="button"
          className="prefs-btn"
          disabled={busy !== null || !draft.enabled || !onTestProxy}
          onClick={() => void runTest()}
        >
          {busy === "test" ? <span className="prefs-spinner" aria-hidden /> : null}
          {t("shelf.proxyTest")}
        </button>
        <button
          type="button"
          className="prefs-btn is-primary"
          disabled={busy !== null || !dirty || !onSaveProxy}
          onClick={() => void save()}
        >
          {busy === "save" ? <span className="prefs-spinner" aria-hidden /> : null}
          {t("shelf.proxySave")}
        </button>
      </div>
    </>
  );
}
