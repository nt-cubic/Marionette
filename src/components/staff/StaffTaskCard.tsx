import { useId, useState, type ReactNode } from "react";
import { ArrowUpRight, FileText, Play, Square } from "lucide-react";
import type { ChiefTask } from "../../lib/api";
import { agentInkStyle } from "../../lib/agentInk";
import { useT } from "../../lib/i18n";
import {
  STAFF_PHASE_LABEL_KEY,
  staffDeliverablePath,
  staffTaskActions,
  staffTaskEventAt,
  staffTaskPhase,
} from "../../lib/staffWorkbench";

/** 首屏的权限说明：这位员工能碰的一个项目与它的权限档（账本里的 `remoteMode`）。 */
export type StaffProjectAccess = {
  projectId: string;
  mode: "read_only" | "approve_writes" | "write_preauthorized" | "blocked";
};

/** 员工聊天需要的宿主能力：任务账本行、动作回调与首屏说明。全部可选。 */
export type StaffChatWork = {
  /** 这位员工名下的任务（账本行）；卡片的活状态按 taskId 从这里查。 */
  tasks: readonly ChiefTask[];
  projectName?: (projectId: string) => string | null;
  onOpen?: (task: ChiefTask) => void;
  onReview?: (task: ChiefTask) => void;
  onStop?: (task: ChiefTask) => void | Promise<void>;
  onResume?: (task: ChiefTask) => void | Promise<void>;
  onOpenDeliverable?: (task: ChiefTask) => void;
  /** 首屏示例：把一句话填进输入框（不自动发送）。 */
  onExample?: (text: string) => void;
  projects?: readonly StaffProjectAccess[];
  onEditProfile?: () => void;
};

const PROJECT_MODE_LABEL_KEY: Record<StaffProjectAccess["mode"], string> = {
  read_only: "staff.projectModeReadOnly",
  approve_writes: "staff.projectModeApproveWrites",
  write_preauthorized: "staff.projectModePreauthorized",
  blocked: "chief.remoteBlocked",
};

