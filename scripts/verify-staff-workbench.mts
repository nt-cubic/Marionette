/**
 * verify-staff-workbench: 员工工作台投影的纯函数回归。
 *
 * 覆盖 src/lib/staffWorkbench.ts（阶段映射 / 三组选择器 / 交付路径 / 动作集 /
 * 任务卡并入聊天流）、src/lib/staffReadState.ts（已读时刻）、src/lib/staffUi.ts
 * 的名册计数与时间，以及新文案键的中英对齐。不碰 Tauri、不碰 React。
 *
 * Run: npx tsx scripts/verify-staff-workbench.mts
 */
import assert from "node:assert/strict";
import { zh } from "../src/locales/parts/fe-chief.zh";
import { en } from "../src/locales/parts/fe-chief.en";
import {
  STAFF_LEDGER_EVENT_LABEL_KEY,
  STAFF_PHASE_LABEL_KEY,
  mergeStaffTaskUnits,
  selectStaffWorkbench,
  staffDeliverablePath,
  staffLedgerEventLabelKey,
  staffReceiptKey,
  staffTaskActions,
  staffTaskAnchors,
  staffTaskPhase,
  staffTaskUnitKey,
  tasksForStaff,
  type StaffTaskUnit,
} from "../src/lib/staffWorkbench.ts";
import { buildStaffRoster, staffRowClock } from "../src/lib/staffUi.ts";
import { markStaffRead, staffReadAt } from "../src/lib/staffReadState.ts";
import type { ChiefTask, StaffProfile } from "../src/lib/api.ts";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) {
    console.log(`  ok    ${name}`);
    return;
  }
  failed += 1;
  console.error(`  FAIL  ${name}${detail === undefined ? "" : ` — ${String(detail)}`}`);
}
function section(title: string): void {
  console.log(`\n── ${title} ──`);
}
function run(name: string, body: () => void): void {
  try {
    body();
    check(name, true);
  } catch (error) {
    check(name, false, error instanceof Error ? error.message : error);
  }
}

// ── fixtures ───────────────────────────────────────────────────────────────

/** Fixed UTC anchor so "n minutes ago" is deterministic. */
const NOW = Date.UTC(2026, 10, 30, 9, 0, 0);
const SESSION = "session_staff_a";
const minute = 60_000;
const at = (minutesAgo: number): number => NOW - minutesAgo * minute;
const iso = (ms: number): string => new Date(ms).toISOString();

function task(id: string, status: ChiefTask["status"], extra: Partial<ChiefTask> = {}): ChiefTask {
  return {
    taskId: id,
    requestId: `req-${id}`,
    staffId: "staff_a",
    chiefSessionId: SESSION,
    title: id,
    goal: "",
    projectId: "project_a",
    workerSessionId: `worker-${id}`,
    agentId: "codex",
    status,
    createdAt: at(60),
    // 默认是「刚有动静」：20 分钟无事件会被判成卡死，个别用例再显式改旧。
    updatedAt: at(2),
    lastEventAt: at(2),
    ...extra,
  };
}

const options = { staffId: "staff_a", sessionId: SESSION, now: NOW };

// ── phase: only a real terminal state is delivered / failed ───────────────

section("task phase follows the ledger, never a guess");
run("proposed and starting are accepted", () => {
  assert.equal(staffTaskPhase(task("p", "proposed")), "accepted");
  assert.equal(staffTaskPhase(task("s", "starting")), "accepted");
});
run("running and waiting_user are distinct", () => {
  assert.equal(staffTaskPhase(task("r", "running")), "running");
  assert.equal(staffTaskPhase(task("w", "waiting_user")), "waiting");
});
run("terminal states map one to one", () => {
  assert.equal(staffTaskPhase(task("c", "completed")), "delivered");
  assert.equal(staffTaskPhase(task("f", "failed")), "failed");
  assert.equal(staffTaskPhase(task("i", "interrupted")), "interrupted");
  assert.equal(staffTaskPhase(task("x", "cancelled")), "cancelled");
});
run("every phase has a label key in both languages", () => {
  for (const key of Object.values(STAFF_PHASE_LABEL_KEY)) {
    assert.ok(key in zh, `zh missing ${key}`);
    assert.ok(key in en, `en missing ${key}`);
  }
});

