import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Archive,
  ArrowLeft,
  Bell,
  Boxes,
  Brain,
  Globe,
  HardDrive,
  Keyboard,
  MousePointerClick,
  Network,
  Puzzle,
  Search,
  Send,
  Server,
  Settings2,
  Sparkles,
  Type,
  UsersRound,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { AgentManagementPage } from "./AgentManagementPage";
import type { AgentMaintenance } from "../lib/agentEnvironment";
import { applyLocale, LOCALE_LABELS, LOCALES, useLocale, useT, type DictKey } from "../lib/i18n";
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
import { getRecentErrors, clearRecentErrors, subscribeToasts } from "../lib/toast";
import { ViewBoundary } from "./ViewBoundary";
import { ModelSettingsBody } from "./ModelSettingsDialog";
import { DelegationRoutingBody } from "./DelegationRoutingDialog";
import { CheapTextSettingsPanel } from "./CheapTextSettingsDialog";
import { TelegramSettingsBody } from "./TelegramSettings";
import { ComputerShareBody } from "./ComputerShareDialog";
import { Row, Seg, Switch, useSlidingIndicator } from "./prefsKit";
import { chiefStopAll, type StaffProfile } from "../lib/api";
import type { SettingsSection } from "../lib/shellActions";
import { ArchivedPage, DataPage, McpPage, MemoryPage, PluginsPage, ShortcutsPage, SkillsPage, type ArchivedChat } from "./settingsPages";
import {
  readAutoAnnotatePref,
  readSendOnEnterPref,
  writeAutoAnnotatePref,
  writeSendOnEnterPref,
} from "../lib/composerPrefs";
import { setSuggestionsEnabled, suggestionsEnabled } from "../lib/suggestions";
import { searchSettingTargets, settingNames, settingsTerms, type SettingTarget } from "../lib/settingsSearch";
import { KeepAwakeStatus } from "./KeepAwakeStatus";
import { SettingsSearchFocus } from "./SettingsWorkspace";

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
  /** App version shown under 版本与更新; empty outside the desktop app. */
  version: string;
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
};

type Props = ProxyProps & {
  maintenance: AgentMaintenance;
  section: SettingsSection;
  onSectionChange: (section: SettingsSection, after?: () => void) => void;
  onUnsavedChange: (dirty: boolean) => void;
  onClose: () => void;
  agents: AgentConfig[];
  general: GeneralProps;
  delegationOn: boolean;
  onDelegationChange: (on: boolean) => void;
  onExportDiagnostics: () => void;
  onDiagnoseWithAgent: () => void;
  staff: StaffProps;
  archived: ArchivedChat[];
  onRestoreArchived: (id: string) => void;
  onOpenUsage: () => void;
};

export type StaffProps = {
  profiles: StaffProfile[];
  paused: boolean;
  onTogglePause: () => void;
  onHire: () => void;
  onEdit: (profile: StaffProfile) => void;
};

type NavItem = {
  key: SettingsSection;
  label: DictKey;
  sub: DictKey;
  icon: LucideIcon;
  /** Row titles on the page, so the search finds a page by what is on it. */
  find: DictKey[];
  /** English / pinyin-free aliases that are not dictionary text. */
  extra: string;
};

