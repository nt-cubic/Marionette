/**
 * 圆桌会议主视图(任务书 §5):设置 / 讨论时间线 / 计划门 / 历史。
 *
 * 挂载方式对齐 MemoBox 的伪标签页模式(App.tsx: councilOpen = 标签存在,
 * councilActive = 选中;关闭由挂载点的铬负责,Esc 关闭)。状态全部由
 * 后端事件驱动(`council-event`),UI 不持有编排真相——只是 RunDetail
 * 的渲染(任务书 §3.5)。
 *
 * 版式按「会议室」而不是「设置表单」:空态是一张待入座的桌子,
 * 召集是左简报 / 右席位,运行是围桌发言。视觉跟对话流同一套
 * (--radius 3px / 1px 边 / 无阴影),不要收纳盒 8px 卡。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ChevronLeft, CircleStop, Crown, Minus, Pause, Play, Plus, ShieldAlert, Sparkles, Trash2 } from "lucide-react";
import { MarkdownBody } from "./MarkdownBody";
import {
  COUNCIL_EVENT,
  councilApprovePlan,
  councilAutoFormation,
  councilCancelRun,
  councilCreate,
  councilDeleteRun,
  councilGetRun,
  councilListModels,
  councilListRuns,
  councilPauseRun,
  councilProbeModels,
  councilRail,
  councilRailStatus,
  councilResolveApproval,
  councilResumeRun,
  deriveMemberId,
  groupTimeline,
  isTerminalPhase,
  kindLabel,
  memberLabel,
  memberModelLabel,
  memberStatusText,
  phaseBadgeClass,
  phaseLabel,
  railLabel,
  tierLabel,
  type AutoFormationResult,
  type CouncilMessage,
  type CouncilMessageKind,
  type CouncilMode,
  type CouncilModelInfo,
  type MemberRuntimeStatus,
  type MemberSpec,
  type MemberTier,
  type PendingApproval,
  type RunDetail,
  type RunPhase,
  type RunSummary,
} from "../lib/council";
import {
  BUILTIN_TEMPLATES,
  deleteCustomTemplate,
  loadCustomTemplates,
  saveCustomTemplate,
  templateFromDrafts,
  type TeamTemplate,
} from "../lib/councilTemplates";
import { isTauriRuntime, listAgents } from "../lib/api";
import { agentInkStyle } from "../lib/agentInk";
import { previewScene } from "../lib/mockScene";
import { SCENE_COUNCIL_RUN_ID, sceneCouncilRunDetail, sceneCouncilSetup } from "../lib/scene/councilScene";
import { useSoftStyle } from "./soft/softIcons";
import { t as tr, useT } from "../lib/i18n";
import { showToast } from "../lib/toast";
import { taskStatusLabel, type AgentLite } from "../lib/council";

// ---------------------------------------------------------------------------
// 成员草稿(setup 表单的编辑态)
// ---------------------------------------------------------------------------

interface MemberDraft extends MemberSpec {
  key: string;
}

/** 建议角色键序(name/duty 双语都在 fe-council 片段)。 */
const ROLE_KEYS: ReadonlyArray<string> = [
  "architect",
  "reviewer",
  "analyst",
  "tester",
  "researcher",
  "verifier",
];

function roleName(key: string): string {
  return tr(`council.role.${key}.name` as Parameters<typeof tr>[0]);
}

function roleDuty(key: string): string {
  return tr(`council.role.${key}.duty` as Parameters<typeof tr>[0]);
}

function defaultDrafts(): MemberDraft[] {
  return [
    { key: "m1", id: "architect", displayName: roleName("architect"), model: "", role: roleDuty("architect"), isChair: false, tier: "lead" },
    { key: "m2", id: "reviewer", displayName: roleName("reviewer"), model: "", role: roleDuty("reviewer"), isChair: true, tier: "lead" },
    { key: "m3", id: "analyst", displayName: roleName("analyst"), model: "", role: roleDuty("analyst"), isChair: false, tier: "lead" },
  ];
}

function uniqueDrafts(rows: MemberDraft[]): MemberDraft[] {
  const ids: string[] = [];
  return rows.map((row) => {
    const id = deriveMemberId(row.displayName || row.id, ids);
    ids.push(id);
    return { ...row, id };
  });
}

function builtinTemplateName(id: string): string {
  return tr(`council.templates.builtin.${id}` as Parameters<typeof tr>[0]);
}

const MODE_OPTIONS: ReadonlyArray<{ id: CouncilMode }> = [
  { id: "council_only" },
  { id: "council_and_execution" },
  { id: "autonomous" },
];

function modeLabel(id: CouncilMode): string {
  return tr(`council.setup.mode.${id}` as Parameters<typeof tr>[0]);
}

function modeHint(id: CouncilMode): string {
  return tr(`council.setup.mode.${id}.hint` as Parameters<typeof tr>[0]);
}

function seatColor(index: number): string {
  return `var(--council-m${(index % 8) + 1})`;
}

/** v2 墨色:成员没有 agent 字段,用模型 id 前缀推断 agent(同 agent = 同墨)。 */
function memberAgentId(model: string): string {
  const m = model.toLowerCase();
  if (m.startsWith("claude")) return "claude-code";
  if (m.includes("codex") || m.startsWith("gpt")) return "codex";
  if (m.startsWith("zcode") || m.startsWith("glm")) return "zcode";
  if (m.startsWith("grok")) return "grok";
  if (m.startsWith("deepseek")) return "deepseek";
  if (m.startsWith("opencode")) return "opencode";
  if (m.startsWith("gemini")) return "gemini";
  return model;
}

function pickUnusedModel(models: CouncilModelInfo[], taken: Iterable<string>): string {
  const used = new Set(taken);
  return models.find((m) => !used.has(m.id))?.id ?? models[0]?.id ?? "";
}

/** Soft 圆桌右侧席位状态(画布 L:等待 / 发言中 / 已质询)。 */
function softMemberStatus(status: MemberRuntimeStatus | undefined): string {
  if (status === "working") return tr("council.member.working");
  if (status === "done") return tr("council.soft.statusQuestioned");
  if (!status || status === "idle") return tr("council.soft.statusWaiting");
  return tr("council.soft.statusFailed");
}