// ── needs you ──────────────────────────────────────────────────────────────

section("needs you: ordered by what blocks, oldest wait first");
run("approval before question, then stalled, interruption, failure", () => {
  const view = selectStaffWorkbench(
    [
      task("q", "waiting_user", { waitingReason: "question", lastEventAt: at(10), updatedAt: at(10) }),
      task("p", "waiting_user", { waitingReason: "permission", lastEventAt: at(3), updatedAt: at(3) }),
      task("st", "running", { lastEventAt: at(30), updatedAt: at(30) }),
      task("i", "interrupted", { updatedAt: at(1) }),
      task("f", "failed", { updatedAt: at(5) }),
      task("ok", "running", { lastEventAt: at(1), updatedAt: at(1) }),
      task("d", "completed", { updatedAt: at(2) }),
    ],
    options,
  );
  assert.deepEqual(
    view.needsYou.map((item) => item.task.taskId),
    ["p", "q", "st", "i", "f"],
  );
  assert.equal(view.pendingCount, 5);
});
run("the longest wait comes first inside one waiting reason", () => {
  const view = selectStaffWorkbench(
    [
      task("late", "waiting_user", { waitingReason: "permission", lastEventAt: at(2), updatedAt: at(2) }),
      task("early", "waiting_user", { waitingReason: "permission", lastEventAt: at(9), updatedAt: at(9) }),
    ],
    options,
  );
  assert.deepEqual(
    view.needsYou.map((item) => item.task.taskId),
    ["early", "late"],
  );
});
run("a failure is not dropped after the five-minute display retention", () => {
  const old = task("old", "failed", { updatedAt: at(120), lastEventAt: at(120) });
  const view = selectStaffWorkbench([old], options);
  assert.equal(view.needsYou.length, 1);
  assert.equal(view.needsYou[0]!.attention, "failure");
});
run("interruptions sort newest first and sit before failures", () => {
  const view = selectStaffWorkbench(
    [
      task("older", "failed", { updatedAt: at(40), lastEventAt: at(40) }),
      task("newer", "interrupted", { updatedAt: at(2), lastEventAt: at(2) }),
      task("mid", "interrupted", { updatedAt: at(20), lastEventAt: at(20) }),
    ],
    options,
  );
  assert.deepEqual(
    view.needsYou.map((item) => item.task.taskId),
    ["newer", "mid", "older"],
  );
});
run("settled work never asks for the user", () => {
  const view = selectStaffWorkbench(
    [task("c", "completed"), task("x", "cancelled")],
    options,
  );
  assert.equal(view.pendingCount, 0);
});

// ── running / delivered ────────────────────────────────────────────────────

section("running and delivered");
run("running holds accepted and live tasks, newest activity first", () => {
  const view = selectStaffWorkbench(
    [
      task("queued", "proposed", { lastEventAt: at(4), updatedAt: at(4) }),
      task("live", "running", { lastEventAt: at(1), updatedAt: at(1) }),
      task("st", "running", { lastEventAt: at(45), updatedAt: at(45) }),
      task("w", "waiting_user", { waitingReason: "question", updatedAt: at(2) }),
    ],
    options,
  );
  assert.deepEqual(
    view.running.map((item) => item.task.taskId),
    ["live", "queued"],
  );
});
run("unread deliveries are the ones delivered after the read mark", () => {
  // 已读时刻是 20 分钟前：之后交付的才算未读（1 分钟前、5 分钟前各一条）。
  const view = selectStaffWorkbench(
    [
      task("fresh", "completed", { updatedAt: at(1), lastEventAt: at(1) }),
      task("recent", "completed", { updatedAt: at(5), lastEventAt: at(5) }),
      task("seen", "completed", { updatedAt: at(50), lastEventAt: at(50) }),
      task("ancient", "completed", { updatedAt: at(200), lastEventAt: at(200) }),
    ],
    { ...options, readAt: at(20), deliveredLimit: 2 },
  );
  assert.equal(view.unreadDelivered, 2);
  assert.deepEqual(
    view.delivered.map((item) => item.task.taskId),
    ["fresh", "recent"],
  );
});
run("no read mark means every delivery is unread", () => {
  const view = selectStaffWorkbench([task("a", "completed", { updatedAt: at(1) })], options);
  assert.equal(view.unreadDelivered, 1);
});

