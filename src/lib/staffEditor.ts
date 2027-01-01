import type { StaffProjectLimit } from "./api";

export type StaffHireDraft = {
  staffId?: string;
  name: string;
  title: string;
  persona: string;
  agentId: string;
  model: string;
  telegramChatId: string;
  autonomy: "manual" | "assisted" | "autonomous";
  maxActiveTasks: number;
  maxTurnsPerTask: number;
  maxWallMinutesPerTask: number;
  maxModelCallsPerTask: number;
  maxCostPerTaskUsd: number;
  maxReportsPerHour: number;
  notificationCooldownMinutes: number;
  quietHours: string;
  allowBackgroundWork: boolean;
  allowTelegram: boolean;
  allowedProjectIds: string[];
  projectPolicies: Record<string, StaffProjectDraftPolicy>;
};

export type StaffProjectDraftPolicy = {
  remoteMode: "read_only" | "approve_writes" | "write_preauthorized";
  allowComputerUse: boolean;
  selfModification: boolean;
};

export const staffModes = ["read_only", "approve_writes", "write_preauthorized"] as const;
export const staffModeLabel = {
  read_only: "staff.projectModeReadOnly",
  approve_writes: "staff.projectModeApproveWrites",
  write_preauthorized: "staff.projectModePreauthorized",
} as const;

export function permittedStaffModes(limit: StaffProjectLimit | undefined) {
  if (!limit) return staffModes.slice(0, 1);
  if (!limit.enabled || limit.remoteMode === "blocked") return [];
  return staffModes.slice(0, staffModes.indexOf(limit.remoteMode) + 1);
}

/** Mirror the host ceiling. A missing global project explicitly means read-only. */
export function staffProjectAccess(
  requested: StaffProjectDraftPolicy | undefined,
  limit: StaffProjectLimit | undefined,
): StaffProjectDraftPolicy | null {
  const modes = permittedStaffModes(limit);
  if (!modes.length) return null;
  const preferred = requested?.remoteMode ?? "read_only";
  return {
    remoteMode: modes.includes(preferred) ? preferred : modes[modes.length - 1]!,
    allowComputerUse: Boolean(requested?.allowComputerUse && limit?.allowComputerUse),
    selfModification: Boolean(requested?.selfModification && limit?.selfModification),
  };
}

export const staffNumbers = [
  ["maxActiveTasks", "staff.maxActiveTasks", 1, 3],
  ["maxTurnsPerTask", "hire.turns", 1, 500],
  ["maxWallMinutesPerTask", "hire.minutes", 1, 10080],
  ["maxModelCallsPerTask", "hire.calls", 0, 100000],
  ["maxCostPerTaskUsd", "hire.budget", 0, 1000000],
  ["maxReportsPerHour", "hire.reports", 0, 120],
  ["notificationCooldownMinutes", "hire.cooldown", 0, 1440],
] as const;

export function validQuietHours(value: string) {
  const range = value.trim();
  return !range || /^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(range);
}

export function validPrivateChat(value: string) {
  const chat = value.trim();
  return !chat || (/^[1-9]\d*$/.test(chat) && Number.isSafeInteger(Number(chat)));
}
