import { searchBatches, type SearchBatch, type SearchCandidate, type SearchRun } from "./transcriptSearch";
import { invoke } from "@tauri-apps/api/core";
import { PromptNotSent } from "./errors";
import { previewFamilyModels } from "./mockData";
import { t } from "./i18n";
import { normalizeCredentialScan } from "./credentialScan";
import { agents as mockAgents, projects as mockProjects, sessions as mockSessions, memoryStore as mockMemoryStore } from "./mockData";
import { previewScene, sceneAgents, sceneChatSessions, sceneChangedFiles, sceneChiefTasks, sceneGreetingCapabilities, sceneProjects, sceneQuotaEntries, sceneSessions, sceneStaffSnapshot, sceneTerminals, sceneTranscriptPage, SCENE_SESSION_GREET_ID, SCENE_SESSION_STAFF_ID, sceneBridgeModels } from "./mockScene";
import { previewModelSettingsFamilyModels, previewModelSettingsQuotas } from "./scene/modelSettingsScene";
import type { AgentConfig, AgentCommandStatus, CapabilitySnapshot, PluginProbe, Project, ProviderInfo, ProxyConfig, ProxyTestResult, Session, SessionLabelSource, UniversalPlugin, UniversalSkill, UniversalPluginSpec } from "./types";

export function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Mirror the UI language to the Rust side (native dialogs, Telegram bot). */
export async function setUiLocale(lang: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_ui_locale", { lang });
}

export async function listProjects(strict = false): Promise<Project[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneProjects : mockProjects;
  try {
    return await invoke<Project[]>("list_projects");
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

export async function addProject(path: string): Promise<Project> {
  if (isTauriRuntime()) return invoke<Project>("add_project", { path });

  const now = new Date().toISOString();
  return {
    id: `project-${Date.now()}`,
    name: path.split(/[\\/]/).filter(Boolean).pop() ?? "Project",
    rootPath: path,
    createdAt: now,
    lastOpenedAt: now,
    shelf: "loaded"
  };
}

/**
 * Folder from Explorer "在此处打开 Marionette" / `--open-path` (consumed once).
 * Null when the app was started normally.
 */
export async function takeLaunchOpenPath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const path = await invoke<string | null>("take_launch_open_path");
    const trimmed = path?.trim();
    return trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

/** A wake-up signal. Only the mounted main window can consume a handoff. */
export async function takePendingOpenPath(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>("take_pending_open_path");
}
export const OPEN_PATH_EVENT = "marionette-open-path";

/**
 * Real exit: engine kill, stop agents, then exit(0).
 * Rust side — the only legitimate quit path while close-to-background is on.
 */
export function quitApp(confirmedRevision?: number): Promise<void> {
  if (!isTauriRuntime()) return Promise.resolve();
  return invoke("quit_app", { confirmedRevision: confirmedRevision ?? null });
}

/** A missing prefix or failed IPC can prevent a write from reaching storage. */
export async function markTranscriptUnsaved(sessionId: string): Promise<void> {
  if (isTauriRuntime()) await invoke("mark_transcript_unsaved", { sessionId });
}

/** Virtual project ID for chat sessions. */
export const CHAT_PROJECT_ID = "project-chat";

export type OpenHereResult =
  | { kind: "project"; project: Project }
  | { kind: "chat"; session: Session };

/** Get the default folder for chat — `--open-path` if set, otherwise current working directory. */
export async function getDefaultFolder(): Promise<string> {
  if (!isTauriRuntime()) return "";
  try {
    return (await invoke<string>("get_default_folder")) ?? "";
  } catch {
    return "";
  }
}

/** Open a folder — as a project if it has `.marionette`, otherwise as a chat session. */
export async function openHere(path: string, agentId: string): Promise<OpenHereResult> {
  if (isTauriRuntime()) {
    return invoke<OpenHereResult>("open_here", { path, agentId });
  }
  const now = new Date().toISOString();
  const id = `session-chat-${Date.now()}`;
  return {
    kind: "chat",
    session: {
      id,
      projectId: CHAT_PROJECT_ID,
      agentId,
      label: `Chat · ${path.split(/[\\/]/).filter(Boolean).pop() ?? "Folder"}`,
      cwd: path,
      status: "exited",
      processId: null,
      startedAt: "",
      lastActiveAt: now,
      transcriptPath: "",
      handoffPath: "",
      viewMode: "clean",
    },
  };
}

/** List chat sessions (sessions under the virtual chat project). */
export async function listChatSessions(strict = false): Promise<Session[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneChatSessions : [];
  try {
    return await invoke<Session[]>("list_sessions", { projectId: CHAT_PROJECT_ID });
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}

/** Native folder picker. Returns null if the user cancels. */
/** Dialogs which offer a retry need to distinguish an error from Cancel. */
export async function pickFolderStrict(): Promise<string | null> {
  return isTauriRuntime() ? invoke<string | null>("pick_folder") : null;
}

export async function pickFolder(): Promise<string | null> {
  try {
    return await pickFolderStrict();
  } catch {
    return null;
  }
}

/** Native multi-file picker with absolute paths. Empty if cancelled. */
export async function pickFiles(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  try {
    return (await invoke<string[]>("pick_files")) ?? [];
  } catch {
    return [];
  }
}

/**
 * Native "Save as" for a text file. Returns the written path, or null if the
 * user cancelled. Browser preview falls back to an `<a download>` click and
 * returns the suggested file name (no real path).
 */
export async function saveTextFile(defaultName: string, contents: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    downloadTextFile(defaultName, contents);
    return defaultName;
  }
  return invoke<string | null>("save_text_file", { defaultName, contents });
}

function downloadTextFile(fileName: string, content: string, mime = "text/markdown;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type ProjectRemovalPreview = {
  ticket: number;
  rootPath: string;
  conversations: number;
  archived: number;
  workers: number;
};

export async function previewProjectRemoval(projectId: string): Promise<ProjectRemovalPreview | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ProjectRemovalPreview>("preview_project_removal", { projectId });
}

export function cancelProjectRemoval(ticket: number) {
  if (ticket && isTauriRuntime()) void invoke("cancel_project_removal", { ticket }).catch(() => {});
}

/** Remove project from Marionette list (does not delete workspace files). */
export async function deleteProject(projectId: string, ticket: number): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("delete_project", { projectId, ticket });
    return;
  }
  // Browser mock: caller updates local state.
}

/** Persist project shelf order (`projects.json` array order). */
export async function reorderProjects(orderedIds: string[]): Promise<Project[]> {
  if (!isTauriRuntime()) return mockProjects;
  return invoke<Project[]>("reorder_projects", { orderedIds });
}

/** Move a project between the left shelf and the project library. */
export async function setProjectShelf(
  projectId: string,
  shelf: "loaded" | "library"
): Promise<Project> {
  if (!isTauriRuntime()) {
    const project = mockProjects.find((candidate) => candidate.id === projectId);
    if (!project) throw new Error(`Unknown project: ${projectId}`);
    project.shelf = shelf;
    return project;
  }
  return invoke<Project>("set_project_shelf", { projectId, shelf });
}

export async function listAgents(): Promise<AgentConfig[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneAgents : mockAgents;
  try {
    return await invoke<AgentConfig[]>("list_agents");
  } catch {
    return mockAgents;
  }
}

/** Status of every agent CLI in one round-trip (bridge + the CLIs it drives). */
export async function listAgentCommands(): Promise<AgentCommandStatus[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<AgentCommandStatus[]>("list_agent_commands");
  } catch {
    return [];
  }
}

/**
 * Installed (and optionally published) versions for every agent.
 *
 * `checkRegistry` costs a network round-trip, so the menu opens without it and
 * asks again in the background.
 */
export async function agentVersions(
  checkRegistry: boolean
): Promise<import("./types").AgentVersionInfo[]> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref"
      ? [{ id: "claude-code", package: null, installed: "0.114.0", latest: "0.114.0", updateAvailable: false, note: null }]
      : [];
  }
  try {
    return await invoke<import("./types").AgentVersionInfo[]>("agent_versions", { checkRegistry });
  } catch {
    return [];
  }
}

/**
 * Install the agent's ACP command with npm (package comes from the Rust table).
 *
 * Pass `force: true` to reinstall even when the CLI is already on PATH — that is
 * the update path. Without force, an installed agent is a no-op.
 */
export async function installAgent(
  agentId: string,
  includeDependencies = true,
  force = false
): Promise<import("./types").AgentInstallResult> {
  if (!isTauriRuntime()) {
    throw new Error("Installing agents is available in the desktop app");
  }
  return invoke<import("./types").AgentInstallResult>("install_agent", {
    agentId,
    includeDependencies,
    force,
  });
}

export type PreflightCheck = {
  checkId: string;
  label: string;
  status: "pass" | "fail" | "warn";
  message: string;
};

export type PreflightResult = {
  agentId: string;
  agentName: string;
  passed: boolean;
  checks: PreflightCheck[];
};

export async function agentPreflight(agentId: string): Promise<PreflightResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<PreflightResult>("agent_preflight", { agentId });
  } catch {
    return null;
  }
}

export type CustomAgentDef = {
  id: string;
  label: string;
  command: string;
  args: string[];
  npmPackage?: string | null;
  note?: string | null;
};

export async function addCustomAgent(def: CustomAgentDef): Promise<CustomAgentDef> {
  if (!isTauriRuntime()) throw new Error("Custom agents require the desktop app");
  return invoke<CustomAgentDef>("add_custom_agent", { def });
}

export async function removeCustomAgent(id: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("remove_custom_agent", { id });
}

export async function listCustomAgents(): Promise<CustomAgentDef[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<CustomAgentDef[]>("list_custom_agents");
  } catch {
    return [];
  }
}

export type AcpCatalogChannel = {
  kind: "npx" | "uvx" | "binary" | string;
  package?: string | null;
  cmd?: string | null;
  args: string[];
};

export type AcpCatalogAgent = {
  id: string;
  name: string;
  description: string;
  version: string;
  channels: AcpCatalogChannel[];
  installable: boolean;
};

export async function fetchAcpRegistry(): Promise<AcpCatalogAgent[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AcpCatalogAgent[]>("fetch_acp_registry");
}

export type ExternalRefreshResult = {
  added: number;
  updated: number;
  skipped: number;
  failed: number;
  removed: number;
  redirected: { from: string; to: string }[];
  updatedIds: string[];
  preserved: number;
  sessions: Session[];
};

export async function refreshExternalSessions(projectId: string, protectedIds: string[] = []): Promise<ExternalRefreshResult> {
  if (!isTauriRuntime()) {
    return {
      added: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
      removed: 0,
      redirected: [],
      updatedIds: [],
      preserved: 0,
      sessions: [],
    };
  }
  return invoke<ExternalRefreshResult>("refresh_external_sessions", { projectId, protectedIds });
}