// ── ownership ──────────────────────────────────────────────────────────────

section("ownership");
run("another employee's tasks never leak in", () => {
  const mine = task("mine", "running");
  const theirs = task("theirs", "running", { staffId: "staff_b", chiefSessionId: "session_b" });
  assert.deepEqual(
    tasksForStaff([mine, theirs], "staff_a", SESSION).map((item) => item.taskId),
    ["mine"],
  );
  assert.equal(selectStaffWorkbench([mine, theirs], options).running.length, 1);
});
run("explicit staff identity takes precedence over a stale session link", () => {
  const conflict = task("conflict", "waiting_user", { staffId: "staff_b", chiefSessionId: SESSION });
  assert.equal(selectStaffWorkbench([conflict], options).needsYou.length, 0);
  assert.deepEqual(tasksForStaff([conflict], "staff_b", "session_b"), [conflict]);
});
run("a legacy row without staffId is claimed through the chat session", () => {
  const legacy = task("legacy", "running", { staffId: null });
  assert.equal(tasksForStaff([legacy], "staff_a", SESSION).length, 1);
  assert.equal(tasksForStaff([legacy], "staff_a", "session_other").length, 0);
});

// ── deliverable path and actions ───────────────────────────────────────────

section("deliverable and actions");
run("structured paths win and empty entries are skipped", () => {
  assert.equal(
    staffDeliverablePath({ touchedFiles: ["", "  ", "docs/weekly.md", "src/a.rs"] }),
    "docs/weekly.md",
  );
});
run("an old ledger row without structured paths gets no deliverable", () => {
  // 旧账只有展示字符串；界面不去解析它（不把前端绑死在后端的一句中文文案上）。
  assert.equal(staffDeliverablePath({ touchedFiles: [] }), null);
  assert.equal(staffDeliverablePath({ touchedFiles: undefined }), null);
});
run("actions follow the phase", () => {
  assert.deepEqual(staffTaskActions(task("w", "waiting_user")), ["review", "stop", "open"]);
  assert.deepEqual(staffTaskActions(task("i", "interrupted")), ["resume", "open"]);
  assert.deepEqual(staffTaskActions(task("r", "running")), ["stop", "open"]);
  assert.deepEqual(staffTaskActions(task("q", "proposed")), ["stop", "open"]);
  assert.deepEqual(staffTaskActions(task("x", "cancelled")), ["open"]);
  assert.deepEqual(staffTaskActions(task("d", "completed")), ["open"]);
  assert.deepEqual(
    staffTaskActions(task("f", "completed", { touchedFiles: ["out.md"] })),
    ["deliverable", "open"],
  );
  assert.deepEqual(staffTaskActions(task("n", "running", { workerSessionId: null })), ["stop"]);
});

// ── work card placement ────────────────────────────────────────────────────

section("work card merges into the chat by task creation time");

type Row = { index: number; key: string };
const shape = (units: ReadonlyArray<Row | StaffTaskUnit>): string[] =>
  units.map((unit) =>
    "kind" in unit && unit.kind === "staff_task"
      ? `task:${unit.taskId}@${unit.index}`
      : unit.key,
  );

