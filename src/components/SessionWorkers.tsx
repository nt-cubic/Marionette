import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, ChevronLeft, ChevronRight, ChevronUp, CirclePause, Clock3, Square, X } from "lucide-react";
import { useT } from "../lib/i18n";
import type { BackgroundTaskRow, BackgroundTaskState } from "../lib/backgroundTasks";
import { isWorking, sessionWorkers, stopTarget, validStop } from "../lib/sessionWorkers";
import type { SessionEvent } from "../lib/types";
import { agentDisplayName } from "../lib/agentInk";
import { NineDotSpinner } from "./NineDotSpinner";
import "./SessionWorkers.css";

const labels = {
  running: "tasks.stateRunning", attention: "tasks.stateWaitingUser", queued: "crew.queued",
  done: "tasks.stateCompleted", stopped: "tasks.stateCancelled", failed: "tasks.stateFailed",
} as const;

function Indicator({ state }: { state: BackgroundTaskState }) {
  if (state === "running") return <NineDotSpinner compact orbit />;
  const Shape = state === "done" ? Check : state === "queued" ? Clock3 : state === "stopped" ? CirclePause : AlertCircle;
  return <Shape size={14} aria-hidden />;
}

type FocusSnapshot = {
  element: HTMLElement | null;
  range: Range | null;
  backward: boolean;
  selectionStart: number | null;
  selectionEnd: number | null;
  selectionDirection: "forward" | "backward" | "none" | null;
  scrollTop: number;
  scrollLeft: number;
  windowX: number;
  windowY: number;
};

function captureFocus(): FocusSnapshot {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let range: Range | null = null;
  const selection = window.getSelection();
  if (active && selection?.rangeCount) {
    const candidate = selection.getRangeAt(0);
    if (active.contains(candidate.commonAncestorContainer)) range = candidate.cloneRange();
  }
  const textControl = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
    ? active : null;
  return {
    element: active,
    range,
    backward: !!range && !range.collapsed && selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
    selectionStart: textControl?.selectionStart ?? null,
    selectionEnd: textControl?.selectionEnd ?? null,
    selectionDirection: textControl?.selectionDirection ?? null,
    scrollTop: active?.scrollTop ?? 0,
    scrollLeft: active?.scrollLeft ?? 0,
    windowX: window.scrollX,
    windowY: window.scrollY,
  };
}

function restoreFocus(snapshot: FocusSnapshot | null): boolean {
  const element = snapshot?.element;
  if (!snapshot || !element?.isConnected || element === document.body) return false;
  // Typing is allowed while the list is open. The live selection takes
  // precedence over the one captured when the list was first opened.
  if (document.activeElement === element) return true;
  element.focus({ preventScroll: true });
  element.scrollTop = snapshot.scrollTop;
  element.scrollLeft = snapshot.scrollLeft;
  if (
    (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
    snapshot.selectionStart !== null && snapshot.selectionEnd !== null
  ) {
    element.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd, snapshot.selectionDirection ?? undefined);
  } else if (snapshot.range && element.contains(snapshot.range.commonAncestorContainer)) {
    const selection = window.getSelection();
    const {startContainer, startOffset, endContainer, endOffset} = snapshot.range;
    if (snapshot.backward) selection?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
    else selection?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
  }
  window.scrollTo({ left: snapshot.windowX, top: snapshot.windowY, behavior: "instant" as ScrollBehavior });
  return true;
}

type Props = {
  sessionId: string;
  tasks: readonly BackgroundTaskRow[];
  events: readonly SessionEvent[];
  onOpen: (id: string) => void;
  onCancel: (row: BackgroundTaskRow) => Promise<void>;
};