/** Never create a replacement conversation just because an index failed to load. */
export async function listProjectSessions(projectId: string): Promise<Session[]> {
  if (!isTauriRuntime()) {
    const source = previewScene() === "ref" ? sceneSessions : mockSessions;
    return source.filter((session) => session.projectId === projectId);
  }
  return invoke<Session[]>("list_sessions", { projectId });
}

export async function listSessions(projectId: string): Promise<Session[]> {
  try {
    return await listProjectSessions(projectId);
  } catch {
    return [];
  }
}

export async function projectSpaces(projectId: string): Promise<import("./projectSpaces").SpaceBook> {
  if (!isTauriRuntime()) return { projectId, version: 1, revision: 0, spaces: [], members: {} };
  return invoke("project_spaces", { projectId });
}

export async function spaceChange(projectId: string, expectedRevision: number, mutation: import("./projectSpaces").SpaceMutation): Promise<import("./projectSpaces").SpaceBook> {
  return invoke("space_change", { projectId, expectedRevision, mutation });
}

export async function readSpaceInstructions(projectId: string, file: string): Promise<string> {
  return invoke("space_read_instructions", { projectId, file });
}

export async function spaceFromSession(projectId: string, sessionId: string): Promise<import("./projectSpaces").Space> {
  return invoke("space_from_session", { projectId, sessionId });
}

export async function createSpaceSession(projectId: string, spaceId: string, expectedRevision: number, agentId: string, label = t("api.newConversation")): Promise<Session> {
  return invoke("create_space_session", { projectId, spaceId, expectedRevision, agentId, label });
}

export async function createSession(projectId: string, agentId: string, label = t("api.newConversation")): Promise<Session | null> {
  if (isTauriRuntime()) return invoke<Session>("create_session", { projectId, agentId, label });
  const project = mockProjects.find((candidate) => candidate.id === projectId);
  if (!project) return null;
  const now = new Date().toISOString();
  const id = `session-${Date.now()}`;
  return {
    id,
    projectId,
    agentId,
    label,
    cwd: project.rootPath,
    status: "exited",
    processId: null,
    startedAt: "",
    lastActiveAt: now,
    transcriptPath: `${project.rootPath}\\.marionette\\transcripts\\${id}.jsonl`,
    handoffPath: `${project.rootPath}\\.marionette\\handoff.md`,
    viewMode: "clean"
  };
}

/** Create a Chat session in the global Chat store. `origin: "memo"` files the
 *  dialog under the shelf's 收纳盒 group; `origin: "diagnostic"` marks a
 *  triage chat started from the diagnostic bundle. Both are ordinary Chat
 *  sessions everywhere else. */
export async function createChatSession(
  agentId: string,
  label = t("api.newConversation"),
  cwd?: string | null,
  origin?: "memo" | "diagnostic",
): Promise<Session | null> {
  if (!isTauriRuntime()) {
    const now = new Date().toISOString();
    const id = `session-chat-${Date.now()}`;
    return {
      id,
      projectId: CHAT_PROJECT_ID,
      agentId,
      label,
      cwd: cwd ?? "",
      status: "exited",
      processId: null,
      startedAt: "",
      lastActiveAt: now,
      transcriptPath: ``,
      handoffPath: ``,
      viewMode: "clean",
    };
  }
  return invoke<Session>("create_chat_session", {
    agentId,
    label,
    cwd: cwd ?? null,
    origin: origin ?? null,
  });
}

/** Hidden child session for `@agent` delegate. */
export async function createChildSession(
  projectId: string,
  parentSessionId: string,
  agentId: string,
  label = "Delegate"
): Promise<Session | null> {
  if (isTauriRuntime()) {
    return invoke<Session>("create_child_session", {
      projectId,
      parentSessionId,
      agentId,
      label,
    });
  }
  const project = mockProjects.find((candidate) => candidate.id === projectId);
  if (!project) return null;
  const now = new Date().toISOString();
  const id = `session-child-${Date.now()}`;
  return {
    id,
    projectId,
    agentId,
    label,
    cwd: project.rootPath,
    status: "exited",
    processId: null,
    startedAt: "",
    lastActiveAt: now,
    transcriptPath: `${project.rootPath}\\.marionette\\transcripts\\${id}.jsonl`,
    handoffPath: `${project.rootPath}\\.marionette\\handoff\\${id}.md`,
    viewMode: "clean",
    parentSessionId,
    origin: "delegate",
  };
}

export async function deleteSession(projectId: string, sessionId: string): Promise<void> {
  if (isTauriRuntime()) await invoke("delete_session", { projectId, sessionId });
}

/** Persist session ↔ agent binding (source of truth for Composer). */
export async function updateSessionAgent(sessionId: string, agentId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_session_agent", { sessionId, agentId });
}

/** Persist per-dialog model / mode / effort (SSOT on disk with session list). */
export async function updateSessionPrefs(
  sessionId: string,
  prefs: import("./types").SessionComposerPrefs
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_session_prefs", {
    sessionId,
    preferredModel: prefs.preferredModel ?? null,
    preferredMode: prefs.preferredMode ?? null,
    preferredEffort: prefs.preferredEffort ?? null,
    preferredEffortId: prefs.preferredEffortId ?? null,
    preferredSpeed: prefs.preferredSpeed ?? null,
    preferredAlwaysApprove: prefs.preferredAlwaysApprove ?? null,
  });
}

export async function updateSessionLabel(
  sessionId: string,
  label: string,
  labelSource: SessionLabelSource = "manual",
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_session_label", { sessionId, label, labelSource });
}

/**
 * Pin / unpin a dialog in the left shelf. Returns the saved row (the shelf sorts
 * on `pinnedAt`, so it adopts the authoritative timestamp).
 */
export async function setSessionPinned(
  sessionId: string,
  pinned: boolean,
): Promise<import("./types").Session | null> {
  if (!isTauriRuntime()) return null;
  return invoke<import("./types").Session>("set_session_pinned", { sessionId, pinned });
}

/**
 * Mute / unmute a dialog (2026-12-21): no completion / error chime and no
 * taskbar flash, in the frontend and in the Rust-owned ACP alerts. Returns the
 * saved row.
 */
export async function setSessionMuted(
  sessionId: string,
  muted: boolean,
): Promise<import("./types").Session | null> {
  if (!isTauriRuntime()) return null;
  return invoke<import("./types").Session>("set_session_muted", { sessionId, muted });
}

/** Persist dialog runtime status so detached windows load the correct Interrupt/Send state. */
export async function updateSessionStatus(
  sessionId: string,
  status: import("./types").SessionStatus,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_session_status", { sessionId, status });
}

/**
 * Persist the presentation-lifecycle override (`settled`/`snoozed`/`archived`,
 * or `working` to clear). Presentation state never touches the agent process.
 */
export async function setSessionPresentation(
  sessionId: string,
  state: string,
  snoozedUntil?: string | null,
): Promise<import("./types").Session | null> {
  if (!isTauriRuntime()) return null;
  return invoke<import("./types").Session>("set_session_presentation", {
    sessionId,
    state,
    snoozedUntil: snoozedUntil ?? null,
  });
}

/** Plan 5B: hold ES_SYSTEM_REQUIRED while agent work is in flight. */
export async function keepAwakeSet(active: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("keep_awake_set", { active });
}

export type KeepAwakeStatus = { requested: boolean; state: string };

export async function keepAwakeStatus(): Promise<KeepAwakeStatus | null> {
  if (!isTauriRuntime()) return null;
  return invoke<KeepAwakeStatus>("keep_awake_status");
}

/** One transcript body hit (S10 cross-session search). */
export type TranscriptSearchHit = {
  sessionId: string;
  kind: string;
  createdAt: string;
  messageId?: string;
  index: number;
  snippet: string;
};

/** Cross-session search. Stop before the next batch when the palette closes
 * or a more recent query replaces this one. */
export async function transcriptSearch(
  query: string,
  sessions: SearchCandidate[],
  limit = 12,
  run?: SearchRun,
): Promise<TranscriptSearchHit[]> {
  if (!isTauriRuntime() || !query.trim()) return [];
  return searchBatches(sessions, limit, (candidates, remaining) =>
    invoke<SearchBatch>("transcript_search", { query, sessions: candidates, limit: remaining }), run);
}

/**
 * Canonical transcript writers (P0-2). Both are called only from
 * `useSessionRails.persistSessionNow` (live debounce and tee replay share
 * that one routine). `write` replaces the file; `append` extends the exact
 * new suffix. No other layer -- broker, tee, delegation -- may write the
 * canonical `<sid>.jsonl`.
 */
export async function writeTranscript(
  sessionId: string,
  events: unknown[],
  appliedSeq?: number | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("write_transcript", { sessionId, events, appliedSeq: appliedSeq ?? null });
}

/** 流式落盘快路径：只把纯新增事件追加到文件尾，不重写整文件。 */
export async function appendTranscriptEvents(
  sessionId: string,
  events: unknown[],
  appliedSeq?: number | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("append_transcript_events", { sessionId, events, appliedSeq: appliedSeq ?? null });
}

/**
 * 页面加载时的冷裁决（2026-12-06）：存成 `running`、agent 进程还活着、却
 * 没有 `session/prompt` 在等响应的对话 → `waiting`。回合是在没有页面听的
 * 时候结束的（重载 / 渲染进程被杀），界面上再没有人来收那条结束事件。
 * 每次页面加载调一次；应用运行期间不要调（「运行中」在没有在途 prompt
 * 时也可能是合法的瞬时态或 re-entry 续跑）。
 */
export async function settleStaleSessions(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  try {
    return await invoke<number>("settle_stale_sessions");
  } catch {
    return 0;
  }
}

/**
 * 窗口化转录页：events + 全文件行数 + 窗口首行（0 基，> 0 表示头部截断）。
 * `appliedSeq`：读到文件末尾时给出——末行携带的投递游标（写入方已处理到
 * 的 `acp-event` 序号）。本次运行的提问可从 0 补收，旧进程或向上翻页为空。
 */
export interface TranscriptPage {
  events: unknown[];
  totalLines: number;
  firstLine: number;
  appliedSeq?: number | null;
}

/** 尾部优先加载：`tail` 行（默认见 App 的 TRANSCRIPT_TAIL_EVENTS）。 */
export async function loadTranscriptPage(sessionId: string, tail?: number): Promise<TranscriptPage> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref"
      ? sceneTranscriptPage(sessionId)
      : { events: [], totalLines: 0, firstLine: 0 };
  }
  try {
    return await invoke<TranscriptPage>("load_transcript", { sessionId, tail: tail ?? null });
  } catch {
    return { events: [], totalLines: 0, firstLine: 0 };
  }
}

