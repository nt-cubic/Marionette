/**
 * verify-codex-speed-goal — Codex Fast / Persistent plumbing (pure data).
 *
 * Two features ride on the same adapter build:
 *  - Fast / Ultrafast: boolean config options (`fast-mode` / `ultrafast-mode`)
 *    advertised per model. The Composer only shows what this model advertises,
 *    and a patch only ever names an advertised id (Rust covers that half; see
 *    `cargo test --bin marionette speed_`).
 *  - Persistent: an effort level named `persistent` (the desktop app's
 *    infinity button), plus goal snapshots the adapter publishes under
 *    `_meta.jetbrains.air.goal` whenever the client advertised the AIR
 *    extension — which Marionette does for typed session failures.
 *
 * This script guards the reading half: AIR goal snapshots (primary) and the
 * legacy `_meta.codex.goal` fallback, plus localized status words.
 *
 * Run: npx tsx scripts/verify-codex-speed-goal.mts
 */

import {
  goalStatusLabel,
  parseCodexGoalSnapshot,
  parseCodexGoalUpdate,
} from "../src/lib/acpMeta";
import {
  extractAcpUpdateText,
  parseBackgroundSubagentStart,
} from "../src/lib/acpTranscript";
import { parseTranscriptEvents } from "../src/lib/transcript";
import { applyLocale } from "../src/lib/i18n";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  ok  ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

await applyLocale("zh-CN");

const airUpdate = {
  sessionUpdate: "session_info_update",
  _meta: {
    jetbrains: {
      air: {
        version: 1,
        goal: {
          objective: "Port the renderer to WebGPU",
          status: "active",
          tokenBudget: 120_000,
          tokensUsed: 4_200,
          timeUsedSeconds: 900,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_900_000,
          controlMethod: "_session/goal",
        },
      },
    },
  },
};

const air = parseCodexGoalSnapshot(airUpdate as Record<string, unknown>);
check("AIR snapshot is found", air !== undefined && air !== null);
check("AIR objective", air?.objective === "Port the renderer to WebGPU");
check("AIR status active", air?.status === "active");
check("AIR budget", air?.tokenBudget === 120_000 && air?.tokensUsed === 4_200);
check("AIR time used", air?.timeUsedSeconds === 900);

// The flattened `"jetbrains.air"` spelling some writers use.
const flat = parseCodexGoalSnapshot({
  _meta: {
    "jetbrains.air": {
      goal: { objective: "Flat spelling", status: "paused" },
    },
  },
} as Record<string, unknown>);
check("flattened AIR namespace parses", flat?.objective === "Flat spelling");
check("paused survives", flat?.status === "paused");
check("missing budget stays null", flat?.tokenBudget === null);

// Legacy codex namespace still works (older adapters).
const legacy = parseCodexGoalSnapshot({
  _meta: { codex: { goal: { objective: "Legacy goal", status: "complete" } } },
} as Record<string, unknown>);
check("legacy codex.goal still parses", legacy?.objective === "Legacy goal");

// Absent vs cleared are different answers.
check(
  "no goal field = undefined (says nothing)",
  parseCodexGoalSnapshot({ _meta: { codex: { error: { message: "x" } } } } as Record<
    string,
    unknown
  >) === undefined,
);
check(
  "goal null = cleared",
  parseCodexGoalSnapshot({ _meta: { jetbrains: { air: { goal: null } } } } as Record<
    string,
    unknown
  >) === null,
);

// Adapter vocabulary: usage/budget limits collapse to `limited`.
const limited = parseCodexGoalSnapshot({
  _meta: { jetbrains: { air: { goal: { objective: "Limited", status: "usageLimited" } } } },
} as Record<string, unknown>);
check("usageLimited maps to limited", limited?.status === "limited");

// Status words are localized (zh dictionary pinned above).
check("status label zh active", goalStatusLabel("active") === "进行中");
check("status label zh paused", goalStatusLabel("paused") === "已暂停");
check("status label zh limited", goalStatusLabel("limited") === "额度受限");
check("unknown status passes through", goalStatusLabel("weird") === "weird");

// The transcript card still comes from the same parse (title + stable id shape).
const marker = parseCodexGoalUpdate(airUpdate as Record<string, unknown>);
check("goal card is built", marker !== null && marker.toolName === "create_goal");
check("goal card title carries the objective", marker?.title.includes("Port the renderer to WebGPU"));
check("goal card id is namespaced", marker?.toolCallId.startsWith("codex-goal-"));

