/** Serialize shelf order writes and reject stale failure-recovery reads. */
export function createProjectOrderWriter<T extends { id: string }>(env: {
  save: (ids: string[]) => Promise<unknown>;
  read: () => Promise<T[]>;
  restore: (merge: (current: T[]) => T[]) => void;
  failed: () => void;
}) {
  let generation = 0;
  let pending: { generation: number; ids: string[] } | undefined;
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (pending) {
        const request = pending;
        pending = undefined;
        try {
          await env.save(request.ids);
        } catch {
          if (generation !== request.generation) continue;
          env.failed();
          try {
            const rows = await env.read();
            if (generation !== request.generation) continue;
            const order = new Map(rows.map((row, index) => [row.id, index]));
            env.restore(current => {
              if (generation !== request.generation) return current;
              // Only reorder live records: never revive a removed project or
              // replace metadata that changed while the read was in flight.
              return current.map((row, index) => ({ row, index }))
                .sort((a, b) => (order.get(a.row.id) ?? rows.length + a.index)
                  - (order.get(b.row.id) ?? rows.length + b.index))
                .map(entry => entry.row);
            });
          } catch {
            // The optimistic in-memory list is the last usable view.
          }
        }
      }
    } finally {
      running = false;
    }
  }

  return (ids: string[]) => {
    pending = { generation: ++generation, ids: [...ids] };
    void drain();
  };
}