export const SessionWorkers = memo(function SessionWorkers({ sessionId, tasks, events, onOpen, onCancel }: Props) {
  const t = useT();
  const rows = useMemo(() => sessionWorkers(tasks, sessionId, events), [tasks, sessionId, events]);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<FocusSnapshot | null>(null);
  const openFocusIntent = useRef<"first" | "preserve" | null>(null);
  const focusedRow = useRef<{ key: string; index: number } | null>(null);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== "hidden");
  // Preserve the position of each action while the list is being read.
  const [order, setOrder] = useState<Map<string, number> | null>(null);
  const expanded = order !== null;
  const ordered = order ? [...rows].sort((a, b) =>
    (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size)) : rows;
  function expand(focusFirst = false) {
    if (!returnFocus.current) returnFocus.current = captureFocus();
    openFocusIntent.current = focusFirst ? "first" : "preserve";
    setOrder(new Map(rows.map((row, index) => [row.key, index])));
  }
  const [selected, select] = useState<BackgroundTaskRow | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [dismissed, dismiss] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const returning = useRef("");
  // A stop can finish after the user has already backed out or opened
  // another worker. Only the view that requested it may change on reply.
  const detailVersion = useRef(0);
  const active = rows.filter(row => isWorking(row.state));
  const failed = rows.filter(row => row.state === "failed");
  const failureKey = failed.map(row => row.key + "/" + row.updatedAtMs).join("|");
  const showFailures = failed.length > 0 && dismissed !== failureKey;
  const waiting = active.filter(row => row.state === "attention").length;
  const running = active.filter(row => row.state === "running").length;
  const queued = active.length - running - waiting;
  const state = waiting ? "attention" : showFailures ? "failed" : running ? "running" : queued ? "queued" : "done";
  const summary = [
    waiting && t("crew.attention", { count: waiting }),
    showFailures && t("crew.failed", { count: failed.length }),
    running && t("crew.running", { count: running }),
    queued && t("tasks.queuedCount", { count: queued }),
  ].filter(Boolean).slice(0, 2).join(" · ") || t("crew.finished");
  const current = rows.find(r => r.key === selected?.key);
  const show = !!(active.length || showFailures || expanded);

  function close(restore = true) {
    detailVersion.current++;
    focusedRow.current = null;
    returning.current = "";
    setOrder(null);
    select(null);
    setConfirm(false);
    setError("");
    if (restore) {
      if (!restoreFocus(returnFocus.current)) {
        const focus = active.length || showFailures ? trigger.current
          : root.current?.parentElement?.querySelector<HTMLElement>(".composer__editor");
        focus?.focus({ preventScroll: true });
      }
    }
    returnFocus.current = null;
    openFocusIntent.current = null;
  }
  function back() {
    detailVersion.current++;
    returning.current = selected?.key ?? "";
    select(null);
    setConfirm(false);
    setError("");
  }

  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", updateVisibility);
    return () => document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        (event.type === "pointerdown" || event.target !== returnFocus.current?.element)
      ) {
        close(false);
      }
    };
    const escapeFromReturnTarget = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" || event.isComposing || event.keyCode === 229 ||
        event.target !== returnFocus.current?.element
      ) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escapeFromReturnTarget);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escapeFromReturnTarget);
    };
  }, [expanded, active.length, showFailures]);

  useLayoutEffect(() => {
    const box = panel.current;
    if (!expanded || !box) return;
    const rows = Array.from(box.querySelectorAll<HTMLButtonElement>("[data-worker-key]"));
    const intent = openFocusIntent.current;
    let focus: HTMLButtonElement | null = null;
    if (returning.current) {
      focus = rows.find(b => b.dataset.workerKey === returning.current) ?? rows[0] ?? null;
    } else if (intent === "first") {
      focus = rows[0] ?? box.querySelector("button");
    } else if (intent === "preserve") {
      // A pointer-opened list must not pull focus out of an active composer.
      if (!restoreFocus(returnFocus.current)) trigger.current?.focus({ preventScroll: true });
    } else if (document.activeElement === document.body && focusedRow.current) {
      focus = rows[Math.min(focusedRow.current.index, rows.length - 1)] ?? box.querySelector("button");
    }
    returning.current = "";
    openFocusIntent.current = null;
    if (focus) {
      focus.focus({ preventScroll: true });
      const item = focus.getBoundingClientRect(), bounds = box.getBoundingClientRect();
      if (item.top < bounds.top) box.scrollTop += item.top - bounds.top - 4;
      else if (item.bottom > bounds.bottom) box.scrollTop += item.bottom - bounds.bottom + 4;
    }
  }, [expanded, selected, rows]);

  useLayoutEffect(() => {
    const box = panel.current;
    if (!expanded || !box) return;
    const size = () => {
      const top = root.current?.getBoundingClientRect().top ?? 0;
      box.style.maxHeight = Math.max(56, Math.min(340, top - 52)) + "px";
    };
    size();
    const observer = new ResizeObserver(size);
    if (root.current?.parentElement) observer.observe(root.current.parentElement);
    window.addEventListener("resize", size);
    return () => { observer.disconnect(); window.removeEventListener("resize", size); };
  }, [expanded]);

  useEffect(() => {
    if (!expanded || selected || active.length > 0 || showFailures) return;
    if (panel.current?.contains(document.activeElement)) return;
    close(false);
  }, [expanded, selected, active.length, showFailures]);

  if (!show) return null;

  async function stop() {
    if (!selected || busy) return;
    if (!validStop(selected, rows)) { setError(t("crew.stale")); return; }
    const version = detailVersion.current;
    setBusy(selected.key);
    try {
      await onCancel(selected);
      if (detailVersion.current === version) back();
    } catch (err) {
      if (detailVersion.current === version) setError(err instanceof Error ? err.message : t("workbench.workerControlFailed"));
    } finally { setBusy(""); }
  }
  function detail(row: BackgroundTaskRow, stop: boolean) {
    detailVersion.current++;
    openFocusIntent.current = "first";
    select(row);
    setConfirm(stop);
    setError("");
  }
  return (
    <div
      ref={root}
      className="crew"
      data-page-hidden={!pageVisible || undefined}
      onPointerDownCapture={() => {
        if (!expanded || document.activeElement === returnFocus.current?.element) {
          returnFocus.current = captureFocus();
        }
      }}
      onFocusCapture={(event) => {
        const item = (event.target as HTMLElement).closest<HTMLElement>("[data-worker-key]");
        if (!item?.dataset.workerKey) return;
        const index = ordered.findIndex((row) => row.key === item.dataset.workerKey);
        if (index >= 0) focusedRow.current = { key: item.dataset.workerKey, index };
      }}
      onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && expanded) {
        event.stopPropagation();
        event.preventDefault();
        if (selected) back(); else close();
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      event.stopPropagation();
      if (!expanded) {
        returnFocus.current = captureFocus();
        expand(true);
        return;
      }
      const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>("[data-worker-key]") ?? []);
      if (!buttons.length) return;
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(i + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }}>
      <button
        ref={trigger}
        className="crew__trigger"
        type="button"
        data-state={state}
        onMouseDown={event => {
          // Avoid blurring the editor (and its composition) on a pointer toggle.
          if (event.button === 0 && returnFocus.current?.element?.isContentEditable
              && document.activeElement === returnFocus.current.element) event.preventDefault();
        }}
        aria-label={t("crew.status", { status: summary })} aria-controls={expanded ? id : undefined}
        aria-expanded={expanded} onClick={(event) => {
          if (expanded) close();
          else {
            if (!returnFocus.current) returnFocus.current = captureFocus();
            expand(event.detail === 0);
          }
        }}>
        <Indicator state={state} /><span role="status">{summary}</span><ChevronUp size={13} aria-hidden />
      </button>
      {expanded && <div ref={panel} id={id} className="crew__panel" role="region" aria-label={t("crew.heading")}>
        <header>
          {selected && <button type="button" onClick={back} aria-label={t("crew.back")}><ChevronLeft size={16} /></button>}
          <strong>{selected ? selected.goal || selected.title : t("crew.heading")}</strong>
          <button type="button" aria-label={t("common.close")} onClick={() => close()}><X size={15} /></button>
        </header>
        {!selected ? <>
          {rows.length === 0 && <p>{t("crew.finished")}</p>}
          {ordered.map(row => {
            const name = row.goal || row.title;
            const info = [row.agentId && agentDisplayName(row.agentId), row.detail].filter(Boolean).join(" · ");
            return <div className="crew__row" data-state={row.state} key={row.key}>
              <button type="button" className="crew__item" data-worker-key={row.key} onClick={() => detail(row, false)}>
                <Indicator state={row.state} />
                <span className="crew__name"><strong>{name}</strong>{info && <small>{info}</small>}</span>
                <span className="crew__label">{t(labels[row.state])}</span>
                {!stopTarget(row) && <ChevronRight size={13} aria-hidden />}
              </button>
              {stopTarget(row) && <button type="button" className="crew__stop" disabled={!!busy}
                aria-label={t("crew.stop", { name })} title={t("session.subtaskStop")}
                onClick={() => detail(row, true)}><Square size={12} /></button>}
            </div>;
          })}
          {showFailures && <button className="crew__dismiss" type="button" onClick={() => {
            dismiss(failureKey);
            close();
          }}>{t("crew.dismiss")}</button>}
        </> : <div className="crew__detail">
          {current && <strong data-state={current.state}>{t(labels[current.state])}</strong>}
          <p>{!current ? t("crew.stale") : confirm && validStop(selected, rows)
            ? t("crew.confirm", { name: selected.goal || selected.title })
            : current.detail || current.title}</p>
          {current?.kind === "subagent" && <p>{t("crew.readonly")}</p>}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button type="button" onClick={back}>{t(confirm ? "common.cancel" : "crew.back")}</button>
            {confirm && validStop(selected, rows) && <button className="crew__danger" type="button" onClick={() => void stop()} aria-disabled={!!busy} aria-busy={!!busy}>
              {t(busy ? "crew.stopping" : "session.subtaskStop")}
            </button>}
            {!confirm && current?.workerId && current.kind !== "delegate_queued" && <button type="button" onClick={() => {
              close(false);
              onOpen(current.workerId!);
            }}>{t("session.subtaskOpen")}</button>}
          </footer>
        </div>}
      </div>}
    </div>
  );
});
