import type { ImageAttachment } from "./imageAttachments";
import type { PreparedSend } from "./links";
import type { ReviewRoute } from "./reviewTargets";

/** Keep the actual chip selection, including model source and @ targets,
 * through waits, scheduled dispatch, restarts and window handovers. */
export type ComposerChipSnapshot = {
  reviewRoute?: ReviewRoute;
  promptTargets?: import("./delegate").SubagentMentionBinding[];
  filePaths?: string[];
  modeId?: string | null;
  modeLabel?: string | null;
  modelId?: string | null;
  modelLabel?: string | null;
  providerLabel?: string | null;
  effortId?: string | null;
  effort?: number | null;
  effortLabel?: string | null;
};

export type QueuedSend = {
  id: string;
  agentId?: string;
  composed: string;
  imageAttachments: ImageAttachment[];
  composerSnap?: ComposerChipSnapshot;
  /** Original editor text and chip positions, independent of the rendered prompt. */
  retryDraft?: import("./promptDraft").PromptDraftPayload;
  /** Kept visible until the user explicitly chooses Send now or Remove. */
  paused?: "expired" | "interrupted" | "restored" | "history" | "failed" | "uncertain";
  remote?: boolean;
  waitForTurn?: boolean;
  keepScroll?: boolean;
  relay?: PreparedSend;
};
export type ScheduledSend = QueuedSend & { atMs: number };
type Stored = { pending: QueuedSend[]; scheduled: ScheduledSend[]; sending?: QueuedSend };
export type DeliveryTicket = {
  id: string;
  retryDraft?: QueuedSend["retryDraft"];
  /** An explicit refusal is different from losing the acknowledgement. */
  failure?: "history" | "uncertain";
};

const prefix = "marionette-send-queue-v2:";
const legacyPending = "marionette-queued-sends";
const legacyScheduled = "marionette-scheduled-sends";

function decodeList(items: unknown): QueuedSend[] {
  if (!Array.isArray(items)) throw Error("invalid message list");
  return items.map((row, i) => {
    if (!row || typeof row.composed !== "string" ||
        (row.imageAttachments != null && !Array.isArray(row.imageAttachments)) ||
        (row.relay != null && (typeof row.relay.wire !== "string" || !row.relay.relay?.fromSessionId))) {
      throw Error("invalid queued message");
    }
    return { ...row, id: row.id || "legacy-" + i, imageAttachments: row.imageAttachments ?? [] };
  });
}

function decode(raw: string | null): Stored {
  if (!raw) return { pending: [], scheduled: [] };
  const data = JSON.parse(raw);
  const pending = decodeList(data.pending);
  const scheduled = decodeList(data.scheduled) as ScheduledSend[];
  if (!scheduled.every(row => Number.isFinite(row.atMs) && Number.isFinite(new Date(row.atMs).getTime()))) throw Error("invalid scheduled time");
  const sending = data.sending == null ? undefined : decodeList([data.sending])[0];
  return { pending, scheduled: scheduled.sort((a,b) => a.atMs - b.atMs), sending };
}

type Fault = "queue.saveFailed" | "queue.otherWindow" | "queue.invalid";

/**
 * Each conversation has its own key. Rewriting a single global map from each
 * window would both revive cancelled sends and erase other conversations.
 * Keep object identity locally so a pending relay can still notify its sender.
 */
export class SendQueues {
  readonly pending = new Map<string, QueuedSend[]>();
  readonly scheduled = new Map<string, ScheduledSend[]>();
  private readonly known = new Map<string, string>();
  private readonly sending = new Map<string, QueuedSend>();
  private readonly recovering = new Set<string>();

  constructor(
    private readonly changed: () => void,
    private readonly fault: (key: Fault) => void,
    private readonly saved?: () => void,
  ) {}

