import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Eye, MousePointerClick, RefreshCw, ShieldAlert, X } from "lucide-react";
import {
  computerInstallDriver,
  computerListShareable,
  computerRevokeAll,
  computerShare,
  onDriverProgress,
  type DriverProgress,
  type ShareableState,
} from "../lib/computer";
import { useT } from "../lib/i18n";
import { isTauriRuntime } from "../lib/api";

/**
 * The Computer Use share panel (Ctrl K → 共享窗口给 agent). Everything
 * human-side lives here: the engine install (35MB, pinned download), the
 * window picker with per-window 只读/操作 grants, and Stop (also on the
 * global Ctrl+Alt+Shift+S shortcut). Agent-initiated requests do NOT come
 * here — they ride the in-conversation permission card like browser Control.
 */
export function ComputerShareDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="project-dialog-backdrop" role="presentation" onClick={onClose}>
      <ComputerShareBody onClose={onClose} />
    </div>
  );
}

/** The panel itself; `embedded` = the 设置 → 电脑控制 page (no title / close). */
export function ComputerShareBody({ onClose, embedded = false }: { onClose: () => void; embedded?: boolean }) {
  const t = useT();
  const [state, setState] = useState<ShareableState | null>(null);
  const [progress, setProgress] = useState<DriverProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const desktop = isTauriRuntime();
  const [loading, setLoading] = useState(desktop);
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!desktop || !mounted.current) return;
    const ticket = ++sequence.current;
    setLoading(true);
    const snapshot = await computerListShareable().catch(() => null);
    if (ticket !== sequence.current) return;
    setState(snapshot);
    setLoading(false);
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    mounted.current = true;
    let live = true;
    let timer: number | undefined;
    void refresh();
    // Install also returns a result. Losing the optional progress stream must
    // not disable that path or leave a rejection behind on a quick tab switch.
    const stop = onDriverProgress((update) => {
      if (!live) return;
      setProgress(update);
      if (update.phase === "installed" || update.phase === "failed") {
        if (update.phase === "failed") setError(t("computer.installFailed"));
        window.clearTimeout(timer);
        timer = window.setTimeout(refresh, 300);
      }
    }).catch(() => undefined);
    return () => {
      live = false;
      mounted.current = false;
      sequence.current++;
      window.clearTimeout(timer);
      void stop.then(unlisten => unlisten?.()).catch(() => undefined);
    };
  }, [desktop, refresh, t]);

  const install = () => {
    setBusy(true);
    setError(null);
    setProgress({ phase: "downloading", downloaded: 0 });
    void computerInstallDriver()
      .then(result => {
        if (!result?.installed) throw Error(t("computer.installFailed"));
        // The invoke resolving is success regardless of the event race;
        // clear the progress and re-read the state (covers the
        // already-installed early return that emits late or not at all).
        setProgress(null);
        refresh();
      })
      .catch((err) => {
        setError(String(err));
        setProgress(null);
      })
      .finally(() => setBusy(false));
  };

  const share = (window: ShareableState["windows"][number], level: "read" | "control") => {
    setError(null);
    void computerShare(
      {
        kind: "window",
        pid: window.pid,
        startedAtMs: window.processStartedAtMs ?? 0,
        windowId: window.windowId,
      },
      level,
    )
      .then(refresh)
      .catch((err) => setError(String(err)));
  };

  const stopAll = async () => {
    if (stopping) return;
    setStopping(true);
    setError(null);
    setStopFailed(false);
    try {
      await computerRevokeAll();
      await refresh();
    } catch {
      setStopFailed(true);
    } finally {
      setStopping(false);
    }
  };

  const driver = state?.driver;
  const installed = driver?.installed ?? false;
  const downloading = progress?.phase === "downloading";

  return (
      <div
        className={embedded ? "computer-dialog is-embedded prefs-sec" : "computer-dialog"}
        role={embedded ? undefined : "dialog"}
        aria-modal={embedded ? undefined : true}
        onClick={(e) => e.stopPropagation()}
      >
        {!embedded && <div className="computer-dialog__head">
          <div className="computer-dialog__title">{t("computer.title")}</div>
          <button
            type="button"
            className="pill-action pill-action--icon pill-action--sm"
            title={t("common.close")}
            onClick={onClose}
          >
            <X size={13} />
          </button>
        </div>}

        {desktop && <div className="computer-dialog__hint">{t("computer.hint")}</div>}
        {!state && !stopFailed && (
          <div className="computer-dialog__availability" role="status">
            {t(!desktop ? "computer.desktopOnly" : loading ? "computer.loading" : "computer.readFailed")}
          </div>
        )}

        {driver?.installed === false && (
          <div className="computer-dialog__install">
            <div className="computer-dialog__install-text">{t("computer.installIntro")}</div>
            {downloading ? (
              <div className="computer-dialog__progress">
                {progress?.total
                  ? t("computer.progressMb", {
                      done: Math.floor((progress.downloaded ?? 0) / 1024 / 1024),
                      total: Math.floor(progress.total / 1024 / 1024),
                    })
                  : t("computer.progressIndeterminate")}
              </div>
            ) : (
              <button type="button" className="project-dialog__submit" disabled={busy || loading} onClick={install}>
                <Download size={13} />
                {t("computer.installButton")}
              </button>
            )}
          </div>
        )}

        {(stopFailed || error || state?.helperError) && (
          <div className="computer-dialog__error" role="alert">
            <ShieldAlert size={13} />
            <span>{stopFailed ? t("computer.stopFailed") : error ?? state?.helperError}</span>
          </div>
        )}

        {installed && (
          <div className="computer-dialog__list">
            {(state?.windows ?? [])
              .filter((window) => window.grantable)
              .map((window) => (
                <div key={`${window.pid}:${window.windowId}`} className="computer-window">
                  <div className="computer-window__main">
                    <div className="computer-window__title" title={window.processImage ?? ""}>
                      {window.title || t("computer.untitledWindow")}
                    </div>
                    <div className="computer-window__sub">
                      {(window.processImage ?? "").split(/[\\/]/).pop()}
                      {window.minimized ? ` · ${t("computer.minimized")}` : ""}
                      {window.shared !== "none" ? ` · ${t(`computer.shared.${window.shared}`)}` : ""}
                    </div>
                  </div>
                  <div className="computer-window__actions">
                    <button
                      type="button"
                      className={`computer-dialog__text-btn${window.shared === "read" ? " is-active" : ""}`}
                      disabled={loading || stopping}
                      title={t("computer.shareReadHint")}
                      onClick={() => share(window, "read")}
                    >
                      <Eye size={12} />
                      {t("computer.shareRead")}
                    </button>
                    <button
                      type="button"
                      className={`computer-dialog__text-btn${window.shared === "control" ? " is-active" : ""}`}
                      disabled={loading || stopping}
                      title={t("computer.shareControlHint")}
                      onClick={() => share(window, "control")}
                    >
                      <MousePointerClick size={12} />
                      {t("computer.shareControl")}
                    </button>
                  </div>
                </div>
              ))}
            {!state?.helperError && !state?.windows.some(window => window.grantable) && (
              <div className="computer-dialog__empty">{t("computer.noWindows")}</div>
            )}
          </div>
        )}

        {desktop && <div className="computer-dialog__foot">
          <span className="computer-dialog__shortcut">{t("computer.stopShortcutHint")}</span>
          <div className="computer-dialog__foot-actions">
            <button type="button" className="computer-dialog__text-btn" disabled={loading || stopping} onClick={() => { setError(null); void refresh(); }}>
              <RefreshCw size={12} />
              {t("computer.refresh")}
            </button>
            <button type="button" className="project-dialog__submit project-dialog__submit--danger" disabled={stopping} onClick={stopAll}>
              {t("computer.stopAll")}
            </button>
          </div>
        </div>}
      </div>
  );
}