/** 空态/页头的圆桌示意:椭圆桌面 + 绕桌席位。 */
function TableMark({ seats = 3, size = "lg" }: { seats?: number; size?: "lg" | "sm" }) {
  const w = size === "sm" ? 72 : 240;
  const h = size === "sm" ? 44 : 132;
  const cx = w / 2;
  const cy = h / 2 + (size === "sm" ? 0 : 2);
  const rx = size === "sm" ? 20 : 72;
  const ry = size === "sm" ? 9 : 30;
  const prx = rx + (size === "sm" ? 7 : 16);
  const pry = ry + (size === "sm" ? 7 : 14);
  const r = size === "sm" ? 3.4 : 8;
  const dots = Array.from({ length: seats }, (_, i) => {
    const t = -Math.PI / 2 + (i * 2 * Math.PI) / seats;
    return {
      x: cx + prx * Math.cos(t),
      y: cy + pry * Math.sin(t),
      color: seatColor(i),
    };
  });
  return (
    <svg
      className={`council-mark council-mark--${size}`}
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      aria-hidden
    >
      <ellipse className="council-mark__table" cx={cx} cy={cy} rx={rx} ry={ry} />
      <ellipse className="council-mark__well" cx={cx} cy={cy} rx={rx - (size === "sm" ? 3 : 8)} ry={ry - (size === "sm" ? 2 : 6)} />
      {dots.map((d, i) => (
        <circle
          key={i}
          className="council-mark__seat"
          cx={d.x}
          cy={d.y}
          r={r}
          fill={d.color}
          style={{ animationDelay: `${i * 70}ms` }}
        />
      ))}
    </svg>
  );
}

function FlowHint({ variant = "inline" }: { variant?: "inline" | "hero" }) {
  const t = useT();
  const steps = t("council.setup.flow").split("→").map((s) => s.trim());
  return (
    <div className={`council-flow council-flow--${variant}`} aria-hidden>
      {steps.map((step, i) => (
        <span key={step} className="council-flow__step">
          {i > 0 && <span className="council-flow__sep" />}
          <span className="council-flow__label">{step}</span>
        </span>
      ))}
    </div>
  );
}

function PhaseRail(props: { phase: RunPhase; pausedFrom?: RunPhase | null; mode: CouncilMode }) {
  const { phase, pausedFrom, mode } = props;
  const soft = useSoftStyle();
  const rail = councilRail(mode);
  const steps = soft && mode === "council_only" ? rail.filter((step) => step !== "completed") : rail;
  return (
    <ol className="council-rail" aria-label={phaseLabel(phase)}>
      {steps.map((step) => {
        const status = councilRailStatus(phase, pausedFrom, step, rail);
        return (
          <li
            key={step}
            className={`council-rail__step is-${status}`}
            aria-current={status === "current" ? "step" : undefined}
          >
            <span className="council-rail__dot" />
            <span className="council-rail__label">{railLabel(step)}</span>
            <span className="council-rail__line" />
          </li>
        );
      })}
    </ol>
  );
}

function Stepper(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  display: string;
  onChange: (next: number) => void;
}) {
  const { label, value, min, max, step = 1, display, onChange } = props;
  const t = useT();
  const soft = useSoftStyle();
  const clamp = (n: number) => Math.max(min, Math.min(max, n));
  return (
    <div className="council-stepper">
      <span className="council-stepper__label">{label}</span>
      <div className="council-stepper__ctrl">
        <button
          type="button"
          className="council-stepper__btn"
          onClick={() => onChange(clamp(value - step))}
          disabled={value <= min}
          aria-label={t("council.setup.stepperDec")}
        >
          {soft ? "−" : <Minus size={12} />}
        </button>
        <span className="council-stepper__val">{display}</span>
        <button
          type="button"
          className="council-stepper__btn"
          onClick={() => onChange(clamp(value + step))}
          disabled={value >= max}
          aria-label={t("council.setup.stepperInc")}
        >
          {soft ? "+" : <Plus size={12} />}
        </button>
      </div>
    </div>
  );
}

function SeatDots({ count }: { count: number }) {
  const n = Math.max(0, Math.min(8, count));
  return (
    <span className="council-seat-dots" aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} style={{ background: seatColor(i) }} />
      ))}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

interface CouncilPageProps {
  onClose: () => void;
}

type View = { kind: "list" } | { kind: "setup"; prefill?: string } | { kind: "run"; runId: string };

