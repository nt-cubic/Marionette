/** Run with npx tsx scripts/verify-model-picker.mts */
import assert from "node:assert/strict";
import { effortStops } from "../src/lib/effortScale";
import { applyModelChoice, type ModelChoice } from "../src/lib/modelChoice";
import { foldLocalSingleGroups, matchesModel, menuModelName, selectedLibraryModel, sharedRecentKey } from "../src/lib/modelMenu";
import { nativeBridgeModelId } from "../src/lib/bridgeRouting";
import type { LibraryGroup } from "../src/lib/modelLibrary";

const options = (...ids: string[]) => ids.map(id => ({ id, label: id }));
const stops = (...ids: string[]) => effortStops(options(...ids)).map(stop => stop.value);
assert.deepEqual(stops("max","high","medium","low"), ["low","medium","high","max"]);
assert.deepEqual(stops("auto","high","midpoint","low","persistent"), ["auto","low","midpoint","high","persistent"]);
assert.deepEqual(stops("default","low","high","max"), ["default","low","high","max"]);
assert.deepEqual(stops("very-easy","normal","more","turbo","custom-Max"), ["very-easy","normal","more","turbo","custom-Max"]);
assert.deepEqual(stops("custom","","custom"," "), ["custom"]);
assert.deepEqual(stops("one"), ["one"]);
assert.deepEqual(stops(), []);
assert.deepEqual(effortStops([], { min:.05, default:.5, max:.8 }, .63).map(x=>x.value), [.05,.5,.63,.8]);
assert.deepEqual(effortStops([], { min:0, default:0, max:1 }, NaN).map(x=>x.value), [0,1]);
assert.deepEqual(effortStops([], { min:2, default:1, max:0 }), []);
assert.equal(effortStops([{id:"high",label:"Project-specific intensity"}])[0]?.label, "Project-specific intensity");

const groups: LibraryGroup[] = ["primary","secondary"].map((entryId,i) => ({
  key:"entry:" + entryId, label:"Workspace " + (i+1),
  rows:[{key:entryId+"/assistant",modelId:"assistant",label:"DeepSeek V4.1",
    bridge:{entryId,modelId:"assistant",preset:"openrouter",label:"DeepSeek V4.1"},origin:"private-file-path"}],
}));
const binding = { entryId:"secondary", modelId:"assistant" };
for (const agent of ["codex","zcode","deepseek-acp","opencode"]) {
  const wire = nativeBridgeModelId(agent,"assistant");
  assert.equal(selectedLibraryModel(groups,agent,wire,binding)?.group.key,"entry:secondary");
  assert.equal(selectedLibraryModel(groups,agent,null,binding)?.group.key,"entry:secondary");
  assert.equal(selectedLibraryModel(groups,agent,wire,null),undefined);
  assert.equal(selectedLibraryModel(groups.slice(0,1),agent,wire,null)?.group.key,"entry:primary");
  assert.equal(selectedLibraryModel(groups.slice(0,1),agent,wire,binding),undefined);
}
assert(matchesModel(groups[0]!,groups[0]!.rows[0]!,"DEEP   workSpace  1"));
assert(!matchesModel(groups[0]!,groups[0]!.rows[0]!,"primary"));
assert(!matchesModel(groups[0]!,groups[0]!.rows[0]!,"private-file-path"));
const grouped = foldLocalSingleGroups(groups.map((g,i) => ({ ...g,label:"127.0.0.1:"+(8100+i) })));
assert.equal(grouped.length,1);
assert(matchesModel(grouped[0]!,grouped[0]!.rows[1]!,"8101 assistant"));
console.log("PASS effort ranges, vendor order, account-specific selection, ambiguous and folded model sources");

const shared = {entryId:"engine",modelId:"opencode-go/deepseek-v4.1-flash",preset:"engine",label:"DeepSeek V4.1 Flash"};
const live = {currentModel:"gpt-6.2",models:[{id:"gpt-6.2"}]};
const saved = {entryId:"engine",modelId:"opencode-go/deepseek-v4.1-flash"};
const log: string[] = [];
const actions = {
  async bind(selection:typeof saved|null){log.push(selection?.modelId??"unbind");},
  async restart(){log.push("restart");return true;},
  async updateLive(id:string){log.push("live:"+id);return true;},
};
const expectRoute = async (
  name:string, from:typeof saved|null, to:ModelChoice, expected:string,
  effects:string[], overrides:Partial<typeof actions>={}, current=live,
) => {
  log.length=0;
  assert.equal(await applyModelChoice(name,from,to,current,{...actions,...overrides}), expected);
  assert.deepEqual(log,effects);
};
await expectRoute("codex",null,{shared},"restart",[shared.modelId,"restart"]);
await expectRoute("codex",saved,{native:"gpt-6.2"},"restart",["unbind","restart"]);
await expectRoute("codex",null,{native:"gpt-6.2"},"unchanged",[]);
await expectRoute("codex",saved,{native:null},"rejected",["unbind",saved.modelId],{restart:async()=>false});
await expectRoute("codex",null,{shared},"restore-failed",[shared.modelId,"unbind"],{
  restart:async()=>false,bind:async value=>{await actions.bind(value);if(!value)throw Error("locked");},
});
log.length=0;
await assert.rejects(applyModelChoice("codex",saved,{native:null},live,{
  ...actions,bind:async()=>{throw Error("locked");},
}),/locked/);
assert.deepEqual(log,[]);
const enabled = {currentModel:"native",models:[{id:"native"},{id:"marionette/"+saved.modelId}]};
await expectRoute("opencode",null,{shared},"updated",[shared.modelId,"live:marionette/"+shared.modelId],{},enabled);
await expectRoute("opencode",null,{shared},"rejected",[shared.modelId,"unbind"],{updateLive:async()=>false},enabled);
await expectRoute("opencode",null,{shared},"restart",[shared.modelId,"restart"]);
assert.notEqual(sharedRecentKey("codex",shared),sharedRecentKey("codex",{...shared,entryId:"different"}));
assert.notEqual(sharedRecentKey("codex",shared),sharedRecentKey("opencode",shared));
assert.equal(menuModelName({key:"demo",modelId:"deepseek-v4.1-flash",label:"deepseek-v4.1-flash"}),shared.label);
console.log("PASS binding before park, rejection, rollback, native switch, advertised direct switch and agent-specific recents");
