/**
 * 三种「等你答复」的卡：权限（permission/prompt）、提问（question/prompt）、计划批准（plan/approval，
 * 以及带计划正文的权限请求）。卡的状态、ACP 事件怎么开卡收卡、用户点按钮怎么回 agent，全在这里。
 *
 * 规矩（改之前先读）：
 * - **卡同时进对话流**：开卡的同时 upsert 一条 prompt 事件（转录里留记录），答复 / 超时 / 别处已答
 *   （Telegram）都 patch 同一条；只关卡不 patch 会让转录里的卡永远显示「待答」。
 * - **超时与「别处已答」只收同一个 requestId 的卡**：同会话后来的新卡不能被旧请求的超时关掉。
 * - **提问的附件走后续消息，不进答案 schema**（P1-2）：答完后 `sendQuestionAttachmentFollowUp`，
 *   回合槽还被这一回合占着，所以通常排进队列，回合边界投递。
 * - **计划「要求修改」**：Grok 保持 plan 模式但丢弃回复里的反馈，所以把修改意见另发一条 prompt（400ms 后）。
 * - **会话换进程 / 进程退出时收掉它的卡**（`dropPromptCardsForSession`）：旧进程的请求不能再答。
 * - 卡的开合不抢焦点之外的东西：抢焦点（`stealFocusForPrompt`）由调用方决定，员工 worker 不抢主窗。
 *
 * 回归：`npx tsx scripts/verify-permission-plan.mts`。
 */
import { useCallback, useMemo } from "react";
import { usePromptQueue } from "./usePromptQueue";
import type { AskQuestionPrompt } from "../components/AskQuestionCard";
import type { PermissionPrompt } from "../components/PermissionDialog";
import type { PlanApprovalPrompt } from "../components/PlanApprovalCard";
import { respondAcpPermission, respondAcpPlanApproval, respondAcpQuestion, sendAcpPrompt, type PlanApprovalDecision } from "../lib/api";
import { parseAskQuestionPrompt } from "../lib/askQuestion";
import { cancelScheduledDesktopNotify } from "../lib/desktopNotify";
import { t } from "../lib/i18n";
import {
  askPromptEvent,
  patchPromptEvent,
  planDecisionLabel,
  planPromptEvent,
  upsertPromptEvent,
} from "../lib/interactionEvents";
import { extractPermissionPlanMarkdown } from "../lib/permissionPlan";
import { sendQuestionAttachmentFollowUp, type QuestionAttachmentFollowUp } from "../lib/questionAttachments";
import type { AcpEvent, SessionEvent } from "../lib/types";

type PushDebug = (entry: {
  sessionId?: string;
  level?: "info" | "warn" | "error";
  source: string;
  summary: string;
  detail?: string;
}) => void;

type UpdateSessionEvents = (
  sessionId: string,
  fn: (current: SessionEvent[]) => SessionEvent[],
  opts?: { publish?: boolean },
) => SessionEvent[];

export type PromptCardSetters = {
  setPermissionPrompt: (prompt: PermissionPrompt) => void;
  setAskPrompt: (prompt: AskQuestionPrompt) => void;
  setPlanApproval: (prompt: PlanApprovalPrompt) => void;
  dismissPrompts: (sessionId: string, requestId?: string) => void;
};

/** 会话换进程 / 进程退出：它的卡属于旧进程，收掉（不答复）。 */
export function dropPromptCardsForSession(
  cards: PromptCardSetters,
  sessionId: string,
) {
  cards.dismissPrompts(sessionId);
}

/**
 * ACP 事件里与卡有关的六种：`permission/prompt|timeout|resolved`、`question/*`、`plan/*`。
 * 其它事件直接忽略。由收件箱的事件处理调用（App.tsx `handleAcpEvent`）。
 */