const NAV: { title: DictKey; items: NavItem[] }[] = [
  {
    title: "prefs.groupApp",
    items: [
      {
        key: "general", label: "prefs.navGeneral", sub: "prefs.subGeneral", icon: Settings2,
        find: ["appearance.title", "appearance.scheme", "prefs.language", "prefs.closeToTray", "prefs.sendKey", "prefs.suggestions", "prefs.autoAnnotate", "prefs.updateTitle"],
        extra: "theme dark light language update version enter tray",
      },
      {
        key: "notify", label: "prefs.navNotify", sub: "prefs.subNotify", icon: Bell,
        find: ["prefs.sound", "prefs.taskbar", "prefs.groupDone", "prefs.groupFailure", "workbench.errorSearch"],
        extra: "notification sound",
      },
      {
        key: "shortcuts", label: "prefs.navShortcuts", sub: "prefs.subShortcuts", icon: Keyboard,
        find: ["capture.conflict.palette", "capture.conflict.closeTab", "capture.title"],
        extra: "keyboard shortcut hotkey ctrl",
      },
    ],
  },
  {
    title: "prefs.groupModels",
    items: [
      {
        key: "models", label: "prefs.navModels", sub: "prefs.subModels", icon: Boxes,
        find: [], extra: "model provider api key subscription claude codex grok gemini deepseek",
      },
      {
        key: "text", label: "prefs.navText", sub: "prefs.subText", icon: Type,
        find: [], extra: "title summary cheap",
      },
    ],
  },
  {
    title: "prefs.groupAgents",
    items: [
      {
        key: "agent-management", label: "agents.manage", sub: "agents.subtitle", icon: Server,
        find: ["agents.keywords", "agents.manageHint", "agents.custom"], extra: "agent cli npm path install",
      },
      {
        key: "agents", label: "prefs.navAgents", sub: "prefs.subAgents", icon: Workflow,
        find: ["prefs.delegation"], extra: "delegate subagent routing",
      },
      {
        key: "staff", label: "prefs.navStaff", sub: "prefs.subStaff", icon: UsersRound,
        find: ["staff.pauseAll", "prefs.staffStopAll"], extra: "staff employee",
      },
      {
        key: "memory", label: "prefs.navMemory", sub: "prefs.subMemory", icon: Brain,
        find: ["memory.title"], extra: "memory remember",
      },
    ],
  },
  {
    title: "prefs.groupExtensions",
    items: [
      {
        key: "mcp", label: "prefs.navMcp", sub: "prefs.subMcp", icon: Server,
        find: ["prefs.mcpTitle", "rail.shareMcp"], extra: "mcp server unity photoshop tools",
      },
      {
        key: "skills", label: "prefs.navSkills", sub: "prefs.subSkills", icon: Sparkles,
        find: ["allPlugins.skillTitle"], extra: "skill SKILL.md prompt",
      },
      {
        key: "plugins", label: "prefs.navPlugins", sub: "prefs.subPlugins", icon: Puzzle,
        find: ["allPlugins.title"], extra: "plugin community harness hooks",
      },
    ],
  },
  {
    title: "prefs.groupTools",
    items: [
      {
        key: "browser", label: "prefs.navBrowser", sub: "prefs.subBrowser", icon: Globe,
        find: ["prefs.devServer", "prefs.idleTabs"], extra: "browser localhost tab",
      },
      {
        key: "computer", label: "prefs.navComputer", sub: "prefs.subComputer", icon: MousePointerClick,
        find: [], extra: "computer use window share",
      },
      {
        key: "remote", label: "prefs.navRemote", sub: "prefs.subRemote", icon: Send,
        find: ["shelf.tgRemote"], extra: "telegram bot remote",
      },
      {
        key: "proxy", label: "prefs.navProxy", sub: "prefs.subProxy", icon: Network,
        find: [], extra: "proxy socks http network",
      },
    ],
  },
  {
    title: "prefs.groupData",
    items: [
      {
        key: "archived", label: "prefs.navArchived", sub: "prefs.subArchived", icon: Archive,
        find: [], extra: "archive restore",
      },
      {
        key: "diagnostics", label: "prefs.navDiagnostics", sub: "prefs.subDiagnostics", icon: HardDrive,
        find: ["prefs.dataDir", "prefs.logFile", "prefs.usage", "palette.exportDiagnostics"],
        extra: "log data folder usage token diagnostics",
      },
    ],
  },
];

/** Pages whose content brings its own two-column layout and scrolls itself. */
const EMBED_PAGES = new Set<SettingsSection>(["models"]);

