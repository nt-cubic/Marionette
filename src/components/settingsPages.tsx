import { useEffect, useState } from "react";
import { getDebugLogPath, isTauriRuntime, revealInFileManager } from "../lib/api";
import { describeShortcut, readCaptureShortcut, subscribeCaptureShortcut } from "../lib/captureShortcut";
import { useT, type DictKey } from "../lib/i18n";
import { Row } from "./prefsKit";
import { UniversalPluginsSection } from "./UniversalPluginsSection";
import { UniversalSkillsSection } from "./UniversalSkillsSection";
import { MemorySection } from "./MemorySection";

/**
 * 设置 pages that only read or point at things living elsewhere: the
 * shortcut sheet, archived chats, and where the data and logs are.
 */

function Keys({ chord }: { chord: string }) {
  return (
    <span className="prefs-keys">
      {chord.split("+").map((key) => (
        <kbd key={key} className="prefs-kbd">
          {key}
        </kbd>
      ))}
    </span>
  );
}

const SHORTCUTS: { group: DictKey; rows: [DictKey, string][] }[] = [
  {
    group: "prefs.keysGeneral",
    rows: [
      ["capture.conflict.palette", "Ctrl+K"],
      ["palette.openSettings", "Ctrl+,"],
      ["capture.conflict.find", "Ctrl+F"],
    ],
  },
  {
    group: "prefs.keysTabs",
    rows: [
      ["capture.conflict.newChat", "Ctrl+T"],
      ["capture.conflict.closeTab", "Ctrl+W"],
      ["capture.conflict.reopenTab", "Ctrl+Shift+T"],
      ["capture.conflict.nextTab", "Ctrl+Tab"],
      ["capture.conflict.prevTab", "Ctrl+Shift+Tab"],
      ["capture.conflict.tabSwitch", "Ctrl+1…9"],
    ],
  },
  {
    group: "prefs.keysComposer",
    rows: [["capture.conflict.pasteInline", "Ctrl+Shift+V"]],
  },
];

export function ShortcutsPage() {
  const t = useT();
  const [capture, setCapture] = useState(() => describeShortcut(readCaptureShortcut()));
  useEffect(() => subscribeCaptureShortcut((next) => setCapture(describeShortcut(next))), []);
  return (
    <>
      {SHORTCUTS.map((block, index) => (
        <section key={block.group} className={index === 0 ? "prefs-sec is-first" : "prefs-sec"}>
          <div className="prefs-sec__title">{t(block.group)}</div>
          {block.rows.map(([label, chord]) => (
            <Row key={label} title={t(label)}>
              <Keys chord={chord} />
            </Row>
          ))}
        </section>
      ))}
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.keysGlobal")}</div>
        <Row title={t("capture.title")} hint={t("prefs.keysCaptureHint")}>
          <Keys chord={capture} />
        </Row>
        <Row title={t("capture.conflict.computerStop")}>
          <Keys chord="Ctrl+Alt+Shift+S" />
        </Row>
      </section>
    </>
  );
}

export type ArchivedChat = { id: string; label: string; place: string };

export function ArchivedPage({
  chats,
  onRestore,
}: {
  chats: ArchivedChat[];
  onRestore: (id: string) => void;
}) {
  const t = useT();
  return (
    <section className="prefs-sec is-first">
      {chats.length === 0 ? <p className="prefs-note">{t("prefs.archivedEmpty")}</p> : null}
      {chats.map((chat) => (
        <Row key={chat.id} title={chat.label || t("prefs.archivedUntitled")} hint={chat.place}>
          <button type="button" className="prefs-btn" onClick={() => onRestore(chat.id)}>
            {t("prefs.archivedRestore")}
          </button>
        </Row>
      ))}
    </section>
  );
}

export function DataPage({
  onOpenUsage,
  onExport,
  onDiagnose,
}: {
  onOpenUsage: () => void;
  onExport: () => void;
  onDiagnose: () => void;
}) {
  const t = useT();
  const [logPath, setLogPath] = useState("");
  useEffect(() => {
    void getDebugLogPath().then(setLogPath);
  }, []);
  // dev.log lives in <data>/logs/; the data folder is two levels up.
  const dataDir = logPath.replace(/[\\/]logs[\\/][^\\/]+$/, "");
  const desktop = isTauriRuntime();
  return (
    <>
      <section className="prefs-sec is-first">
        <div className="prefs-sec__title">{t("prefs.storageTitle")}</div>
        <Row title={t("prefs.dataDir")} hint={dataDir || "~/.marionette"}>
          <button
            type="button"
            className="prefs-btn"
            disabled={!desktop || !dataDir}
            onClick={() => void revealInFileManager(dataDir)}
          >
            {t("prefs.openFolder")}
          </button>
        </Row>
        <Row title={t("prefs.logFile")} hint={logPath || "~/.marionette/logs/dev.log"}>
          <button
            type="button"
            className="prefs-btn"
            disabled={!desktop || !logPath}
            onClick={() => void revealInFileManager(logPath)}
          >
            {t("prefs.showInFolder")}
          </button>
        </Row>
        <Row title={t("prefs.usage")} hint={t("prefs.usageHint")}>
          <button type="button" className="prefs-btn" onClick={onOpenUsage}>
            {t("common.open")}
          </button>
        </Row>
      </section>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.diagnosticsTitle")}</div>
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
    </>
  );
}

/**
 * 插件与技能: the same global lists as the rail's 共享 tab (one install,
 * every agent). Per-project borrowing stays in the rail: it follows the
 * project that is open.
 */
export function PluginsPage() {
  const t = useT();
  return (
    <>
      <section className="prefs-sec is-first prefs-rail-host">
        <UniversalPluginsSection />
      </section>
      <section className="prefs-sec prefs-rail-host">
        <UniversalSkillsSection />
      </section>
      <p className="prefs-note">{t("prefs.pluginsProjectHint")}</p>
    </>
  );
}

/** 记忆: the rail's memory card, global (not tied to the open chat). */
export function MemoryPage() {
  return (
    <section className="prefs-sec is-first prefs-rail-host prefs-rail-host--memory">
      <MemorySection activeSessionId={null} />
    </section>
  );
}