/** 向上翻页读取 [firstLine, firstLine + count)。读失败必须抛出，不能推进已加载的起点。 */
export async function loadTranscriptWindow(
  sessionId: string,
  firstLine: number,
  count: number,
): Promise<TranscriptPage> {
  if (!isTauriRuntime()) {
    if (previewScene() === "ref") return { ...sceneTranscriptPage(sessionId), firstLine };
    return { events: [], totalLines: 0, firstLine };
  }
  return invoke<TranscriptPage>("load_transcript_window", { sessionId, firstLine, count });
}

/** Bounded explicit read: tail window, failures surface (unlike loadTranscriptPage). */
export async function loadTranscriptPageStrict(
  sessionId: string,
  tail: number,
): Promise<TranscriptPage> {
  if (!isTauriRuntime()) throw new Error("desktop required");
  return invoke<TranscriptPage>("load_transcript", { sessionId, tail });
}

export async function loadTranscript(sessionId: string): Promise<unknown[]> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref" ? sceneTranscriptPage(sessionId).events : [];
  }
  try {
    const page = await invoke<TranscriptPage>("load_transcript", { sessionId, tail: null });
    return page.events;
  } catch {
    return [];
  }
}

/**
 * 全量加载，失败抛错。导出用这条——吞掉错误会交出只有标题的空 md 还显示成功。
 */
export async function loadTranscriptFull(sessionId: string): Promise<unknown[]> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref" ? sceneTranscriptPage(sessionId).events : [];
  }
  const page = await invoke<TranscriptPage>("load_transcript", { sessionId, tail: null });
  return page.events;
}

export type AgentAuthProbe = {
  agentId: string;
  status: "logged_in" | "logged_out" | "unknown";
  loggedIn?: boolean;
  message?: string;
  /** Credential-file mtime (ms since epoch). Detects `grok login` rewriting an already-present auth.json. */
  stamp?: number;
  raw?: unknown;
};

export async function probeAgentAuth(
  agentId: string,
  modelId?: string | null
): Promise<AgentAuthProbe | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<AgentAuthProbe>("probe_agent_auth", {
      agentId,
      modelId: modelId ?? null,
    });
  } catch {
    return null;
  }
}

/** Open the agent’s native login flow (Claude: `claude auth login` → browser). */
export async function startAgentLogin(agentId: string): Promise<{ started: boolean; message?: string } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke("start_agent_login", { agentId });
  } catch (error) {
    return {
      started: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 订阅族统一的「切换账号」：同一时间只保留一个活动登录，先登出当前账号
 * 再打开该族官方登录流程（Antigravity 走浏览器重新授权）。
 */
export async function agentSwitchAccount(agentId: string): Promise<{ started?: boolean; message?: string } | null> {
  if (!isTauriRuntime()) return null;
  return await invoke("agent_switch_account", { agentId });
}

/** Open `grok update` in its own console. The running session keeps the old binary. */
export async function startGrokUpdate(): Promise<{ started: boolean; message?: string } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke("start_grok_update");
  } catch (error) {
    return {
      started: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function startAcpSession(
  sessionId: string,
  command: string,
  args: string[],
  cwd: string
): Promise<CapabilitySnapshot | null> {
  if (!isTauriRuntime()) return null;
  return invoke<CapabilitySnapshot>("start_acp_session", { sessionId, command, args, cwd });
}

/**
 * @param probe true = 本地探针回合（额度刷新发的 /status、/usage）：
 * Telegram 桥、桌面提醒与 orb 通知在该回合完成时全部静默。
 * @param silent true = 隐藏 replay 等不可见回合；后端桌面提醒在该回合完成时静默。
 */
export async function sendAcpPrompt(
  sessionId: string,
  text: string,
  imagePaths: string[] = [],
  probe = false,
  filePaths: string[] = [],
  silent = false,
): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return invoke("send_acp_prompt", {
    sessionId,
    text,
    imagePaths: imagePaths.length > 0 ? imagePaths : null,
    filePaths: filePaths.length > 0 ? filePaths : null,
    probe: probe || null,
    silent: silent || null,
  }).catch((error: unknown) => { throw PromptNotSent.fromIPC(error); });
}

/** Load a local image as a data URL for preview / annotator. */
export async function readImageDataUrl(
  path: string,
): Promise<{
  path: string;
  mimeType: string;
  dataUrl: string;
  byteLength: number;
  width?: number;
  height?: number;
}> {
  return invoke("read_image_data_url", { path });
}

/** A card-sized raster of a local image, with the resolved file and its natural size. */
export async function imagePreview(
  path: string,
): Promise<{ path: string; preview: string; version: number; width?: number; height?: number }> {
  return invoke("image_preview", { path });
}

/** Cached low-resolution raster for the right-rail image index and filmstrip. */
export async function seenImageThumbnail(
  path: string,
  width: number,
  height: number,
): Promise<string | null> {
  return invoke<string | null>("seen_image_thumbnail", { path, width, height });
}

/**
 * Persist clipboard/paste image bytes under `~/.marionette/clipboard/`.
 * `base64Data` may be raw base64 or a full `data:image/...;base64,...` URL.
 */
export async function savePastedImage(
  base64Data: string,
  mimeType?: string | null,
): Promise<{ path: string; mimeType: string; byteLength: number; name: string }> {
  if (!isTauriRuntime()) {
    throw new Error("Paste image requires the desktop app");
  }
  return invoke("save_pasted_image", {
    base64Data,
    mimeType: mimeType ?? null,
  });
}

/**
 * Persist folded large-paste text under `~/.marionette/attachments/pasted-text/`.
 * Content-addressed: the same UTF-8 bytes always reuse the same file, so a
 * repeated paste event cannot create a second attachment.
 */
export type PastedTextFile = {
  path: string;
  name: string;
  byteLength: number;
  sha256: string;
};

export async function savePastedText(text: string): Promise<PastedTextFile> {
  if (!isTauriRuntime()) {
    throw new Error("Paste text folding requires the desktop app");
  }
  return invoke("save_pasted_text", { text });
}

/** 文件清单剪贴板（CF_HDROP）的一条：资源管理器复制的文件。 */
export type ClipboardFileEntry = {
  path: string;
  name: string;
  size: number;
  isDir: boolean;
};

/** 粘贴时读 OS 剪贴板的文件清单（无文件或非桌面环境返回空表）。 */
export async function readClipboardFiles(): Promise<ClipboardFileEntry[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<ClipboardFileEntry[]>("clipboard_files");
  } catch {
    return [];
  }
}

/** True while an old prompt still owes its final JSON-RPC response. */
export async function cancelAcpSession(sessionId: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>("cancel_acp_session", { sessionId });
}

export async function stopAcpSession(sessionId: string, options?: { idleOnly: boolean }): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("stop_acp_session", { sessionId, idleOnly: options?.idleOnly ?? false });
}

/** X3（内存压制批）：空闲会话进程树物理工作集压出去（EmptyWorkingSet）。 */
export async function trimSessionWorkingSet(
  sessionId: string,
): Promise<{ trimmed: number; total: number } | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<{ trimmed: number; total: number }>("trim_session_working_set", {
      sessionId,
    });
  } catch {
    // 机械压制，失败就等下一轮 tick——不值得打扰 UI。
    return null;
  }
}

// ─── 后台任务面板（ACP terminal/* 宿主） ────────────────────────────────────

export type AcpTerminalRow = {
  terminalId: string;
  sessionId: string;
  command: string;
  running: boolean;
  startedAtMs: number;
  exitStatus?: { exitCode?: number; signal?: string };
  /** PTY 输出尾部（Rust 截好的 ~2KB）：退出码含义判读用。 */
  outputTail?: string;
};

export async function listAcpTerminals(): Promise<AcpTerminalRow[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneTerminals : [];
  // Callers keep the last confirmed list on transport failure. An empty
  // array means that the host actually reports no commands.
  return invoke<AcpTerminalRow[]>("list_acp_terminals");
}

export type AcpTerminalOutput = {
  terminalId: string;
  sessionId: string;
  running: boolean;
  output: string;
};

export async function listAcpTerminalOutputs(): Promise<AcpTerminalOutput[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AcpTerminalOutput[]>("list_acp_terminal_outputs");
}

export async function killAcpTerminal(terminalId: string, sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("kill_acp_terminal", { terminalId, sessionId });
}

// ─── ACP Capability API ─────────────────────────────────────────────────────

export async function getSessionCapabilities(sessionId: string): Promise<CapabilitySnapshot | null> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref" && sessionId === SCENE_SESSION_GREET_ID
      ? sceneGreetingCapabilities
      : null;
  }
  try {
    return await invoke<CapabilitySnapshot | null>("get_session_capabilities", { sessionId });
  } catch {
    return null;
  }
}

export async function updateAcpSession(sessionId: string, config: Record<string, unknown>): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return invoke("update_acp_session", { sessionId, config });
}

/**
 * Codex goal control (`_session/goal`): set / pause / resume / clear.
 *
 * The adapter publishes the goal snapshot back as a `session_info_update`
 * (`_meta.jetbrains.air.goal`), so this call only changes it — the strip and
 * the transcript card follow the event.
 */
export async function codexGoalControl(
  sessionId: string,
  action: "set" | "pause" | "resume" | "clear",
  objective?: string | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("codex_goal_control", {
    sessionId,
    action,
    objective: objective ?? null,
  });
}

/** Probe provider balance/usage for an OpenCode-style `provider/model` id. */
export async function probeProviderUsage(modelId?: string | null): Promise<import("./usage").ProviderUsageProbe | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke("probe_provider_usage", { modelId: modelId ?? null });
  } catch {
    return null;
  }
}

/**
 * Grok account weekly credit usage (`_x.ai/billing` on a live ACP session).
 * Same numbers the native TUI `/usage` panel shows.
 */
export async function probeAcpBilling(sessionId: string): Promise<unknown | null> {
  if (!isTauriRuntime() || !sessionId) return null;
  try {
    return await invoke("probe_acp_billing", { sessionId });
  } catch {
    return null;
  }
}

/** Write a line to the local developer diary (`%USERPROFILE%\\.marionette\\logs\\dev.log`). Not a UI surface. */
export async function appendDebugLog(entry: {
  source: string;
  level?: "info" | "warn" | "error";
  sessionId?: string;
  summary: string;
  detail?: string;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("append_debug_log", {
      source: entry.source,
      level: entry.level ?? "info",
      sessionId: entry.sessionId ?? "",
      summary: entry.summary,
      detail: entry.detail ?? null,
    });
  } catch {
    // Never break the product UI for logging
  }
}

export async function getDebugLogPath(): Promise<string> {
  if (!isTauriRuntime()) return "";
  try {
    return await invoke<string>("debug_log_path");
  } catch {
    return "";
  }
}

export type DiagnosticSaveResult = {
  path: string;
  bytes: number;
  redactions: number;
  logFiles: number;
};

/**
 * Ask Rust to collect the local diary, environment facts, and the supplied UI
 * snapshot into one redacted Markdown report. A null result means the native
 * save dialog was cancelled.
 */
