/** The initial paint and the space editor must never offer another model's
 * reasoning or speed controls before the first live response. */
import assert from "node:assert/strict";
import { cacheAgentCapabilities, cachedCapabilitiesFor, invalidateCapsIfAgentUpdated } from "../src/lib/capabilityCache.ts";
import { effortSummary, effortStops } from "../src/lib/effortScale.ts";
import type { CapabilitySnapshot } from "../src/lib/types.ts";

const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, value: string) => data.set(k, value),
  removeItem: (k: string) => data.delete(k),
};
Object.defineProperty(globalThis, "window", { value: {localStorage}, configurable: true });

const agent = "studio";
const key = "marionette-caps:" + agent;
function remember(id: string, count: number, handshake = false, agentVersion?: string) {
  const snapshot = {
    models: ["quick","studio","code","edit","numeric","new"].map(id => ({ id, label: id })),
    modes: [], currentModel:id, currentMode:null, currentEffortId: count ? "e0" : null,
    currentPermission: "allow", currentSpeed:"fast", currentEffort:null,
    omittedMcpServers: ["private-project-tool"],
    thinkingEffort:id === "numeric" ? {min:.1,max:.8,default:.3} : null,
    effortConfigId:count || id === "numeric" ? "level" : null,
    effortOptions:Array.from({length:count},(_,i)=>({id:"e"+i,label:id+i})),
    speedOptions:id==="studio" ? [{id:"fast",label:"Fast"}] : [],
  } as CapabilitySnapshot;
  cacheAgentCapabilities(agent, snapshot, {handshake,agentVersion});
  assert.ok(!data.get(key)?.includes("private-project-tool"));
  assert.deepEqual(snapshot.omittedMcpServers, ["private-project-tool"]);
}
const get = (model: string | null) => cachedCapabilitiesFor(agent, {
  preferredModel:model,preferredEffortId:"e4",preferredEffort:.4,preferredSpeed:"fast",
})!;
remember("quick",2,true,"1.0");
remember("studio",8);
remember("code",5);
remember("numeric",0);
remember("edit",0);
remember("quick",2,true); // reopening from a session/new with the default
for (const [model,levels] of [["quick",2],["studio",8],["code",5],["edit",0],["new",0]] as const) {
  const caps=get(model);
  assert.equal(caps.currentModel,model);
  assert.equal(caps.effortOptions.length,levels);
  assert.equal(caps.currentPermission,null);
  assert.equal(caps.omittedMcpServers, undefined);
  assert.equal(caps.currentSpeed, model==="studio"?"fast":null);
  assert.equal(caps.currentEffortId,levels>4?"e4":model==="quick"?"e0":null);
  assert.equal(caps.currentEffort,null);
  if (levels) assert.equal(caps.effortOptions[0]?.label,model+"0");
}
assert.equal(cachedCapabilitiesFor("another"),null);
assert.equal(get("numeric").currentEffort,.4);
const numeric=get("numeric").thinkingEffort;
assert.equal(effortSummary([],numeric,null,.3),effortStops([],numeric)[1].label);
assert.equal(effortSummary([{ id:"tier",label:"vendor level" }],null,"tier",null),"vendor level");
assert.equal(cachedCapabilitiesFor(agent,{preferredModel:"numeric",preferredEffort:99})!.currentEffort,null);
remember("studio",0);
assert.equal(get("studio").effortOptions.length,0,"removing all levels invalidates the previous menu");
assert.equal(get(null).currentModel,"quick");

// Old entries and damaged or stale menus can still supply the model list.
const old=JSON.parse(data.get(key)!);
delete old.controls;
data.set(key, JSON.stringify(old));
assert.equal(get("edit").effortOptions.length,0);
assert.equal(get("studio").models.length,6);
remember("quick",2,true);
remember("studio",8);
const current=JSON.parse(data.get(key)!);
current.controls[0].savedAt=1;
current.controls[1].effortOptions=[null];
data.set(key,JSON.stringify(current));
assert.equal(get("quick").effortOptions.length,0);
assert.equal(get("studio").effortOptions.length,0);

for(let i=0;i<40;i++) remember("entry-"+i,2);
assert(JSON.parse(data.get(key)!).controls.length<=12,"menu cache must stay bounded");
remember("studio",8);
remember("quick",2,true,"2.0");
assert.equal(get("studio").effortOptions.length,0);
assert.equal(invalidateCapsIfAgentUpdated(agent,"3.0"),true);
assert.equal(get(null),null);
console.log("PASS model-specific reasoning levels, numeric bounds, speed, restart, stale entries, limits and version changes");
