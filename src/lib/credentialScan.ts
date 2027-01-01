import { t } from "./i18n";
import type { BridgeEntryView, BridgeScanReport } from "./api";

type AgentScan = { agent: string; entries: BridgeEntryView[]; restricted?: boolean; note?: string | null; error?: string | null };

/** Normalize the actual Rust ScanReport, retaining read failures and references. */
export function normalizeCredentialScan(raw: unknown): BridgeScanReport {
  if (!raw || typeof raw !== "object") throw new Error(t("credentials.invalidResult"));
  if ("sources" in raw && Array.isArray(raw.sources)) return raw as BridgeScanReport;
  const scans = Object.values(raw).filter((row): row is AgentScan => row != null && typeof row === "object" && typeof row.agent === "string" && Array.isArray(row.entries));
  if (!scans.length) throw new Error(t("credentials.unknownFormat"));
  return {
    sources: scans.map(row => ({
      agent: row.agent,
      status: row.error || row.restricted ? "restricted" : row.entries.length ? "found" : "missing",
      detail: row.error || row.note || null,
    })),
    // The OS storage placeholder is diagnostic only. Do not offer it as a login.
    entries: scans.flatMap(row => row.restricted ? [] : row.entries),
  };
}