export async function saveDiagnosticReport(request: {
  schemaVersion: 1;
  summary: string;
  uiState: unknown;
}): Promise<DiagnosticSaveResult | null> {
  if (!isTauriRuntime()) return null;
  return invoke<DiagnosticSaveResult | null>("save_diagnostic_report", { request });
}

/**
 * Build the same redacted bundle without the native save dialog. Rust writes
 * `report.md`, `manifest.json` and a bounded warning/error `log-tail.txt` under
 * Marionette's own diagnostics directory so a triage chat can read them.
 */
export type DiagnosticBundleResult = {
  directory: string;
  reportPath: string;
  manifestPath: string;
  logTailPath: string;
  redactions: number;
  logFiles: number;
  logTailLines: number;
  installedVersion: string;
  sourceVersion: string | null;
  sourceVersionNote: string;
  generatedAt: string;
};

export async function buildDiagnosticBundle(request: {
  schemaVersion: 1;
  summary: string;
  uiState: unknown;
}): Promise<DiagnosticBundleResult> {
  if (!isTauriRuntime()) {
    throw new Error("Diagnostic triage requires the desktop app");
  }
  return invoke<DiagnosticBundleResult>("build_diagnostic_bundle", { request });
}

export async function generateHandoff(params: {
  projectId: string;
  sessionId: string;
  targetAgentId: string;
  sourceAgentId?: string;
}): Promise<import("./types").HandoffResult | null> {
  if (!isTauriRuntime()) {
    return {
      projectId: params.projectId,
      targetAgentId: params.targetAgentId,
      handoffPath: ".marionette/handoff.md",
      prompt: `Continue from handoff (browser mock) → ${params.targetAgentId}`,
      createdAt: new Date().toISOString(),
    };
  }
  return invoke("generate_handoff", {
    projectId: params.projectId,
    sessionId: params.sessionId,
    targetAgentId: params.targetAgentId,
    sourceAgentId: params.sourceAgentId ?? null,
  });
}

export async function getChangedFiles(projectId: string): Promise<import("./types").ChangedFile[]> {
  if (!isTauriRuntime()) {
    if (previewScene() === "ref") return sceneChangedFiles;
    const { changedFiles } = await import("./mockData");
    return changedFiles;
  }
  try {
    return await invoke("get_changed_files", { projectId });
  } catch {
    return [];
  }
}

/** Current git branch for the project, or null if not a repo / unavailable. */
export async function getCurrentBranch(projectId: string): Promise<string | null> {
  if (!isTauriRuntime()) return "main";
  try {
    const branch = await invoke<string | null>("get_current_branch", { projectId });
    return branch?.trim() || null;
  } catch {
    return null;
  }
}

export async function getFileDiff(projectId: string, path: string): Promise<string> {
  if (!isTauriRuntime()) return "";
  try {
    return await invoke<string>("get_file_diff", { projectId, path });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export type RestoreTurnResult = {
  restored: string[];
  removed: string[];
  skipped: string[];
  errors: string[];
};

/** Restore this turn's files to git HEAD (untracked / never-in-HEAD paths are deleted). */
export async function restoreTurnFiles(
  projectId: string,
  files: { path: string }[],
): Promise<RestoreTurnResult> {
  if (!isTauriRuntime()) {
    return { restored: files.map((f) => f.path), removed: [], skipped: [], errors: [] };
  }
  return invoke<RestoreTurnResult>("restore_turn_files", { projectId, files });
}

/**
 * Turn baselines are content trees of the whole worktree, taken through a
 * private git index/object dir (`git_service::begin_workspace_snapshot`).
 * Two of these per turn replace the old `getChangedFiles` + `getFileFingerprints`
 * pair: `git status` reported 227 dirty paths in this repo while `git diff HEAD`
 * could only fingerprint 41, and a failed snapshot silently became an empty
 * baseline — every dirty file in the workspace then landed in the delivery card
 * (2026-10-23). Neither call swallows its error: a failed baseline must fail
 * closed (no git truth this turn), never "everything changed".
 */
export type TurnSnapshotStart = {
  snapshotId: string;
  /** Paths already dirty (vs HEAD) when the turn started; null without HEAD. */
  dirtyPaths: string[] | null;
};

export type TurnSnapshotFile = {
  path: string;
  oldPath?: string | null;
  changeType: "added" | "modified" | "deleted" | "untracked";
  add: number;
  del: number;
  binary: boolean;
};

export type TurnSnapshotEnd = { files: TurnSnapshotFile[] };

/**
 * Snapshot the worktree as this turn's baseline. `null` = not a git work tree
 * (the card then relies on the turn's own tool calls). Throws when git fails.
 */
export async function beginWorkspaceSnapshot(
  projectId: string,
): Promise<TurnSnapshotStart | null> {
  if (!isTauriRuntime()) return null;
  return invoke<TurnSnapshotStart | null>("begin_workspace_snapshot", { projectId });
}

/** Diff the worktree against a turn baseline — the turn's file delta. */
export async function endWorkspaceSnapshot(snapshotId: string): Promise<TurnSnapshotEnd> {
  return invoke<TurnSnapshotEnd>("end_workspace_snapshot", { snapshotId });
}

/** Drop a baseline whose prompt never reached the agent. */
export async function discardWorkspaceSnapshot(snapshotId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("discard_workspace_snapshot", { snapshotId });
  } catch {
    // Best effort: the Rust side prunes stale snapshots on its own.
  }
}

export async function respondAcpPermission(requestId: string, optionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("respond_acp_permission", { requestId, optionId });
}

export async function respondAcpQuestion(
  requestId: string,
  answers: { question: string; selected: string[] }[],
  declined = false,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("respond_acp_question", { requestId, answers, declined });
}

/** Grok exit_plan_mode decision: approve | request_changes | abandon */
export type PlanApprovalDecision = "approve" | "request_changes" | "abandon";

export async function respondAcpPlanApproval(
  requestId: string,
  decision: PlanApprovalDecision,
  feedback?: string | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("respond_acp_plan_approval", {
    requestId,
    decision,
    feedback: feedback ?? null,
  });
}

export type AppUpdateInfo = {
  applyFailed?: boolean;
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  assetName: string | null;
  assetUrl: string | null;
  notes: string | null;
  note: string | null;
};

export async function checkAppUpdate(): Promise<AppUpdateInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<AppUpdateInfo>("check_app_update");
  } catch {
    return null;
  }
}

export async function downloadAppUpdate(): Promise<{ path: string; version: string } | null> {
  if (!isTauriRuntime()) return null;
  return invoke<{ path: string; version: string }>("download_app_update");
}

export async function applyAppUpdateAndRelaunch(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("apply_app_update_and_relaunch");
}

// ─── Project context: MCP servers + skills lent to agents that lack them ────

/** Scan machine + project for MCP servers and skills (cheap; call on demand). */
export async function scanProjectContext(
  projectId: string
): Promise<import("./types").ProjectContext | null> {
  if (!isTauriRuntime()) {
    const { projectContext } = await import("./mockData");
    return projectId ? { ...projectContext, projectId } : null;
  }
  if (!projectId) return null;
  try {
    return await invoke<import("./types").ProjectContext>("scan_project_context", { projectId });
  } catch {
    return null;
  }
}

export type GlobalMcpInventory = {
  inventory: import("./types").ContextInventory;
  /** Server ids turned off for Marionette lending (global switch). */
  disabled: string[];
};

/** Machine-level MCP + skill inventory (settings › MCP; no project files). */
export async function scanGlobalContext(): Promise<GlobalMcpInventory | null> {
  if (!isTauriRuntime()) {
    const { projectContext } = await import("./mockData");
    return { inventory: projectContext.inventory, disabled: [] };
  }
  try {
    return await invoke<GlobalMcpInventory>("scan_global_context");
  } catch {
    return null;
  }
}

/** Global lending switch: off = never lend this server, owning agents keep it. */
export async function setMcpServerEnabled(id: string, enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("mcp_server_set_enabled", { id, enabled });
}

export async function setProjectContextEnabled(
  projectId: string,
  kind: "mcp" | "skill",
  id: string,
  enabled: boolean
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_project_context_enabled", { projectId, kind, id, enabled });
}

/** Project-level todos (`.marionette/todos.json`). Frontend owns truth. */
export async function listTodos(
  projectId: string
): Promise<import("./todos").TodoItem[]> {
  if (!isTauriRuntime() || !projectId) return [];
  try {
    return await invoke<import("./todos").TodoItem[]>("list_todos", { projectId });
  } catch {
    return [];
  }
}

export async function saveTodos(
  projectId: string,
  items: import("./todos").TodoItem[]
): Promise<void> {
  if (!isTauriRuntime() || !projectId) return;
  await invoke("save_todos", { projectId, items });
}

export type OutsidePath = {
  path: string;
  /** Folder to grant (a file grants its parent). */
  dir: string;
  isDirectory: boolean;
};

/** Which paths in a draft point outside the project and are not granted yet. */
export async function checkOutsideProjectPaths(
  projectId: string,
  paths: string[]
): Promise<OutsidePath[]> {
  if (!isTauriRuntime()) {
    // Browser mock: treat any absolute path as outside so the grant dialog is
    // reachable without the desktop runtime. Desktop asks Rust for the truth.
    return paths
      .filter((path) => /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/"))
      .map((path) => ({
        path,
        dir: path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"))),
        isDirectory: false,
      }));
  }
  if (paths.length === 0) return [];
  return invoke<OutsidePath[]>("check_outside_project_paths", { projectId, paths });
}

/**
 * Grant a folder outside the project. Applies via ACP `additionalDirectories`
 * at `session/new`, so a live session has to reconnect to pick it up.
 */
export async function grantWorkspaceRoot(
  projectId: string,
  dirs: string[],
  sessionId: string
): Promise<{ workspaceRoots: string[]; restartNeeded: boolean }> {
  if (!isTauriRuntime()) return { workspaceRoots: [], restartNeeded: false };
  return invoke("grant_workspace_root", { projectId, dirs, sessionId });
}

export async function listWorkspaceRoots(projectId: string): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke("list_workspace_roots", { projectId });
}

export async function revokeWorkspaceRoot(projectId: string, dir: string): Promise<{ workspaceRoots: string[]; pending: number }> {
  if (!isTauriRuntime()) return { workspaceRoots: [], pending: 0 };
  return invoke("revoke_workspace_root", { projectId, dir });
}

/** Skills preamble for an agent that has no skill system of its own. */
export async function projectContextPrompt(
  projectId: string,
  agentId: string
): Promise<string | null> {
  if (!isTauriRuntime() || !projectId || !agentId) return null;
  try {
    return await invoke<string | null>("project_context_prompt", { projectId, agentId });
  } catch {
    return null;
  }
}

// ─── Opening paths / URLs found in agent output ─────────────────────────────

