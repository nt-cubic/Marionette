import { useState } from "react";
import { Pause, Play, Plus, UserRound, X } from "lucide-react";
import { useT } from "../lib/i18n";
import { SoftPerson, useSoftStyle } from "./soft/softIcons";
import type { StaffDisplayState } from "../lib/staffStatus";
import { staffRowClock } from "../lib/staffUi";

export type StaffRosterState = StaffDisplayState;

export interface StaffRosterItem {
  staffId: string;
  sessionId?: string | null;
  agentId?: string;
  name: string;
  title: string;
  displayState: StaffRosterState;
  primaryTaskTitle?: string | null;
  taskCount?: number;
  dueCommitmentCount?: number;
  waitingReason?: string | null;
  paused?: boolean;
  /** 「等你 · N」：需要人处理的任务数（审批 / 提问 / 失败 / 中断 / 卡死）。 */
  pendingCount?: number;
  /** 还没被看到的交付数。 */
  unreadDeliveredCount?: number;
  /** 最近一次活动（毫秒）；账本没有就不显示时间。 */
  lastEventAt?: number | null;
}

type StaffRosterProps = {
  staff: StaffRosterItem[];
  activeSessionId?: string | null;
  paused?: boolean;
  onSelect: (staff: StaffRosterItem) => void;
  onHire: () => void;
  onTogglePause?: () => void;
};

const STATE_LABEL: Record<StaffRosterState, string> = {
  waiting_user: "staff.stateWaiting",
  failed: "staff.stateFailed",
  interrupted: "staff.stateInterrupted",
  running: "staff.stateRunning",
  thinking: "staff.stateThinking",
  idle: "staff.stateIdle",
};

/**
 * Persistent people-first roster above projects/chat.
 *
 * This is a projection: state comes from tasks/commitments and never becomes
 * its own persisted truth. Long-lived staff rows stay even when worker cards
 * are gone, and ordinary progress never reorders a row. The tail answers
 * "who needs me": 等你 first, then unread deliveries, then the last activity.
 */
export function StaffRoster({
  staff,
  activeSessionId,
  paused = false,
  onSelect,
  onHire,
  onTogglePause,
}: StaffRosterProps) {
  const t = useT();
  const soft = useSoftStyle();
  const [hideIntro, setHideIntro] = useState(() => {
    try { return localStorage.getItem("marionette.staffIntro.dismissed") === "1"; }
    catch { return false; }
  });
  const hasPausableWork = staff.some(
    (member) =>
      member.paused ||
      member.displayState !== "idle" ||
      (member.taskCount ?? 0) > 0 ||
      (member.dueCommitmentCount ?? 0) > 0,
  );
  return (
    <div className="staff-roster" aria-label={t("staff.rosterAria")}>
      <div className="shelf-group staff-roster__head">
        <span className="shelf-group__label">{t("staff.group")}</span>
        <div className="staff-roster__actions">
          {onTogglePause && (paused || hasPausableWork) ? (
            <button
              className={"staff-roster__pause" + (paused ? " is-paused" : "")}
              type="button"
              title={paused ? t("staff.resumeAll") : t("staff.pauseAll")}
              aria-label={paused ? t("staff.resumeAll") : t("staff.pauseAll")}
              onClick={onTogglePause}
            >
              {paused ? <Play size={11} /> : <Pause size={11} />}
            </button>
          ) : null}
          {(staff.length > 0 || hideIntro) && (
            <button
              className="shelf-group__add"
              type="button"
              title={t("staff.hire")}
              aria-label={t("staff.hire")}
              onClick={onHire}
            >
              <Plus size={12} />
            </button>
          )}
        </div>
      </div>

      {staff.length === 0 ? (
        !hideIntro && <div className="staff-intro">
          <button className="staff-intro__add" type="button" onClick={onHire}
            title={t("shelf.staffTitle") + " · " + t("shelf.staffHint")}>
            <Plus size={13} aria-hidden />{t("shelf.addStaff")}
          </button>
          <button className="staff-intro__hide" type="button" title={t("shelf.hideStaffHint")}
            aria-label={t("shelf.hideStaffHint")} onClick={() => {
              setHideIntro(true);
              try { localStorage.setItem("marionette.staffIntro.dismissed", "1"); } catch { /* session only */ }
            }}><X size={13} aria-hidden /></button>
        </div>
      ) : (
        staff.map((member) => {
          const active = Boolean(member.sessionId && member.sessionId === activeSessionId);
          const dueCommitmentCount = Math.max(0, member.dueCommitmentCount ?? 0);
          const pendingCount = Math.max(0, member.pendingCount ?? 0);
          const unreadDelivered = Math.max(0, member.unreadDeliveredCount ?? 0);
          const clock = staffRowClock(member.lastEventAt);
          const pendingLabel = t("staff.pendingShort", { n: pendingCount });
          const stateLabel = t(STATE_LABEL[member.displayState] as never);
          // 行位永远按注册表顺序；名字之外的信息都进悬停提示。
          const title = [
            member.name,
            member.title,
            stateLabel,
            member.primaryTaskTitle,
            dueCommitmentCount ? t("staff.commitmentsDueShort", { n: dueCommitmentCount }) : null,
            pendingCount ? pendingLabel : null,
            unreadDelivered ? t("staff.unreadDeliveriesShort", { n: unreadDelivered }) : null,
            clock ? t("staff.lastActivityAt", { time: clock }) : null,
          ]
            .filter(Boolean)
            .join(" · ");
          const className =
            "staff-row is-" +
            member.displayState +
            (active ? " is-active" : "") +
            (member.paused ? " is-paused" : "");
          return (
            <button
              key={member.staffId}
              className={className}
              type="button"
              title={title}
              onClick={() => onSelect(member)}
            >
              <span className="staff-row__avatar" aria-hidden>
                {soft ? <SoftPerson /> : <UserRound size={13} />}
              </span>
              <span className="staff-row__content">
                <span className="staff-row__name">
                  <strong>{member.name}</strong>
                </span>
              </span>
              <span className="staff-row__tail">
                {dueCommitmentCount > 0 ? (
                  <span
                    className="staff-row__due"
                    title={t("staff.commitmentsDueShort", { n: dueCommitmentCount })}
                  >
                    {dueCommitmentCount}
                  </span>
                ) : null}
                {pendingCount > 0 ? (
                  <span className="staff-row__pending">{pendingLabel}</span>
                ) : unreadDelivered > 0 ? (
                  <span className="staff-row__unread">{unreadDelivered}</span>
                ) : null}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}