export function SettingsDialog({
  maintenance,
  section,
  onSectionChange: navigate,
  onUnsavedChange,
  onClose,
  agents,
  general,
  delegationOn,
  onDelegationChange,
  onExportDiagnostics,
  onDiagnoseWithAgent,
  staff,
  archived,
  onRestoreArchived,
  onOpenUsage,
  ...proxy
}: Props) {
  const t = useT();
  // `t` is a stable reference: without the locale the nav kept the language it
  // first rendered in after a switch (the page beside it updated).
  const navLocale = useLocale();
  const [query, setQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const searchFocus = useContext(SettingsSearchFocus);
  const [target, setTarget] = useState<(SettingTarget & { sequence: number }) | null>(null);
  const targetSequence = useRef(0);
  const clearHighlight = useRef<(() => void) | undefined>();
  useEffect(() => () => clearHighlight.current?.(), [section]);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const resultsId = useId();
  const groups = useMemo(() => {
    const terms = settingsTerms(query);
    return NAV.map((group) => ({
      title: t(group.title),
      items: group.items
        .filter((item) => {
          if (!terms.length) return true;
          const names = item.key === "agent-management" ? agents.map(a => a.label + " " + a.id).join(" ") : "";
          const words = settingNames([item.label, ...item.find], item.extra + " " + names);
          return terms.every(term => words.includes(term));
        })
        .map((item) => ({ ...item, label: t(item.label) })),
    })).filter((group) => group.items.length > 0);
  }, [agents, query, t, navLocale]);
  const searchResults = useMemo(() => {
    const hits = searchSettingTargets(query);
    // A known page name takes precedence over a guess about a row title.
    return groups.length && hits[0]?.approximate ? [] : hits;
  }, [groups, query]);
  useEffect(() => {
    if (searchResults.length) document.getElementById(resultsId + "-" + searchIndex)?.scrollIntoView({ block: "nearest" });
  }, [searchIndex, searchResults, resultsId]);
  useEffect(() => {
    if (!target || target.section !== section) return;
    const frame = requestAnimationFrame(() => {
      const title = t(target.key);
      const node = [...(pageRef.current?.querySelectorAll<HTMLElement>(".prefs-row__title, .prefs-sec__title") ?? [])]
        .find(element => element.textContent?.trim() === title);
      const row = node?.closest<HTMLElement>(".prefs-row") ?? node;
      setTarget(null);
      if (!row) return;
      clearHighlight.current?.();
      row.scrollIntoView({ block: "center", behavior: "auto" });
      row.classList.add("prefs-search-target");
      const control = row.querySelector<HTMLElement>("button:not(:disabled), input:not(:disabled), select:not(:disabled)");
      if (!control) row.tabIndex = -1;
      (control ?? row).focus({ preventScroll: true });
      const timer = window.setTimeout(() => clearHighlight.current?.(), 2500);
      clearHighlight.current = () => {
        window.clearTimeout(timer);
        row.classList.remove("prefs-search-target");
        clearHighlight.current = undefined;
      };
    });
    return () => cancelAnimationFrame(frame);
  }, [section, target, t, navLocale]);
  function openSearchResult(result: SettingTarget) {
    navigate(result.section, () => setTarget({ ...result, sequence: ++targetSequence.current }));
  }
  const current = NAV.flatMap((group) => group.items).find((item) => item.key === section);
  const navRef = useRef<HTMLElement | null>(null);
  const navGlide = useSlidingIndicator(navRef, '[aria-current="page"]', [section, groups]);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const row = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !row || query.trim()) return;
    // Clearing a filter puts the selected page back in its original group.
    // Only move this list, keeping the search field and content stationary.
    if (row.offsetTop < nav.scrollTop) nav.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > nav.scrollTop + nav.clientHeight) {
      nav.scrollTop = row.offsetTop + row.offsetHeight - nav.clientHeight;
    }
  }, [section, query, navLocale]);
  let page: ReactNode;
  switch (section) {
    case "general":
      page = <GeneralPage {...general} />;
      break;
    case "notify":
      page = <NotifyPage />;
      break;
    case "models":
      page = <ModelSettingsBody agents={agents} onClose={onClose} onUnsavedChange={onUnsavedChange} embedded />;
      break;
    case "agent-management":
      page = <AgentManagementPage agents={agents} owner={maintenance} />;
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
    case "shortcuts":
      page = <ShortcutsPage />;
      break;
    case "mcp":
      page = <McpPage />;
      break;
    case "skills":
      page = <SkillsPage />;
      break;
    case "plugins":
      page = <PluginsPage />;
      break;
    case "memory":
      page = <MemoryPage />;
      break;
    case "archived":
      page = <ArchivedPage chats={archived} onRestore={onRestoreArchived} />;
      break;
    case "diagnostics":
      page = (
        <DataPage
          onOpenUsage={() => {
            onClose();
            onOpenUsage();
          }}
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
      <div className="prefs-dialog__body">
        <div className="prefs-nav-column">
          <label className="prefs-search">
            <Search size={13} aria-hidden />
            <input
              ref={searchFocus}
              type="search"
              value={query}
              placeholder={t("prefs.search")}
              aria-label={t("prefs.search")}
              role="combobox"
              aria-expanded={searchResults.length > 0}
              aria-controls={resultsId}
              aria-activedescendant={searchResults.length ? `${resultsId}-${Math.min(searchIndex, searchResults.length - 1)}` : undefined}
              onChange={(event) => { setTarget(null); setQuery(event.target.value); setSearchIndex(0); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery(""); setSearchIndex(0);
                } else if (event.key === "ArrowDown" && searchResults.length) {
                  event.preventDefault(); setSearchIndex(i => Math.min(i + 1, searchResults.length - 1));
                } else if (event.key === "ArrowUp" && searchResults.length) {
                  event.preventDefault(); setSearchIndex(i => Math.max(i - 1, 0));
                } else if (event.key === "Enter" && query.trim()) {
                  event.preventDefault();
                  if (event.repeat) return;
                  const result = searchResults[Math.min(searchIndex, searchResults.length - 1)];
                  if (result) openSearchResult(result);
                  else if (groups[0]?.items[0]) navigate(groups[0].items[0].key);
                }
              }}
            />
          </label>
        <nav ref={navRef} className="prefs-dialog__nav" aria-label={t("prefs.title")}>
          {navGlide ? <span className="prefs-nav-glide" style={navGlide} aria-hidden /> : null}
          {searchResults.length > 0 && <div id={resultsId} role="listbox" className="prefs-search-results" aria-label={t("prefs.searchResults")}>
            <div className="prefs-nav-group__title">{t(searchResults[0]?.approximate ? "prefs.searchNearby" : "prefs.searchResults")}</div>
            {searchResults.map((result, index) => (
              <button key={`${result.section}:${result.key}`} type="button" role="option"
                id={`${resultsId}-${index}`} aria-selected={index === searchIndex}
                className="prefs-dialog__nav-item prefs-search-result"
                data-active={index === searchIndex || undefined}
                onClick={() => openSearchResult(result)}>
                <span>{t(result.key)}</span>
                <small>{t(NAV.flatMap(group => group.items).find(item => item.key === result.section)!.label)}</small>
              </button>
            ))}
          </div>}
          {groups.map((group) => (
            <div key={group.title} className="prefs-nav-group">
              <div className="prefs-nav-group__title">{group.title}</div>
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="prefs-dialog__nav-item"
                    aria-current={section === item.key ? "page" : undefined}
                    onClick={() => navigate(item.key)}
                  >
                    <Icon size={14} aria-hidden />
                    {item.label}
                  </button>
                );
              })}
            </div>
          ))}
          {groups.length === 0 && searchResults.length === 0 ? <p className="prefs-nav-empty">{t("prefs.searchEmpty")}</p> : null}
        </nav>
        <button type="button" className="prefs-return" onClick={onClose}>
          <ArrowLeft size={15} aria-hidden />{t("prefs.returnToWorkspace")}
        </button>
        </div>
        <div
          key={section}
          ref={pageRef}
          className={EMBED_PAGES.has(section) ? "prefs-dialog__page is-embed" : "prefs-dialog__page"}
          data-section={section}
        >
          {current && !EMBED_PAGES.has(section) ? (
            <header className="prefs-page-head">
              <h2>{t(current.label)}</h2>
              <p>{t(current.sub)}</p>
            </header>
          ) : null}
          <ViewBoundary area="settings" owner={section}>{page}</ViewBoundary>
        </div>
      </div>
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
  version,
  checkingUpdate,
  onCheckUpdate,
}: GeneralProps) {
  const t = useT();
  const locale = useLocale();
  const [sendOnEnter, setSendOnEnter] = useState(readSendOnEnterPref);
  const [suggest, setSuggest] = useState(suggestionsEnabled);
  const [autoAnnotate, setAutoAnnotate] = useState(readAutoAnnotatePref);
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
              <StyleThumb variant={option} fill />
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
        <div className="prefs-sec__title">{t("prefs.chatTitle")}</div>
        <Row
          title={t("prefs.sendKey")}
          hint={t("prefs.sendKeyHint", {
            send: sendOnEnter ? "Enter" : "Ctrl + Enter",
            newline: sendOnEnter ? "Ctrl + Enter" : "Enter",
          })}
        >
          <Seg
            value={sendOnEnter ? "enter" : "ctrl"}
            label={t("prefs.sendKey")}
            options={[
              { value: "enter", label: "Enter" },
              { value: "ctrl", label: "Ctrl + Enter" },
            ]}
            onChange={(next) => {
              writeSendOnEnterPref(next === "enter");
              setSendOnEnter(next === "enter");
            }}
          />
        </Row>
        <Row title={t("prefs.suggestions")} hint={t("prefs.suggestionsHint")}>
          <Switch
            on={suggest}
            label={t("prefs.suggestions")}
            onChange={(next) => {
              setSuggestionsEnabled(next);
              setSuggest(next);
            }}
          />
        </Row>
        <Row title={t("prefs.autoAnnotate")} hint={t("prefs.autoAnnotateHint")}>
          <Switch
            on={autoAnnotate}
            label={t("prefs.autoAnnotate")}
            onChange={(next) => {
              writeAutoAnnotatePref(next);
              setAutoAnnotate(next);
            }}
          />
        </Row>
      </section>
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.windowTitle")}</div>
        <Row title={t("prefs.closeToTray")} hint={t("prefs.closeToTrayHint")}>
          <Switch on={autoHideOnClose} label={t("prefs.closeToTray")} onChange={() => onToggleAutoHideClose()} />
        </Row>
      </section>
      <KeepAwakeStatus />
      <section className="prefs-sec">
        <div className="prefs-sec__title">{t("prefs.updateTitle")}</div>
        <Row
          title={version ? t("prefs.versionLabel", { version }) : t("prefs.versionUnknown")}
          hint={t("prefs.updateHint")}
        >
          <button type="button" className="prefs-btn" disabled={checkingUpdate || !version} onClick={onCheckUpdate}>
            {checkingUpdate ? <span className="prefs-spinner" aria-hidden /> : null}
            {t("prefs.checkUpdate")}
          </button>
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
      <div className="prefs-master">
        <Row title={t("prefs.delegation")} hint={t("prefs.delegationHint")}>
          <Switch on={delegationOn} label={t("prefs.delegation")} onChange={onDelegationChange} />
        </Row>
      </div>
      <DelegationRoutingBody onClose={onClose} embedded />
    </>
  );
}

function RecentErrors() {
  const t = useT();
  const errors = useSyncExternalStore(subscribeToasts, getRecentErrors);
  if (!errors.length) return null;
  return (
    <details className="prefs-errors">
      <summary>{t("workbench.recentErrors")} · {errors.length}</summary>
      {errors.map(entry => (
        <div key={entry.id}>
          <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleTimeString()}</time>
          <span>{entry.text}{entry.detail && <small>{entry.detail}</small>}</span>
        </div>
      ))}
      <button type="button" onClick={clearRecentErrors}>{t("workbench.clearErrors")}</button>
    </details>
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
      <RecentErrors />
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
        <Row title={t("prefs.volume")} hint={t("prefs.volumeHint")} dim={!enabled || !prefs.sound}>
          <label className="prefs-volume">
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={prefs.volume}
              disabled={!enabled || !prefs.sound}
              aria-label={t("prefs.volume")}
              onChange={(event) => set({ volume: Number(event.currentTarget.value) })}
            />
            <output>{prefs.volume}%</output>
          </label>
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