export type LinkResolution = {
  kind: "url" | "file" | "directory" | "missing";
  target: string;
  /** Windows would execute this rather than open it — never launched silently. */
  risky: boolean;
};

export async function resolveLinkTarget(
  target: string,
  cwd?: string | null
): Promise<LinkResolution> {
  if (!isTauriRuntime()) {
    const isUrl = /^https?:\/\//i.test(target);
    return { kind: isUrl ? "url" : "missing", target, risky: false };
  }
  return invoke<LinkResolution>("resolve_link_target", { target, cwd: cwd ?? null });
}

/** Hand a file / folder / URL to the OS default handler (user-initiated only). */
export async function openExternal(
  target: string,
  cwd?: string | null,
  force = false
): Promise<{ opened: boolean; reason?: string; message?: string; target?: string }> {
  if (!isTauriRuntime()) {
    return { opened: false, reason: "browser", message: "Opening is available in the desktop app" };
  }
  return invoke("open_external", { target, cwd: cwd ?? null, force });
}

export async function revealInFileManager(target: string, cwd?: string | null): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("reveal_in_file_manager", { target, cwd: cwd ?? null });
}

// ─── In-app document tab (markdown/text viewer) ─────────────────────────────

export type DocFile = {
  /** The absolute path actually read (near-miss resolution already applied). */
  path: string;
  content: string;
  size: number;
  mtimeMs: number;
};

export type DocSaveResult = {
  saved: boolean;
  /** `stale` = the file changed on disk since it was loaded (refusal, not error). */
  reason?: "stale";
  mtimeMs: number;
};

export async function readDocFile(path: string, cwd?: string | null): Promise<DocFile> {
  return invoke<DocFile>("read_doc_file", { path, cwd: cwd ?? null });
}

export async function saveDocFile(
  path: string,
  cwd: string | null,
  content: string,
  expectedMtimeMs: number | null,
  force = false
): Promise<DocSaveResult> {
  return invoke<DocSaveResult>("save_doc_file", {
    path,
    cwd,
    content,
    expectedMtimeMs,
    force,
  });
}

// ─── Provider API Key Management ────────────────────────────────────────────

/**
 * `force` confirms overwriting an OAuth login. Without it the backend refuses,
 * because replacing `{ type: "oauth", refresh, … }` with an API key throws away
 * a refresh token that only `opencode auth login` can mint again.
 */
export async function saveProviderKey(
  provider: string,
  key: string,
  force = false,
): Promise<void> {
  await invoke("save_provider_key", { provider, key, force });
}

export async function listProviders(): Promise<ProviderInfo[]> {
  return invoke("list_providers");
}

/** `force` confirms deleting an OAuth login — see {@link saveProviderKey}. */
export async function deleteProviderKey(provider: string, force = false): Promise<void> {
  await invoke("delete_provider_key", { provider, force });
}

/** User catalog meta only (`~/.marionette/providers.json`) — does not touch auth.json. */
export async function upsertProviderMeta(
  id: string,
  label: string,
  keyAliases: string[] = [],
  probeStrategy = "none",
): Promise<void> {
  await invoke("upsert_provider_meta", {
    id,
    label,
    keyAliases,
    probeStrategy,
  });
}

// ─── Cross-Agent Model Bridge (凭据/跨用) ────────────────────────────────────

/** One scanned agent in a `bridge_scan` report. */
export type BridgeScanSource = {
  agent: string;
  status: "found" | "missing" | "restricted";
  detail?: string | null;
};

export type BridgeScanReport = {
  sources: BridgeScanSource[];
  entries?: BridgeEntryView[];
};

export type BridgeEntryKind = "key-plan" | "subscription" | "reference";

/** A credential as shown in the settings page — the secret never crosses the wire. */
export type BridgeEntryView = {
  id: string;
  kind: BridgeEntryKind;
  label: string;
  preset?: string | null;
  maskedKey?: string | null;
  /** `scan:<origin>` | `manual`. */
  source: string;
  note?: string | null;
  createdAt: string;
};

/** One cross-usable model for an agent (Marionette-side catalog). */
export type BridgeModel = {
  entryId: string;
  modelId: string;
  label: string;
  preset: string;
};

/**
 * One cross-use source (credential entry) the catalog groups models by.
 * `fromScan` marks reference entries discovered by the credential scan vs
 * keys the user added manually. Sources with zero models are still listed —
 * their models are simply not enumerable (e.g. openrouter), custom ids only.
 */
export type BridgeModelSource = {
  entryId: string;
  preset: string;
  label: string;
  fromScan: boolean;
};

export type BridgeModelsResult = {
  models: BridgeModel[];
  /** One entry per usable credential; older backends omit it (derive from models). */
  sources?: BridgeModelSource[] | null;
  note: string | null;
};

/** What `bridge_bind` persists per dialog. */
export type BridgeSelection = {
  entryId: string;
  modelId: string;
};

export async function bridgeScan(): Promise<BridgeScanReport | null> {
  if (!isTauriRuntime()) return null;
  try {
    return normalizeCredentialScan(await invoke<unknown>("bridge_scan"));
  } catch {
    return null;
  }
}

export async function bridgeAddCustomProvider(label: string, key: string, endpoint: string, protocol: string, models: string[], imageSide: number | null = null): Promise<void> {
  await invoke("bridge_add_custom_provider", { label, key, config: { endpoint, protocol, models, imageSide } });
}

export type CustomProviderConfig = { endpoint: string; protocol: string; models: string[]; imageSide?: number | null };

/** One model of a custom source's catalogue preview. `label` is the service's own display name, often empty. */
export type ProbedModel = { id: string; label: string };
/** Pre-save catalogue pull. On failure `detail` is an actionable sentence, never a bare status code. */
export type CustomSourceProbe = { ok: boolean; models: ProbedModel[]; detail: string };

/**
 * "Fetch models" in the custom-source dialog: one authenticated catalogue
 * request against the typed endpoint. Nothing is saved or registered.
 */
export async function probeCustomSource(endpoint: string, protocol: string, key: string): Promise<CustomSourceProbe> {
  if (!isTauriRuntime()) {
    // Browser preview: a fixed catalogue so the dialog's list can be laid out.
    const { probedModels } = await import("./mockData");
    return { ok: true, models: probedModels, detail: "" };
  }
  return invoke<CustomSourceProbe>("model_library_probe_custom", { endpoint, protocol, key });
}

/**
 * Edit a saved custom source. `key = null` keeps the stored key (plaintext is
 * never shown); `""` makes the source unauthenticated; anything else replaces it.
 */
export async function bridgeUpdateCustomProvider(entryId: string, label: string, key: string | null, config: CustomProviderConfig): Promise<void> {
  await invoke("bridge_update_custom_provider", { entryId, label, key, config });
}

export async function bridgeListEntries(): Promise<BridgeEntryView[]> {
  if (!isTauriRuntime()) return [];
  try {
    return await invoke<BridgeEntryView[]>("bridge_list_entries");
  } catch {
    return [];
  }
}

export async function bridgeAddKey(
  preset: string,
  label: string | null,
  key: string,
): Promise<BridgeEntryView> {
  return invoke<BridgeEntryView>("bridge_add_key", { preset, label, key });
}

export async function bridgeDeleteEntry(id: string): Promise<void> {
  await invoke("bridge_delete_entry", { id });
}

/** Engine-catalog models that take images (id → bool). Empty outside the desktop app; never wakes the engine. */
export async function engineModelImages(): Promise<Record<string, boolean>> {
  if (!isTauriRuntime()) return {};
  try {
    return await invoke<Record<string, boolean>>("engine_model_images");
  } catch {
    return {};
  }
}

export async function bridgeListModels(agentId: string): Promise<BridgeModelsResult> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneBridgeModels : { models: [], note: null };
  // A failed IPC read must not replace the last good catalog with a successful empty one.
  return invoke<BridgeModelsResult>("bridge_list_models", { agentId });
}

/**
 * Bind / unbind a cross-use model for one dialog. The backend applies the
 * binding at spawn time, so a live process only picks it up after a restart.
 */
export async function bridgeBind(
  sessionId: string,
  selection: BridgeSelection | null,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("bridge_bind", { sessionId, selection });
}

/**
 * Current binding for a dialog — used to restore the chip display after a
 * restart/suspend without re-deriving it from agent advertisements.
 *
 * NOTE: not in the initial M1 command contract; the backend is expected to
 * expose `bridge_get_binding`. Returns null until the command exists.
 */
export async function bridgeGetBinding(sessionId: string): Promise<BridgeSelection | null> {
  if (!isTauriRuntime() || !sessionId) return null;
  // An unreadable binding does not mean that this session uses its native account.
  return invoke<BridgeSelection | null>("bridge_get_binding", { sessionId });
}

// ─── M2 Translation Engine (翻译引擎) ────────────────────────────────────────

/**
 * Embedded magpie engine state (`engine_status` / `engine-state-changed`).
 * Tagged by `state`; `running.reused` means a user-installed magpie on 3425
 * was detected and reused rather than spawning our own subprocess.
 */
export type EngineStatus =
  | { state: "absent" }
  | { state: "downloading"; downloaded: number; total: number }
  | { state: "starting" }
  | { state: "running"; port: number; version?: string | null; reused?: boolean }
  | { state: "failed"; error: string };

/** `engine-download-progress` event payload (bytes). */
export type EngineDownloadProgress = { downloaded: number; total: number };

export async function engineStatus(): Promise<EngineStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<EngineStatus>("engine_status");
  } catch {
    return null;
  }
}

/**
 * Idempotent engine enable (download → serve → provider register → running).
 * Runs in the background; resolves with the snapshot taken at kick-off and
 * the UI follows `engine-download-progress` / `engine-state-changed` events.
 */
export async function engineEnable(): Promise<EngineStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<EngineStatus>("engine_enable");
  } catch {
    return null;
  }
}

/** One subscription quota window from `magpie quota` (percent-based). */
export type EngineQuotaWindow = {
  name: string;
  used?: number | null;
  remaining?: number | null;
  resetsAt?: string | null;
};

/** One subscription family's quota (merged into the Usage panel). */
export type EngineQuotaEntry = {
  provider: string;
  name: string;
  user?: string | null;
  /** Subscription tier reported by the account/quota endpoint, when known. */
  plan?: string | null;
  windows: EngineQuotaWindow[];
  /** Key balance when the vendor reports money instead of windows. */
  balance?: string | null;
  /** Other source ids registered with the same key, merged into this row. */
  aliases?: string[];
};

/** 订阅族里有什么模型（模型设置里点开订阅行看的只读清单）。 */
export type EngineFamilyModel = {
  id: string;
  displayName: string;
  contextWindow: number;
  maxOutput: number;
  images: boolean;
  /** 能要的思考档位（低 → 高）；空 = 没有档位菜单。 */
  levels: string[];
};

