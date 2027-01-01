/** Single-level grouping must not change visibility or split worker families. */
import assert from "node:assert/strict";
import type { Session } from "../src/lib/types.ts";
import { emptySpace, orderedSpaces, parseSpaceFolds, reflectSpaces, spaceIdFor,
  spaceKey, spaceSlices, type SpaceBook } from "../src/lib/projectSpaces.ts";
import { shelfRows } from "../src/lib/shelfFamily.ts";

const s = (id: string, extras: Partial<Session> = {}) =>
  ({ id, label: id, status: "exited", projectId: "p", ...extras } as Session);
const group = (id: string, order: number, archived = false) =>
  ({ ...emptySpace("p"), id, name: id, order, archived });
const book: SpaceBook = {
  version: 1, revision: 3, projectId: "p",
  spaces: [group("b", 2), group("gone", 3, true), group("a", 1), group("empty", 4)],
  members: { dialog: "b", old: "gone", test: "a" },
};
const top = [s("dialog"), s("test", { status: "running" }), s("old"), s("loose")];
const worker = s("worker", { origin: "agent-worker", status: "running",
  lineage: { parentSessionId: "parent", rootSessionId: "dialog", relationship: "subagent" } });
const wait = new Set(["worker"]);
const connected = s("dialog", { status: "waiting" });
const status = (rows: Session[], pending: string[] = [], done: string[] = []) =>
  spaceSlices(book, rows, [], new Set(pending), new Set(done), false).find(slice => slice.space?.id === "b")!.status;
assert.equal(status([connected]), null);
assert.equal(status([connected], [], ["dialog"]), "done");
assert.equal(status([connected], ["dialog"], ["dialog"]), "waiting");
const failed = s("bad", {parentSessionId: "dialog", status: "error"});
for (const rows of [[failed, worker], [worker, failed]]) {
  assert.equal(status(rows), "error");
  assert.equal(status(rows, ["worker"]), "waiting");
}

const unread = new Set(["test"]);
assert.deepEqual(orderedSpaces(book).map(r => r.id), ["a", "b", "empty"]);
assert.equal(spaceIdFor(book, worker), "b");
assert.equal(spaceIdFor(book, s("dialog", { projectId: "q" })), null);
assert.equal(spaceIdFor(book, s("__proto__")), null);
const result = spaceSlices(book, top, [worker], wait, unread, false);
assert.deepEqual(result.map(row => [row.space?.id, row.status]), [
  ["a", "running"], ["b", "waiting"], ["empty", null], [undefined, null],
]);
assert.deepEqual(result.map(row => row.sessions.map(s => s.id)), [["test"], ["dialog"], [], ["old", "loose"]]);
const family = shelfRows({ sessions: result[1].sessions, workers: result[1].workers,
  unread, needsYou: wait, folds: new Map(), opened: new Set(), preview: 5 });
assert.deepEqual(family.rows.map(row => row.kind === "session" && row.session.id), ["dialog", "worker"]);
const temp = spaceSlices(book, [top[0]], [worker], wait, unread, true);
assert.deepEqual(temp.map(slice => slice.space?.id), ["b"]);
const projected = reflectSpaces(top, book);
assert.equal(projected[0].spaceId, "b");
assert.equal(top[0].spaceId, undefined);
assert.equal(reflectSpaces(projected, book), projected);
const archive = { ...book, spaces: book.spaces.map(g => g.id === "b" ? { ...g, archived: true } : g) };
assert.equal(reflectSpaces(projected, archive)[0].spaceId, null);
assert.equal(spaceIdFor(archive, worker), null);
assert.deepEqual([...parseSpaceFolds("invalid")], []);
assert.deepEqual([...parseSpaceFolds('[1,"bad","p/a","p/a"]')], [spaceKey(group("a", 1))]);
assert.notEqual(spaceKey(group("a", 1)), spaceKey({ ...group("a", 1), projectId: "q" }));
console.log("project-spaces: order, folds, attention, inheritance, archives, temporary library rows and project isolation passed");
