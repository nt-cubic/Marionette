import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight } from "lucide-react";
import { SUBSCRIPTION_FAMILIES, useModelLibrary } from "../lib/modelLibrary";
import { previewScene } from "../lib/mockScene";
import { t as translate, useT } from "../lib/i18n";
import { BrandMark } from "./BrandMark";
import type { AgentConfig } from "../lib/types";
import { CustomSourceDialog } from "./DeferredDialogs";
import { requestOpenSettings } from "../lib/shellActions";
import { awaitingAgentCatalog, canSelectAgent, useAgentEnvironment } from "../lib/agentEnvironment";
import { DialogShell } from "./DialogShell";

/**
 * 首次启动引导（2026-12-04 改为分步向导）：每页只问一件事，能跳就跳。
 *
 * 1. 选 agent：仅当本机有多个可用 agent 时出现，默认选第一个。
 * 2. 选模型来源：仅当既没有已登录订阅、也没有 API 来源时出现；一条都没有时
 *    换成「登录订阅 / 添加 API Key / 先随便看看」三条路。
 * 3. 确认选择，不将找到命令等同于已登录。
 *
 * 走完或点跳过都写入 marionette-getting-started-v1，之后只从 Ctrl K 打开。
 */
const DONE_KEY = "marionette-getting-started-v1";

const FAMILY_LABEL_KEY = {
  claude: "models.family_claude",
  codex: "models.family_codex",
  grok: "models.family_grok",
  gemini: "models.family_gemini",
} as const;

function readDone(): boolean {
  try { return localStorage.getItem(DONE_KEY) === "1"; } catch { return false; }
}

type PageId = "agent" | "model" | "ready";
type Direction = "forward" | "back";
type ModelChoice = "subscription" | "api";