export type EngineFamilyModels = {
  families: Record<string, EngineFamilyModel[]>;
  /** 引擎侧说明（引擎没起 / 非 Rust 引擎 / 这一族没有登录等）。 */
  note: string | null;
};

/**
 * 订阅族的模型清单：**无视共享开关**的只读 peek——共享关着时目录里没有这一族，
 * 但用户要有地方看到「里面有什么」。不注入、不进菜单；共享闸仍管住对话与菜单。
 */
export async function engineFamilyModels(): Promise<EngineFamilyModels> {
  if (!isTauriRuntime()) return previewModelSettingsFamilyModels() ?? previewFamilyModels;
  try {
    const res = await invoke<Partial<EngineFamilyModels>>("model_library_family_models");
    const families: Record<string, EngineFamilyModel[]> = {};
    for (const [family, rows] of Object.entries(res?.families ?? {})) {
      if (Array.isArray(rows)) families[family] = rows;
    }
    return { families, note: res?.note ?? null };
  } catch {
    return { families: {}, note: null };
  }
}

/** Subscription quotas from the engine; empty when the engine is not running.
 * `stale = true`：两条取数路都失败，entries 是上一次成功的快照——UI 必须
 * 标注（2026-11-13 全量审计批，别让静止数字冒充实时额度）。 */
export type EngineQuotaResult = {
  entries: EngineQuotaEntry[];
  stale: boolean;
  fetchedAt?: number | null;
  issue?: import("./types").EngineQuotaIssue;
};

export async function engineQuota(force = false): Promise<EngineQuotaResult> {
  if (!isTauriRuntime()) {
    const settings = previewModelSettingsQuotas();
    if (settings) return { entries: settings, stale: false };
    return previewScene() === "ref"
      ? { entries: sceneQuotaEntries, stale: false }
      : { entries: [], stale: false };
  }
  try {
    const res = await invoke<Partial<EngineQuotaResult>>("engine_quota", { force });
    if (!res || !Array.isArray(res.entries) || typeof res.stale !== "boolean") {
      return { entries: [], stale: true, issue: "failed" };
    }
    return {
      entries: res.entries,
      stale: res.stale,
      fetchedAt: res.fetchedAt,
      issue: res.issue ?? undefined,
    };
  } catch {
    return { entries: [], stale: true, issue: "failed" };
  }
}

/**
 * Cheap text settings and title/branch/commit requests live in
 * `lib/cheapText.ts` (P1-13). Re-exported here so existing imports keep working.
 */
export {
  CHEAP_TEXT_TITLE_EVENT,
  DEFAULT_CHEAP_TEXT_SETTINGS,
  cheapTextConfigured,
  cheapTextViewToDraft,
  generateCheapText,
  getCheapTextSettings,
  listCheapTextSources,
  normalizeCheapTextDraft,
  requestCheapBranchName,
  requestCheapCommitMessage,
  requestCheapSessionTitle,
  requestCheapTitle,
  saveCheapTextSettings,
  subscribeCheapTitle,
} from "./cheapText";
export type {
  CheapTextKind,
  CheapTextSaveResult,
  CheapTextSettings,
  CheapTextSettingsDraft,
  CheapTextSource,
} from "./cheapText";

/** Manually stop the gateway (self-spawned instances only; reused installs no-op). */
export async function engineStop(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("engine_stop");
  } catch {
    // stop is best-effort; the popover refreshes state right after anyway.
  }
}

/** Result of comparing local magpie with GitHub latest stable. */
export type EngineUpdateInfo = {
  currentVersion?: string | null;
  embeddedVersion?: string | null;
  latestVersion?: string | null;
  updateAvailable: boolean;
  canRestoreFactory: boolean;
  note?: string | null;
};

/** Check whether a newer stable magpie is on GitHub. */
export async function engineCheckUpdate(): Promise<EngineUpdateInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<EngineUpdateInfo>("engine_check_update");
  } catch {
    return null;
  }
}

/**
 * Download GitHub latest stable CLI into ~/.marionette/engine (local authority)
 * and restart the gateway. UI follows download/state events.
 */
export async function engineUpdate(): Promise<EngineStatus | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<EngineStatus>("engine_update");
}

/** Runtime engine-form preference (escape hatch): rust in-process | magpie child. */
export type EnginePreferenceInfo = {
  choice: "rust" | "magpie";
  magpieInstalled: boolean;
  magpieVersion?: string | null;
  running: boolean;
  runningVersion?: string | null;
};

export async function enginePreferenceGet(): Promise<EnginePreferenceInfo | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<EnginePreferenceInfo>("engine_preference_get");
  } catch {
    return null;
  }
}

/** Switch engine form (rust <-> magpie); backend stops and restarts the gateway. */
export async function enginePreferenceSet(choice: "rust" | "magpie"): Promise<EnginePreferenceInfo | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<EnginePreferenceInfo>("engine_preference_set", { choice });
}

/** Re-extract the factory seed baked into the exe, then restart the gateway. */
export async function engineRestoreFactory(): Promise<EngineStatus | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<EngineStatus>("engine_restore_factory");
}

/** Agent proxy config: single exit address injected into spawned agents. */
export async function getProxyConfig(): Promise<ProxyConfig> {
  if (!isTauriRuntime()) return { enabled: false, url: "" };
  return await invoke<ProxyConfig>("get_proxy_config");
}

/** Persist the proxy config (App restarts the live agent afterwards). */
export async function setProxyConfig(config: ProxyConfig): Promise<void> {
  await invoke("set_proxy_config", { config });
}

/** Round-trip through `url` to OpenAI's API; reports latency or failure. */
export async function testProxy(url: string): Promise<ProxyTestResult> {
  return await invoke<ProxyTestResult>("test_proxy", { url });
}

// ── Telegram 远程桥（docs/plans/telegram-bridge.md）──────────────────────────────

/** 通知偏好（落 ~/.marionette/telegram.json）。 */
export type TelegramPrefs = {
  notifyTurn: boolean;
  notifyWait: boolean;
  notifyError: boolean;
  contentPreview: boolean;
};

/** 配对请求（bot 收到第一条私聊消息后挂起，等这里确认）。 */
export type TelegramPendingPairing = {
  username: string;
  firstName: string;
  chatId: number;
  receivedAtMs: number;
};

export type TelegramStatus = {
  configured: boolean;
  enabled: boolean;
  botUsername: string | null;
  paired: boolean;
  pairedUsername: string | null;
  pendingPairing: TelegramPendingPairing | null;
  prefs: TelegramPrefs;
  lastError: string | null;
};

export type TelegramSave = {
  enabled?: boolean;
  /** 空串 = 清除 token；不传 = 不动。 */
  token?: string;
  prefs?: TelegramPrefs;
};

/** `telegram-remote-inbound` 事件载荷（手机发来的文字 → performSend）。 */
export type TelegramInbound = {
  sessionId: string;
  text: string;
  messageId: number | null;
};

export const TELEGRAM_INBOUND_EVENT = "telegram-remote-inbound";

/**
 * `marionette-delegate-event` 事件载荷（AI 派活的任务卡，Rust broker →
 * 前端父会话 rail）。只有 staffId 为空（普通会话派）的任务会发这条事件；
 * chief 任务走员工面板。kind 对齐任务账本的 TaskEvent kind。
 */
export type DelegateTaskEventPayload = {
  /** 父会话（发起派活的会话）。 */
  sessionId: string;
  /** task.started / task.completed / task.failed / task.cancelled / task.interrupted */
  kind: string;
  task: ChiefTask;
};

export const DELEGATE_TASK_EVENT = "marionette-delegate-event";

/** `telegram-remote-command` 事件载荷（Rust 命令面 → 前端执行 → result 回执）。 */
export type TelegramCommand =
  | {
      kind: "newSession";
      /** true = 建在聊天区（projectId 为 null）。 */
      chat: boolean;
      projectId: string | null;
      agentId: string;
      modelId?: string | null;
      modelLabel?: string | null;
      modeId?: string | null;
      modeLabel?: string | null;
    }
  | {
      kind: "setModel";
      sessionId: string;
      modelId: string;
      modelLabel?: string | null;
    };

export const TELEGRAM_COMMAND_EVENT = "telegram-remote-command";

/** 远程命令（/new、/model）执行完的回执；bindSessionId 同时切换裸文本绑定。 */
export async function telegramRemoteResult(
  text: string,
  bindSessionId?: string | null,
): Promise<void> {
  try {
    await invoke("telegram_remote_result", {
      text,
      bindSessionId: bindSessionId ?? null,
    });
  } catch {
    // 回执是尽力而为；失败只影响手机上少一条确认。
  }
}

export async function telegramStatus(): Promise<TelegramStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<TelegramStatus>("telegram_remote_status");
  } catch {
    return null;
  }
}

/** 保存设置。带新 token 时后端先 getMe 校验，失败会 throw（错误给浮层显示）。 */
export async function telegramSave(config: TelegramSave): Promise<TelegramStatus> {
  return await invoke<TelegramStatus>("telegram_remote_save", { config });
}

export async function telegramAcceptPairing(): Promise<TelegramStatus> {
  return await invoke<TelegramStatus>("telegram_remote_accept_pairing");
}

export async function telegramDismissPairing(): Promise<TelegramStatus> {
  return await invoke<TelegramStatus>("telegram_remote_dismiss_pairing");
}

export async function telegramResetPairing(): Promise<TelegramStatus> {
  return await invoke<TelegramStatus>("telegram_remote_reset_pairing");
}

/** performSend 之后的回执：ok=false 带错误摘要，后端把它推回手机。 */
export async function telegramAck(
  ok: boolean,
  error: string | null,
  messageId: number | null,
  sessionId: string,
): Promise<void> {
  try {
    await invoke("telegram_remote_ack", {
      ok,
      error: error ?? null,
      messageId,
      sessionId,
    });
  } catch {
    // ack 是尽力而为；失败只影响手机上少一条 ✓。
  }
}

// ── 跨 agent 共享记忆（memory.rs） ──────────────────────────────────────

export type MemoryScope = { projectId?: string | null; spaceId?: string | null };
export type MemoryTarget = MemoryScope & { sessionId?: string | null; expectedProject?: string | null; expectedSpace?: string | null };
export type MemoryEntry = MemoryScope & {
  id: string;
  pinned?: boolean;
  hasPrevious?: boolean;
  source: string;
  title: string;
  text: string;
  enabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  originPath?: string | null;
  originMtimeMs?: number | null;
};

export type MemoryStore = {
  targets?: { id: string; name: string; rootPath?: string; spaces: { id: string; name: string; archived: boolean }[] }[];
  active?: MemoryScope & { sessionId?: string | null; skipProjectMemory?: boolean };
  injection?: { eligible: number; included: number; tokens: number; unreadable: boolean } | null;
  version: number;
  enabled: boolean;
  entries: MemoryEntry[];
};

