/**
 * 员工交付的已读时刻（localStorage，按员工）。只喂两处：「未读交付」计数与
 * 「最近交付」的保留。它不是业务状态——删掉最坏的结果是未读数重算。
 */

type StorageLike = Pick<Storage, "getItem" | "setItem">;

const keyFor = (staffId: string): string => `marionette-staff-read:${staffId}`;

function storageOrNull(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function staffReadAt(staffId: string, storage?: StorageLike | null): number {
  const store = storageOrNull(storage);
  if (!store) return 0;
  const at = Number(store.getItem(keyFor(staffId)));
  return Number.isFinite(at) && at > 0 ? at : 0;
}

/** 已读只前进不后退；写不进去（配额 / 隐私模式）就当没读过。 */
export function markStaffRead(staffId: string, at: number, storage?: StorageLike | null): number {
  const store = storageOrNull(storage);
  if (!store || !Number.isFinite(at)) return 0;
  const previous = staffReadAt(staffId, store);
  const next = Math.max(previous, Math.floor(at));
  if (next !== previous) {
    try {
      store.setItem(keyFor(staffId), String(next));
    } catch {
      return previous;
    }
  }
  return next;
}
