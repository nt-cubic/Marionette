import { useEffect, useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { DialogShell, useDialogRequestClose } from "./DialogShell";
import { useT } from "../lib/i18n";
import {
  getDesktopNotifyState,
  playNotifySound,
  setDesktopNotifyEnabled,
  setNotifyPrefs,
  subscribeDesktopNotify,
  type NotifyKind,
  type NotifyPrefs,
} from "../lib/desktopNotify";
import type { ProxyConfig, ProxyTestResult } from "../lib/types";

/**
 * 设置: notifications and the network proxy in one dialog, the same shell as
 * 模型设置 (left nav, detail on the right). The bell opens it on 通知; Ctrl K
 * opens either page.
 */

export type PreferencesSection = "notify" | "proxy";

type ProxyProps = {
  proxyConfig: ProxyConfig | null;
  onSaveProxy?: (config: ProxyConfig) => Promise<void>;
  onTestProxy?: (url: string) => Promise<ProxyTestResult | null>;
};

type Props = ProxyProps & {
  section: PreferencesSection;
  onSectionChange: (section: PreferencesSection) => void;
  onClose: () => void;
};

export function PreferencesDialog({ section, onSectionChange, onClose, ...proxy }: Props) {
  const t = useT();
  const titleId = useId();
  const nav: { key: PreferencesSection; label: string }[] = [
    { key: "notify", label: t("prefs.navNotify") },
    { key: "proxy", label: t("prefs.navProxy") },
  ];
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
        <div className="prefs-dialog__page">
          {section === "notify" ? <NotifyPage /> : <ProxyPage {...proxy} />}
        </div>
      </div>
    </DialogShell>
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

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={on ? "prefs-switch is-on" : "prefs-switch"}
      onClick={() => onChange(!on)}
    >
      <span className="prefs-switch__thumb" />
    </button>
  );
}

function Row({
  title,
  hint,
  children,
  dim,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
  dim?: boolean;
}) {
  return (
    <div className={dim ? "prefs-row is-dim" : "prefs-row"}>
      <div className="prefs-row__text">
        <div className="prefs-row__title">{title}</div>
        {hint ? <div className="prefs-row__hint">{hint}</div> : null}
      </div>
      <div className="prefs-row__control">{children}</div>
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