export type MemoryImportSource = {
  source: string;
  title: string;
  path: string;
  exists: boolean;
  bytes: number;
  mtimeMs: number;
  excerpt: string;
};

export type MemoryImportResult = {
  imported: string[];
  updated: string[];
  unchanged: string[];
  sources: MemoryImportSource[];
};

export async function memoryGet(sessionId?: string | null): Promise<MemoryStore> {
  if (!isTauriRuntime()) return mockMemoryStore;
  return await invoke<MemoryStore>("memory_get", { sessionId: sessionId ?? null });
}

export async function memoryAdd(
  title: string,
  text: string,
  source?: string,
  destination?: MemoryTarget,
): Promise<MemoryEntry> {
  return await invoke<MemoryEntry>("memory_add", {
    title,
    text,
    source: source ?? null,
    destination: destination ?? null,
  });
}

export async function memoryRestore(id: string, expected: number): Promise<void> {
  await invoke("memory_restore", { id, expected });
}

export async function memoryPin(id: string, pinned: boolean, expected: number): Promise<void> {
  await invoke("memory_pin", { id, pinned, expected });
}

export async function memoryUpdate(id: string, title: string, text: string, expected?: number): Promise<void> {
  await invoke("memory_update", { id, title, text, expected });
}

export async function memoryDelete(id: string, expected?: number): Promise<void> {
  await invoke("memory_delete", { id, expected });
}

export async function memorySetEntryEnabled(
  id: string,
  enabled: boolean,
  expected?: number,
): Promise<void> {
  await invoke("memory_set_entry_enabled", { id, enabled, expected });
}

export async function memoryImportPreview(): Promise<{
  sources: MemoryImportSource[];
}> {
  return await invoke("memory_import_preview");
}

export type MemoryRoutes = { models: string[]; preferred: string | null };

export async function memoryDistillRoutes(): Promise<MemoryRoutes> {
  return await invoke("memory_distill_routes");
}

export async function memoryDistillPreview(sessionId: string): Promise<{ excerpt: string; routes: MemoryRoutes }> {
  return await invoke("memory_distill_preview", { sessionId });
}

export type GroupDraft = Pick<import("./projectSpaces").Space, "instructions" | "focusPaths" | "referenceFiles">;
export async function spaceDraft(excerpt: string, model: string): Promise<GroupDraft> {
  return invoke("space_draft", { excerpt, model });
}

export async function memoryDistill(excerpt: string, model: string): Promise<{ draft: string }> {
  return await invoke("memory_distill", { excerpt, model });
}

// ── 共通插件层（plugins.rs / plugin_host.rs） ───────────────────────────
// Install once, every agent gets it: enabled plugins ride the tools-mcp
// loopback server as url-type session/new entries (zcode included).
// （DSH 专属插件面板 2026-11-06 已删——统一入口只此一处。）

export async function universalPluginsList(): Promise<UniversalPlugin[]> {
  if (!isTauriRuntime()) return [];
  // 防御：后端形状异常时给空清单，不让面板整页崩掉。
  const list = await invoke<unknown>("plugins_list");
  return Array.isArray(list) ? (list as UniversalPlugin[]) : [];
}

export async function universalPluginAdd(spec: UniversalPluginSpec): Promise<UniversalPlugin> {
  return await invoke("plugins_add", { spec });
}

export async function universalPluginRemove(id: string): Promise<void> {
  await invoke("plugins_remove", { id });
}

export async function universalPluginSetEnabled(id: string, enabled: boolean): Promise<void> {
  await invoke("plugins_set_enabled", { id, enabled });
}

export async function universalPluginProbe(id: string): Promise<PluginProbe> {
  return await invoke("plugins_probe", { id });
}

// ── 技能（skills/，目录即登记处；停用 = .disabled 标记，2026-11-06） ──

export async function universalSkillsList(): Promise<UniversalSkill[]> {
  if (!isTauriRuntime()) return [];
  const list = await invoke<unknown>("skills_list");
  return Array.isArray(list) ? (list as UniversalSkill[]) : [];
}

export async function skillInstall(sourcePath: string, id?: string): Promise<UniversalSkill> {
  return await invoke("skill_install", { sourcePath, id: id ?? null });
}

export async function skillRemove(id: string): Promise<void> {
  await invoke("skill_remove", { id });
}

export async function skillSetEnabled(id: string, enabled: boolean): Promise<void> {
  await invoke("skill_set_enabled", { id, enabled });
}

// ── Chief 探针（M0 诊断面，非产品 UI；docs/research/telegram-chief/） ──
//
// 从 Rust 直接驱动一个完整 ACP 回合（start → prompt → wait_turn_idle → stop），
// 验证无人值守路径与 durable event tee。ChiefBroker 落地后由真正的驱动路径替换。

export interface ChiefProbeDriveArgs {
  agentId: string;
  cwd: string;
  prompt: string;
  /** 回合等待上限秒数；缺省 900，上限 3600。 */
  timeoutSecs?: number;
}

export async function chiefProbeDrive(args: ChiefProbeDriveArgs): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return await invoke("chief_probe_drive", {
    agentId: args.agentId,
    cwd: args.cwd,
    prompt: args.prompt,
    timeoutSecs: args.timeoutSecs ?? null,
  });
}

export async function chiefProbeStop(sessionId: string): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return await invoke("chief_probe_stop", { sessionId });
}

export async function chiefProbeReplay(sessionId: string): Promise<unknown> {
  if (!isTauriRuntime()) return null;
  return await invoke("chief_probe_replay", { sessionId });
}

// ── Chief 远程助理（docs/research/telegram-chief/，M1） ──

export interface ChiefProjectPolicy {
  projectId: string;
  enabled: boolean;
  remoteMode: "read_only" | "approve_writes" | "write_preauthorized" | "blocked";
  allowedAgents: string[];
  defaultAgentId?: string | null;
  defaultModel?: string | null;
  maxConcurrentWorkers: number;
  maxTaskMinutes: number;
  allowComputerUse: boolean;
  selfModification: boolean;
}

export interface ChiefConfig {
  version: number;
  mode: "off" | "relay" | "chief";
  chiefSessionId?: string | null;
  chiefAgentId?: string | null;
  chiefModel?: string | null;
  allowedProjects: ChiefProjectPolicy[];
  maxConcurrentWorkers: number;
}

export type TaskBudget = {
  state: "running" | "warned" | "handoff" | "paused" | "resuming";
  used: number;
  soft: number;
  hard: number;
  elapsedMs: number;
  minutes: number;
  graceMinutes: number;
  warnedAtMs?: number | null;
  revision: number;
  onHard: "handoff" | "stop" | "ask";
};

export async function delegationBudgetAction(taskId: string, revision: number, action: "extend" | "hold"): Promise<ChiefTask> {
  return invoke("delegation_budget_action", { taskId, revision, action });
}

export interface ChiefTask {
  budget?: TaskBudget | null;
  toolCalls?: number;
  elapsedMs?: number;
  taskId: string;
  requestId: string;
  staffId?: string | null;
  chiefSessionId: string;
  title: string;
  goal: string;
  projectId: string;
  workerSessionId?: string | null;
  agentId: string;
  model?: string | null;
  /** Engine model actually bound to the worker (UI display truth). */
  bridgeModel?: string | null;
  /** bridgeModel when present, otherwise model. */
  displayModel?: string | null;
  /** Billing/authentication source resolved from the engine provider record. */
  displayProvider?: string | null;
  routingReason?: "explicit" | "projectDefault" | "priority" | "default" | null;
  billingSourceId?: string | null;
  /** Model portion of displayModel, without the provider routing segment. */
  displayModelName?: string | null;
  /** Explicit delegated reasoning tier; absent means the agent default. */
  displayEffort?: string | null;
  preferredEffort?: string | null;
  /** Raw persisted bridge binding from Task; list endpoints may expose it. */
  bridge?: { entryId: string; modelId: string } | null;
  status: "proposed" | "starting" | "running" | "waiting_user" | "completed" | "failed" | "cancelled" | "interrupted";
  waitingReason?: "permission" | "question" | "plan_approval" | "user_input" | "user_interrupt" | "auto_retry" | "budget" | null;
  turnCount?: number;
  costUsd?: number;
  createdAt: number;
  updatedAt: number;
  lastEventAt: number;
  lastSummary?: string | null;
  stopReason?: string | null;
  error?: string | null;
  /** 二至五期字段（旧账没有这些键，全按可选消费）。 */
  retryAt?: number | null;
  retryCount?: number;
  hasOutputSchema?: boolean;
  structuredOutput?: unknown | null;
  checkpointBase?: string | null;
  targetProviderInstanceId?: string | null;
  targetOptions?: unknown | null;
  unsupportedOptions?: string[];
  role?: "general" | "implementation" | "research" | "review" | "design" | "test" | null;
  workspaceMode?: "shared" | "worktree" | string | null;
  workspacePath?: string | null;
  workspaceBranch?: string | null;
  maxModelCalls?: number;
  maxCostUsd?: number;
  /** 以下四个键只在 `chief_tasks_list_all` 的整行上（`task_with_presentation`）；
   * `task_card` 载荷没有它们。旧账缺键，全按可选消费。 */
  checkpointBaseCommit?: string | null;
  checkpointRepoRoot?: string | null;
  /** 完成时的产物摘要（展示字符串，如「触及文件：a, b」）。 */
  artifacts?: string[];
  /** 完成时工具声明触及的文件路径（结构化，供「打开交付物」；agent 报什么就是什么）。 */
  touchedFiles?: string[];
}

export type StaffAutonomy = "manual" | "assisted" | "autonomous";

/**
 * Employee profile stored in ~/.marionette/chief/staff.json.
 *
 * Project access and work budgets live here, not in prompt text. A staff
 * session is an ordinary Chat session; this object is the people-first layer
 * above it.
 */