export function CouncilPage({ onClose }: CouncilPageProps) {
  const t = useT();
  // 浏览器预览：?ppage=council 直接落到「召集」，&pcouncil=run（或
  // ppage=councilRun）落到「进行中」。App.tsx 只认 ppage=council，
  // councilRun 由这里读 URL 打开。
  const initial = useMemo<{ view: View; detail: RunDetail | null }>(() => {
    if (previewScene() !== "ref") return { view: { kind: "list" }, detail: null };
    const params = new URLSearchParams(window.location.search);
    const run = params.get("pcouncil") === "run" || params.get("ppage") === "councilRun";
    if (run) return { view: { kind: "run", runId: SCENE_COUNCIL_RUN_ID }, detail: sceneCouncilRunDetail() };
    if (params.get("ppage") === "council") return { view: { kind: "setup" }, detail: null };
    return { view: { kind: "list" }, detail: null };
  }, []);
  const [view, setView] = useState<View>(initial.view);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [detail, setDetail] = useState<RunDetail | null>(initial.detail);
  const detailRef = useRef<RunDetail | null>(null);
  detailRef.current = detail;

  const refreshRuns = useCallback(async () => {
    setRuns(await councilListRuns());
  }, []);

  const openRun = useCallback(async (runId: string) => {
    setView({ kind: "run", runId });
    setDetail(await councilGetRun(runId));
  }, []);

  // Esc 关闭(与 memo 页同约定)。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    void refreshRuns();
  }, [refreshRuns]);

  // 事件驱动:后端全局 council-event → 当前 run 重拉(全量,M1 量级
  // <百条消息,简单可靠);list 视图时刷新列表。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let un: UnlistenFn | undefined;
    void listen<{ runId: string; kind: string }>(COUNCIL_EVENT, (event) => {
      if (disposed) return;
      const payload = event.payload;
      if (view.kind === "run" && payload.runId === view.runId) {
        void councilGetRun(view.runId).then((d) => {
          if (!disposed) setDetail(d);
        });
      } else if (view.kind === "list") {
        void refreshRuns();
      }
    }).then((fn) => {
      if (disposed) fn();
      else un = fn;
    });
    return () => {
      disposed = true;
      un?.();
    };
  }, [view, refreshRuns]);

  return (
    <div className="council-page">
      {view.kind === "list" && (
        <CouncilListView
          runs={runs}
          onNew={(prefill) => setView({ kind: "setup", prefill })}
          onOpen={openRun}
          onRefresh={refreshRuns}
          onDelete={async (runId) => {
            try {
              await councilCancelRun(runId);
            } catch {
              /* 非运行态取消会落盘失败——继续删 */
            }
            try {
              await councilDeleteRun(runId);
              await refreshRuns();
            } catch (e) {
              showToast({ text: tr("council.error.deleteFailed", { error: String(e) }), tone: "error" });
            }
          }}
        />
      )}
      {view.kind === "setup" && (
        <CouncilSetupView
          prefill={view.prefill}
          onBack={() => setView({ kind: "list" })}
          onCreated={async (runId) => {
            await refreshRuns();
            await openRun(runId);
          }}
        />
      )}
      {view.kind === "run" && detail && (
        <CouncilRunView
          detail={detail}
          onBack={async () => {
            await refreshRuns();
            setView({ kind: "list" });
          }}
          onReload={async () => setDetail(await councilGetRun(view.runId))}
        />
      )}
      {view.kind === "run" && !detail && (
        <div className="council-frame">
          <button type="button" className="council-back" onClick={() => setView({ kind: "list" })}>
            <ChevronLeft size={14} /> {t("council.run.back")}
          </button>
          <p className="council-sub">{t("council.list.missing")}</p>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 列表视图
// ---------------------------------------------------------------------------

function CouncilListView(props: {
  runs: RunSummary[];
  onNew: (prefill?: string) => void;
  onOpen: (runId: string) => void;
  onRefresh: () => void;
  onDelete: (runId: string) => void;
}) {
  const { runs, onNew, onOpen, onRefresh, onDelete } = props;
  const t = useT();
  if (runs.length === 0) {
    return (
      <div className="council-list is-empty">
        <div className="council-hero">
          <TableMark seats={3} />
          <h2>{t("council.list.emptyTitle")}</h2>
          <p>{t("council.list.empty")}</p>
          <FlowHint variant="hero" />
          <button type="button" className="council-btn council-btn--primary council-btn--lg" onClick={() => onNew()}>
            <Plus size={15} /> {t("council.list.new")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="council-list">
      <div className="council-frame">
        <div className="council-list__head">
          <div className="council-list__intro">
            <TableMark seats={3} size="sm" />
            <div>
              <h2>{t("council.list.title")}</h2>
              <p className="council-sub">{t("council.list.subtitle")}</p>
            </div>
          </div>
          <button type="button" className="council-btn council-btn--primary" onClick={() => onNew()}>
            <Plus size={14} /> {t("council.list.new")}
          </button>
        </div>
        <div className="council-run-rows">
          {runs.map((run) => {
            const live = !isTerminalPhase(run.phase) && run.phase !== "plan_ready" && run.phase !== "awaiting_approval" && run.phase !== "paused";
            return (
              <div key={run.runId} className={`council-run-row${live ? " is-live" : ""}`}>
                <SeatDots count={run.memberCount} />
                <button type="button" className="council-run-row__main" onClick={() => onOpen(run.runId)}>
                  <span className="council-run-row__title">{run.title || t("council.list.untitled")}</span>
                  <span className="council-run-row__meta">
                    {t("council.list.runMeta", { phase: phaseLabel(run.phase), members: run.memberCount, rounds: run.rounds, messages: run.messageCount })}
                  </span>
                </button>
                <span className={phaseBadgeClass(run.phase)}>
                  {phaseLabel(run.phase)}
                </span>
                <button type="button" className="council-icon-btn" title={t("council.list.delete")} onClick={() => onDelete(run.runId)}>
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" className="council-link-btn" onClick={onRefresh}>
          {t("council.list.refresh")}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 设置视图
// ---------------------------------------------------------------------------

function CouncilSetupView(props: { prefill?: string; onBack: () => void; onCreated: (runId: string) => void }) {
  const { prefill, onBack, onCreated } = props;
  const soft = useSoftStyle();
  const demo = useMemo(() => (previewScene() === "ref" ? sceneCouncilSetup() : null), []);
  const [title, setTitle] = useState(demo?.title ?? "");
  const [task, setTask] = useState(demo?.task ?? prefill ?? "");
  const [mode, setMode] = useState<CouncilMode>(demo?.mode ?? "council_only");
  const [drafts, setDrafts] = useState<MemberDraft[]>(() =>
    demo ? demo.members.map((m, i) => ({ ...m, key: `scene-${i}` })) : defaultDrafts(),
  );
  const [rounds, setRounds] = useState(demo?.rounds ?? 2);
  const [maxConcurrent, setMaxConcurrent] = useState(demo?.maxConcurrent ?? 4);
  const [maxRequests, setMaxRequests] = useState(demo?.maxRequests ?? 60);
  const [models, setModels] = useState<CouncilModelInfo[]>([]);
  const [engineReady, setEngineReady] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentLite[]>([]);
  const [execAgentId, setExecAgentId] = useState("");
  const [execCwd, setExecCwd] = useState("");
  const [customTemplates, setCustomTemplates] = useState<TeamTemplate[]>(() => loadCustomTemplates());
  const [activeTpl, setActiveTpl] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [pool, setPool] = useState<string[]>([]);
  const [probing, setProbing] = useState(false);
  const [forming, setForming] = useState(false);
  const [formResult, setFormResult] = useState<AutoFormationResult | null>(null);
  const [formNote, setFormNote] = useState<string | null>(null);
  const taskRef = useRef<HTMLTextAreaElement>(null);
  const t = useT();

  useEffect(() => {
    void councilListModels().then((result) => {
      setModels(result.models);
      setEngineReady(result.ready);
      setPool((prev) => (prev.length > 0 ? prev : result.models.map((m) => m.id)));
    });
    void listAgents().then((all) => {
      const usable = all
        .filter((a) => a.enabled && a.id !== "web-chatgpt" && a.id !== "web-deepseek")
        .map((a) => ({ id: a.id, label: a.label }));
      setAgents(usable);
      setExecAgentId((prev) => prev || usable[0]?.id || "");
    });
  }, []);

  useEffect(() => {
    if (models.length === 0) return;
    setDrafts((prev) => {
      const taken = new Set(prev.map((d) => d.model).filter(Boolean));
      let changed = false;
      const next = prev.map((d) => {
        if (d.model) return d;
        const pick = pickUnusedModel(models, taken);
        if (!pick) return d;
        taken.add(pick);
        changed = true;
        return { ...d, model: pick };
      });
      return changed ? next : prev;
    });
  }, [models]);

  useEffect(() => {
    taskRef.current?.focus();
  }, []);

  const updateDraft = (key: string, patch: Partial<MemberDraft>) => {
    setDrafts((prev) => prev.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };

  const setChair = (key: string) => {
    setDrafts((prev) => prev.map((d) => ({ ...d, isChair: d.key === key })));
  };

  const addMember = () => {
    setDrafts((prev) => {
      const n = prev.length + 1;
      const key = ROLE_KEYS[(n - 1) % ROLE_KEYS.length] ?? "reviewer";
      const name = roleName(key);
      return [
        ...prev,
        {
          key: `m${n}-${Date.now()}`,
          id: deriveMemberId(name, prev.map((d) => d.id)),
          displayName: name,
          model: pickUnusedModel(models, prev.map((d) => d.model)),
          role: roleDuty(key),
          isChair: false,
          tier: "lead",
        },
      ];
    });
  };

  const removeMember = (key: string) => {
    setDrafts((prev) => {
      const next = prev.filter((d) => d.key !== key);
      const first = next[0];
      if (!next.some((d) => d.isChair) && first) next[0] = { ...first, isChair: true };
      return next;
    });
  };

  const distinctModels = useMemo(() => new Set(drafts.map((d) => d.model).filter(Boolean)).size, [drafts]);

  const applyTemplate = (tpl: TeamTemplate) => {
    const taken = new Set<string>();
    const next = uniqueDrafts(
      tpl.members.map((m, i) => {
        const model = pickUnusedModel(models, taken);
        if (model) taken.add(model);
        return {
          key: `tpl-${tpl.id}-${i}`,
          id: m.displayName,
          displayName: m.displayName,
          role: m.role,
          model,
          isChair: m.isChair,
          tier: m.tier,
        };
      }),
    );
    setDrafts(next);
    setRounds(tpl.rounds);
    setActiveTpl(tpl.id);
    const hint = tpl.builtin && tpl.strongestSeatHintKey ? t(tpl.strongestSeatHintKey) : tpl.strongestSeatHint;
    if (hint) {
      showToast({ text: t("council.templates.strongestHint", { hint }) });
    }
  };

  const saveLineup = () => {
    const name = saveName.trim();
    if (!name) return;
    const tpl = templateFromDrafts(name, drafts, rounds);
    setCustomTemplates(saveCustomTemplate(tpl));
    setSaveName("");
    setActiveTpl(tpl.id);
    showToast({ text: t("council.templates.saved") });
  };

  const removeCustom = (id: string) => {
    setCustomTemplates(deleteCustomTemplate(id));
    if (activeTpl === id) setActiveTpl(null);
  };

  const togglePool = (id: string) => {
    setPool((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const runProbe = async () => {
    if (pool.length < 1) {
      setFormNote(t("council.formation.pickPoolFirst"));
      return;
    }
    setFormNote(null);
    setProbing(true);
    try {
      const outcomes = await councilProbeModels(pool);
      setFormNote(t("council.formation.probeDone", { count: outcomes.length }));
    } catch (e) {
      setFormNote(t("council.formation.probeFailed", { error: String(e) }));
    } finally {
      setProbing(false);
    }
  };

  const runFormation = async () => {
    if (task.trim().length < 10) {
      setFormNote(t("council.formation.needTask"));
      taskRef.current?.focus();
      return;
    }
    if (pool.length < 2) {
      setFormNote(t("council.formation.pickPoolFirst"));
      return;
    }
    setFormNote(null);
    setForming(true);
    try {
      const result = await councilAutoFormation(task.trim(), pool);
      setFormResult(result);
    } catch (e) {
      setFormResult(null);
      setFormNote(t("council.formation.failed", { error: String(e) }));
    } finally {
      setForming(false);
    }
  };

  const applyFormation = (result: AutoFormationResult) => {
    const next = uniqueDrafts(
      result.plan.members.map((m, i) => {
        const name = m.role.trim() || m.model;
        const duty = m.assignment?.trim() ? `${m.role} — ${m.assignment}` : m.role;
        return {
          key: `ai-${i}-${Date.now()}`,
          id: name,
          displayName: name.length > 18 ? name.slice(0, 18) : name,
          role: duty,
          model: m.model,
          isChair: m.isChair,
          tier: m.tier,
        };
      }),
    );
    setDrafts(next);
    setRounds(result.plan.rounds);
    setActiveTpl(null);
    setFormOpen(false);
    setFormResult(null);
    showToast({ text: t("council.formation.applied") });
  };

  const submit = async () => {
    setError(null);
    if (task.trim().length < 10) {
      setError(t("council.setup.taskTooShort"));
      taskRef.current?.focus();
      return;
    }
    if (drafts.some((d) => !d.model)) {
      setError(t("council.setup.noModel"));
      return;
    }
    setCreating(true);
    try {
      const detail = await councilCreate({
        title: title.trim() || task.trim().slice(0, 40),
        task: task.trim(),
        mode,
        members: drafts.map(({ key, ...rest }) => {
          void key;
          return rest;
        }),
        rounds,
        maxConcurrent,
        budget: {
          maxRequests: maxRequests > 0 ? maxRequests : null,
          maxTokens: null,
          wallClockSecs: null,
        },
        projectId: null,
        cwd: null,
        executor:
          mode !== "council_only" && execAgentId && execCwd.trim()
            ? { agentId: execAgentId, cwd: execCwd.trim(), projectId: null }
            : null,
      });
      if (detail?.spec?.runId) {
        onCreated(detail.spec.runId);
      } else {
        setError(t("council.setup.createFailed"));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="council-setup">
      <form
        className="council-setup__form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <header className="council-setup__chrome">
          <button type="button" className="council-back" onClick={onBack}>
            <ChevronLeft size={14} /> {t("council.setup.back")}
          </button>
          <h2>{t("council.setup.title")}</h2>
        </header>

        <div className="council-setup__body">
          {!engineReady && (
            <div className="council-warn">{t("council.setup.engineNotReady")}</div>
          )}

          <div className="council-setup__grid">
            <section className="council-brief" aria-label={t("council.setup.section.topic")}>
              {soft && <h2 className="council-setup__title">{t("council.setup.title")}</h2>}
              {!soft && <h3 className="council-kicker">{t("council.setup.section.topic")}</h3>}
              <div className="council-brief__paper">
                {soft && <div className="council-kicker council-kicker--paper">{t("council.setup.section.topic")}</div>}
                {soft && demo ? (
                  <>
                    <div className="council-brief__title council-brief__title--text">{title}</div>
                    <div className="council-brief__task council-brief__task--text">{task}</div>
                  </>
                ) : (
                  <>
                    <input
                      className="council-brief__title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder={t("council.setup.titlePlaceholder")}
                      aria-label={t("council.setup.titleAria")}
                    />
                    <textarea
                      ref={taskRef}
                      className="council-brief__task"
                      value={task}
                      onChange={(e) => setTask(e.target.value)}
                      placeholder={t("council.setup.taskPlaceholder")}
                      aria-label={t("council.setup.taskAria")}
                      aria-required
                      rows={4}
                    />
                  </>
                )}
                <div className="council-brief__bar">
                  <div className="council-seg" role="radiogroup" aria-label={t("council.setup.modeLabel")}>
                    {MODE_OPTIONS.filter((opt) => !soft || opt.id !== "autonomous").map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={mode === opt.id}
                        className={`council-seg__opt${mode === opt.id ? " is-active" : ""}`}
                        onClick={() => setMode(opt.id)}
                      >
                        {modeLabel(opt.id)}
                      </button>
                    ))}
                  </div>
                  <div className="council-steppers">
                    <Stepper
                      label={t("council.setup.roundsLabel")}
                      value={rounds}
                      min={1}
                      max={4}
                      display={t("council.setup.roundsShort", { n: rounds })}
                      onChange={setRounds}
                    />
                    {!soft && (
                      <Stepper
                        label={t("council.setup.concurrencyLabel")}
                        value={maxConcurrent}
                        min={1}
                        max={8}
                        display={t("council.setup.concurrencyShort", { n: maxConcurrent })}
                        onChange={setMaxConcurrent}
                      />
                    )}
                    {!soft && (
                      <Stepper
                        label={t("council.setup.budgetLabel")}
                        value={maxRequests}
                        min={10}
                        max={400}
                        step={10}
                        display={t("council.setup.budgetShort", { n: maxRequests })}
                        onChange={setMaxRequests}
                      />
                    )}
                  </div>
                </div>
              </div>
              {!soft && <p className="council-brief__hint">{modeHint(mode)}</p>}

              {mode !== "council_only" && (
                <div className="council-exec">
                  <span className="council-kicker">{t("council.setup.executorLabel")}</span>
                  <div className="council-exec-row">
                    <select value={execAgentId} onChange={(e) => setExecAgentId(e.target.value)}>
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <input
                      value={execCwd}
                      onChange={(e) => setExecCwd(e.target.value)}
                      placeholder={t("council.setup.executorCwdPlaceholder")}
                    />
                  </div>
                  <p className="council-brief__hint">{t("council.setup.executorHint")}</p>
                </div>
              )}
            </section>

            <section className="council-seats" aria-label={t("council.setup.section.seats")}>
              <div className="council-seats__head">
                <h3 className="council-kicker">{t("council.setup.section.seats")}</h3>
                <span className="council-seats__meta">
                  {t("council.setup.seatsMeta", { count: drafts.length, models: distinctModels })}
                </span>
                {soft && (
                  <button
                    type="button"
                    className={`council-chip council-seats__aichip${formOpen ? " is-active" : ""}`}
                    onClick={() => setFormOpen((v) => !v)}
                  >
                    <Sparkles size={12} /> {t("council.formation.title")}
                  </button>
                )}
              </div>
              {!soft && (<div className="council-tpls" role="list" aria-label={t("council.templates.title")}>
                {!soft && BUILTIN_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    role="listitem"
                    className={`council-chip${activeTpl === tpl.id ? " is-active" : ""}`}
                    onClick={() => applyTemplate(tpl)}
                  >
                    {builtinTemplateName(tpl.id)}
                  </button>
                ))}
                {!soft && customTemplates.map((tpl) => (
                  <span key={tpl.id} className={`council-chip council-chip--custom${activeTpl === tpl.id ? " is-active" : ""}`}>
                    <button type="button" className="council-chip__hit" onClick={() => applyTemplate(tpl)}>
                      {tpl.name}
                    </button>
                    <button
                      type="button"
                      className="council-chip__x"
                      title={t("council.templates.delete")}
                      onClick={() => removeCustom(tpl.id)}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  className={`council-chip${formOpen ? " is-active" : ""}`}
                  onClick={() => setFormOpen((v) => !v)}
                >
                  {t("council.formation.title")}
                </button>
              </div>)}
              {!soft && <div className="council-tpls council-tpls--save">
                <input
                  className="council-tpls__name"
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  placeholder={t("council.templates.saveNamePlaceholder")}
                  aria-label={t("council.templates.saveNamePlaceholder")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      saveLineup();
                    }
                  }}
                />
                <button type="button" className="council-chip" onClick={saveLineup} disabled={!saveName.trim()}>
                  {t("council.templates.save")}
                </button>
              </div>}
              {formOpen && (
                <div className="council-form">
                  <div className="council-form__pool" aria-label={t("council.formation.poolLabel")}>
                    {models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`council-chip${pool.includes(m.id) ? " is-active" : ""}`}
                        onClick={() => togglePool(m.id)}
                      >
                        {m.id}
                      </button>
                    ))}
                  </div>
                  <div className="council-form__actions">
                    <button type="button" className="council-chip" onClick={() => setPool(models.map((m) => m.id))}>
                      {t("council.formation.selectAll")}
                    </button>
                    <button type="button" className="council-chip" onClick={() => setPool([])}>
                      {t("council.formation.selectNone")}
                    </button>
                    <button type="button" className="council-chip" onClick={() => void runProbe()} disabled={probing || forming}>
                      {probing ? t("council.formation.probing") : t("council.formation.probe")}
                    </button>
                    <button type="button" className="council-chip is-accent" onClick={() => void runFormation()} disabled={probing || forming}>
                      {forming ? t("council.formation.running") : t("council.formation.run")}
                    </button>
                  </div>
                  {formNote && <p className="council-seats__note">{formNote}</p>}
                  {formResult && (
                    <div className="council-form__plan">
                      {formResult.plan.notes ? (
                        <p className="council-form__notes">{t("council.formation.notes", { notes: formResult.plan.notes })}</p>
                      ) : null}
                      {formResult.plan.members.map((m, i) => {
                        const profile = formResult.profiles.find((p) => p.model === m.model);
                        return (
                          <div key={`${m.model}-${i}`} className="council-form__row">
                            <span className="council-form__role">
                              {m.role}
                              {m.isChair ? ` · ${t("council.setup.memberChair")}` : ""}
                            </span>
                            <span className="council-form__meta">
                              {m.model} · {tierLabel(m.tier)}
                              {profile ? ` · ${t("council.formation.score", { score: profile.score })}` : ""}
                            </span>
                            {m.assignment ? <span className="council-form__meta">{t("council.formation.assignment", { text: m.assignment })}</span> : null}
                            {m.rationale ? <span className="council-form__meta">{t("council.formation.rationale", { text: m.rationale })}</span> : null}
                          </div>
                        );
                      })}
                      <button type="button" className="council-chip is-accent" onClick={() => applyFormation(formResult)}>
                        {t("council.formation.apply")}
                      </button>
                    </div>
                  )}
                </div>
              )}
              {distinctModels < Math.min(3, drafts.length) && (
                <p className="council-seats__note">{t("council.setup.membersFewModels")}</p>
              )}
              {soft && (
                <div className="council-seats__table" aria-hidden>
                  <TableMark seats={drafts.length} size="lg" />
                </div>
              )}
              <div className="council-members">
                {soft && demo && drafts.map((draft) => (
                  <div
                    key={`scene-${draft.key}`}
                    className="council-member council-member--scene"
                    style={agentInkStyle(memberAgentId(draft.model))}
                  >
                    <div className="council-member__scene-head">
                      <span className="council-member__scene-name">{draft.displayName}</span>
                      {draft.isChair && <span className="council-member__scene-chair">{t("council.setup.memberChair")}</span>}
                      <span className="council-member__scene-tier">{tierLabel(draft.tier)}</span>
                    </div>
                    <div className="council-member__scene-model">{draft.model}</div>
                  </div>
                ))}
                {drafts.map((draft) => (
                  <div
                    key={draft.key}
                    className={`council-member${draft.isChair ? " is-chair" : ""}${soft && demo ? " is-scene-hidden" : ""}`}
                    style={agentInkStyle(memberAgentId(draft.model))}
                  >
                    <div className="council-member__row">
                      <input
                        className="council-member__name"
                        value={draft.displayName}
                        onChange={(e) => updateDraft(draft.key, { displayName: e.target.value })}
                        placeholder={t("council.setup.memberNamePlaceholder")}
                        aria-label={t("council.setup.memberNamePlaceholder")}
                      />
                      <button
                        type="button"
                        className={`council-chair-toggle ${draft.isChair ? "is-chair" : ""}`}
                        onClick={() => setChair(draft.key)}
                        title={draft.isChair ? t("council.setup.memberChairTitle") : t("council.setup.memberSetChair")}
                      >
                        <Crown size={11} />
                        {draft.isChair ? t("council.setup.memberChair") : soft ? null : t("council.setup.memberChairOff")}
                      </button>
                      <button
                        type="button"
                        className="council-icon-btn"
                        onClick={() => removeMember(draft.key)}
                        disabled={drafts.length <= 2}
                        title={t("council.setup.memberRemove")}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div className="council-member__meta">
                      <select
                        className="council-member__tier"
                        value={draft.tier ?? "lead"}
                        onChange={(e) => updateDraft(draft.key, { tier: e.target.value as MemberTier })}
                        aria-label={t("council.setup.memberTier")}
                        title={t("council.tier.hint")}
                      >
                        <option value="lead">{t("council.tier.lead")}</option>
                        <option value="contributor">{t("council.tier.contributor")}</option>
                      </select>
                      <select
                        className="council-member__model"
                        value={draft.model}
                        onChange={(e) => updateDraft(draft.key, { model: e.target.value })}
                        aria-label={t("council.setup.memberModelPlaceholder")}
                      >
                        <option value="">{t("council.setup.memberModelPlaceholder")}</option>
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.id}
                          </option>
                        ))}
                      </select>
                      <input
                        className="council-member__duty"
                        value={draft.role}
                        onChange={(e) => updateDraft(draft.key, { role: e.target.value })}
                        placeholder={t("council.setup.memberRolePlaceholder")}
                        aria-label={t("council.setup.memberRolePlaceholder")}
                      />
                    </div>
                  </div>
                ))}
                {drafts.length < 8 && (
                  <button type="button" className="council-member council-member--add" onClick={addMember}>
                    <Plus size={14} /> {t("council.setup.addMember")}
                  </button>
                )}
              </div>
            </section>
          </div>
        </div>

        {error && <div className="council-warn council-warn--error council-setup__error">{error}</div>}

        <footer className="council-setup__footer">
          <span className="council-setup__summary">
            {soft
              ? t("council.soft.budget", { n: maxRequests })
              : t("council.setup.summary", {
                  seats: drafts.length,
                  models: distinctModels,
                  mode: modeLabel(mode),
                })}
          </span>
          <button type="submit" className="council-btn council-btn--primary council-btn--lg" disabled={creating || !engineReady}>
            {creating ? t("council.setup.starting") : t("council.setup.start")}
          </button>
        </footer>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 运行视图
// ---------------------------------------------------------------------------

function CouncilRunView(props: { detail: RunDetail; onBack: () => void; onReload: () => void }) {
  const { detail, onBack, onReload } = props;
  const { spec, state, messages, plan } = detail;
  const t = useT();
  const soft = useSoftStyle();
  const groups = useMemo(() => groupTimeline(messages), [messages]);
  // plan_ready 与 awaiting_approval 都是停靠态(线程已退出,等人工)。
  const running = state.phase !== "paused" && !isTerminalPhase(state.phase) && state.phase !== "plan_ready" && state.phase !== "awaiting_approval";
  const seenRef = useRef<Set<string> | null>(null);
  const [arriving, setArriving] = useState<Set<string>>(() => new Set());
  const planRef = useRef<HTMLElement>(null);
  const sawPlanReady = useRef(false);
  const attentionRef = useRef<HTMLElement>(null);
  const sawAttention = useRef(false);

  useEffect(() => {
    const ids = messages.map((m) => m.messageId);
    if (!seenRef.current) {
      seenRef.current = new Set(ids);
      return;
    }
    const fresh = new Set<string>();
    for (const id of ids) {
      if (!seenRef.current.has(id)) fresh.add(id);
    }
    seenRef.current = new Set(ids);
    setArriving(fresh);
  }, [messages]);

  useEffect(() => {
    if (state.phase !== "plan_ready") {
      sawPlanReady.current = false;
      return;
    }
    if (sawPlanReady.current) return;
    sawPlanReady.current = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    planRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [state.phase]);

  useEffect(() => {
    if (state.phase !== "awaiting_approval") {
      sawAttention.current = false;
      return;
    }
    if (sawAttention.current) return;
    sawAttention.current = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    attentionRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [state.phase]);

  const control = async (action: "pause" | "resume" | "cancel" | "accept" | "reject") => {
    try {
      if (action === "pause") await councilPauseRun(spec.runId);
      if (action === "resume") await councilResumeRun(spec.runId);
      if (action === "cancel") await councilCancelRun(spec.runId);
      if (action === "accept") await councilApprovePlan(spec.runId, true);
      if (action === "reject") await councilApprovePlan(spec.runId, false);
      onReload();
    } catch (e) {
      showToast({ text: String(e), tone: "error" });
    }
  };

  const resolveAttention = async (approve: boolean, note?: string) => {
    try {
      await councilResolveApproval(spec.runId, approve, note);
      onReload();
    } catch (e) {
      showToast({ text: String(e), tone: "error" });
    }
  };

  const budgetLimit = spec.budget.maxRequests ?? 0;
  const budgetPct = budgetLimit > 0 ? Math.min(100, (state.budgetUsage.requests / budgetLimit) * 100) : 0;
  const chairInk = agentInkStyle(memberAgentId(spec.members.find((m) => m.isChair)?.model ?? ""));
  const wallClockLimit = spec.budget.wallClockSecs ?? 0;
  const fmtClock = (secs: number) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const elapsedSecs = Math.max(0, Math.round((state.updatedAt - state.budgetUsage.startedAt) / 1000));
  const requestsValue = budgetLimit > 0 ? `${state.budgetUsage.requests} / ${budgetLimit}` : `${state.budgetUsage.requests}`;
  const tokensValue =
    spec.budget.maxTokens != null
      ? `${state.budgetUsage.tokensEst.toLocaleString()} / ${spec.budget.maxTokens.toLocaleString()}`
      : state.budgetUsage.tokensEst.toLocaleString();
  const wallclockValue = wallClockLimit > 0 ? `${fmtClock(elapsedSecs)} / ${fmtClock(wallClockLimit)}` : fmtClock(elapsedSecs);
  // 画布右侧席位把「正在发言」的席位提到首位。
  const orderedMembers = soft
    ? [...spec.members].sort(
        (a, b) =>
          Number(state.memberStatus[b.id] === "working") - Number(state.memberStatus[a.id] === "working"),
      )
    : spec.members;

  return (
    <div className="council-run">
      <div className="council-run__head">
        <div className="council-frame council-frame--wide" style={chairInk}>
          <div className="council-run__head-row">
            <button type="button" className="council-back" onClick={onBack}>
              <ChevronLeft size={14} /> {t("council.run.back")}
            </button>
            <div className="council-run__title">
              <strong>{spec.title}</strong>
              {soft && <span className="council-run__requests">{t("council.soft.requests", { n: requestsValue })}</span>}
              <span className={phaseBadgeClass(state.phase)}>
                {phaseLabel(state.phase)}
                {state.round > 1 ? ` · ${t("council.run.roundBadge", { n: state.round })}` : ""}
              </span>
              {detail.live && (
                <span className={`council-badge council-badge--live${running ? " is-pulse" : ""}`}>
                  {t("council.run.live")}
                </span>
              )}
            </div>
            <div className="council-run__controls">
              {state.phase === "paused" && (
                <button type="button" className="council-btn" onClick={() => control("resume")}>
                  <Play size={13} /> {t("council.run.resume")}
                </button>
              )}
              {running && (
                <button type="button" className="council-btn" onClick={() => control("pause")}>
                  <Pause size={13} /> {t("council.run.pause")}
                </button>
              )}
              {!isTerminalPhase(state.phase) && (
                <button type="button" className="council-btn council-btn--danger" onClick={() => control("cancel")}>
                  <CircleStop size={13} /> {t("council.run.cancel")}
                </button>
              )}
            </div>
          </div>
          <PhaseRail phase={state.phase} pausedFrom={state.pausedFrom} mode={spec.mode} />
        </div>
      </div>

      <div className="council-frame council-frame--wide">
        {state.error && <div className="council-warn council-warn--error">{state.error}</div>}

        {state.pendingApproval && state.phase === "awaiting_approval" && (
          <CouncilAttentionCard ref={attentionRef} pending={state.pendingApproval} onResolve={resolveAttention} />
        )}

        <div className="council-run__members">
          {soft && (
            <div className="council-run__table">
              <TableMark seats={spec.members.length} size="lg" />
              <span className="council-run__round">{t("council.run.roundBadge", { n: state.round })}</span>
            </div>
          )}
          {orderedMembers.map((member) => {
            const status = state.memberStatus[member.id];
            const working = status === "working";
            return (
              <div
                key={member.id}
                className={`council-member-chip${working ? " is-working" : ""}${member.isChair ? " is-chair" : ""}`}
                style={agentInkStyle(memberAgentId(member.model))}
              >
                <span className="council-member-chip__name">
                  {`${member.displayName}${soft && member.isChair ? ` · ${t("council.setup.memberChair")}` : ""}`}
                </span>
                {member.isChair && !soft ? <span className="council-member-chip__chair">{t("council.setup.memberChair")}</span> : null}
                <span className="council-member-chip__model">
                  {member.model}
                  {soft ? null : ` · ${tierLabel(member.tier)}`}
                </span>
                <span className="council-member-chip__status">
                  {soft ? softMemberStatus(status) : memberStatusText(status)}
                </span>
              </div>
            );
          })}
          <div className="council-budget">
            <div className="council-kv">
              <span>{t("v2council.budget.requests")}</span>
              <b className={budgetPct >= 80 ? "is-warn" : undefined}>{requestsValue}</b>
            </div>
            <div className="council-kv">
              <span>{t("v2council.budget.tokens")}</span>
              <b>{tokensValue}</b>
            </div>
            <div className="council-kv">
              <span>{t("v2council.budget.wallclock")}</span>
              <b>{wallclockValue}</b>
            </div>
          </div>
        </div>

        {state.tasks.length > 0 && (
          <section className="council-tasks">
            <h3 className="council-tgroup__title">{t("council.run.tasksTitle", { count: state.tasks.length })}</h3>
            {state.tasks.map((task) => (
              <div key={task.stepId} className="council-task">
                <span className="council-task__id">{task.stepId}</span>
                <span className="council-task__title">{task.title}</span>
                <span className={`council-task__status council-task__status--${typeof task.status === "string" ? task.status : "failed"}`}>
                  {taskStatusLabel(task.status)}
                </span>
                {task.changes.length > 0 && (
                  <span className="council-task__changes" title={task.changes.join(" · ")}>
                    {t("council.run.taskFiles", { count: task.changes.length })}
                  </span>
                )}
              </div>
            ))}
          </section>
        )}

        {plan && (
          <CouncilPlanView
            plan={plan}
            phase={state.phase}
            onApprove={control}
            planRef={planRef}
          />
        )}

        <div className="council-timeline">
          {groups.map((group) => (
            <section key={group.key} className="council-tgroup">
              <h3 className="council-tgroup__title">{group.title}</h3>
              {group.messages.map((msg) => (
                <CouncilMessageCard
                  key={msg.messageId}
                  msg={msg}
                  spec={spec}
                  arriving={arriving.has(msg.messageId)}
                  working={state.memberStatus[msg.from] === "working"}
                />
              ))}
            </section>
          ))}
          {messages.length === 0 && (
            <div className="council-empty council-empty--quiet">
              <TableMark seats={spec.members.length} size="sm" />
              <p>{t("council.run.timelineEmpty")}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function softRelativeTime(timestamp: number, working?: boolean): string {
  if (working) return tr("council.soft.speakingNow");
  const mins = Math.max(1, Math.round((Date.now() - timestamp) / 60_000));
  return tr("common.minutesAgo", { n: mins });
}

function CouncilMessageCard(props: { msg: CouncilMessage; spec: RunDetail["spec"]; arriving?: boolean; working?: boolean }) {
  const { msg, spec, arriving, working } = props;
  const soft = useSoftStyle();
  const isSystem = msg.from === "system";
  const kind = msg.kind as CouncilMessageKind;
  const verdict = typeof msg.meta?.verdict === "string" ? msg.meta.verdict : "";
  if (isSystem || kind === "status") {
    return (
      <div className={`council-msg council-msg--system${arriving ? " is-arriving" : ""}`}>
        <span>{msg.content}</span>
      </div>
    );
  }
  const endorseClass =
    kind === "endorsement" ? (verdict === "reject" ? " is-reject" : verdict === "endorse" ? " is-endorse" : "") : "";
  return (
    <article
      className={`council-msg${arriving ? " is-arriving" : ""}${soft && working ? " is-live" : ""}${endorseClass}`}
      style={agentInkStyle(memberAgentId(memberModelLabel(spec.members, msg.from)))}
    >
      <header className="council-msg__head">
        <span className="council-msg__author">{memberLabel(spec.members, msg.from)}</span>
        <span className="council-msg__model">
          {soft ? memberModelLabel(spec.members, msg.from).split(" · ").pop() : memberModelLabel(spec.members, msg.from)}
        </span>
        <span className="council-msg__kind">{kindLabel(kind)}</span>
        <span className="council-msg__time">
          {soft ? softRelativeTime(msg.timestamp, working) : new Date(msg.timestamp).toLocaleTimeString()}
        </span>
      </header>
      <div className="council-msg__body">
        <MarkdownBody text={msg.content} />
      </div>
      {soft && typeof msg.meta?.replyLabel === "string" && (
        <div className="council-msg__reply">{msg.meta.replyLabel}</div>
      )}
    </article>
  );
}

// ---------------------------------------------------------------------------
// 计划视图(Plan Gate)
// ---------------------------------------------------------------------------

function CouncilPlanView(props: {
  plan: NonNullable<RunDetail["plan"]>;
  phase: RunPhase;
  onApprove: (action: "accept" | "reject") => void;
  planRef: RefObject<HTMLElement>;
}) {
  const { plan, phase, onApprove, planRef } = props;
  const t = useT();
  const gating = phase === "plan_ready";
  return (
    <section ref={planRef} className={`council-plan${gating ? " is-gate" : ""}`}>
      {gating && <p className="council-plan__banner">{t("council.run.planReady")}</p>}
      <header className="council-plan__head">
        <h3>{t("council.plan.title")}</h3>
        {!gating && <span className="council-badge council-badge--done">{phaseLabel(phase)}</span>}
      </header>
      <p className="council-plan__summary">{plan.summary}</p>
      <ol className="council-plan__steps">
        {plan.steps.map((step) => (
          <li key={step.id} className="council-plan__step">
            <div className="council-plan__step-title">
              <span className="council-plan__step-id">{step.id}</span>
              <strong>{step.title}</strong>
              {step.dependsOn.length > 0 && <span className="council-plan__dep">{t("council.plan.dependsOn", { deps: step.dependsOn.join(", ") })}</span>}
            </div>
            <div className="council-plan__step-detail">{step.detail}</div>
            <div className="council-plan__step-acceptance">{t("council.plan.acceptance", { text: step.acceptance })}</div>
          </li>
        ))}
      </ol>
      {plan.openQuestions.length > 0 && (
        <div className="council-plan__section">
          <h4>{t("council.plan.openQuestions")}</h4>
          <ul>
            {plan.openQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.verification.length > 0 && (
        <div className="council-plan__section">
          <h4>{t("council.plan.verification")}</h4>
          <ul className="council-plan__verify">
            {plan.verification.map((v, i) => (
              <li key={i}>
                <code>{v}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {gating && (
        <footer className="council-plan__gate">
          <span className="council-plan__gate-hint">{t("v2council.plan.gateHint")}</span>
          <div className="council-plan__actions">
            <button type="button" className="council-btn" onClick={() => onApprove("reject")}>
              {t("council.plan.reconsider")}
            </button>
            <button type="button" className="council-btn council-btn--primary" onClick={() => onApprove("accept")}>
              {t("council.plan.accept")}
            </button>
          </div>
        </footer>
      )}
    </section>
  );
}

/// Attention 门(DSH 式「需要人的事浮出来」):验证阶段检出破坏性
/// 命令后停靠等裁决。批准 = 真执行;拒绝 = 拦截失败进修复回路。
function CouncilAttentionCard(props: {
  ref?: RefObject<HTMLElement>;
  pending: PendingApproval;
  onResolve: (approve: boolean, note?: string) => void;
}) {
  const { ref, pending, onResolve } = props;
  const t = useT();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const resolve = async (approve: boolean) => {
    setBusy(true);
    try {
      await onResolve(approve, note.trim() || undefined);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section ref={ref} className="council-attention" role="alert">
      <header className="council-attention__head">
        <ShieldAlert size={16} aria-hidden />
        <h3>{t("council.attention.title", { count: pending.commands.length })}</h3>
      </header>
      <p className="council-attention__desc">{t("council.attention.desc")}</p>
      <ul className="council-attention__commands">
        {pending.commands.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <textarea
        className="council-attention__note"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder={t("council.attention.notePlaceholder")}
        rows={2}
      />
      <div className="council-attention__actions">
        <button type="button" className="council-btn" disabled={busy} onClick={() => resolve(false)}>
          {t("council.attention.reject")}
        </button>
        <button type="button" className="council-btn council-btn--danger" disabled={busy} onClick={() => resolve(true)}>
          {t("council.attention.approve")}
        </button>
      </div>
    </section>
  );
}
