import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { migrateStored, resolveTheme, STYLE_KEY, SCHEME_KEY } from "./lib/appearance";
import "./styles/attention.css";

// The notice webview survives dismissal. Read the main window's preference
// without starting a second appearance writer or registering resize handlers.
const system = window.matchMedia("(prefers-color-scheme: dark)");
function syncAppearance() {
  const { style, scheme } = migrateStored(key => {
    try { return localStorage.getItem(key); } catch { return null; }
  });
  const root = document.documentElement;
  root.dataset.style = style === "classic" ? "classic" : "soft";
  root.dataset.theme = resolveTheme(scheme, system.matches);
  root.style.colorScheme = root.dataset.theme === "white" ? "light" : "dark";
}
syncAppearance();
system.addEventListener("change", syncAppearance);
window.addEventListener("storage", event => {
  if (!event.key || event.key === STYLE_KEY || event.key === SCHEME_KEY) syncAppearance();
});

type PopupOption = { index: number; label: string; kind: string };

type PopupView = {
  requestId: string;
  kind: string;
  title: string;
  detail: string;
  options: PopupOption[];
  canSkip: boolean;
  skipLabel: string;
  hint: string;
  openLabel: string;
};

type PopupSnapshot = { revision: number; view: PopupView | null };

function isOneTimeGrant(kind: string): boolean {
  return kind === "allow_once";
}

function AttentionApp() {
  const [view, setView] = useState<PopupView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const newestRevision = useRef(-1);
  const visibleRequestId = useRef<string | null>(null);
  const pendingResponse = useRef<object | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = () => {
      void invoke<PopupSnapshot>("attention_popup_state")
        .then((snapshot) => {
          if (!alive || snapshot.revision <= newestRevision.current) return;
          newestRevision.current = snapshot.revision;
          const nextRequestId = snapshot.view?.requestId ?? null;
          const changedRequest = visibleRequestId.current !== nextRequestId;
          visibleRequestId.current = nextRequestId;
          setView(snapshot.view);
          if (changedRequest) {
            pendingResponse.current = null;
            setBusy(false);
            setError(null);
          }
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 400);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const respond = async (requestId: string, action: string | null) => {
    if (pendingResponse.current || visibleRequestId.current !== requestId) return;
    const response = {};
    pendingResponse.current = response;
    setBusy(true);
    setError(null);
    try {
      if (action === null) await invoke("attention_popup_focus", { requestId });
      else await invoke("attention_popup_respond", { requestId, action });
    } catch (err) {
      if (visibleRequestId.current === requestId && pendingResponse.current === response) {
        pendingResponse.current = null;
        setError(String(err));
        setBusy(false);
      }
    }
  };

  if (!view) return <div className="attention attention--empty" aria-hidden />;

  return (
    <main key={view.requestId} className={`attention is-${view.kind}`} role="alertdialog" aria-label={view.title}>
      <header className="attention__head">
        <span className="attention__dot" aria-hidden />
        <div className="attention__title" title={view.title}>{view.title}</div>
        {view.options.length > 0 && (
          <button type="button" className="attention__open" disabled={busy} onClick={() => void respond(view.requestId, null)}>
            {view.openLabel}
          </button>
        )}
      </header>
      <div className="attention__detail" title={view.detail}>{view.detail}</div>
      <div className="attention__hint">{view.hint}</div>
      <div className="attention__actions">
        {view.options.map((opt) => (
          <button
            key={opt.index}
            type="button"
            className={`attention__btn${isOneTimeGrant(opt.kind) ? " is-primary" : ""}`}
            disabled={busy}
            onClick={() => void respond(view.requestId, String(opt.index))}
          >
            {opt.label}
          </button>
        ))}
        {view.canSkip ? (
          <button
            type="button"
            className="attention__btn"
            disabled={busy}
            onClick={() => void respond(view.requestId, "skip")}
          >
            {view.skipLabel}
          </button>
        ) : null}
        {view.options.length === 0 ? (
          <button type="button" className="attention__btn is-primary" disabled={busy} onClick={() => void respond(view.requestId, null)}>
            {view.openLabel}
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="attention__error" role="alert">
          {error}
        </div>
      ) : null}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<AttentionApp />);