export interface StaffProfile {
  staffId: string;
  name: string;
  title: string;
  persona: string;
  agentId: string;
  model?: string | null;
  allowedProjects: ChiefProjectPolicy[];
  sessionId?: string | null;
  telegramChatId?: number | null;
  autonomy: StaffAutonomy;
  maxActiveTasks: number;
  maxTurnsPerTask: number;
  maxWallMinutesPerTask: number;
  maxModelCallsPerTask: number;
  maxCostPerTaskUsd: number;
  maxReportsPerHour: number;
  notificationCooldownMinutes: number;
  quietHours?: string | null;
  allowBackgroundWork: boolean;
  allowTelegram: boolean;
  pausedUntilUserResumes: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StaffMemoryJournal {
  date: string;
  body: string;
  meta?: {
    bytes?: number;
    updatedAt?: number;
    sourceRefs?: Array<Record<string, unknown>>;
  };
}

export interface StaffMemorySnapshot {
  staffId: string;
  index?: { tombstones?: Array<{ target: string }> };
  pinned: string;
  state: string;
  recentJournals: StaffMemoryJournal[];
  proposals?: Array<{
    proposalId: string;
    staffId: string;
    kind: string;
    text: string;
    status: string;
    createdAt: number;
  }>;
}

export type StaffCommitmentStatus =
  | "open"
  | "due"
  | "done"
  | "cancelled"
  | "expired";

export interface StaffCommitment {
  commitmentId: string;
  staffId: string;
  text: string;
  kind: "follow_up" | "reminder" | "promise" | "condition";
  dueAt?: number | null;
  condition?: string | null;
  sourceRef?: string | null;
  status: StaffCommitmentStatus;
  createdAt: number;
  completedAt?: number | null;
}

export interface StaffRegistrySnapshot {
  paused: boolean;
  staff: StaffProfile[];
}

/** AI 派活工具面开关（默认开；Ctrl K 面板切换，进程级不落盘）。 */
export async function delegationEnabled(): Promise<boolean> {
  return invoke("delegation_enabled");
}

export async function setDelegationEnabled(enabled: boolean): Promise<void> {
  await invoke("set_delegation_enabled", { enabled });
}

/**
 * 用户从界面停止一个 AI 派活任务（父对话卡片的「停止」/ 后台任务面板的 ×）。
 * 连额度午休中的任务一起停：清掉重试排程、取消回合、收掉 worker 进程。
 */
export async function delegationCancelTask(taskId: string): Promise<{ ok: boolean }> {
  return invoke("delegation_cancel_task", { taskId });
}

export type DelegateTranscriptEvent = {
  cursor?: number;
  kind?: string | null;
  method?: string | null;
  tool?: string | null;
  text?: string | null;
};

export type DelegateTranscript = {
  task: ChiefTask;
  events: DelegateTranscriptEvent[];
  returned?: number;
  total?: number;
  nextCursor?: number;
  unchanged?: boolean;
  hasMore?: boolean;
  note?: string;
};

/** Interrupt the worker's current turn but keep the task alive. */
export async function delegationInterruptTask(taskId: string): Promise<{ task: ChiefTask }> {
  return invoke("delegation_interrupt_task", { taskId });
}

/** Send a follow-up / answer to a worker. interrupt=true cancels its current turn first. */
export async function delegationSendTask(
  taskId: string,
  message: string,
  interrupt = true,
): Promise<{ task: ChiefTask }> {
  return invoke("delegation_send_task", { taskId, message, interrupt });
}

/** 回滚一个 AI 派活的任务（tracked 文件恢复到任务开始时的存档点）。 */
export async function delegationRollbackTask(taskId: string): Promise<{
  restored: string[];
  untracked: number;
  base: string;
  note: string;
}> {
  return invoke("delegation_rollback_task", { taskId });
}

export async function chiefTasksListAll(): Promise<ChiefTask[]> {
  if (!isTauriRuntime()) return previewScene() === "ref" ? sceneChiefTasks : [];
  const value = await invoke<{ tasks?: ChiefTask[] }>("chief_tasks_list_all");
  return Array.isArray(value?.tasks) ? value.tasks : [];
}

/** 账本里的一条任务事件（`events.jsonl` 行；camelCase，与 Rust `TaskEvent` 对齐）。 */
export interface ChiefTaskEvent {
  /** 回执的唯一键。`seq` 在锁外计算、启动修剪后会重复，不能当去重键。 */
  eventId: string;
  seq: number;
  taskId: string;
  kind: string;
  status?: ChiefTask["status"] | null;
  summary?: string | null;
  /** 员工被这条回执唤醒的时间；null = 还没唤醒。不是「用户看过」。 */
  deliveredAt?: number | null;
  ts: number;
}

/** 员工任务动作的回执信封（与员工 agent 的 MCP 工具同形）：`ok=false` 时带 error / note。 */
export type StaffTaskEnvelope = { ok: boolean; error?: string; note?: string };

/**
 * 员工任务的界面事件（Rust → 前端）。只当「账本变了」的脏信号：员工任务卡是账本的
 * 渲染期投影，收到后重读账本即可，载荷刻意不带任务体。
 */
export const STAFF_TASK_EVENT = "marionette-staff-task-event";

export type StaffTaskEventPayload = {
  taskId: string;
  staffId: string;
  kind: string;
  status?: ChiefTask["status"] | null;
  at?: number;
};

function staffEnvelopeOf(value: unknown): StaffTaskEnvelope {
  if (!value || typeof value !== "object") return { ok: false };
  const record = value as Record<string, unknown>;
  return {
    ok: record.ok === true,
    error: typeof record.error === "string" ? record.error : undefined,
    note: typeof record.note === "string" ? record.note : undefined,
  };
}

/** 某个任务的账本事件（时间线用，只读；不推进员工的「读取即送达」游标）。 */
export async function chiefTaskEvents(taskId: string): Promise<ChiefTaskEvent[]> {
  if (!isTauriRuntime()) return [];
  const value = await invoke<{ events?: ChiefTaskEvent[] }>("chief_task_events", { taskId });
  return Array.isArray(value?.events) ? value.events : [];
}

/** 界面停止一个员工任务（终态；幂等）。 */
export async function chiefTaskCancel(taskId: string): Promise<StaffTaskEnvelope> {
  if (!isTauriRuntime()) return { ok: false };
  return staffEnvelopeOf(await invoke("chief_task_cancel", { taskId }));
}

/** 界面继续一个已中断的员工任务。恢复会重新下发原始目标。 */
export async function chiefTaskResume(
  taskId: string,
  note: string | null = null,
): Promise<StaffTaskEnvelope> {
  if (!isTauriRuntime()) return { ok: false };
  return staffEnvelopeOf(await invoke("chief_task_resume", { taskId, note }));
}

/** 界面向员工任务的 worker 追加指令（worker 在回合中会回 `worker_busy`）。 */
export async function chiefTaskSend(
  taskId: string,
  message: string,
  interrupt = false,
): Promise<StaffTaskEnvelope> {
  if (!isTauriRuntime()) return { ok: false };
  return staffEnvelopeOf(await invoke("chief_task_send", { taskId, message, interrupt }));
}

export type StaffProjectLimit = Pick<
  ChiefProjectPolicy,
  "projectId" | "enabled" | "remoteMode" | "allowComputerUse" | "selfModification"
>;

export async function chiefStaffProjectLimits(): Promise<StaffProjectLimit[]> {
  if (!isTauriRuntime()) return [];
  return await invoke<StaffProjectLimit[]>("chief_staff_project_limits");
}

export async function chiefStaffList(): Promise<StaffRegistrySnapshot> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref" ? sceneStaffSnapshot : { paused: false, staff: [] };
  }
  const value = await invoke<StaffRegistrySnapshot>("chief_staff_list");
  return {
    paused: Boolean(value?.paused),
    staff: Array.isArray(value?.staff) ? value.staff : [],
  };
}

export async function chiefStaffSave(profile: StaffProfile): Promise<StaffProfile | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffProfile>("chief_staff_save", { profile });
}

export async function chiefStaffDelete(
  staffId: string,
  opts: { deleteSession?: boolean; clearMemory?: boolean } = {},
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("chief_staff_delete", {
    staffId,
    deleteSession: opts.deleteSession ?? false,
    clearMemory: opts.clearMemory ?? false,
  });
}

export async function chiefStaffEnsureSession(staffId: string): Promise<string | null> {
  if (!isTauriRuntime()) {
    return previewScene() === "ref" && staffId === sceneStaffSnapshot.staff[0]?.staffId ? SCENE_SESSION_STAFF_ID : null;
  }
  return await invoke<string>("chief_staff_ensure_session", { staffId });
}

export async function chiefStaffSetPaused(paused: boolean): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return await invoke<number>("chief_staff_set_paused", { paused });
}

export async function chiefStaffMemory(staffId: string): Promise<StaffMemorySnapshot | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffMemorySnapshot>("chief_staff_memory", { staffId });
}

export async function chiefStaffMemoryWrite(
  staffId: string,
  layer: "pinned" | "state",
  text: string,
  expected: string,
): Promise<StaffMemorySnapshot | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffMemorySnapshot>("chief_staff_memory_write", {
    staffId,
    layer,
    text,
    expected,
  });
}

export async function chiefStaffMemoryResolveProposal(
  staffId: string,
  proposalId: string,
  accept: boolean,
  layer: "pinned" | "state" = "state",
): Promise<StaffMemorySnapshot | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffMemorySnapshot>("chief_staff_memory_resolve_proposal", {
    staffId,
    proposalId,
    accept,
    layer,
  });
}

export async function chiefStaffMemoryForget(staffId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("chief_staff_memory_forget", { staffId });
}

export async function chiefCommitmentsList(staffId: string): Promise<StaffCommitment[]> {
  if (!isTauriRuntime()) return [];
  const value = await invoke<{ commitments?: StaffCommitment[] }>("chief_commitments_list", {
    staffId,
  });
  return Array.isArray(value?.commitments) ? value.commitments : [];
}

export async function chiefCommitmentAdd(
  staffId: string,
  commitment: Pick<StaffCommitment, "text" | "kind" | "dueAt" | "condition" | "sourceRef">,
): Promise<StaffCommitment | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffCommitment>("chief_commitment_add", { staffId, commitment });
}

export async function chiefCommitmentComplete(
  staffId: string,
  commitmentId: string,
  cancelled = false,
): Promise<StaffCommitment | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<StaffCommitment>("chief_commitment_complete", {
    staffId,
    commitmentId,
    cancelled,
  });
}

export async function chiefStopAll(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return await invoke<number>("chief_stop_all");
}

export async function chiefTeeReplay(sessionId: string): Promise<{ events?: unknown[]; badLines?: number } | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<{ events?: unknown[]; badLines?: number }>("chief_tee_replay", { sessionId });
}

export async function chiefTeeConsume(sessionId: string, uptoSeq: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("chief_tee_consume", { sessionId, uptoSeq });
}

export async function chiefTeeCursor(sessionId: string): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return await invoke<number>("chief_tee_cursor", { sessionId });
}

/** P0-3: content-free tee health (counts only) for the worker notice. */
export async function chiefTeeHealth(sessionId: string): Promise<import("./chiefTee").ChiefTeeHealth | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<import("./chiefTee").ChiefTeeHealth>("chief_tee_health", { sessionId });
}

/** P0-3: one bounded slice of the immutable tee for segmented recovery. */
export async function chiefTeeReplaySegment(
  sessionId: string,
  afterSeq: number,
  limit: number,
): Promise<{
  events?: unknown[];
  badLines?: number;
  hasMore?: boolean;
  nextSeq?: number;
} | null> {
  if (!isTauriRuntime()) return null;
  return await invoke<{
    events?: unknown[];
    badLines?: number;
    hasMore?: boolean;
    nextSeq?: number;
  }>("chief_tee_replay_segment", { sessionId, afterSeq, limit });
}
