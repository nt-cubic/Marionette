import assert from "node:assert/strict";
import { createShelfReadFlights, readShelfCollections, shareShelfRead, shelfProjectStillCurrent, withinShelfDeadline } from "../src/lib/shelfRead";
import { mergeStartupProjects, mergeStartupSessions, startupInteractionChanged } from "../src/lib/shelfStartupMerge";
import type { Session } from "../src/lib/types";

const defer = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const a = {id:"slow",rootPath:"C:/slow"}, b = {id:"good",rootPath:"C:/good"}, c = {id:"failed",rootPath:"C:/failed"};
const slow = defer<string[]>();
const seen: string[] = [];
let running = 0, maxRunning = 0;
const result = await readShelfCollections({
  groups:[a,b,c], readChats:true, missingCatalog:false, timeoutMs:40, concurrency:3,
  chats:async () => ["chat"],
  project: async p => {
    seen.push(p.id); running++; maxRunning=Math.max(maxRunning,running);
    try { if (p.id === "slow") return await slow.promise; if (p.id === "failed") throw Error("unavailable"); return ["good"]; }
    finally { running--; }
  },
});
assert.deepEqual(result.sessions,["good","chat"]);
assert.deepEqual(result.issue?.groups.map(x=>x.id),["slow","failed"]);
assert.equal(result.issue?.chats,false);
assert(maxRunning <= 3);
slow.resolve(["stale"]);
await Promise.resolve(); await Promise.resolve();
assert.deepEqual(result.sessions,["good","chat"],"late replies must not mutate the returned snapshot");
const empty = await readShelfCollections({ groups:[a], readChats:true, missingCatalog:false,
  chats:async()=>[], project:async()=>[], timeoutMs:40 });
assert.equal(empty.issue,null,"a successful empty list is authoritative");
const catalog = await withinShelfDeadline(() => new Promise<string[]>(()=>{}),20);
assert.equal(catalog,null,"catalog timeout must not turn into []");
const retry = await readShelfCollections({ groups:result.issue!.groups, readChats:false, missingCatalog:false,
  chats:async()=>{ throw Error("chat must not be retried"); }, project:async p=>[p.id], timeoutMs:40 });
assert.deepEqual(retry.sessions,["slow","failed"]);
assert.equal(retry.issue,null);

const outstanding = defer<string[]>();
let calls = 0;
const flights = createShelfReadFlights<typeof a,string>(()=>{calls++; return outstanding.promise;});
const first=flights.read(a), second=flights.read(a);
assert.strictEqual(first,second);
await Promise.resolve();
assert.equal(calls,1);
flights.forget(a.id);
const third=flights.read(a);
assert.notStrictEqual(first,third);
await Promise.resolve();
assert.equal(calls,2);
outstanding.resolve(["done"]);
await Promise.all([first,third]);

const oldProject = { id:"p", rootPath:"C:/old" }, movedProject = { id:"p", rootPath:"C:/new" };
assert.equal(shelfProjectStillCurrent(oldProject, new Map([["p",oldProject]]), new Map([["p",movedProject]])), false);
assert.equal(shelfProjectStillCurrent(oldProject, new Map([["p",oldProject]]), new Map()), false);
assert.equal(shelfProjectStillCurrent(movedProject, new Map(), new Map()), true);
assert.equal(shelfProjectStillCurrent(movedProject, new Map([["p",oldProject]]), new Map([["p",oldProject]]), true), true);
const sharedGate=defer<string[]>();
let sharedCalls=0;
const shared=shareShelfRead(()=>{sharedCalls++; return sharedGate.promise;});
const timed=await withinShelfDeadline(shared, 10);
assert.equal(timed,null);
assert.strictEqual(shared(), shared());
assert.equal(sharedCalls,1);
sharedGate.resolve(["later"]);
assert.deepEqual(await shared(),["later"]);

const row = (id:string,label:string) => ({id,label,projectId:"p"} as Session);
const baseline=[row("a","old a"),row("b","old b")];
const edited=row("a","new a"), added=row("c","new c");
const merged=mergeStartupSessions(baseline,[edited,added],[row("a","stale a"),row("b","resurrect"),row("d","disk")],[],new Set(["d"]));
assert.deepEqual(merged.map(x=>[x.id,x.label]),[["a","new a"],["c","new c"]]);
const created=row("fresh","created before state commit");
assert.equal(mergeStartupSessions([],[],[],[created],new Set())[0],created);
const initial = { project:"a", session:"old", view:"tree-1", inputVersion:4 };
assert.equal(startupInteractionChanged(initial,{...initial}),false);
assert.equal(startupInteractionChanged(initial,{...initial, project:"b"}),true);
assert.equal(startupInteractionChanged(initial,{...initial, session:"new"}),true);
assert.equal(startupInteractionChanged(initial,{...initial, view:"tree-2"}),true);
assert.equal(startupInteractionChanged(initial,{...initial, inputVersion:5}),true);
const project = (id: string, name: string) => ({ id, name, rootPath: `C:/${id}` } as import("../src/lib/types").Project);
const baseProjects = [project("a", "old"), project("b", "old")];
const currentProjects = [project("a", "edited"), project("c", "added")];
assert.deepEqual(mergeStartupProjects(baseProjects, currentProjects, [project("a", "stale"), project("b", "removed")]).map(x => [x.id, x.name]),
  [["a", "edited"], ["c", "added"]]);
assert.deepEqual(mergeStartupProjects(baseProjects,[baseProjects[1]!,baseProjects[0]!],
  [project("a", "disk"),project("b", "disk")]).map(row=>row.id),["b","a"],"late catalog cannot undo a live drag");
console.log("shelf bounded reads, targeted retry, late replies, single flight and live merge: ok");
