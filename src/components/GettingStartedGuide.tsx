import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Check, ChevronRight } from "lucide-react";
import { SUBSCRIPTION_FAMILIES, useModelLibrary } from "../lib/modelLibrary";
import { previewScene } from "../lib/mockScene";
import { t as translate, useT } from "../lib/i18n";
import { agentInkStyle } from "../lib/agentInk";
import type { AgentConfig } from "../lib/types";
import { ModelSettingsDialog } from "./ModelSettingsDialog";
import { CustomSourceDialog } from "./CustomSourceDialog";

/**
 * 首次启动引导（2026-12-04 改为分步向导）：每页只问一件事，能跳就跳。
 *
 * 1. 选 agent：仅当本机有多个可用 agent 时出现，默认选第一个。
 * 2. 选模型来源：仅当既没有已登录订阅、也没有 API 来源时出现；一条都没有时
 *    换成「登录订阅 / 添加 API Key / 先随便看看」三条路。
 * 3. 准备好了：主按钮开始第一场对话。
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

export function GettingStartedGuide({ agents, hasSessions, open, onClose, onCreateChat }: {
  agents: AgentConfig[];
  /** 已经有会话（本机不是「什么都没有」）→ 不自动弹。 */
  hasSessions: boolean;
  /** Ctrl K「开始使用」/ 其它入口手动打开（无视跳过标记）。 */
  open: boolean;
  onClose: () => void;
  onCreateChat: () => void;
}) {
  const i18n = useT();
  const { sources, signedIn } = useModelLibrary(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [dismissed, setDismissed] = useState(readDone);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<Direction>("forward");
  const [agentId, setAgentId] = useState(() => agents.find(agent => agent.enabled)?.id ?? "");
  const [modelChoice, setModelChoice] = useState<ModelChoice>("subscription");
  const previewStepApplied = useRef(false);

  const enabledAgents = useMemo(() => agents.filter(agent => agent.enabled), [agents]);
  const logged = useMemo(() => new Set(signedIn), [signedIn]);
  const sourceCount = sources.filter(source => source.models.length > 0).length;
  const available = signedIn.length > 0 || sourceCount > 0;
  const selectedAgent = enabledAgents.find(agent => agent.id === agentId) ?? enabledAgents[0] ?? null;
  const shownAgents = enabledAgents.slice(0, 3);
  const remainingAgents = Math.max(0, enabledAgents.length - shownAgents.length);
  const signedFamily = SUBSCRIPTION_FAMILIES.find(family => logged.has(family));

  const pages = useMemo<PageId[]>(() => {
    // 设计预览固定三步，方便逐屏对照 canvas 的 ①/②/③。
    if (previewScene() === "ref") return ["agent", "model", "ready"];
    // 没有任何 agent 也没有任何来源：只能给三条路，不再假装有「准备好了」。
    if (enabledAgents.length === 0 && !available) return ["model"];
    const next: PageId[] = [];
    if (enabledAgents.length > 1) next.push("agent");
    if (!available) next.push("model");
    next.push("ready");
    return next;
  }, [enabledAgents.length, available]);

  useEffect(() => {
    if (!enabledAgents.some(agent => agent.id === agentId)) setAgentId(enabledAgents[0]?.id ?? "");
  }, [enabledAgents, agentId]);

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

  const visible = open || (!hasSessions && !dismissed);
  if (!visible) return null;

  const safeIndex = Math.min(index, pages.length - 1);
  const page = pages[safeIndex];
  const close = () => {
    try { localStorage.setItem(DONE_KEY, "1"); } catch { /* private mode */ }
    setDismissed(true);
    onClose();
  };
  const startChat = () => { close(); onCreateChat(); };
  const goTo = (next: number, nextDirection: Direction) => {
    setDirection(nextDirection);
    setIndex(Math.max(0, Math.min(next, pages.length - 1)));
  };

  return <div className="project-dialog-backdrop" onClick={close}>
    <div className="project-dialog getting-started" role="dialog" aria-modal="true" aria-label={translate("guide.title")} onClick={event => event.stopPropagation()}>
      <div key={`${page}-${safeIndex}`} className={`getting-started__page${direction === "back" ? " is-back" : ""}`}>
        <div className="getting-started__top">
          <div className="getting-started__dots" role="img" aria-label={i18n("guide.stepCount", { step: safeIndex + 1, total: pages.length })}>
            {pages.map((id, dot) => <span key={id} className={`getting-started__dot${dot === safeIndex ? " is-active" : dot < safeIndex ? " is-done" : ""}`} />)}
          </div>
          <button type="button" className="getting-started__skip" onClick={close}>{i18n("guide.skip")}</button>
        </div>

        {page === "agent" && <>
          <div className="getting-started__heading">
            <h2>{i18n("guide.agentTitle")}</h2>
            <p>{i18n("guide.agentSubtitle", { count: enabledAgents.length })}</p>
          </div>
          <div className="getting-started__agents">
            {shownAgents.map(agent => <button
              key={agent.id}
              type="button"
              className={`getting-started__agent${agent.id === selectedAgent?.id ? " is-selected" : ""}`}
              style={agentInkStyle(agent.id)}
              onClick={() => setAgentId(agent.id)}
            >
              <span className="getting-started__agent-dot" aria-hidden />
              <span className="getting-started__agent-name">{agent.label}</span>
              {agent.id === selectedAgent?.id && <Check className="getting-started__agent-check" size={14} aria-hidden />}
            </button>)}
            {remainingAgents > 0 && <span className="getting-started__more">{i18n("guide.agentMore", { count: remainingAgents })}</span>}
          </div>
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
            <button type="button" className="getting-started__path" onClick={() => setSettingsOpen(true)}>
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
            <button type="button" className="getting-started__path" onClick={startChat}>
              <span className="getting-started__path-copy">
                <span className="getting-started__path-title">{i18n("guide.pathTry")}</span>
                <span className="getting-started__path-hint">{i18n("guide.pathTryHint")}</span>
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
          </div>}
        </>}

        {page === "ready" && <div className="getting-started__ready">
          <span className="getting-started__ready-mark"><Check size={20} aria-hidden /></span>
          <div className="getting-started__heading is-center">
            <h2>{i18n("guide.readyTitle")}</h2>
          </div>
          {selectedAgent && <span className="getting-started__ready-agent" style={agentInkStyle(selectedAgent.id)}>
            <span className="getting-started__agent-dot" aria-hidden />
            {selectedAgent.label}
          </span>}
        </div>}

        <div className="getting-started__footer">
          {safeIndex > 0 ? <button type="button" className="getting-started__back" onClick={() => goTo(safeIndex - 1, "back")}>{i18n("guide.back")}</button> : <span />}
          <span className="getting-started__footer-spacer" />
          {page === "agent" && <button type="button" className="getting-started__primary" onClick={() => goTo(safeIndex + 1, "forward")}>{i18n("guide.next")} <ArrowRight size={13} aria-hidden /></button>}
          {page === "model" && available && <button type="button" className="getting-started__primary" onClick={() => modelChoice === "api" && sourceCount === 0 ? setSourceOpen(true) : goTo(safeIndex + 1, "forward")}>{modelChoice === "api" && sourceCount === 0 ? i18n("guide.addSource") : i18n("guide.next")} <ArrowRight size={13} aria-hidden /></button>}
          {page === "ready" && <button type="button" className="getting-started__primary" onClick={startChat}>{i18n("guide.startChat")} <ArrowRight size={13} aria-hidden /></button>}
        </div>
      </div>
      {settingsOpen && <ModelSettingsDialog agents={agents} onClose={() => setSettingsOpen(false)} />}
      {sourceOpen && <CustomSourceDialog onClose={() => setSourceOpen(false)} />}
    </div>
  </div>;
}