  private replace(sid: string, raw: string | null) {
    const { pending, scheduled, sending } = decode(raw);
    if (sending) this.sending.set(sid, sending);
    else this.sending.delete(sid);
    if (pending.length) this.pending.set(sid, pending);
    else this.pending.delete(sid);
    if (scheduled.length) this.scheduled.set(sid, scheduled);
    else this.scheduled.delete(sid);
    if (raw) this.known.set(sid, raw);
    else this.known.delete(sid);
    this.changed();
  }

  private sync(sid: string) {
    const raw = localStorage.getItem(prefix + sid);
    if (raw === (this.known.get(sid) ?? null)) return true;
    this.replace(sid, raw);
    return false;
  }

  private migrate() {
    // No v1 key is removed until all conversations have been written. A
    // restarted migration always keeps the newer per-session value.
    const a = localStorage.getItem(legacyPending), b = localStorage.getItem(legacyScheduled);
    if (!a && !b) return;
    const queued = JSON.parse(a ?? "{}"), scheduled = JSON.parse(b ?? "{}");
    for (const id of new Set([...Object.keys(queued), ...Object.keys(scheduled)])) {
      if (!id || localStorage.getItem(prefix + id) !== null) continue;
      const next = decode(JSON.stringify({ pending: queued[id] ?? [], scheduled: scheduled[id] ?? [] }));
      if (next.pending.length || next.scheduled.length) localStorage.setItem(prefix + id, JSON.stringify(next));
    }
    localStorage.removeItem(legacyPending);
    localStorage.removeItem(legacyScheduled);
  }

  pause(sid: string) {
    const pending = this.pending.get(sid);
    if (!pending?.some(item => !item.paused)) return;
    for (const item of pending) item.paused ??= "interrupted";
    this.persist(sid);
  }

  /** A cold launch has no live turn to wait behind. Do not spend a new
   * request on an expired timer or treat a stored relay as a direct prompt. */
  recover(started: number) {
    for (const sid of new Set([...this.pending.keys(), ...this.scheduled.keys()])) {
      const pending = this.pending.get(sid) ?? [];
      const scheduled = this.scheduled.get(sid) ?? [];
      const late = scheduled.filter(item => item.atMs <= started);
      if (!late.length && !pending.some(item => !item.paused)) continue;
      for (const item of pending) item.paused ??= "restored";
      for (const item of late) pending.push({ ...item, paused: "expired" });
      this.pending.set(sid, pending);
      const later = scheduled.filter(item => item.atMs > started);
      if (later.length) this.scheduled.set(sid, later);
      else this.scheduled.delete(sid);
      this.persist(sid);
    }
  }

  first(sid: string) {
    return this.pending.get(sid)?.find(item => !item.paused);
  }

  connect(main: boolean) {
    const reload = (sid: string) => {
      try {
        this.sync(sid);
        if (this.sending.has(sid) && navigator.locks) this.recoverDelivery(sid);
      } catch { this.fault("queue.invalid"); }
    };
    const refresh = () => {
      try {
        const ids = new Set(this.known.keys());
        for (let i = 0; i < localStorage.length; ++i) {
          const key = localStorage.key(i);
          if (key?.startsWith(prefix)) ids.add(key.slice(prefix.length));
        }
        ids.forEach(reload);
      } catch { this.fault("queue.saveFailed"); }
    };
    const update = (event: StorageEvent) => {
      if (event.key === null) refresh();
      else if (event.key.startsWith(prefix)) reload(event.key.slice(prefix.length));
    };
    window.addEventListener("storage", update);
    try { this.migrate(); } catch { this.fault("queue.invalid"); }
    refresh();
    // sessionStorage belongs to this webview. A reload during a long run
    // keeps its marker. New tear-offs never reset the main window's queue.
    if (main) {
      let fresh = true;
      try {
        fresh = !sessionStorage.getItem("marionette-queue-started");
        sessionStorage.setItem("marionette-queue-started", "1");
      } catch { /* an unavailable store must not cause an overdue dispatch */ }
      if (fresh) {
        this.recover(performance.timeOrigin);
        if (!navigator.locks) for (const sid of this.sending.keys()) this.recoverDelivery(sid);
      }
    }
    return () => window.removeEventListener("storage", update);
  }

