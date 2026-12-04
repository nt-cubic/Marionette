/**
 * Project shelf / project library: library projects only surface while a
 * session needs attention, and only those sessions are listed.
 *
 * Run: npx tsx scripts/verify-project-shelf.mts
 */
import assert from "node:assert/strict";
import {
  temporaryProjectsForShelf,
  temporarySessionReason,
  type SessionPresentationSignals,
} from "../src/lib/sessionGroups.ts";
import type { Project, Session } from "../src/lib/types.ts";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const project = (id: string, shelf: Project["shelf"]): Project => ({
  id,
  name: id,
  rootPath: `D:\\${id}`,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastOpenedAt: "2026-01-01T00:00:00.000Z",
  shelf,
});

const session = (
  id: string,
  projectId: string,
  status: Session["status"],
): Session => ({
  id,
  projectId,
  agentId: "opencode",
  label: id,
  cwd: "D:\\x",
  status,
  processId: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  lastActiveAt: "2026-01-01T00:00:00.000Z",
  transcriptPath: "",
  handoffPath: "",
  viewMode: "clean",
});

console.log("temporary shelf projects");

check("loaded projects never come from the temporary helper", () => {
  const projects = [project("loaded", "loaded"), project("legacy", undefined)];
  const sessions = [session("a", "loaded", "running"), session("b", "legacy", "waiting")];
  assert.deepEqual(temporaryProjectsForShelf(projects, sessions), []);
});

check("library project surfaces for running / waiting / error", () => {
  const projects = [project("lib", "library")];
  for (const status of ["running", "starting", "waiting", "error"] as const) {
    const out = temporaryProjectsForShelf(projects, [session("s", "lib", status)]);
    assert.equal(out.length, 1);
    assert.equal(out[0]?.project.id, "lib");
    assert.deepEqual(out[0]?.sessions.map((row) => row.id), ["s"]);
  }
});

check("idle / exited library sessions stay hidden", () => {
  const projects = [project("lib", "library")];
  assert.deepEqual(
    temporaryProjectsForShelf(projects, [session("s", "lib", "exited")]),
    [],
  );
});

check("only the attention sessions are listed", () => {
  const projects = [project("lib", "library")];
  const sessions = [
    session("idle", "lib", "exited"),
    session("wait", "lib", "waiting"),
    session("run", "lib", "running"),
  ];
  const out = temporaryProjectsForShelf(projects, sessions);
  assert.deepEqual(out[0]?.sessions.map((row) => row.id).sort(), ["run", "wait"]);
  assert.equal(out[0]?.reason, "waiting");
});

check("App signals count even when persisted status is stale", () => {
  const projects = [project("lib", "library")];
  const sessions = [session("s", "lib", "exited")];
  const signals = new Map<string, SessionPresentationSignals>([
    ["s", { status: "exited", approvalPending: true }],
  ]);
  const out = temporaryProjectsForShelf(projects, sessions, signals);
  assert.equal(out[0]?.reason, "waiting");
  assert.equal(temporarySessionReason(sessions[0]!, { status: "exited", delegated: true }), "running");
});

check("error outranks waiting in the project reason", () => {
  const projects = [project("lib", "library")];
  const sessions = [
    session("wait", "lib", "waiting"),
    session("bad", "lib", "error"),
  ];
  assert.equal(temporaryProjectsForShelf(projects, sessions)[0]?.reason, "error");
});

console.log(`\n${passed} checks passed.`);
