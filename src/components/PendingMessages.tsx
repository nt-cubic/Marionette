import { ChevronDown, Clock3, GripVertical, ListOrdered, Pencil, X } from "lucide-react";
import { memo, useState } from "react";
import { useLocale, useT } from "../lib/i18n";
import { compactDate, calendarDay } from "../lib/localDates";
import { navigationPrompt } from "../lib/promptPresentation";
import type { QueuedSend, ScheduledSend } from "../lib/sendQueues";
import type { Session } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

type Props = {
  revision: number;
  session: Session;
  agent: string;
  pending: QueuedSend[];
  scheduled: ScheduledSend[];
  send: (sid: string, index: number) => void;
  edit: (sid: string, id: string) => void;
  remove: (sid: string, index: number) => void;
  reorder: (sid: string, from: number, to: number) => void;
  clear: (sid: string) => void;
  cancel: (sid: string, id?: string) => void;
};
const dragType = "application/x-marionette-message";

function Summary({ item, agent, scheduled, move }: {
  item: QueuedSend;
  agent: string;
  scheduled: boolean;
  move?: (by: number) => void;
}) {
  const t = useT();
  const [open, expand] = useState(false);
  const snap = item.composerSnap;
  const target = [agent, snap?.modelLabel || snap?.modelId, snap?.modeLabel].filter(Boolean).join(" · ");
  const text = navigationPrompt({ text: item.composed, attachments: item.imageAttachments, promptTargets: snap?.promptTargets });
  return <button type="button" className="queued-strip__preview"
    aria-expanded={open} onClick={() => expand(v => !v)}
    title={move ? t("queue.reorder") : target}
    aria-keyshortcuts={move ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
    onKeyDown={event => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        expand(false);
      }
      if (!move || !event.altKey || !["ArrowUp","ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      move(event.key === "ArrowUp" ? -1 : 1);
      const row = event.currentTarget;
      requestAnimationFrame(() => {
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest" });
      });
    }}>
    {!scheduled && move && <GripVertical size={13} aria-hidden />}
    <span className="queued-strip__body">
      <span className="queued-strip__summary">{text}</span>
      {open && <span className="queued-strip__detail">
        {target}
        {item.relay && <span>{t("queue.from", { name: item.relay.relay.fromLabel })}</span>}
        {item.imageAttachments.map(image => <span key={image.id}>{image.name}</span>)}
      </span>}
    </span>
    <ChevronDown size={12} aria-hidden />
  </button>;
}

export const PendingMessages = memo(function PendingMessages({ session, agent, pending, scheduled, send, edit, remove, reorder, clear, cancel }: Props) {
  const t = useT();
  const locale = useLocale();
  const sid = session.id;
  const [verifyId, setVerifyId] = useState<string | null>(null);
  const verify = pending.find(item => item.id === verifyId && item.paused === "uncertain");
  const now = new Date();
  const at = (ms: number) => {
    const time = new Date(ms);
    const clock = time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return calendarDay(time) === calendarDay(now) ? clock : compactDate(time, now, locale) + " " + clock;
  };
  const label = (item: QueuedSend) => !item.agentId || item.agentId === session.agentId ? agent : item.agentId;
  const running = session.status === "running" || session.status === "starting";
  const movable = pending.length > 1;
  return <div className="queued-strip custom-scrollbar" aria-label={t("queue.pending")} role="region">
    {movable && <div className="queued-strip__head">
      <span>{t("queue.waiting", { n: pending.length })}</span>
      <button type="button" onClick={() => clear(sid)}>{t("queue.clearWaiting")}</button>
    </div>}
    {pending.length > 0 && <ol className="queued-strip__list">
      {pending.map((item, index) => {
        const blocked = !!item.agentId && item.agentId !== session.agentId;
        const held = item.paused && t(item.paused === "expired" ? "queue.expired" :
          item.paused === "history" ? "queue.history" : item.paused === "failed" ? "queue.failed" :
          item.paused === "uncertain" ? "queue.uncertain" :
          item.paused === "interrupted" ? "queue.interrupted" : "queue.restored");
        const uncertain = item.paused === "uncertain";
        const action = uncertain ? t("queue.check") : running ? t("app.sendQueuedNow") : t("app.sendNow");
        return <li key={item.id} className="queued-strip__row" draggable={movable}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(dragType, item.id);
          }}
          onDragOver={event => {
            if (event.dataTransfer.types.includes(dragType)) event.preventDefault();
          }}
          onDrop={event => {
            const from = pending.findIndex(message => message.id === event.dataTransfer.getData(dragType));
            if (!movable || from < 0) return;
            event.preventDefault();
            event.stopPropagation();
            reorder(sid, from, index);
          }}>
          <span className="queued-strip__tag" data-hold={item.paused} title={blocked ? t("queue.changedAgent") : held ||
            t(item.waitForTurn ? "app.queuedWaitTitle" : "app.interjectTitle")}>
            <ListOrdered size={14} aria-hidden />
            {t(blocked ? "queue.paused" : item.paused === "expired" ? "queue.missed" :
              item.paused === "history" ? "queue.waitHistory" : item.paused === "failed" ? "queue.unsent" :
              uncertain ? "queue.verify" : item.paused ? "queue.paused" :
              item.waitForTurn ? "app.queueTagWait" : "app.queueTagInterject")}
          </span>
          <Summary item={item} agent={label(item)} scheduled={false}
            move={movable ? by => reorder(sid, index, index + by) : undefined} />
          {item.paused === "failed" && item.retryDraft && !item.relay && !item.remote &&
          <button type="button" className="queued-strip__edit" title={t("queue.edit")} aria-label={t("queue.edit")}
            onClick={() => edit(sid, item.id)}><Pencil size={13} aria-hidden /></button>}
        <button type="button" disabled={blocked} className="queued-strip__action"
            title={action} aria-label={action} onClick={() => uncertain ? setVerifyId(item.id) : send(sid, index)}>
            {t(uncertain ? "queue.verifyAction" : "app.sendNow")}
          </button>
          <button type="button" className="queued-strip__remove" title={t("common.remove")}
            aria-label={t("common.remove")} onClick={() => remove(sid, index)}><X size={14} aria-hidden /></button>
        </li>;
      })}
    </ol>}
    {scheduled.length > 1 && <div className="queued-strip__head">
      <span>{t("queue.later", { n: scheduled.length })}</span>
      <button type="button" onClick={() => cancel(sid)}>{t("queue.clearLater")}</button>
    </div>}
    {scheduled.length > 0 && <ol className="queued-strip__list">
      {scheduled.map(item => {
        const blocked = !!item.agentId && item.agentId !== session.agentId;
        return <li key={item.id} className="queued-strip__row">
          <time className="queued-strip__tag" dateTime={new Date(item.atMs).toISOString()}
            title={blocked ? t("queue.changedAgent") : new Date(item.atMs).toLocaleString(locale)}>
            <Clock3 size={13} aria-hidden />
            {blocked ? t("queue.paused") : at(item.atMs)}
          </time>
          <Summary item={item} agent={label(item)} scheduled />
          <button type="button" className="queued-strip__remove" title={t("app.cancelSchedule")}
            aria-label={t("app.cancelSchedule")} onClick={() => cancel(sid, item.id)}><X size={14} aria-hidden /></button>
        </li>;
      })}
    </ol>}
    {verify && (
      <ConfirmDialog danger={false}
        title={t("queue.check")}
        itemName={navigationPrompt({ text: verify.composed, attachments: verify.imageAttachments,
          promptTargets: verify.composerSnap?.promptTargets }).slice(0, 160)}
        description={t("queue.uncertain")}
        confirmLabel={t("queue.resend")}
        onCancel={() => setVerifyId(null)}
        onConfirm={() => {
          const index = pending.indexOf(verify);
          setVerifyId(null);
          if (index >= 0 && (!verify.agentId || verify.agentId === session.agentId)) send(sid, index);
        }} />
    )}
  </div>;
}, (a,b) => a.revision === b.revision && a.session.id === b.session.id &&
  a.session.status === b.session.status && a.session.agentId === b.session.agentId && a.agent === b.agent);
