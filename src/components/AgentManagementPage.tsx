import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { isTauriRuntime } from "../lib/api";
import { manageAgent, refreshEnvironment, useAgentEnvironment, type AgentMaintenance } from "../lib/agentEnvironment";
import { useT } from "../lib/i18n";
import type { AgentConfig } from "../lib/types";
import { BrandMark } from "./BrandMark";
import { ConfirmDialog } from "./ConfirmDialog";
import { CustomAgentDialog } from "./CustomAgentDialog";
import "../styles/agent-management.css";

type Choice = { action: "install" | "update" | "remove"; agent: AgentConfig };
const phaseKeys = {
  checking: "agents.refreshing", install: "agents.working", update: "agents.updating",
  stop: "agents.stop", verify: "agents.verifying", remove: "agents.removing",
} as const;

function WorkProgress({ started, phase }: { started: number; phase: keyof typeof phaseKeys }) {
  const t = useT();
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.floor((Date.now() - started) / 1000)));
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [started]);
  return <span className="agent-admin__progress">
    <span role="status">{t(phaseKeys[phase])}</span>
    {seconds >= 3 && <time aria-live="off">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time>}
  </span>;
}

export function AgentManagementPage({ agents, owner }: { agents: AgentConfig[]; owner: AgentMaintenance }) {
  const t = useT();
  const env = useAgentEnvironment();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(env.task?.id ?? env.lastId ?? null);
  const search = useRef<HTMLInputElement>(null);
  const clear = () => {
    setQuery("");
    search.current?.focus();
  };
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<Choice | null>(null);
  const [added, setAdded] = useState("");
  const [error, setError] = useState("");
  const prefix = useId();
  const busy = !!env.task || env.checking;
  const needle = query.toLowerCase().trim();
  const visible = agents.filter(a => [a.label, a.id, a.command, a.install.package, ...a.install.requires.map(d => d.command)]
    .join(" ").toLowerCase().includes(needle));
  const groups = [false, true].map(web => ({
    label: t(web ? "agents.browser" : "agents.native"),
    rows: visible.filter(agent => agent.id.startsWith("web-") === web),
  })).filter(group => group.rows.length > 0);
  const running = agents.find(a => a.id === env.task?.id);
  const reveal = (id: string) => {
    setSelected(id);
    setQuery("");
    requestAnimationFrame(() => document.getElementById(prefix + id)?.closest(".agent-admin__row")
      ?.scrollIntoView({ block: "nearest" }));
  };
  const last = useRef(env.task?.id ?? env.lastId);
  useEffect(() => { if (last.current) reveal(last.current); }, []);
  // The cheap local scan already ran at startup. Only Settings asks for published versions.
  useEffect(() => { void refreshEnvironment(); }, []);

  const issue = env.stale ? t(env.checkedAt ? "agents.unverified" : "agents.unavailable") : "";
  return (
    <section className="agent-admin">
      <div className="agent-admin__tools">
        <div className="agent-admin__search" role="search">
          <Search size={15} aria-hidden />
          <input ref={search} type="search" value={query} placeholder={t("agents.search")} aria-label={t("agents.search")}
            onKeyDown={event => {
              if (event.key !== "Escape" || !query || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              clear();
            }}
            onChange={e => setQuery(e.target.value)} />
          {query && <button className="agent-admin__clear" type="button" onClick={clear} aria-label={t("agents.clear")}>
            <X size={14} aria-hidden />
          </button>}
        </div>
        <button type="button" disabled={busy || env.checkingVersions} aria-busy={env.checkingVersions}
          onClick={() => void refreshEnvironment(true, true)}>
          <RefreshCw size={14} aria-hidden />{t(env.checkingVersions ? "agents.refreshing" : "agents.refresh")}
        </button>
        <button type="button" disabled={busy} onClick={() => setAdding(true)}>
          <Plus size={15} aria-hidden />{t("agents.custom")}
        </button>
      </div>
      {issue && <p role="alert">{issue}</p>}
      {!issue && env.versionsUnavailable && <p role="status">{t("agents.noVersions")}</p>}
      {error && <p role="alert">{error}</p>}
      {added && <p role="status">{added}</p>}
      {env.task && running && !visible.includes(running) && <div className="agent-admin__hidden-task">
        <span>{running.label}</span>
        <WorkProgress {...env.task} />
        <button type="button" onClick={() => reveal(running.id)}>{t("agents.showTask")}</button>
      </div>}
      {!visible.length && <p role="status">{t("agents.none")}</p>}
      {groups.map(group => <div className="agent-admin__group" key={group.label}>
        <h3>{group.label}<span>{group.rows.length}</span></h3>
        <div className="agent-admin__list">
          {group.rows.map(agent => {
            const id = agent.id;
            const web = id.startsWith("web-");
            const status = env.commands[id];
            const version = env.versions[id];
            const task = env.task?.id === id ? env.task : null;
            const result = env.outcomes[id];
            const report = env.reports[id];
            const open = selected === id;
            const ready = status?.status === "installed" && !status.runtimeGate;
            const installable = !web && !ready && !status?.runtimeGate && status?.installable && !env.stale;
            const grok = id === "grok" || id === "grok-build";
            const update = !web && ready && !env.stale && (grok ||
              (version?.updateAvailable && (agent.install.manager === "binary" || !!agent.install.package)));
            const manual = !web && !ready && status && !installable && status.status !== "failed" && !env.stale;
            const missing = status?.missing?.map(name => name.replace(/\s*\(`([^`]+)`\)/g, " ($1)")).join(", ");
            const summary = env.stale ? t("agents.unknown")
              : !status && env.checking ? t("agents.checkFirst")
              : web && (!status || ready) ? t("agents.useWeb")
              : ready ? [t("agents.local"), version?.installed,
                  update && version?.latest && !grok && t("agents.version", { version: version.latest })].filter(Boolean).join(" · ")
              : status?.runtimeGate ? t("agents.manual")
              : status?.status === "incomplete" ? t("agents.dependency")
              : status?.status === "missing" ? t("agents.missing") : t("agents.unknown");
            const diagnostic = () => {
              setSelected(id);
              void manageAgent(id, "checking", owner);
            };
            const toggle = () => setSelected(open ? null : id);
            const panel = prefix + id;
            return (
              <div className="agent-admin__row" key={id}>
                <div className="agent-admin__main">
                  <button type="button" className="agent-admin__identity" onClick={toggle} aria-expanded={open}
                    aria-controls={open ? panel : undefined} title={t("agents.more", { name: agent.label })}>
                    <BrandMark id={id} label={agent.label} size={18} tone="mono" />
                    <span><strong>{agent.label}</strong><small>{summary}</small></span>
                    <ChevronDown size={14} aria-hidden />
                  </button>
                  {(task || installable || update || (manual && !open)) && <div className="agent-admin__actions">
                    {task ? <WorkProgress {...task} /> : installable || update ? (
                      <button type="button" className="agent-admin__primary" disabled={busy}
                        onClick={() => setPending({ action: update ? "update" : "install", agent })}>
                        {t(update ? (grok ? "agents.grokOpen" : "agents.upgrade") : status?.status === "incomplete" ? "agents.repair" : "agents.install")}
                      </button>
                    ) : <button type="button" onClick={toggle}>{t("agents.setup")}</button>}
                  </div>}
                </div>
                {task && task.phase !== "checking" && <p>{t("agents.stillWorking")}</p>}
                {result && (!result.ok || ready || grok) && <p role={result.ok ? "status" : "alert"}>{result.message}</p>}
                {open && (
                  <div className="agent-admin__detail" id={panel}>
                    {web && <p>{agent.install.note || t("start.webSignIn")}</p>}
                    <dl>
                      <dt>{t("agents.path")}</dt><dd><code>{status?.path || agent.command}</code></dd>
                      {version?.latest && <><dt>{t("agents.latest")}</dt><dd>{version.latest}</dd></>}
                      {missing && <><dt>{t("agents.need")}</dt><dd>{missing}</dd></>}
                    </dl>
                    {manual && <p>{status.runtimeGate || agent.install.note || t("agents.manualHelp", { command: agent.command })}</p>}
                    {status?.status === "failed" && <p role="alert">{status.message}</p>}
                    {report === null && <p role="alert">{t(isTauriRuntime() ? "agents.unavailable" : "agents.desktop")}</p>}
                    {report && <div className="agent-admin__report">
                      <strong>{t("agents.last")} · {t(report.passed ? "agents.ok" : "agents.error")}</strong>
                      {report.checks.map(item => <div key={item.checkId}>
                        <span data-result={item.status}>{t(item.status === "pass" ? "agents.ok" : item.status === "warn" ? "agents.warn" : "agents.error")}</span>
                        <span>{item.label} · {item.message}</span>
                      </div>)}
                    </div>}
                    <div className="agent-admin__foot">
                      <button type="button" disabled={busy} onClick={diagnostic}>{t("agents.diagnose")}</button>
                      {env.custom.has(id) && <button type="button" disabled={busy} onClick={() => setPending({ action: "remove", agent })}>
                        <Trash2 size={13} aria-hidden />{t("composer.deleteCustomAgent")}
                      </button>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>)}
      {env.checkedAt > 0 && <small>{t("agents.updated", { time: new Date(env.checkedAt).toLocaleString() })}</small>}
      {adding && <CustomAgentDialog agents={agents} customIds={env.custom} onClose={() => setAdding(false)}
        onAdded={note => {
          setAdding(false);
          setQuery("");
          setAdded(note);
          setError("");
          void owner.reload().then(() => refreshEnvironment(false)).catch(e => setError(String(e)));
        }} />}
      {pending && <ConfirmDialog
        title={pending.action === "remove" ? t("composer.deleteCustomAgent") :
          t(pending.action === "install" ? "agents.installTitle" : "agents.upgradeTitle", { name: pending.agent.label })}
        itemName={pending.action === "remove" ? pending.agent.label :
          [pending.agent.install.package, ...pending.agent.install.requires.map(d => d.package)].filter(Boolean).join(", ") || undefined}
        danger={pending.action === "remove"}
        description={pending.action === "remove" ? t("composer.deleteCustomAgentDesc") :
          pending.action === "update" && ["grok", "grok-build"].includes(pending.agent.id) ? t("agents.grokUpdate") :
          [t(pending.agent.install.manager === "binary" ? "agents.binary" : "agents.npm"), t("agents.sessions")].join(" ")}
        confirmLabel={pending.action === "remove" ? t("common.delete") : t(pending.action === "install" ? "agents.install" : "agents.upgrade")}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          setSelected(pending.agent.id);
          setPending(null);
          void manageAgent(pending.agent.id, pending.action, owner);
        }}
      />}
    </section>
  );
}
