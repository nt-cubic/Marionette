import { useCallback, useEffect, useRef, useState } from "react";
import {
  chiefStaffMemory, chiefStaffMemoryForget, chiefStaffMemoryResolveProposal,
  chiefStaffMemoryWrite, type StaffMemorySnapshot,
} from "../../lib/api";

type Layer = "pinned" | "state";
type Draft = { base: string; text: string };
type Drafts = Partial<Record<Layer, Draft>>;
type Operation = "read" | "save" | "forget" | "resolve";

// StaffSection is keyed by staffId. Keep drafts in this instance only, including
// while the profile is collapsed. Never cache private notes in browser storage.
export function useStaffNotes(staffId: string, open: boolean) {
  const [memory, setMemory] = useState<StaffMemorySnapshot | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [layer, setLayer] = useState<Layer>("pinned");
  const [pending, setPending] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const busy = useRef(false);

  // Only one operation can publish a snapshot. In particular, reopening
  // during a save must not start a second read that races with its result.
  const run = useCallback(async (op: Operation, action: () => ReturnType<typeof chiefStaffMemory>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(op);
    setError("");
    try {
      const next = await action();
      if (next) {
        setMemory(next);
        setDrafts(previous => {
          const kept = { ...previous };
          for (const key of ["pinned", "state"] as const) {
            if (kept[key]?.text === next[key]) delete kept[key];
          }
          return kept;
        });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      // A stale write is refused in Rust. Fetch the current version
      // for review without discarding either local draft.
      if (op !== "read") {
        const latest = await chiefStaffMemory(staffId).catch(() => null);
        if (latest) setMemory(latest);
      }
    } finally {
      setPending(null);
      busy.current = false;
    }
  }, [staffId]);

  const reload = useCallback(() => run("read", () => chiefStaffMemory(staffId)), [run, staffId]);
  useEffect(() => { if (open) void reload(); }, [open, reload]);

  const saved = memory?.[layer] ?? "";
  const draft = drafts[layer];
  const cleared = memory?.index?.tombstones?.some(row => row.target === layer + ".md") ?? false;
  const conflict = !!draft && !cleared && saved !== draft.base && saved !== draft.text;
  const update = (text: string, reviewed = false) => {
    if (busy.current || !memory) return;
    setDrafts(previous => {
      const next = { ...previous };
      if (text === saved) delete next[layer];
      else next[layer] = { text, base: reviewed ? saved : previous[layer]?.base ?? saved };
      return next;
    });
    if (reviewed) setError("");
  };
  return {
    memory, pending, error, reload, drafts, layer, setLayer, saved, draft, cleared, conflict, update,
    save: () => {
      if (!draft || conflict || cleared) return;
      return run("save", () => chiefStaffMemoryWrite(staffId, layer, draft.text, draft.base));
    },
    forget: () => run("forget", async () => {
      await chiefStaffMemoryForget(staffId);
      setDrafts({});
      setMemory(null);
      return chiefStaffMemory(staffId);
    }),
    resolve: (id: string, accept: boolean, target: Layer = "state") =>
      run("resolve", () => chiefStaffMemoryResolveProposal(staffId, id, accept, target)),
  };
}
