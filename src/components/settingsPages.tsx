import { useEffect, useState } from "react";
import { RefreshCw, RotateCcw } from "lucide-react";
import {
  getDebugLogPath,
  isTauriRuntime,
  revealInFileManager,
  scanGlobalContext,
  setMcpServerEnabled,
} from "../lib/api";
import type { ContextInventory } from "../lib/types";
import { describeShortcut, readCaptureShortcut, subscribeCaptureShortcut } from "../lib/captureShortcut";
import {
  KEYBINDING_DEFS,
  bindKeybinding,
  chordFromEvent,
  effectiveChord,
  readKeybindingOverrides,
  saveKeybindingOverrides,
  type KeybindingId,
  type KeybindingOverrides,
} from "../lib/keybindings";
import { useT, type DictKey } from "../lib/i18n";
import { Row, Switch } from "./prefsKit";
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

const SHORTCUT_GROUPS: {
  group: DictKey;
  ids: KeybindingId[];
  extraRows?: [DictKey, string][];
}[] = [
  { group: "prefs.keysGeneral", ids: ["palette", "settings", "find"] },
  {
    group: "prefs.keysTabs",
    ids: ["newChat", "closeTab", "reopenTab", "nextTab", "prevTab"],
    extraRows: [["capture.conflict.tabSwitch", "Ctrl+1…9"]],
  },
  {
    group: "prefs.keysNavigate",
    ids: ["prevNeedsYou", "nextNeedsYou", "prevPrompt", "nextPrompt", "jumpMessage"],
  },
  {
    group: "prefs.keysComposer",
    ids: [],
    extraRows: [["capture.conflict.pasteInline", "Ctrl+Shift+V"]],
  },
];

