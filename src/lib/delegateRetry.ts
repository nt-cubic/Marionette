import { expandAcpConfigAttempts } from "./acpSupplements";
import type { CapabilitySnapshot, SessionEvent } from "./types";

/** User-initiated retries of older subtask cards. Agent-owned tasks have their
 * own backend queue and must never be dispatched through this one. */
export type RetryTarget = {
  parentId: string;
  projectId: string;
  sourceId: string;
  agentId: string;
  agentLabel: string;
  modelId?: string;
  prompt: string;
};
export type RetryJob = RetryTarget & { ticket: string };

export class DelegateRetries {
  readonly queued = new Map<string, RetryJob[]>();
  private readonly active = new Map<string, RetryJob>();
  private readonly sources = new Set<string>();

  constructor(private readonly limit = 2) {}

  enqueue(target: RetryTarget): RetryJob | null {
    if (this.sources.has(target.sourceId)) return null;
    const job = { ...target, ticket: "queued-" + crypto.randomUUID() };
    const pending = this.queued.get(job.parentId) ?? [];
    pending.push(job);
    this.queued.set(job.parentId, pending);
    this.sources.add(job.sourceId);
    return job;
  }

  /** Reserve before the first await, so rapid clicks never oversubscribe. */
  take(parentId: string): RetryJob | undefined {
    const pending = this.queued.get(parentId);
    if (!pending?.length) return;
    let count = 0;
    for (const job of this.active.values()) {
      if (job.parentId === parentId && ++count >= this.limit) return;
    }
    const job = pending.shift()!;
    if (!pending.length) this.queued.delete(parentId);
    this.active.set(job.ticket, job);
    return job;
  }

  /** A cancellation can arrive while createChildSession is in flight. */
  bind(job: RetryJob, childId: string): boolean {
    if (!this.active.delete(job.ticket)) return false;
    this.active.set(childId, job);
    return true;
  }

  release(id: string): RetryJob | undefined {
    let job = this.active.get(id);
    if (job) {
      this.active.delete(id);
    } else if (id.startsWith("queued-")) {
      for (const [parent, pending] of this.queued) {
        const index = pending.findIndex(next => next.ticket === id);
        if (index < 0) continue;
        [job] = pending.splice(index, 1);
        if (!pending.length) this.queued.delete(parent);
        break;
      }
    }
    if (job) this.sources.delete(job.sourceId);
    return job;
  }
}

export function retryCard(job: RetryJob, childSessionId = job.ticket): SessionEvent {
  return {
    type: "subtask_started", sessionId: job.parentId, childSessionId,
    agentId: job.agentId, agentLabel: job.agentLabel, modelId: job.modelId,
    prompt: job.prompt, createdAt: new Date().toISOString(),
  };
}

/** Keep the original card until a real session is assigned, then replace it
 * in-place. An orphaned "queued" start would count as running forever. */
export function bindRetryCard(events: SessionEvent[], job: RetryJob, childId: string): SessionEvent[] {
  const index = events.findIndex(e => e.type === "subtask_started" && e.childSessionId === job.ticket);
  const next = events.slice();
  next[index < 0 ? next.length : index] = retryCard(job, childId);
  return next;
}

/** The old retry path starts a new ACP process. Never prompt the process's
 * default model after the user requested a different one. */
export async function applyRetryModel(
  target: Pick<RetryTarget, "agentId" | "modelId">,
  caps: CapabilitySnapshot | null,
  update: (patch: Record<string, unknown>) => Promise<unknown>,
  active: () => boolean,
): Promise<boolean> {
  if (!target.modelId || target.modelId === caps?.currentModel) return active();
  if (!caps || !target.modelId.trim()) return false;
  for (const attempt of expandAcpConfigAttempts(target.agentId, { model: target.modelId }, caps)) {
    if (!active()) return false;
    try {
      await update(attempt);
      return active();
    } catch {
      // Adapters can expose the same model under a second config id.
    }
  }
  return false;
}
