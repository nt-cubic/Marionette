import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyLocale } from "../src/lib/i18n";
import { railEnvironment } from "../src/lib/sessionInfoRail";
import { SessionInfoRail } from "../src/components/soft/SessionInfoRail";
import { discoverLocalServices, servicesForSession, type LocalService } from "../src/lib/localServices";
import type { AcpTerminalRow } from "../src/lib/api";
const terminal = (id: string, sessionId: string, startedAtMs: number): AcpTerminalRow => ({ terminalId: id, sessionId, startedAtMs, command: "", running: true });
const a = terminal("a", "one", 1), b = terminal("b", "two", 2);
const outputs = [{ terminalId: "a", sessionId: "one", running: true, output: "http://user:secret@localhost:3000/private?token=secret http://localhost:3000/ http://example.com:3001/" },
  { terminalId: "b", sessionId: "two", running: true, output: "http://localhost:3000/" }];
const calls: string[] = [];
const probe = async (url: string) => { calls.push(url); return true; };
const initial = await discoverLocalServices(outputs, [a, b], [], probe);
assert.deepEqual(calls, ["http://localhost:3000", "http://localhost:3000"]);
assert.equal(initial.length, 2);
assert.equal(servicesForSession(initial, [a, b], "one").length, 1);
assert.equal(servicesForSession(initial, [b], "one").length, 0);
assert.equal(servicesForSession(initial, [terminal("a", "one", 3)], "one").length, 0);
assert.equal((await discoverLocalServices([], [a], initial, probe)).length, 1);
assert.equal((await discoverLocalServices([], [a], initial, async () => false)).length, 0);
assert.equal((await discoverLocalServices([], [terminal("a", "one", 3)], initial, probe)).length, 0);
assert(!JSON.stringify(initial).includes("secret"));
console.log("local service ownership and sanitization: ok");

// Local ids can collide across two Agent processes, even at the same URL.
const same = terminal("a", "two", 1);
const { reviewLocalServices, serviceKey, serviceRowsForSession } = await import("../src/lib/localServices");
const both = await reviewLocalServices([outputs[0]!, { ...outputs[1]!, terminalId: "a" }], [a, same], [], probe, 10);
assert.equal(both.length, 2);
assert.notEqual(serviceKey(both[0]!), serviceKey(both[1]!));
const unread = await reviewLocalServices(null, [a], [both[0]!], probe, 20);
assert.equal(unread[0]?.inactive?.state, "unknown");
assert.equal(servicesForSession(unread, [a], "one").length, 0);
assert.equal(serviceRowsForSession(unread, [a], "two", false).length, 0);
assert.equal(serviceRowsForSession(both, [a], "one", true)[0]?.inactive?.state, "unknown");
const denied = await reviewLocalServices([], [a], unread, async () => { throw Error("unavailable"); }, 40);
assert.equal(denied[0]?.inactive?.state, "unknown");
const recovered = await reviewLocalServices([], [a], denied, probe, 50);
assert.equal(recovered[0]?.inactive, undefined);
const stopped = await reviewLocalServices([], [a], recovered, async () => false, 60);
assert.equal(stopped[0]?.inactive?.state, "unreachable");
assert.equal(servicesForSession(stopped, [a], "one").length, 0);
assert.equal((await reviewLocalServices([], [], stopped, probe, 30_060)).length, 0);
assert.equal((await reviewLocalServices([], [terminal("a", "one", 22)], recovered, probe)).length, 0);
console.log("local service states: unknown, unreachable, recovery, expiration, reused ids and cross-project isolation passed");

const render = (devServers: LocalService[]) => renderToStaticMarkup(createElement(SessionInfoRail, {
  environment: railEnvironment({
    projectName: "A", rootPath: "/project/A", isChat: false, branch: null, changeCount: 0, devServers,
  }),
  onOpenDevServer: () => {},
}));
await applyLocale("zh-CN");
assert.doesNotMatch(render([]), /si-env__dev|状态待确认|暂时无法连接/);
assert.match(render(recovered), /<button[^>]+class="si-dev__label"/);
for (const [rows, status] of [[unread, "状态待确认"], [stopped, "暂时无法连接"]] as const) {
  const markup = render(rows);
  assert.ok(markup.includes(status));
  assert.ok(markup.replace(/<[^>]*>/g, "").includes("localhost:3000"));
  assert.doesNotMatch(markup, /si-dev__label|si-dev__stop/);
}
await applyLocale("en");
assert.match(render(denied), /Status unknown/);
assert.match(render(stopped), /Unreachable/);
console.log("service rail: distinct empty, unknown, stopped and active states in Chinese and English");