export function ShortcutsPage() {
  const t = useT();
  const [capture, setCapture] = useState(() => describeShortcut(readCaptureShortcut()));
  const [overrides, setOverrides] = useState<KeybindingOverrides>(() => readKeybindingOverrides());
  const [recording, setRecording] = useState<KeybindingId | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => subscribeCaptureShortcut((next) => setCapture(describeShortcut(next))), []);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setRecording(null);
        setNotice("");
        return;
      }
      if (["Control", "Shift", "Alt", "Meta", "OS", "CapsLock"].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const chord = chordFromEvent(event);
      if (!chord) return;
      const result = bindKeybinding(overrides, recording, chord);
      if (!result.ok) {
        if (result.error === "conflict" && result.conflictId) {
          const other = KEYBINDING_DEFS.find((def) => def.id === result.conflictId);
          setNotice(
            t("prefs.keysConflict", {
              chord,
              command: other ? t(other.labelKey as DictKey) : result.conflictId,
            }),
          );
        } else if (result.error === "weak") {
          setNotice(t("prefs.keysWeak", { chord }));
        } else {
          setNotice(t("prefs.keysInvalid"));
        }
        return;
      }
      setOverrides(result.overrides);
      saveKeybindingOverrides(result.overrides);
      setRecording(null);
      setNotice("");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, overrides, t]);

  const resetOne = (id: KeybindingId) => {
    const def = KEYBINDING_DEFS.find((row) => row.id === id);
    if (!def) return;
    const result = bindKeybinding(overrides, id, def.defaultChord);
    if (!result.ok) {
      if (result.error === "conflict" && result.conflictId) {
        const other = KEYBINDING_DEFS.find((row) => row.id === result.conflictId);
        setNotice(
          t("prefs.keysConflict", {
            chord: def.defaultChord,
            command: other ? t(other.labelKey as DictKey) : result.conflictId,
          }),
        );
      }
      return;
    }
    setOverrides(result.overrides);
    saveKeybindingOverrides(result.overrides);
    setNotice("");
  };

  return (
    <>
      <p className="prefs-note">{t("prefs.keysRebindHint")}</p>
      {notice ? (
        <p className="prefs-note" role="alert">
          {notice}
        </p>
      ) : null}
      {SHORTCUT_GROUPS.map((block, index) => (
        <section key={block.group} className={index === 0 ? "prefs-sec is-first" : "prefs-sec"}>
          <div className="prefs-sec__title">{t(block.group)}</div>
          {block.ids.map((id) => {
            const def = KEYBINDING_DEFS.find((row) => row.id === id);
            if (!def) return null;
            const label = t(def.labelKey as DictKey);
            const chord = effectiveChord(id, overrides);
            const isRecording = recording === id;
            return (
              <Row key={id} title={label}>
                <span className="prefs-keys-edit">
                  <button
                    type="button"
                    className={`prefs-btn prefs-keys-btn${isRecording ? " is-recording" : ""}`}
                    aria-label={t("prefs.keysRebind", { command: label })}
                    aria-pressed={isRecording}
                    onClick={() => {
                      setNotice("");
                      setRecording(isRecording ? null : id);
                    }}
                  >
                    {isRecording ? (
                      <span className="prefs-keys-recording">{t("prefs.keysRecording")}</span>
                    ) : (
                      <Keys chord={chord} />
                    )}
                  </button>
                  {overrides[id] ? (
                    <button
                      type="button"
                      className="prefs-btn prefs-keys-reset"
                      title={t("prefs.keysReset")}
                      aria-label={t("prefs.keysReset")}
                      onClick={() => resetOne(id)}
                    >
                      <RotateCcw size={13} aria-hidden />
                    </button>
                  ) : null}
                </span>
              </Row>
            );
          })}
          {(block.extraRows ?? []).map(([label, chord]) => (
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
 * MCP: machine-level inventory of the agents' own MCP servers. Project-level
 * lending stays in the rail's 共享 tab; one-install-for-every-agent plugin
 * packages live under 插件.
 */
export function McpPage() {
  const t = useT();
  const [inventory, setInventory] = useState<ContextInventory | null>(null);
  const [disabled, setDisabled] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(true);
  const [toggling, setToggling] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = async () => {
    setBusy(true);
    try {
      const scanned = await scanGlobalContext();
      setInventory(scanned?.inventory ?? null);
      setDisabled(new Set(scanned?.disabled ?? []));
      setNote(scanned ? null : t("prefs.mcpScanFailed"));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void refresh();
  }, []);

  const toggleServer = async (id: string, enabled: boolean) => {
    setToggling(id);
    try {
      await setMcpServerEnabled(id, enabled);
      setDisabled((prev) => {
        const next = new Set(prev);
        if (enabled) next.delete(id);
        else next.add(id);
        return next;
      });
      // The rail's project inventory is filtered by the same switch.
      window.dispatchEvent(new CustomEvent("marionette:project-context-changed"));
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error));
    } finally {
      setToggling(null);
    }
  };

  const servers = inventory?.mcpServers ?? [];
  return (
    <>
      <section className="prefs-sec is-first prefs-rail-host">
        <div className="prefs-mcp-head">
          <span className="prefs-sec__title">{t("prefs.mcpTitle")}</span>
          <button
            className="pill-action pill-action--icon pill-action--sm"
            type="button"
            title={t("prefs.mcpRefresh")}
            aria-label={t("prefs.mcpRefresh")}
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw size={11} />
          </button>
        </div>
        <p className="prefs-note">{t("prefs.mcpHint")}</p>
        {busy && !inventory ? (
          <p className="prefs-note">{t("prefs.mcpScanning")}</p>
        ) : servers.length === 0 ? (
          <p className="prefs-note">{t("prefs.mcpEmpty")}</p>
        ) : (
          <ul className="prefs-mcp-list">
            {servers.map((server) => {
              const enabled = !disabled.has(server.id);
              return (
                <li
                  className={`prefs-mcp-row${enabled ? "" : " is-off"}`}
                  key={server.id}
                >
                  <div className="prefs-mcp-rowhead">
                    <div className="prefs-mcp-line">
                      <span
                        className="prefs-mcp-name"
                        title={server.sourcePaths.join("\n")}
                      >
                        {server.name}
                      </span>
                      <span className="prefs-mcp-transport">{server.transport}</span>
                      <span
                        className="prefs-mcp-detail"
                        title={
                          server.transport === "stdio"
                            ? [server.command, ...server.args].filter(Boolean).join(" ")
                            : (server.url ?? "")
                        }
                      >
                        {server.transport === "stdio"
                          ? [server.command, ...server.args].filter(Boolean).join(" ")
                          : server.url}
                      </span>
                      {!enabled && (
                        <span className="prefs-mcp-off">{t("prefs.mcpDisabledTag")}</span>
                      )}
                    </div>
                    <Switch
                      on={enabled}
                      label={t("prefs.mcpToggle", { name: server.name })}
                      disabled={toggling === server.id}
                      onChange={(next) => void toggleServer(server.id, next)}
                    />
                  </div>
                  <div className="prefs-mcp-meta">
                    {server.agents.length > 0 && (
                      <span>{t("prefs.mcpLoadedBy", { agents: server.agents.join(", ") })}</span>
                    )}
                    {server.envKeys.length > 0 && (
                      <span>{t("prefs.mcpEnvKeys", { keys: server.envKeys.join(", ") })}</span>
                    )}
                    {(server.headerKeys?.length ?? 0) > 0 && (
                      <span>
                        {t("prefs.mcpHeaderKeys", {
                          keys: (server.headerKeys ?? []).join(", "),
                        })}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {note && <p className="prefs-note">{note}</p>}
        <p className="prefs-note">{t("prefs.mcpToggleHint")}</p>
        <p className="prefs-note">{t("prefs.mcpLendHint")}</p>
      </section>
    </>
  );
}

/** Skills: global SKILL.md packs; project borrowing stays in the rail. */
export function SkillsPage() {
  const t = useT();
  return (
    <>
      <section className="prefs-sec is-first prefs-rail-host">
        <UniversalSkillsSection />
      </section>
      <p className="prefs-note">{t("prefs.skillsProjectHint")}</p>
    </>
  );
}

/** Plugins: the cross-harness community plugin layer (install once, all agents). */
export function PluginsPage() {
  const t = useT();
  return (
    <>
      <section className="prefs-sec is-first prefs-rail-host">
        <UniversalPluginsSection />
      </section>
      <p className="prefs-note">{t("prefs.pluginsLayerHint")}</p>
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