// Command output rides `_meta.terminal_output_delta`; appending it is what puts
// what a shell command printed onto its card (Codex does this with or without
// the AIR contract).
const streamed = extractAcpUpdateText({
  params: {
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      _meta: { terminal_output_delta: { data: "hi", terminal_id: "exec-1" } },
    },
  },
} as Record<string, unknown>);
check("terminal chunk lands in the detail", streamed?.toolDetail === "hi");
check("terminal chunk is append-only", streamed?.toolDetailAppend === true);
check("terminal chunk keeps the tool id", streamed?.toolCallId === "exec-1");

const exited = extractAcpUpdateText({
  params: {
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      _meta: { terminal_exit: { exit_code: 2, signal: null, terminal_id: "exec-1" } },
    },
  },
} as Record<string, unknown>);
check("non-zero exit is noted", exited?.toolDetail?.includes("[exit 2]") === true);

const cleanExit = extractAcpUpdateText({
  params: {
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "exec-1",
      _meta: { terminal_exit: { exit_code: 0, signal: null, terminal_id: "exec-1" } },
    },
  },
} as Record<string, unknown>);
check("zero exit stays quiet", !cleanExit?.toolDetail?.includes("[exit"));

// 2026-12-14: the background-announcement heuristic scanned any tool output.
// Reading this very module (it contains the trigger sentence and
// `subagent_id:`) turned the read card into a stuck "Subagent" card.
const fileText = [
  "Read file D:\\repo\\src\\lib\\acpTranscript.ts, lines 1000-1079",
  "1000: // Keep a compact, parseable snapshot",
  "1074:   bgStart && /Subagent started in background/i.test(toolDetail ?? \"\"),",
  "1058:   const spawnInput = bgStart?.id ? `subagent_id: ${bgStart.id}` : toolInput;",
].join("\n");
check(
  "a file that mentions the trigger words is not an announcement",
  parseBackgroundSubagentStart(fileText) === null,
);
check(
  "a real leading announcement still parses",
  parseBackgroundSubagentStart(
    "[background] Port the renderer\nagentId: agent-42\ndescription: port it",
  )?.id === "agent-42",
);
const readPart = extractAcpUpdateText({
  params: {
    update: {
      sessionUpdate: "tool_call_update",
      toolCallId: "read-1",
      title: "read",
      kind: "read",
      status: "completed",
      rawInput: { path: "D:\\repo\\src\\lib\\acpTranscript.ts", offset: 1000, limit: 79 },
      content: [{ type: "content", content: { type: "text", text: fileText } }],
    },
  },
} as Record<string, unknown>);
check("reading the detector's source stays a normal tool", readPart?.toolName !== "spawn_subagent");
check("its status follows the wire", readPart?.toolStatus === "completed");

const repaired = parseTranscriptEvents([
  {
    type: "tool_call",
    sessionId: "s1",
    createdAt: new Date(0).toISOString(),
    toolCallId: "read-1",
    status: "in_progress",
    title: "read",
    toolName: "spawn_subagent",
    input: "subagent_id: ${bgStart.id}`",
    detail: fileText,
  },
  {
    type: "tool_call",
    sessionId: "s1",
    createdAt: new Date(0).toISOString(),
    toolCallId: "edit-1",
    status: "in_progress",
    title: "edit",
    toolName: "spawn_subagent",
    input: "subagent_id: `",
    detail: fileText,
  },
  {
    type: "tool_call",
    sessionId: "s1",
    createdAt: new Date(0).toISOString(),
    toolCallId: "spawn-1",
    status: "in_progress",
    title: "Port the renderer",
    toolName: "spawn_subagent",
    input: "subagent_id: agent-42",
    detail: "Subagent started in background",
  },
]);
check("an old false-spawn row loses the subagent name", repaired[0]?.toolName !== "spawn_subagent");
check("an old stuck false-spawn row settles", repaired[0]?.status === "completed");
check("the backtick artifact is repaired too", repaired[1]?.toolName !== "spawn_subagent");
check("a real spawn row is left alone", repaired[2]?.toolName === "spawn_subagent");
check("a real spawn keeps its status", repaired[2]?.status === "in_progress");

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