run("cards land before the first message that is not earlier than the task", () => {
  const chat = [at(70), at(45), at(20), at(5)].map((ms) => ({ createdAt: iso(ms) }));
  const rows: Row[] = [0, 1, 2, 3].map((index) => ({ index, key: `row-${index}` }));
  const a = task("A", "running", { createdAt: at(50) });
  const b = task("B", "running", { createdAt: at(50) + 1000 });
  const c = task("C", "running", { createdAt: at(30) });
  // 传入顺序故意打乱：落点与先后只由创建时间决定。
  assert.deepEqual(shape(mergeStaffTaskUnits(rows, chat, [d(), c, b, a])), [
    "row-0",
    "task:A@1",
    "task:B@1",
    "row-1",
    "task:C@2",
    "row-2",
    "row-3",
    "task:D@4",
  ]);
  function d(): ChiefTask {
    return task("D", "running", { createdAt: 0 });
  }
});
run("replaying the same input yields exactly one card per task", () => {
  const chat = [at(70), at(45), at(20)].map((ms) => ({ createdAt: iso(ms) }));
  const rows: Row[] = [0, 1, 2].map((index) => ({ index, key: `row-${index}` }));
  const tasks = [task("A", "running", { createdAt: at(50) }), task("B", "completed", { createdAt: at(10) })];
  const once = mergeStaffTaskUnits(rows, chat, tasks);
  const twice = mergeStaffTaskUnits(rows, chat, tasks);
  assert.deepEqual(once, twice);
  const keys = once.map((unit) => unit.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(keys.includes(staffTaskUnitKey("A")));
  assert.ok(keys.includes(staffTaskUnitKey("B")));
});
run("an empty chat puts every card at the top in creation order", () => {
  const anchors = staffTaskAnchors([], [task("B", "running", { createdAt: at(10) }), task("A", "running", { createdAt: at(50) })]);
  assert.deepEqual(
    anchors.map((anchor) => [anchor.task.taskId, anchor.index]),
    [["A", 0], ["B", 0]],
  );
});
run("a message whose time cannot be read is stepped over, not trusted", () => {
  const chat = [{ createdAt: "not a date" }, { createdAt: iso(at(10)) }];
  const anchors = staffTaskAnchors(chat, [task("T", "running", { createdAt: at(30) })]);
  assert.equal(anchors[0]!.index, 1);
});
run("a task without a creation time goes last instead of being guessed into place", () => {
  const chat = [at(70), at(45)].map((ms) => ({ createdAt: iso(ms) }));
  const anchors = staffTaskAnchors(chat, [task("Z", "running", { createdAt: 0 })]);
  assert.equal(anchors[0]!.index, 2);
});

// ── receipts and timeline labels ───────────────────────────────────────────

section("receipt keys and ledger labels");
run("the receipt key is stable until the task row changes", () => {
  const running = task("r", "running", { updatedAt: 1000 });
  assert.equal(staffReceiptKey(running), staffReceiptKey({ ...running }));
  assert.notEqual(staffReceiptKey(running), staffReceiptKey({ ...running, status: "completed" }));
  assert.notEqual(staffReceiptKey(running), staffReceiptKey({ ...running, updatedAt: 1001 }));
});
run("known ledger events map to their own label, unknown ones to progress", () => {
  assert.equal(staffLedgerEventLabelKey("task.waiting_user"), "staff.event.waiting");
  assert.equal(staffLedgerEventLabelKey("task.completed"), "staff.event.completed");
  assert.equal(staffLedgerEventLabelKey("task.wake_delivered"), "staff.event.progress");
  assert.equal(staffLedgerEventLabelKey("nonsense"), "staff.event.progress");
});
run("every ledger label key exists in both languages", () => {
  for (const key of Object.values(STAFF_LEDGER_EVENT_LABEL_KEY)) {
    assert.ok(key in zh, `zh missing ${key}`);
    assert.ok(key in en, `en missing ${key}`);
  }
});
run("the staff fragment keeps zh and en in lockstep", () => {
  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(Object.keys(en).sort(), zhKeys);
  for (const key of zhKeys) {
    const placeholders = (text: string): string[] =>
      [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
    assert.deepEqual(
      placeholders(en[key as keyof typeof en]),
      placeholders(zh[key as keyof typeof zh]),
      `placeholder mismatch at ${key}`,
    );
  }
});

// ── read state ─────────────────────────────────────────────────────────────

section("read state");
function fakeStorage(initial: Record<string, string> = {}): {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
} {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}
run("no stored mark reads as zero", () => {
  assert.equal(staffReadAt("staff_a", fakeStorage()), 0);
  assert.equal(staffReadAt("staff_a", null), 0);
});
run("marking read only ever moves forward", () => {
  const storage = fakeStorage();
  assert.equal(markStaffRead("staff_a", 1000, storage), 1000);
  assert.equal(markStaffRead("staff_a", 500, storage), 1000);
  assert.equal(staffReadAt("staff_a", storage), 1000);
  assert.equal(staffReadAt("staff_b", storage), 0);
});
run("a storage that refuses writes does not pretend the mark landed", () => {
  let read = "700";
  const refusing = {
    getItem: () => read,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(markStaffRead("staff_a", 900, refusing), 700);
  read = null as unknown as string;
  assert.equal(markStaffRead("staff_a", 900, refusing), 0);
});
run("an unusable timestamp is ignored", () => {
  const storage = fakeStorage();
  assert.equal(markStaffRead("staff_a", Number.NaN, storage), 0);
});

// ── roster ─────────────────────────────────────────────────────────────────

section("roster");
const profile = (staffId: string, sessionId: string): StaffProfile => ({
  staffId,
  name: staffId,
  title: "assistant",
  persona: "",
  agentId: "codex",
  allowedProjects: [],
  sessionId,
  autonomy: "assisted",
  maxActiveTasks: 1,
  maxTurnsPerTask: 30,
  maxWallMinutesPerTask: 120,
  maxModelCallsPerTask: 0,
  maxCostPerTaskUsd: 0,
  maxReportsPerHour: 4,
  notificationCooldownMinutes: 30,
  allowBackgroundWork: true,
  allowTelegram: false,
  pausedUntilUserResumes: false,
  createdAt: 0,
  updatedAt: 0,
});
run("the roster row carries the pending count, unread deliveries and last activity", () => {
  const rows = buildStaffRoster(
    [profile("staff_a", SESSION), profile("staff_b", "session_b")],
    [
      task("w", "waiting_user", { waitingReason: "permission", updatedAt: at(2), lastEventAt: at(2) }),
      task("d", "completed", { updatedAt: at(1), lastEventAt: at(1) }),
      task("old", "failed", { updatedAt: at(90), lastEventAt: at(90) }),
      task("other", "running", { staffId: "staff_b", chiefSessionId: "session_b", updatedAt: at(1) }),
    ],
    false,
    new Map(),
    new Map(),
    // Fixed clock: a running task two minutes ago is running, not stalled —
    // the 20-minute stall line must be judged against the same anchor the
    // fixtures use, not the real wall clock.
    NOW,
  );
  const a = rows.find((row) => row.staffId === "staff_a")!;
  assert.equal(a.pendingCount, 2);
  assert.equal(a.unreadDeliveredCount, 1);
  assert.equal(a.lastEventAt, at(1));
  const b = rows.find((row) => row.staffId === "staff_b")!;
  assert.equal(b.pendingCount, 0);
  assert.equal(b.unreadDeliveredCount, 0);
  assert.equal(b.lastEventAt, at(1));
});
run("the old failure is still pending on the row after the display state cooled off", () => {
  const rows = buildStaffRoster(
    [profile("staff_a", SESSION)],
    [task("old", "failed", { updatedAt: at(90), lastEventAt: at(90) })],
    false,
    new Map(),
    new Map(),
    NOW,
  );
  // 名册的状态字 5 分钟后回到空闲（既有行为），但「等你」计数不受这个保留期约束。
  assert.equal(rows[0]!.displayState, "idle");
  assert.equal(rows[0]!.pendingCount, 1);
});
run("reading the chat clears the unread count but never the pending count", () => {
  const tasks = [
    task("w", "waiting_user", { waitingReason: "permission", updatedAt: at(2) }),
    task("d", "completed", { updatedAt: at(1) }),
  ];
  const read = buildStaffRoster([profile("staff_a", SESSION)], tasks, false, new Map(), new Map([["staff_a", NOW]]), NOW);
  assert.equal(read[0]!.unreadDeliveredCount, 0);
  assert.equal(read[0]!.pendingCount, 1);
});
run("the row clock is empty without a fact, a clock for today and a date before it", () => {
  assert.equal(staffRowClock(null, NOW), "");
  assert.equal(staffRowClock(0, NOW), "");
  assert.equal(staffRowClock(Number.NaN, NOW), "");
  const today = staffRowClock(at(3), NOW);
  assert.match(today, /\d/);
  const threeDaysAgo = staffRowClock(NOW - 3 * 24 * 60 * minute, NOW);
  assert.ok(threeDaysAgo.length > 0);
  assert.notEqual(threeDaysAgo, today);
});

// ── result ─────────────────────────────────────────────────────────────────

console.log(failed === 0 ? "\nverify-staff-workbench：全部通过" : `\nverify-staff-workbench：${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
