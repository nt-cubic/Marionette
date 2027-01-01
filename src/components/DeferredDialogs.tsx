import { lazy, Suspense, useEffect, useState, type ReactElement } from "react";
import { useT } from "../lib/i18n";
import { DialogShell } from "./DialogShell";
import { ViewBoundary } from "./ViewBoundary";

type Closable = { onClose: () => void };

function PendingDialog({ onClose }: Closable) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlow(true), 350);
    return () => clearTimeout(id);
  }, []);
  if (!slow) return null;
  return (
    <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog view-recovery"
      label={t("workbench.opening")} onClose={onClose}>
      <div>
        <p role="status">{t("workbench.opening")}</p>
        <button type="button" onClick={onClose}>{t("common.close")}</button>
      </div>
    </DialogShell>
  );
}

// All callers, including the editor, must use the deferred entry point or the
// dialog and its imports get bundled back into the startup path.
function deferredDialog<P extends Closable>(load: () => Promise<(props: P) => ReactElement | null>) {
  return function DeferredDialog(props: P) {
    // A new opening can retry a failed import. Successful imports stay cached
    // in the module loader, without retaining any of the previous form state.
    const [Dialog] = useState(() => lazy(async () => {
      const Body = await load();
      return { default: ({ params }: { params: P }) => <Body {...params} /> };
    }));
    return (
      <ViewBoundary area="dialog" onClose={props.onClose}>
        <Suspense fallback={<PendingDialog onClose={props.onClose} />}>
          <Dialog params={props} />
        </Suspense>
      </ViewBoundary>
    );
  };
}

export function SettingsContent(props: Parameters<typeof import("./SettingsDialog").SettingsDialog>[0]) {
  const t = useT();
  const [Content] = useState(() => lazy(async () => ({
    default: (await import("./SettingsDialog")).SettingsDialog,
  })));
  return (
    <ViewBoundary area="settings">
      <Suspense fallback={<p role="status" className="prefs-pending">{t("workbench.opening")}</p>}>
        <Content {...props} />
      </Suspense>
    </ViewBoundary>
  );
}
export const ModelSettingsDialog = deferredDialog(async () =>
  (await import("./ModelSettingsDialog")).ModelSettingsDialog);
export const ProviderConfigDialog = deferredDialog(async () =>
  (await import("./ProviderConfigDialog")).ProviderConfigDialog);
export const CustomSourceDialog = deferredDialog(async () =>
  (await import("./CustomSourceDialog")).CustomSourceDialog);
export const SeenImageViewer = deferredDialog(async () =>
  (await import("./seen/SeenImageViewer")).SeenImageViewer);
export const ImageAnnotator = deferredDialog(async () =>
  (await import("./ImageAnnotator")).ImageAnnotator);