export function GettingStartedGuide({ agents, firstRun, open, suspended, onClose, onCreateChat }: {
  agents: AgentConfig[];
  /** Decided after storage restore, excluding the built-in Mari placeholder. */
  firstRun: boolean;
  /** Keep the step and choices while the full settings workspace owns focus. */
  suspended: boolean;
  /** Ctrl K「开始使用」/ 其它入口手动打开（无视跳过标记）。 */
  open: boolean;
  onClose: () => void;
  onCreateChat: (agentId: string) => Promise<boolean>;
}) {
  const i18n = useT();
  const { sources, signedIn } = useModelLibrary(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [dismissed, setDismissed] = useState(readDone);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<Direction>("forward");
  const [agentId, setAgentId] = useState("");
  const [modelChoice, setModelChoice] = useState<ModelChoice>("subscription");
  const [expanded, setExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const previewStepApplied = useRef(false);

  const env = useAgentEnvironment();
  const checking = awaitingAgentCatalog(env);
  const { local, web } = useMemo(() => {
    const ready = checking ? [] : agents.filter(agent => agent.enabled && canSelectAgent(agent.id, env));
    return {
      local: ready.filter(a => !a.id.startsWith("web-")),
      web: ready.filter(a => a.id.startsWith("web-")),
    };
  }, [agents, env, checking]);
  const enabledAgents = [...local, ...web];
  const logged = useMemo(() => new Set(signedIn), [signedIn]);
  const sourceCount = sources.filter(source => source.models.length > 0).length;
  const available = signedIn.length > 0 || sourceCount > 0;
  const selectedAgent = agentId ? enabledAgents.find(agent => agent.id === agentId) : local[0];
  const webSelected = !!selectedAgent?.id.startsWith("web-");
  const usesOwnSetup = webSelected || !!selectedAgent?.id.startsWith("custom-") ||
    (!!selectedAgent && env.custom.has(selectedAgent.id));
  const staleSelection = !!agentId && !selectedAgent;
  const shownAgents = expanded || enabledAgents.length <= 4 ? enabledAgents : enabledAgents.slice(0, 3);
  const remainingAgents = Math.max(0, enabledAgents.length - shownAgents.length);
  const signedFamily = SUBSCRIPTION_FAMILIES.find(family => logged.has(family));

  const pages = useMemo<PageId[]>(() => {
    // 设计预览固定三步，方便逐屏对照 canvas 的 ①/②/③。
    if (previewScene() === "ref") return ["agent", "model", "ready"];
    if (checking || enabledAgents.length === 0 || staleSelection) return ["agent"];
    const next: PageId[] = [];
    if (enabledAgents.length > 1 || !local.length) next.push("agent");
    if (!available && !usesOwnSetup) next.push("model");
    next.push("ready");
    return next;
  }, [checking, enabledAgents.length, local.length, available, staleSelection, usesOwnSetup]);

  useEffect(() => {
    setIndex(current => Math.min(current, pages.length - 1));
  }, [pages.length]);

  // 设计对照用：?pgstep=agent|model|ready 直接打开对应步骤（仅浏览器预览）。
  useEffect(() => {
    if (previewStepApplied.current || previewScene() !== "ref") return;
    previewStepApplied.current = true;
    const requested = new URLSearchParams(window.location.search).get("pgstep") as PageId | null;
    if (!requested) return;
    const target = pages.indexOf(requested);
    if (target >= 0) setIndex(target);
  }, [pages]);

  const requested = open || (firstRun && !dismissed);
  const visible = requested && !suspended;
  useEffect(() => {
    if (requested) return;
    setIndex(0);
    setExpanded(false);
    setFailed(false);
    setAgentId("");
    setDirection("forward");
  }, [requested]);
  const safeIndex = Math.min(index, pages.length - 1);
  const page = pages[safeIndex];
  const stepRef = useRef<HTMLDivElement>(null);
  const nextOption = useRef<number | null>(null);
  useLayoutEffect(() => {
    const step = stepRef.current;
    if (!step || !visible) return;
    const option = nextOption.current;
    nextOption.current = null;
    if (option !== null && expanded) {
      step.querySelectorAll<HTMLButtonElement>(".getting-started__agent")[option]?.focus();
      return;
    }
    if (step.contains(document.activeElement) && step !== document.activeElement) return;
    // Keep the active choice in reach after the catalogue or the step changes.
    const target = step.querySelector<HTMLElement>(".getting-started__agent.is-selected, .getting-started__path, .getting-started__primary");
    (target ?? step).focus({ preventScroll: true });
  }, [page, safeIndex, visible, checking, expanded]);
  if (!visible) return null;
  const close = () => {
    if (busy.current) return;
    try { localStorage.setItem(DONE_KEY, "1"); } catch { /* private mode */ }
    setDismissed(true);
    onClose();
  };
  const startChat = async () => {
    if (!selectedAgent || busy.current) return;
    busy.current = true;
    setCreating(true);
    setFailed(false);
    let created = false;
    try {
      created = await onCreateChat(selectedAgent.id);
    } catch {
      // Keep the page and the explicit selection available for retry.
    } finally {
      busy.current = false;
      setCreating(false);
    }
    if (created) close();
    else setFailed(true);
  };
  const goTo = (next: number, nextDirection: Direction) => {
    setFailed(false);
    setDirection(nextDirection);
    setIndex(Math.max(0, Math.min(next, pages.length - 1)));
  };

  return <DialogShell className="project-dialog-backdrop" dialogClassName="project-dialog getting-started"
    label={translate("guide.title")} onClose={close}>
      <div key={`${page}-${safeIndex}`} ref={stepRef} tabIndex={-1} className={`getting-started__page${direction === "back" ? " is-back" : ""}`}>
        <div className="getting-started__top">
          <span className="getting-started__brand"><img src="/swallow.svg" width={28} height={28} alt="" />Marionette</span>
          {pages.length > 1 && <div className="getting-started__dots" role="img" aria-label={i18n("guide.stepCount", { step: safeIndex + 1, total: pages.length })}>
            {pages.map((id, dot) => <span key={id} className={`getting-started__dot${dot === safeIndex ? " is-active" : dot < safeIndex ? " is-done" : ""}`} />)}
          </div>}
          <button type="button" className="getting-started__skip" disabled={creating} onClick={close}>{i18n("guide.skip")}</button>
        </div>

        {page === "agent" && <>
          <div className="getting-started__heading">
            <h2>{i18n(local.length || webSelected ? "guide.agentTitle" : "start.prepare")}</h2>
            <p role="status">{checking ? i18n("composer.preparing")
              : staleSelection ? i18n("start.changed")
              : env.stale && !enabledAgents.length ? i18n("agents.unavailable")
              : webSelected ? i18n("start.webSignIn")
              : local.length ? i18n("guide.agentSubtitle")
              : web.length ? i18n("start.webOnly")
              : i18n("start.none")}</p>
          </div>
          {!!shownAgents.length && <div className="getting-started__agents">
            <div className="getting-started__options" role="radiogroup" aria-label={i18n("guide.agentTitle")}>
              {shownAgents.map((agent, position) => <button
                key={agent.id}
                type="button"
                className={`getting-started__agent${agent.id === selectedAgent?.id ? " is-selected" : ""}`}
                role="radio"
                aria-checked={agent.id === selectedAgent?.id}
                tabIndex={agent.id === selectedAgent?.id || (!selectedAgent && position === 0) ? 0 : -1}
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
                  const index = agentOptionIndex(event.key, position, shownAgents.length);
                  if (index === null) return;
                  const next = shownAgents[index];
                  if (!next) return;
                  event.preventDefault();
                  setAgentId(next.id);
                  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[index]?.focus();
                }}
                onClick={() => setAgentId(agent.id)}
              >
                <BrandMark id={agent.id} label={agent.label} size={18} tone="mono" />
                <span className="getting-started__agent-name" title={agent.label}>{agent.label}</span>
                {!!local.length && !!web.length && <span className="getting-started__kind">
                  {i18n(agent.id.startsWith("web-") ? "start.inBrowser" : "start.onDevice")}
                </span>}
                {agent.id === selectedAgent?.id && <Check className="getting-started__agent-check" size={14} aria-hidden />}
              </button>)}
            </div>
            {remainingAgents > 0 && <button type="button" className="getting-started__more" onClick={() => {
              nextOption.current = shownAgents.length;
              setExpanded(true);
            }}>{i18n("guide.agentMore", { count: remainingAgents })}</button>}
          </div>}
        </>}

        {page === "model" && <>
          <div className="getting-started__heading">
            <h2>{i18n("guide.modelTitle")}</h2>
          </div>
          {available ? <div className="getting-started__models">
            <button type="button" className={`getting-started__model-card${modelChoice === "subscription" ? " is-selected" : ""}`} onClick={() => setModelChoice("subscription")}>
              <span className="getting-started__model-head">
                <span className="getting-started__model-name">{signedFamily ? i18n(FAMILY_LABEL_KEY[signedFamily]) : i18n("guide.modelSubscription")}</span>
                {modelChoice === "subscription" && <Check size={14} aria-hidden />}
              </span>
              <span className="getting-started__model-hint">{signedFamily ? i18n("guide.signedIn") : i18n("guide.notSignedIn")}</span>
            </button>
            <button type="button" className={`getting-started__model-card${modelChoice === "api" ? " is-selected" : ""}`} onClick={() => setModelChoice("api")}>
              <span className="getting-started__model-head">
                <span className="getting-started__model-name">{i18n("guide.modelApiKey")}</span>
                {modelChoice === "api" && <Check size={14} aria-hidden />}
              </span>
              <span className="getting-started__model-hint">{i18n("guide.modelApiKeyHint")}</span>
            </button>
          </div> : <div className="getting-started__paths">
            <button type="button" className="getting-started__path" onClick={() => requestOpenSettings("models")}>
              <span className="getting-started__path-copy">
                <span className="getting-started__path-title">{i18n("guide.pathSubs")}</span>
                <span className="getting-started__path-hint">{i18n("guide.pathSubsHint")}</span>
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
            <button type="button" className="getting-started__path" onClick={() => setSourceOpen(true)}>
              <span className="getting-started__path-copy">
                <span className="getting-started__path-title">{i18n("guide.pathKey")}</span>
                <span className="getting-started__path-hint">{i18n("guide.pathKeyHint")}</span>
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
            <button type="button" className="getting-started__path" disabled={creating} onClick={startChat}>
              <span className="getting-started__path-copy">
                <span className="getting-started__path-title">{i18n("guide.pathTry")}</span>
                <span className="getting-started__path-hint">{i18n("guide.pathTryHint")}</span>
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>}
        </>}

        {page === "ready" && <div className="getting-started__ready">
          {selectedAgent && <span className="getting-started__ready-mark">
            <BrandMark id={selectedAgent.id} label={selectedAgent.label} size={24} tone="mono" />
          </span>}
          <div className="getting-started__heading is-center">
            <h2 className="getting-started__ready-agent">{i18n("guide.readyTitle", { agent: selectedAgent?.label ?? "" })}</h2>
            <p className="getting-started__note">
              {webSelected ? i18n("start.webSignIn") : <>
                <span>{i18n("start.firstMessage")}</span>
                <span>{i18n("start.loginHint")}</span>
              </>}
            </p>
          </div>
        </div>}

        {failed && <div role="alert" className="getting-started__error">{i18n("start.failed")}</div>}
        <div className="getting-started__footer">
          {page === "agent" && !checking && <button type="button" className={selectedAgent || local.length ? "getting-started__more" : "getting-started__primary"}
            onClick={() => requestOpenSettings("agent-management")}>{i18n(selectedAgent || local.length ? "start.manage" : "start.setup")}</button>}
          {safeIndex > 0 ? <button type="button" className="getting-started__back" disabled={creating} onClick={() => goTo(safeIndex - 1, "back")}>{i18n("guide.back")}</button> : <span />}
          <span className="getting-started__footer-spacer" />
          {page === "agent" && !checking && selectedAgent && <button type="button" className="getting-started__primary" onClick={() => { setAgentId(selectedAgent.id); goTo(safeIndex + 1, "forward"); }}>{i18n("guide.next")} <ArrowRight size={13} aria-hidden /></button>}
          {page === "model" && available && <button type="button" className="getting-started__primary" onClick={() => modelChoice === "api" && sourceCount === 0 ? setSourceOpen(true) : goTo(safeIndex + 1, "forward")}>{modelChoice === "api" && sourceCount === 0 ? i18n("guide.addSource") : i18n("guide.next")} <ArrowRight size={13} aria-hidden /></button>}
          {page === "ready" && <button type="button" className="getting-started__primary" disabled={creating || !selectedAgent} onClick={startChat}>{creating ? i18n("start.creating") : i18n("guide.startChat")} <ArrowRight size={13} aria-hidden /></button>}
        </div>
      </div>
      {sourceOpen && <CustomSourceDialog onClose={() => setSourceOpen(false)} />}
  </DialogShell>;
}

function agentOptionIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowDown":
    case "ArrowRight": return (index + 1) % count;
    case "ArrowUp":
    case "ArrowLeft": return (index + count - 1) % count;
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}