  hasDelivery(sid: string) {
    return this.sending.has(sid) || this.recovering.has(sid);
  }

  /** Called only after the host has removed the conversation. */
  forget(sid: string) {
    this.pending.delete(sid);
    this.scheduled.delete(sid);
    this.sending.delete(sid);
    this.known.delete(sid);
    try {
      localStorage.removeItem(prefix + sid);
      this.saved?.();
    } catch {
      this.fault("queue.saveFailed");
    }
    this.changed();
  }

  /** Commit synchronously before clearing the draft or sending a wire payload.
   * A failed write leaves the previous copy in charge. */
  persist(sid: string): boolean {
    try {
      if (!this.sync(sid)) {
        this.fault("queue.otherWindow");
        return false;
      }
      const pending = this.pending.get(sid) ?? [], scheduled = this.scheduled.get(sid) ?? [];
      const sending = this.sending.get(sid);
      if (pending.length || scheduled.length || sending) {
        const raw = JSON.stringify({ pending, scheduled, sending });
        localStorage.setItem(prefix + sid, raw);
        this.known.set(sid, raw);
      } else {
        localStorage.removeItem(prefix + sid);
        this.known.delete(sid);
      }
      this.changed();
      this.saved?.();
      return true;
    } catch {
      this.replace(sid, this.known.get(sid) ?? null);
      this.fault("queue.saveFailed");
      return false;
    }
  }

  /** Keep the claim durable until the receiving agent accepts the message.
   * Web Locks span the acknowledgement. A replacement window waits here,
   * then sees either a completed receipt or a claim left by a dead owner. */
  private async locked(sid: string, work: () => Promise<void>) {
    try {
      if (navigator.locks) await navigator.locks.request(prefix + sid, work);
      else await work();
    } catch {
      this.fault("queue.invalid");
    }
  }

  private recoverDelivery(sid: string) {
    if (this.recovering.has(sid)) return;
    this.recovering.add(sid);
    void this.locked(sid, async () => {
      this.sync(sid);
      const interrupted = this.sending.get(sid);
      if (interrupted) this.finish(sid, interrupted, "uncertain");
    }).finally(() => this.recovering.delete(sid));
  }

  private finish(sid: string, item: QueuedSend, paused?: QueuedSend["paused"]) {
    this.sync(sid);
    if (this.sending.get(sid)?.id !== item.id) return;
    this.sending.delete(sid);
    const list = this.pending.get(sid) ?? [];
    // A busy agent may have moved this exact request back into pending.
    // Never add a second copy on an intervening reload.
    if (paused && !list.some(other => other.id === item.id)) {
      this.pending.set(sid, [{ ...item, paused }, ...list]);
    }
    this.persist(sid);
  }

  async deliver<K extends "pending" | "scheduled">(
    sid: string, kind: K, id: string, active: () => boolean,
    send: (item: Stored[K][number], ticket: DeliveryTicket) => Promise<unknown>,
  ) {
    await this.locked(sid, async () => {
      this.sync(sid);
      if (!active() || this.sending.has(sid)) return;
      const items = this[kind].get(sid);
      const index = items?.findIndex(item => item.id === id) ?? -1;
      if (!items || index < 0 || (kind === "pending" && this.first(sid)?.id !== id)) return;
      const item = items.splice(index, 1)[0] as Stored[K][number];
      if (!items.length) this[kind].delete(sid);
      this.sending.set(sid, item);
      if (!this.persist(sid)) return;

      const ticket: DeliveryTicket = { id, retryDraft: item.retryDraft };
      // A rejected relay has its own delivery receipt and must be restaged
      // from the original conversation, never as a local plain-text prompt.
      let failure: QueuedSend["paused"];
      try {
        const accepted = await send(item, ticket);
        if (accepted === false) failure = ticket.failure ?? (item.relay ? undefined : "failed");
      } catch {
        failure = "uncertain";
      }
      this.finish(sid, item, failure);
    });
  }
}