export function applyPromptEvent(
  payload: AcpEvent,
  { setPermissionPrompt, setAskPrompt, setPlanApproval, dismissPrompts }: PromptCardSetters,
  {
    updateSessionEvents,
    stealFocusForPrompt,
    pushDebug,
  }: {
    updateSessionEvents: UpdateSessionEvents;
    stealFocusForPrompt: (sessionId: string) => void;
    pushDebug: PushDebug;
  },
) {
  // ACP permission prompt (P1-D) — not auto-allowed.
  if (payload.method === "permission/prompt" && payload.data && typeof payload.data === "object") {
    const data = payload.data as Record<string, unknown>;
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    if (requestId) {
      const rawOptions = Array.isArray(data.options) ? data.options : [];
      const options = rawOptions
        .map((opt) => {
          if (!opt || typeof opt !== "object") return null;
          const o = opt as Record<string, unknown>;
          const optionId = typeof o.optionId === "string" ? o.optionId : "";
          if (!optionId) return null;
          return {
            optionId,
            name: typeof o.name === "string" ? o.name : optionId,
            kind: typeof o.kind === "string" ? o.kind : "",
          };
        })
        .filter((o): o is NonNullable<typeof o> => o != null);
      const title = typeof data.title === "string" ? data.title : "Permission required";
      const detail = typeof data.detail === "string" ? data.detail : null;
      const planMarkdown = extractPermissionPlanMarkdown({
        title,
        detail,
        options,
        params: data.params,
        planMarkdown: data.planMarkdown ?? data.plan_markdown,
      });
      if (planMarkdown) {
        setPlanApproval({
          requestId,
          sessionId: payload.sessionId,
          planMarkdown,
          title,
          permissionOptions: options,
        });
        updateSessionEvents(
          payload.sessionId,
          (current) =>
            upsertPromptEvent(
              current,
              planPromptEvent({
                sessionId: payload.sessionId,
                requestId,
                source: "permission",
                title,
                planMarkdown,
                options,
              }),
            ),
          { publish: true },
        );
      } else {
        setPermissionPrompt({
          requestId,
          sessionId: payload.sessionId,
          title,
          detail,
          planMarkdown,
          options,
        });
      }
      stealFocusForPrompt(payload.sessionId);
      cancelScheduledDesktopNotify(payload.sessionId);
    }
  }
  // resolved = 另一个面（Telegram 按钮）已解答；与本窗口的点击、超时一样收卡片。
  if (payload.method === "permission/timeout" || payload.method === "permission/resolved") {
    const data = payload.data as { requestId?: string } | null;
    const requestId = data?.requestId;
    const timedOut = payload.method === "permission/timeout";
    if (requestId) {
      dismissPrompts(payload.sessionId, requestId);
      updateSessionEvents(
        payload.sessionId,
        (current) =>
          patchPromptEvent(current, requestId, {
            status: timedOut ? "timeout" : "answered",
            decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
          }),
        { publish: true },
      );
    }
  }

  // Grok `_x.ai/ask_user_question` → interactive choice card
  if (payload.method === "question/prompt" && payload.data) {
    const parsed = parseAskQuestionPrompt(payload.sessionId, payload.data);
    if (parsed) {
      setAskPrompt(parsed);
      updateSessionEvents(
        payload.sessionId,
        (current) => upsertPromptEvent(current, askPromptEvent(parsed)),
        { publish: true },
      );
      stealFocusForPrompt(payload.sessionId);
      // Receipt on disk: an ask that never reaches the screen is otherwise
      // invisible in dev.log (Rust only logs that it emitted the request).
      pushDebug({
        sessionId: payload.sessionId,
        level: "info",
        source: "question",
        summary: `ask card ready · ${parsed.questions.length} question(s)`,
        detail: parsed.requestId,
      });
      cancelScheduledDesktopNotify(payload.sessionId);
    } else {
      pushDebug({
        sessionId: payload.sessionId,
        level: "warn",
        source: "question",
        summary: "question/prompt arrived but did not parse — no card shown",
        detail: JSON.stringify(payload.data).slice(0, 800),
      });
    }
  }
  if (payload.method === "question/timeout" || payload.method === "question/resolved") {
    const data = payload.data as { requestId?: string } | null;
    const requestId = data?.requestId;
    const timedOut = payload.method === "question/timeout";
    if (requestId) {
      dismissPrompts(payload.sessionId, requestId);
      updateSessionEvents(
        payload.sessionId,
        (current) =>
          patchPromptEvent(current, requestId, {
            status: timedOut ? "timeout" : "answered",
            decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
          }),
        { publish: true },
      );
    }
  }

  // Grok `_x.ai/exit_plan_mode` → plan approval card (Codeg wire format)
  if (payload.method === "plan/approval" && payload.data && typeof payload.data === "object") {
    const data = payload.data as Record<string, unknown>;
    const requestId = typeof data.requestId === "string" ? data.requestId : "";
    if (requestId) {
      const planMarkdown =
        typeof data.planMarkdown === "string"
          ? data.planMarkdown
          : typeof data.plan_markdown === "string"
            ? data.plan_markdown
            : "";
      setPlanApproval({
        requestId,
        sessionId: payload.sessionId,
        toolCallId:
          typeof data.toolCallId === "string"
            ? data.toolCallId
            : typeof data.tool_call_id === "string"
              ? data.tool_call_id
              : null,
        planMarkdown,
      });
      updateSessionEvents(
        payload.sessionId,
        (current) =>
          upsertPromptEvent(
            current,
            planPromptEvent({
              sessionId: payload.sessionId,
              requestId,
              source: "plan_approval",
              planMarkdown,
            }),
          ),
        { publish: true },
      );
      stealFocusForPrompt(payload.sessionId);
      cancelScheduledDesktopNotify(payload.sessionId);
    }
  }
  if (payload.method === "plan/timeout" || payload.method === "plan/resolved") {
    const data = payload.data as { requestId?: string } | null;
    const requestId = data?.requestId;
    const timedOut = payload.method === "plan/timeout";
    if (requestId) {
      dismissPrompts(payload.sessionId, requestId);
      updateSessionEvents(
        payload.sessionId,
        (current) =>
          patchPromptEvent(current, requestId, {
            status: timedOut ? "timeout" : "answered",
            decisionLabel: timedOut ? t("app.timedOut") : t("app.answeredElsewhere"),
          }),
        { publish: true },
      );
    }
  }
}

