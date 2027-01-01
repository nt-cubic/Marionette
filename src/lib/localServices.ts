import { normalizeLoopbackService, scanDevServerUrls } from "./devServer";
import type { AcpTerminalOutput, AcpTerminalRow } from "./api";

export type LocalService = {
  origin: string;
  sessionId: string;
  terminalId: string;
  startedAtMs: number;
  inactive?: { state: "unknown" | "unreachable"; since: number };
};

export function serviceKey(service: LocalService) {
  return JSON.stringify([service.sessionId, service.terminalId, service.startedAtMs, service.origin]);
}

function ownerKey(row: Pick<AcpTerminalRow, "sessionId" | "terminalId">) {
  return JSON.stringify([row.sessionId, row.terminalId]);
}

/** Probe only URLs reported by live terminals; retain tail-truncated claims until
 * their owning terminal exits, is reused, or the loopback probe fails. */
export async function discoverLocalServices(
  outputs: AcpTerminalOutput[], terminals: AcpTerminalRow[], previous: LocalService[],
  probe: (url: string) => Promise<boolean>,
): Promise<LocalService[]> {
  const live = new Map(terminals.filter(row => row.running).map(row => [ownerKey(row), row]));
  const candidates = new Map<string, LocalService>();
  const add = (item: LocalService) => {
    const owner = live.get(ownerKey(item));
    if (!owner || owner.sessionId !== item.sessionId || owner.startedAtMs !== item.startedAtMs) return;
    const normalized = normalizeLoopbackService(item.origin);
    if (!normalized) return;
    const safe = { sessionId: item.sessionId, terminalId: item.terminalId,
      startedAtMs: item.startedAtMs, origin: normalized.origin };
    candidates.set(serviceKey(safe), safe);
  };
  previous.forEach(add);
  for (const output of outputs) {
    const owner = live.get(ownerKey(output));
    if (!output.running || !owner || owner.sessionId !== output.sessionId) continue;
    for (const found of scanDevServerUrls(output.output, output.terminalId, output.sessionId)) {
      add({ origin: found.origin, terminalId: found.terminalId, sessionId: found.sessionId, startedAtMs: owner.startedAtMs });
    }
  }
  const valid: LocalService[] = [];
  for (const item of candidates.values()) {
    if (await probe(item.origin).catch(() => false)) valid.push(item);
  }
  return valid;
}

export function servicesForSession(services: LocalService[], terminals: AcpTerminalRow[], sessionId: string) {
  const live = new Set(terminals.filter(row => row.running && row.sessionId === sessionId)
    .map(row => JSON.stringify([row.terminalId, row.startedAtMs])));
  const unique = new Map<string, LocalService>();
  for (const item of services) {
    if (!item.inactive && item.sessionId === sessionId && live.has(JSON.stringify([item.terminalId, item.startedAtMs]))) {
      unique.set(item.origin, item);
    }
  }
  return [...unique.values()];
}

/** Keep an explanation for a previously live address briefly. A failed read
 * must not silently erase it or leave a clickable, unverified destination. */
export async function reviewLocalServices(
  outputs: AcpTerminalOutput[] | null,
  terminals: AcpTerminalRow[],
  previous: LocalService[],
  probe: (url: string) => Promise<boolean>,
  now = Date.now(),
): Promise<LocalService[]> {
  const failed = new Set<string>();
  const result = outputs ? await discoverLocalServices(outputs, terminals, previous, async url => {
    try {
      return await probe(url);
    } catch {
      failed.add(url);
      return false;
    }
  }) : [];
  const live = new Set(result.map(serviceKey));
  const owners = new Map(terminals.map(row => [ownerKey(row), row]));
  for (const old of previous) {
    if (live.has(serviceKey(old))) continue;
    const owner = owners.get(ownerKey(old));
    // A recycled terminal id has no right to the earlier command's address.
    if (owner && owner.startedAtMs !== old.startedAtMs) continue;
    const since = old.inactive?.since ?? now;
    if (now - since >= 30_000) continue;
    const unknown = !outputs || (owner?.running && failed.has(old.origin));
    result.push({ ...old, inactive: { state: unknown ? "unknown" : "unreachable", since } });
  }
  return result;
}

export function serviceRowsForSession(
  services: LocalService[], terminals: AcpTerminalRow[], sessionId: string, uncertain: boolean,
) {
  const active = servicesForSession(services, terminals, sessionId);
  const rows = new Map(active.map(row => [row.origin, row]));
  for (const row of services) {
    if (row.sessionId !== sessionId || rows.has(row.origin)) continue;
    if (terminals.some(t => t.terminalId === row.terminalId && t.sessionId === sessionId &&
        t.startedAtMs !== row.startedAtMs)) continue;
    rows.set(row.origin, { ...row, inactive: row.inactive ?? { state: "unreachable", since: 0 } });
  }
  return [...rows.values()].map(row => uncertain
    ? { ...row, inactive: { state: "unknown" as const, since: 0 } } : row);
}
