import { Component, type ErrorInfo, type ReactNode } from "react";
import { recordUiError } from "../lib/diagnosticCapture";
import { t } from "../lib/i18n";
import { DialogShell } from "./DialogShell";

const titles = {
  transcript: "workbench.transcriptError",
  rail: "workbench.railError",
  settings: "workbench.pageError",
  window: "workbench.windowError",
  dialog: "workbench.dialogError",
} as const;

type Props = {
  area: keyof typeof titles;
  /** Reset a failed view when its owner changes, without remounting healthy views. */
  owner?: string | null;
  children: ReactNode;
  onClose?: () => void;
};

export class ViewBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(value: unknown) {
    return { error: value instanceof Error ? value : new Error(String(value)) };
  }

  componentDidCatch(value: unknown, info: ErrorInfo) {
    const error = value instanceof Error ? value : new Error(String(value));
    recordUiError({
      source: "ui-react-boundary",
      message: "[" + this.props.area + "] " + error.message,
      detail: [error.stack, info.componentStack].filter(Boolean).join("\n\n"),
    });
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.owner !== this.props.owner) this.setState({ error: null });
  }

  render() {
    const { area, children } = this.props;
    const { error } = this.state;
    if (!error) return children;
    if (area === "dialog" && this.props.onClose) {
      return (
        <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog view-recovery"
          label={t(titles.dialog)} onClose={this.props.onClose} role="alertdialog">
          <div>
            <h2>{t(titles.dialog)}</h2>
            <p>{t("workbench.reopen")}</p>
            <button type="button" onClick={this.props.onClose}>{t("common.close")}</button>
            <details>
              <summary>{t("workbench.techDetails")}</summary>
              <pre>{error.message}</pre>
            </details>
          </div>
        </DialogShell>
      );
    }
    const root = area === "window";
    return (
      <section className={"view-recovery is-" + area} role="alert">
        <div>
          <h2>{t(titles[area])}</h2>
          <p>{t(root ? "workbench.windowHint" : "workbench.retryHint")}</p>
          <button type="button" onClick={() => this.setState({ error: null })}>{t("workbench.retryView")}</button>
          {root && <button type="button" onClick={() => window.location.reload()}>{t("workbench.reload")}</button>}
          <details>
            <summary>{t("workbench.techDetails")}</summary>
            <pre>{error.stack || error.message}</pre>
          </details>
        </div>
      </section>
    );
  }
}
