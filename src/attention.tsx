import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import "./styles/attention.css";

type PopupOption = { index: number; label: string; kind: string };

type PopupView = {
  kind: string;
  title: string;
  detail: string;
  options: PopupOption[];
  canSkip: boolean;
  skipLabel: string;
  hint: string;
  openLabel: string;
};

function isAllowKind(kind: string): boolean {
  return kind === "allow_once" || kind === "allow_always" || kind === "allow";
}

function AttentionApp() {
  const [view, setView] = useState<PopupView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = () => {
      void invoke<PopupView | null>("attention_popup_state")
        .then((next) => {
          if (alive) setView(next);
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

  const respond = async (action: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await invoke("attention_popup_respond", { action });
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };

  const openMain = () => {
    void invoke("attention_popup_focus").catch(() => undefined);
  };

  if (!view) return <div className="attention attention--empty" aria-hidden />;

  return (
    <main className={`attention is-${view.kind}`} role="alertdialog" aria-label={view.title}>
      <header className="attention__head">
        <span className="attention__dot" aria-hidden />
        <div className="attention__title">{view.title}</div>
      </header>
      <div className="attention__detail">{view.detail}</div>
      <div className="attention__hint">{view.hint}</div>
      <div className="attention__actions">
        {view.options.map((opt) => (
          <button
            key={opt.index}
            type="button"
            className={`attention__btn${isAllowKind(opt.kind) ? " is-primary" : ""}`}
            disabled={busy}
            onClick={() => void respond(String(opt.index))}
          >
            {opt.label}
          </button>
        ))}
        {view.canSkip ? (
          <button
            type="button"
            className="attention__btn"
            disabled={busy}
            onClick={() => void respond("skip")}
          >
            {view.skipLabel}
          </button>
        ) : null}
        {view.options.length === 0 ? (
          <button type="button" className="attention__btn is-primary" onClick={openMain}>
            {view.openLabel}
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="attention__error" role="alert">
          {error}
        </div>
      ) : null}
      {view.options.length > 0 ? (
        <button type="button" className="attention__open" onClick={openMain}>
          {view.openLabel}
        </button>
      ) : null}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<AttentionApp />);