function clockAt(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/**
 * 员工聊天里的工作卡：账本行的渲染期投影。同一张卡跟着任务从「已接单」
 * 走到交付或失败，永远只有一个（key 按 taskId）。状态只写在文字上；左边条
 * 是 worker 这个 agent 的身份色，与回复卡同一根。
 */
export function StaffTaskCard({
  task,
  projectName,
  onOpen,
  onReview,
  onStop,
  onResume,
  onOpenDeliverable,
}: {
  task: ChiefTask;
  projectName?: (projectId: string) => string | null;
  onOpen?: (task: ChiefTask) => void;
  onReview?: (task: ChiefTask) => void;
  onStop?: (task: ChiefTask) => void | Promise<void>;
  onResume?: (task: ChiefTask) => void | Promise<void>;
  onOpenDeliverable?: (task: ChiefTask) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState<"stop" | "resume" | null>(null);
  const goalId = useId();
  const phase = staffTaskPhase(task);
  const actions = staffTaskActions(task);
  const needsReply = phase === "waiting" && task.waitingReason === "question";
  const stateLabel = needsReply ? t("staff.wait.question") : t(STAFF_PHASE_LABEL_KEY[phase] as never);
  const lastEventAt = staffTaskEventAt(task);
  const lastSummary = task.lastSummary?.trim() ?? "";
  const project = task.projectId ? (projectName?.(task.projectId) ?? task.projectId) : "";

  const run = async (kind: "stop" | "resume") => {
    setBusy(kind);
    try {
      if (kind === "stop") await onStop?.(task);
      else await onResume?.(task);
    } finally {
      setBusy(null);
    }
  };

  // 一行结论：等你就说在等什么，失败就说为什么，其余给最近进展。
  let note: ReactNode = null;
  if (phase === "waiting") {
    note = lastSummary || (needsReply ? null : t("staff.task.waitingGeneric"));
  } else if (phase === "failed") {
    note = task.error?.trim() || lastSummary || t("staff.task.failedGeneric");
  } else if (phase === "delivered") {
    note = lastSummary || null;
  } else if (phase === "interrupted") {
    note = (
      <>
        {lastSummary || t("staff.task.interruptedGeneric")}
        <span className="staff-task-card__hint">{t("staff.task.resumeHint")}</span>
      </>
    );
  } else if (lastEventAt) {
    note = t("staff.task.progressAt", { time: clockAt(lastEventAt) });
  }

  const goal = task.goal.trim();
  const deliverable = phase === "delivered" ? staffDeliverablePath(task) : null;

  return (
    <article
      className={`staff-task-card is-${phase}`}
      style={agentInkStyle(task.agentId)}
      aria-label={t("staff.task.cardAria", { title: task.title, state: stateLabel })}
    >
      <header className="staff-task-card__head">
        <strong className="staff-task-card__title" title={task.title}>
          {task.title}
        </strong>
        <span className="staff-task-card__state">{stateLabel}</span>
      </header>
      {(project || deliverable) && (
        <div className="staff-task-card__meta">
          {project && <span>{project}</span>}
          {deliverable && <span title={deliverable}>{deliverable}</span>}
        </div>
      )}
      {note && <div className={`staff-task-card__note${phase === "failed" ? " is-error" : ""}`}>{note}</div>}
      {goal && (
        <details className="staff-task-card__goal">
          <summary>{t("staff.task.goal")}</summary>
          <p id={goalId}>{goal}</p>
        </details>
      )}
      {actions.length > 0 && (
        <div className="staff-task-card__actions" role="group" aria-label={t("staff.task.actionsAria")}>
          {actions.includes("review") && onReview && (
            <button type="button" className="pill-action is-primary" onClick={() => onReview(task)}>
              <ArrowUpRight size={12} />
              {t(needsReply ? "staff.task.reply" : "staff.task.review")}
            </button>
          )}
          {actions.includes("resume") && onResume && (
            <button
              type="button"
              className="pill-action is-primary"
              disabled={busy !== null}
              onClick={() => void run("resume")}
            >
              <Play size={12} />
              {t("staff.task.resume")}
            </button>
          )}
          {actions.includes("deliverable") && deliverable && onOpenDeliverable && (
            <button
              type="button"
              className="pill-action is-primary"
              title={deliverable}
              onClick={() => onOpenDeliverable(task)}
            >
              <FileText size={12} />
              {t("staff.task.deliverable")}
            </button>
          )}
          {actions.includes("open") && onOpen && (
            <button type="button" className="pill-action" onClick={() => onOpen(task)}>
              {t("staff.task.open")}
            </button>
          )}
          {actions.includes("stop") && onStop && (
            <button
              type="button"
              className="pill-action"
              disabled={busy !== null}
              onClick={() => void run("stop")}
            >
              <Square size={12} />
              {busy === "stop" ? t("staff.task.stopping") : t("staff.task.stop")}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/** 「试试这个」一行：用户发出第一条消息之前一直留着（员工开场白之后也还在）。 */
export function StaffChatStarter({
  work,
  compact,
}: {
  work: StaffChatWork;
  /** 员工已经说过开场白：收成一行，不再是整块空态。 */
  compact?: boolean;
}) {
  const t = useT();
  const projects = (work.projects ?? []).filter((project) => project.mode !== "blocked");
  const example = t("staff.example");
  return (
    <div className={compact ? "staff-chat-starter is-compact" : "staff-chat-starter"}>
      <button
        type="button"
        className={compact ? "staff-chat-starter__example is-compact" : "staff-chat-starter__example"}
        disabled={!work.onExample}
        onClick={() => work.onExample?.(example)}
      >
        <span className="staff-chat-starter__label">{t("staff.exampleLabel")}</span>
        <span className="staff-chat-starter__text">{example}</span>
      </button>
      {projects.length > 0 && (
        <ul className="staff-chat-starter__projects" aria-label={t("staff.projectAccessAria")}>
          {projects.map((project) => (
            <li key={project.projectId}>
              <span>{work.projectName?.(project.projectId) ?? project.projectId}</span>
              <span className="staff-chat-starter__mode">
                {t(PROJECT_MODE_LABEL_KEY[project.mode] as never)}
                {project.mode === "write_preauthorized" && (
                  <span className="staff-chat-starter__mode-note">{t("staff.projectModeSameAsApprove")}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {projects.length === 0 && work.onEditProfile && (
        <p className="staff-chat-starter__empty">
          {t("staff.starterNoProjects")}
          <button type="button" className="pill-action" onClick={work.onEditProfile}>
            {t("staff.edit")}
          </button>
        </p>
      )}
    </div>
  );
}