export function usePromptCards(deps: { pushDebug: PushDebug; updateSessionEvents: UpdateSessionEvents }) {
  const { pushDebug, updateSessionEvents } = deps;
  const {
    items: permissions, show: setPermissionPrompt, dismiss: dismissPermission, prioritize: prioritizePermission,
    begin: beginPermission, accepted: acceptedPermission, finish: finishPermission,
  } = usePromptQueue<PermissionPrompt>();
  const {
    items: questions, show: setAskPrompt, dismiss: dismissAsk, prioritize: prioritizeAsk,
    begin: beginAsk, accepted: acceptedAsk, finish: finishAsk,
  } = usePromptQueue<AskQuestionPrompt>();
  const {
    items: plans, show: setPlanApproval, dismiss: dismissPlan, prioritize: prioritizePlan,
    begin: beginPlanApproval, accepted: acceptedPlan, finish: finishPlanApproval,
  } = usePromptQueue<PlanApprovalPrompt>();
  const dismissPrompts = useCallback((sessionId: string, requestId?: string) => {
    dismissPermission(sessionId, requestId);
    dismissAsk(sessionId, requestId);
    dismissPlan(sessionId, requestId);
  }, [dismissPermission, dismissAsk, dismissPlan]);

  const prioritizePrompt = useCallback((sessionId: string, requestId: string) => {
    prioritizePermission(sessionId, requestId);
    prioritizeAsk(sessionId, requestId);
    prioritizePlan(sessionId, requestId);
  }, [prioritizePermission, prioritizeAsk, prioritizePlan]);

  const permissionPrompt = permissions[0]?.prompt ?? null;
  const attention = useMemo(() => [
    ...permissions.map(({ prompt }) => ({ sessionId: prompt.sessionId, kind: "permission" as const, title: prompt.title })),
    ...questions.map(({ prompt }) => ({ sessionId: prompt.sessionId, kind: "ask" as const })),
    ...plans.map(({ prompt }) => ({ sessionId: prompt.sessionId, kind: "plan" as const })),
  ], [permissions, questions, plans]);
  const handlePermissionChoose = useCallback(async (optionId: string) => {
    if (!permissionPrompt || !beginPermission(permissionPrompt)) return;
    const requestId = permissionPrompt.requestId;
    const sessionId = permissionPrompt.sessionId;
    try {
      await respondAcpPermission(requestId, optionId);
      pushDebug({
        sessionId,
        level: "info",
        source: "permission",
        summary: `permission ${optionId}`,
        detail: permissionPrompt.title,
      });
      acceptedPermission(permissionPrompt);
    } catch (error) {
      pushDebug({
        sessionId,
        level: "error",
        source: "permission",
        summary: "respond permission failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      finishPermission(permissionPrompt);
    }
  }, [permissionPrompt, beginPermission, acceptedPermission, finishPermission, pushDebug]);

  const handleAskSubmit = useCallback(
    async (
      askPrompt: AskQuestionPrompt | null,
      answers: { question: string; selected: string[] }[],
      followUp?: QuestionAttachmentFollowUp,
    ) => {
      if (!askPrompt || !beginAsk(askPrompt)) return;
      const requestId = askPrompt.requestId;
      const sessionId = askPrompt.sessionId;
      try {
        await respondAcpQuestion(requestId, answers, false);
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: "answered",
              answers,
            }),
          { publish: true },
        );
        acceptedAsk(askPrompt);
        pushDebug({
          sessionId,
          level: "info",
          source: "question",
          summary: `answered ${answers.length} question(s)`,
        });
        // P1-2: attachments ride beside the answer, never inside the answer
        // schema. The ACP slot is still held by the answered turn, so this
        // normally lands in the queue; the turn/complete boundary delivers it.
        const delivery = await sendQuestionAttachmentFollowUp(sessionId, followUp);
        if (delivery !== "skipped") {
          pushDebug({
            sessionId,
            level: "info",
            source: "question",
            summary:
              delivery === "sent"
                ? "attachment follow-up sent"
                : "attachment follow-up queued for the turn boundary",
          });
        }
      } catch (error) {
        pushDebug({
          sessionId,
          level: "error",
          source: "question",
          summary: "respond question failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        finishAsk(askPrompt);
      }
    },
    [beginAsk, acceptedAsk, finishAsk, pushDebug, updateSessionEvents],
  );

  const handleAskDecline = useCallback(async (askPrompt: AskQuestionPrompt | null) => {
    if (!askPrompt || !beginAsk(askPrompt)) return;
    const requestId = askPrompt.requestId;
    const sessionId = askPrompt.sessionId;
    try {
      await respondAcpQuestion(requestId, [], true);
      updateSessionEvents(
        sessionId,
        (current) =>
          patchPromptEvent(current, requestId, {
            status: "declined",
          }),
        { publish: true },
      );
      acceptedAsk(askPrompt);
    } catch (error) {
      pushDebug({
        sessionId,
        level: "error",
        source: "question",
        summary: "decline question failed",
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      finishAsk(askPrompt);
    }
  }, [beginAsk, acceptedAsk, finishAsk, pushDebug, updateSessionEvents]);

  /**
   * Resolve Grok exit_plan_mode. For `request_changes`, Grok keeps plan mode
   * but discards reply feedback — mirror Codeg/TUI by also sending notes as a
   * follow-up user prompt so the agent revises the plan.
   */
  const handlePlanApproval = useCallback(
    async (planApproval: PlanApprovalPrompt | null, decision: PlanApprovalDecision, feedback?: string) => {
      if (!planApproval || !beginPlanApproval(planApproval)) return;
      const requestId = planApproval.requestId;
      const sessionId = planApproval.sessionId;
      try {
        await respondAcpPlanApproval(
          requestId,
          decision,
          feedback ?? null,
        );
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: decision === "abandon" ? "declined" : "answered",
              decision,
              decisionLabel: planDecisionLabel(decision),
              ...(feedback?.trim() ? { feedback: feedback.trim() } : {}),
            }),
          { publish: true },
        );
        pushDebug({
          sessionId,
          level: "info",
          source: "plan",
          summary: `plan approval: ${decision}`,
          detail: feedback?.trim() || undefined,
        });
        acceptedPlan(planApproval);

        if (decision === "request_changes" && feedback?.trim()) {
          const sid = sessionId;
          const notes = feedback.trim();
          // Small delay so the keep_planning turn can settle before the next prompt.
          window.setTimeout(() => {
            void sendAcpPrompt(sid, notes, [])
              .then(() => {
                pushDebug({
                  sessionId: sid,
                  level: "info",
                  source: "plan",
                  summary: "sent plan revision notes as follow-up prompt",
                });
              })
              .catch((error) => {
                pushDebug({
                  sessionId: sid,
                  level: "warn",
                  source: "plan",
                  summary: "follow-up revision prompt failed — paste notes manually",
                  detail: error instanceof Error ? error.message : String(error),
                });
              });
          }, 400);
        }
      } catch (error) {
        pushDebug({
          sessionId: planApproval.sessionId,
          level: "error",
          source: "plan",
          summary: "respond plan approval failed",
          detail: error instanceof Error ? error.message : String(error),
        });
        throw error;
      } finally {
        finishPlanApproval(planApproval);
      }
    },
    [beginPlanApproval, acceptedPlan, finishPlanApproval, pushDebug, updateSessionEvents],
  );

  const handlePlanPermissionChoose = useCallback(
    async (planApproval: PlanApprovalPrompt | null, optionId: string) => {
      if (!planApproval || !beginPlanApproval(planApproval)) return;
      const requestId = planApproval.requestId;
      const sessionId = planApproval.sessionId;
      const option = (planApproval.permissionOptions ?? []).find((o) => o.optionId === optionId);
      try {
        await respondAcpPermission(requestId, optionId);
        updateSessionEvents(
          sessionId,
          (current) =>
            patchPromptEvent(current, requestId, {
              status: "answered",
              decision: optionId,
              decisionLabel: planDecisionLabel(optionId, planApproval.permissionOptions),
            }),
          { publish: true },
        );
        acceptedPlan(planApproval);
        pushDebug({
          sessionId,
          level: "info",
          source: "permission",
          summary: `plan permission ${optionId}`,
          detail: option?.name || planApproval.title,
        });
      } catch (error) {
        pushDebug({
          sessionId,
          level: "error",
          source: "permission",
          summary: "respond plan permission failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      } finally {
        finishPlanApproval(planApproval);
      }
    },
    [beginPlanApproval, acceptedPlan, finishPlanApproval, pushDebug, updateSessionEvents],
  );

  return {
    permissions,
    questions,
    plans,
    attention,
    prioritizePrompt,
    dismissPrompts,
    permissionPrompt,
    setPermissionPrompt,
    setAskPrompt,
    setPlanApproval,
    handlePermissionChoose,
    handleAskSubmit,
    handleAskDecline,
    handlePlanApproval,
    handlePlanPermissionChoose,
  };
}
