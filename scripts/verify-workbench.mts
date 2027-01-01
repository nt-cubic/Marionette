/** Pure checks for state that crosses UI ownership boundaries. */
import assert from "node:assert/strict";
import { t } from "../src/lib/i18n";
import { calendarDay, compactDate, messageTime, sessionTime } from "../src/lib/localDates";
import { checkReviewRoute, configureReview, reviewCatalog, reviewModels, reviewPrefs } from "../src/lib/reviewTargets";
import { DelegateRetries, applyRetryModel, bindRetryCard, retryCard } from "../src/lib/delegateRetry";
import { appendSubagentTargetHints, distinctPromptAliases, filterSubagentCandidates, subagentCatalog, subagentOption, subagentPolicy } from "../src/lib/delegate";
import { agents } from "../src/lib/mockData";
import type { RoutingSnapshot } from "../src/lib/subagentPresets";
import type { CapabilitySnapshot } from "../src/lib/types";
import {
  IMAGE_CHAR as img, PILL_CHAR as at, replaceEditorRange, withImageAnchors,
  serializeDraftPlain, hasSubstantialPromptText,
} from "../src/lib/composerEditor";
import { parseTranscriptEvents, persistableEventsForSession } from "../src/lib/transcript";
import { replyTiming } from "../src/lib/turnActivity";
import { planMessageEdit } from "../src/lib/messageEdit";
import { promptSummary, promptParts, editedPrompt, editablePrompt, hasAlias, type UserPrompt } from "../src/lib/promptPresentation";
import { promptTextsFromEvents } from "../src/lib/promptHistory";
import { DRAFT_PREFIX, recoverSnapshot, UI_SNAPSHOT_KEY } from "../src/lib/workbenchRecovery";
import { attachmentFromPath, formatImageMarksForSend } from "../src/lib/imageAttachments";
import type { PreparedSend } from "../src/lib/links";
import { reportDelivery, watchDelivery, withdrawDeliveries } from "../src/lib/relayDelivery";
import { fitRails, splitFootprint, type SplitNode } from "../src/lib/splitWorkspace";
import { indexSubtasks, workerState } from "../src/lib/subtaskProgress";
import type { SessionEvent } from "../src/lib/types";
import { clearRecentErrors, dismissToast, getRecentErrors, showToast, subscribeToasts, type Toast } from "../src/lib/toast";

const newYear = new Date(2027, 0, 1, 0, 1);
const prev = new Date(2026, 11, 31, 23, 59).toISOString();
assert.equal(sessionTime("", "zh-CN"), "");
assert.equal(sessionTime("0", "en"), "");
assert.equal(sessionTime("bad-time", "en"), "");
assert.match(sessionTime(String(newYear.getTime()), "en", newYear), /00:01$/);
assert.match(sessionTime(prev, "zh-CN", newYear), /2026.*23:59$/);
assert.equal(sessionTime(prev, "en"), sessionTime(Date.parse(prev), "en"));
assert.equal(messageTime(String(Date.parse(prev)), newYear, "zh-CN", true).display, "昨天");
assert.equal(messageTime(prev, newYear, "zh-CN", true).display, "昨天");
assert.equal(messageTime(prev, newYear, "en", true).display, "Yesterday");
assert.equal(messageTime(newYear.toISOString(), newYear, "en", true).display, "00:01");
assert.match(messageTime(newYear.toISOString(), newYear, "en", false).display, /12:01.+AM/);
assert.match(compactDate(new Date(2025, 3, 6), newYear, "zh-CN"), /2025/);
assert.match(messageTime(prev, newYear, "en", false).tooltip, /2026/);
for (const raw of ["unknown","0","grok-000001","codex-tc-000002","claude-u-000005","gemini-000004","cline-000031"]) {
  assert.deepEqual(messageTime(raw,newYear,"en",true),{display:"",tooltip:""});
}
assert.equal(calendarDay(new Date(2026, 2, 9)) - calendarDay(new Date(2026, 2, 8)), 1);
assert.equal(calendarDay(new Date(2026, 10, 2)) - calendarDay(new Date(2026, 10, 1)), 1);

const pill = { uid: "1", alias: "review", agentId: "codex", agentLabel: "Codex", modelId: "m", modelLabel: "M", sourceLabel: "S" };
const a = attachmentFromPath("a.png"), b = attachmentFromPath("b.png");
assert.equal(withImageAnchors("old", 2), "old" + img + img);
assert.equal(withImageAnchors(img + "a" + img + img, 1), img + "a");
assert.equal(hasSubstantialPromptText(" " + img + at), false);
const insertion = replaceEditorRange(at + "a" + img, [pill], [a], 1, 1, "b" + img + at, [b]);
assert.equal(insertion.text, at + img + "ba" + img);
assert.deepEqual(insertion.images, [b, a]);
assert.equal(serializeDraftPlain(insertion.text, insertion.pills), "@reviewba");
for (let start = 0; start <= insertion.text.length; start++) {
  for (let end = start; end <= insertion.text.length; end++) {
    const next = replaceEditorRange(insertion.text, insertion.pills, insertion.images, start, end, "x");
    assert.equal(next.caret, start + 1);
    assert.equal(next.text.split(at).length - 1, next.pills.length);
    assert.equal(next.text.split(img).length - 1, next.images.length);
    assert.deepEqual(next.images, [b, a].filter((_,i)=>[1,4][i] < start || [1,4][i] >= end));
  }
}

const leaf = (id: string): SplitNode => ({ type: "leaf", id, tabIds: [id], activeTabId: id });
const dimensions = splitFootprint({
  type: "split", id:"left", axis: "vertical", ratio: 0.4, a: leaf("a"),
  b: { type: "split", id:"right", axis: "horizontal", ratio: 0.5, a: leaf("b"), b: leaf("c") },
});
assert.deepEqual(dimensions, { width: 569, height: 449 });
assert.deepEqual(fitRails(928, 569, 250, 294), {left:true,right:false});
assert.deepEqual(fitRails(928, 569, 250, 294, "right"), {left:false,right:true});
assert.deepEqual(fitRails(780, 569, 250, 294), {left:false,right:false});
assert.deepEqual(fitRails(1248, 569, 250, 294), {left:true,right:true});
assert.deepEqual(fitRails(1248, 569, 0, 294), {left:false,right:true});

const makeSend = (): PreparedSend => ({ wire: "payload", text: "hello", relay: {kind:"send",fromSessionId:"a",fromLabel:"A"} });
for (const terminal of ["accepted", "failed", "uncertain"] as const) {
  const item = makeSend();
  const seen: string[] = [];
  const before = JSON.stringify(item);
  watchDelivery(item, phase => seen.push(phase));
  reportDelivery(item, "queued");
  withdrawDeliveries([{relay:item}]);
  reportDelivery(item, "queued");
  reportDelivery(makeSend(), "accepted");
  reportDelivery(item, terminal);
  reportDelivery(item, "accepted");
  assert.deepEqual(seen, ["queued", "withdrawn", "queued", terminal]);
  assert.equal(JSON.stringify(item), before);
}

const start = (id: string): SessionEvent => ({
  type:"subtask_started", sessionId:"parent", childSessionId:id, agentId:"codex", agentLabel:"Codex",
  prompt:id, taskId:id, taskTitle:id, createdAt:"100",
});
const end = (id: string, failed = false): SessionEvent => ({
  type:"subtask_result", sessionId:"parent", childSessionId:id, agentId:"codex",
  status:failed ? "failed":"done", summary:"done",createdAt:"200",
});
const starts = [start("a"),start("b"),start("c")], result = end("a");
const worker = { status:"waiting_user" as const, waitingReason:"approval", updatedAt:Date.now() };
const progress = indexSubtasks([end("earlier"),...starts,result],new Map([["c",worker]]),t);
assert.equal(workerState(worker)?.state,"waiting_user");
assert.equal(progress.summaries.size,1);
assert.match(progress.summaries.get(result)!, /1\/3.* c$/);
const last = end("b",true);
const groups = indexSubtasks([...starts,result,end("c"),last,start("solo"),end("solo")],undefined,t);
assert.equal(groups.summaries.size,1);
assert.match(groups.summaries.get(last)!, /2\/3.*1/);

{
  let notices: Toast[] = [];
  const unsubscribe = subscribeToasts(list => { notices = list; });
  const pending = Array.from({length:8}, () =>
    showToast({text:"same",hold:() => {},action:{label:"undo",run(){}}}));
  const action = showToast({text:"same",action:{label:"stay",run(){}}});
  for (let i = 0; i < 10; i++) showToast({text:"item-" + i});
  showToast({text:"item-9"});
  assert.equal(notices.filter(n=>n.text==="item-9").length,1);
  assert.equal(notices.length, pending.length + 6);
  assert.deepEqual(notices.filter(n=>n.hold).map(n=>n.id),pending);
  assert(notices.some(n=>n.id===action));
  notices.forEach(n => dismissToast(n.id));
  assert.equal(notices.length,0);
  unsubscribe();
}
for (let i=0; i<14; i++) dismissToast(showToast({ text: String(i), tone: "error", action:{ label:"expired", run(){} } }));
dismissToast(showToast({ text:"13", tone:"error" }));
assert.equal(getRecentErrors().length,10);
assert.equal(getRecentErrors()[0]?.text,"13");
assert(!("action" in getRecentErrors()[0]!));
clearRecentErrors();
assert.equal(getRecentErrors().length,0);
console.log("PASS draft ranges, split fit, delivery lifecycle, parallel workers and bounded errors");

// A web bridge precedes custom agents on desktop. A stale preset, recent pick,
// or blocked model must not crowd the only available local choice out of @.
const route: RoutingSnapshot = {
  agents: [
    ...Array.from({length:14}, (_,i) => ({agentId:"missing-" + i,label:"Absent",enabled:true,models:[]})),
    {agentId:"web-chatgpt",label:"Web",enabled:true,models:[]},
    {agentId:"codex",label:"Codex CLI",enabled:true,models:[
      {id:"go/deepseek",label:"DeepSeek",allowed:true},
      {id:"disabled/test",label:"Blocked",allowed:false},
    ]},
    {agentId:"pi",label:"Pi",enabled:false,models:[]},
  ], sources: [{id:"go",ids:[],label:"OpenCode Go",host:null}],
  settings:{
    agents:[{agentId:"codex",disabled:false,allowedModels:["go/deepseek","disabled/test"],preferredModel:null,maxModelCallsPerTask:0,maxCostPerTaskUsd:0}],
    presets:[
      {id:"missing",alias:"default",agentId:"missing-1",modelId:null},
      {id:"denied",alias:"blocked",agentId:"codex",modelId:"disabled/test"},
      {id:"stale",alias:"stale",agentId:"pi",modelId:null},
    ],
    defaultPresetId:"missing",disabledSources:[],disabledSourceModels:{},allowUnknownQuota:true,maxConcurrentDelegations:2,
  }
};
const local = {...agents[0]!, id:"custom-test", label:"Local"};
const policy = subagentPolicy(route, new Set(["web-chatgpt","custom-test","codex","pi"]));
const candidates = filterSubagentCandidates(subagentCatalog(route, [local], [{alias:"old",agentId:"missing-3",modelId:null,usedAt:1}], policy), "");
assert.deepEqual(candidates.map(c=>c.key),["custom-test::","codex::go/deepseek","web-chatgpt::"]);
const picked = filterSubagentCandidates(subagentCatalog(route,[local],[],policy), "codex/ds");
assert.equal(subagentOption(candidates[0]!,"默认模型").title,"Local");
assert.equal(subagentOption(picked[0]!,"Default model").title,"DeepSeek");
assert.equal(subagentOption({...picked[0]!,alias:"my-reviewer",isPreset:true},"Default model").title,"my-reviewer");
assert.equal(subagentOption(picked[0]!,"Default model").detail,"Codex CLI · OpenCode Go");
assert.equal(picked.length, 1);
assert.equal(picked[0]!.sourceLabel, "OpenCode Go");
assert.match(appendSubagentTargetHints("review",picked), /agentId: "codex", model: "go\/deepseek"/);
assert(!policy("codex",null));
assert(!policy("codex","disabled/test"));
assert(!policy("pi",null));

const lane = new DelegateRetries();
const target = {parentId:"main",projectId:"demo",agentId:"codex",agentLabel:"Codex CLI",modelId:"go/deepseek",prompt:"review"};
const r1 = lane.enqueue({...target,sourceId:"one"})!;
assert.equal(lane.enqueue({...target,sourceId:"one"}),null);
const r2 = lane.enqueue({...target,sourceId:"two"})!;
const r3 = lane.enqueue({...target,sourceId:"three"})!;
const r4 = lane.enqueue({...target,sourceId:"four"})!;
const sibling = lane.enqueue({...target,sourceId:"other",parentId:"parallel"})!;
assert.equal(lane.take("main"),r1);
assert.equal(lane.take("main"),r2);
assert.equal(lane.take("main"),undefined);
assert.equal(lane.take("parallel"),sibling);
assert.equal(lane.release(r4.ticket),r4);
assert.equal(lane.release(r1.ticket),r1);
assert(!lane.bind(r1,"cancelled-during-create"));
assert.equal(lane.take("main"),r3);
assert(lane.bind(r2,"real"));
const bound = bindRetryCard([retryCard(r2)],r2,"real");
assert.equal(bound.length,1);
assert(bound[0]?.type==="subtask_started" && bound[0].childSessionId==="real");
assert.equal(lane.release("real"),r2);
assert.equal(lane.release("real"),undefined);
assert.equal(lane.queued.size,0);

const caps = {currentModel:"unrelated",modelConfigId:"first-model"} as CapabilitySnapshot;
const alive = () => true;
assert(!await applyRetryModel(target,null,async()=>{throw Error("missing");},alive));
assert(!await applyRetryModel(target,caps,async()=>{throw Error("blocked");},alive));
const attempts:string[]=[];
assert(await applyRetryModel(target,caps,async patch=>{
  attempts.push(String(patch.value));
  if (patch.configId==="first-model") throw Error("unsupported");
},alive));
assert.deepEqual(attempts,["go/deepseek","go/deepseek"]);
let running=true;
assert(!await applyRetryModel(target,caps,async()=>{running=false;},()=>running));
console.log("PASS routing, @ availability, retry reservation, cancellation and explicit model refusal");

const deduplicated = reviewModels([
  {id:"a",label:"Model"},{id:"a",label:"Duplicate"}, {id:"b",label:"Model"},
],[]);
assert.equal(deduplicated.length,2);
assert.notEqual(deduplicated[0]?.label,deduplicated[1]?.label);
const preferred = deduplicated[1]!;
assert.deepEqual(reviewPrefs("custom",preferred),{preferredModel:"b"});
const reviewCaps = { ...caps, modes: [{id:"plan",label:"Plan"}, {id:"read-only",label:"View"}],
  models:[{id:"b",label:"Model"}], modeConfigId:"mode", currentMode:"default" };
const sentConfig:unknown[]=[];
assert.equal(await configureReview("custom",preferred,reviewCaps,
  async patch=>sentConfig.push(patch.value),alive),"read-only");
assert.deepEqual(sentConfig,["b","read-only"]);
const refuse=async()=>{throw Error("rejected");};
await assert.rejects(configureReview("custom",preferred,reviewCaps,refuse,alive));
await assert.rejects(configureReview("custom",preferred,{...reviewCaps,models:[]},async()=>{},alive));
await assert.rejects(configureReview("custom",undefined,reviewCaps,refuse,alive));
assert.equal(await configureReview("custom",undefined,{ ...reviewCaps,modes:[{id:"plan",label:"Plan"}] },refuse,alive),undefined);
console.log("PASS review target identity, model refusal and verified read-only mode");

const library = { sources: [], aliases: {}, accounts: [], preferences: {
  hiddenModels: [] as string[], hiddenProviders: [] as string[], modelOrder: {}, providerOrder: [],
} };
const sharedReview = {models:[
  {entryId:"engine",modelId:"opencode-go/deepseek",label:"DeepSeek",preset:"engine"},
  {entryId:"engine",modelId:"deepseek/deepseek",label:"DeepSeek",preset:"engine"},
],note:null};
const sharedMenu = reviewCatalog("codex",[],sharedReview,library);
const go = sharedMenu.models.find(m=>m.id==="opencode-go/deepseek")!;
assert.deepEqual(go.binding,{entryId:"engine",modelId:"opencode-go/deepseek"});
assert.equal(sharedMenu.models.length,2);
assert.notEqual(sharedMenu.models[0]?.label,sharedMenu.models[1]?.label);
const current = {agentId:"codex",preferredModel:go.id,preferredMode:"read-only"} as import("../src/lib/types").Session;
const pinned = {agentId:"codex",model:go,mode:"read-only"};
checkReviewRoute(pinned,current,go.binding);
assert.throws(()=>checkReviewRoute(pinned,current,null));
assert.throws(()=>checkReviewRoute(pinned,{...current,preferredMode:"agent"},go.binding));
assert.throws(()=>checkReviewRoute(pinned,{...current,agentId:"opencode"},go.binding));
assert.throws(()=>checkReviewRoute(pinned,current,{entryId:"engine",modelId:"deepseek/deepseek"}));
assert(reviewCatalog("opencode",[],sharedReview,library).models.every(m=>m.id.startsWith("marionette/")));
library.preferences.hiddenModels.push("engine:opencode-go/deepseek");
assert.deepEqual(reviewCatalog("codex",[],sharedReview,library).models.map(m=>m.id),["deepseek/deepseek"]);
library.preferences.hiddenProviders.push("engine:deepseek");
assert.equal(reviewCatalog("codex",[],sharedReview,library).models.length,0);
console.log("PASS shared review source binding, hidden models, queue recipient and permission changes");

for (const text of ["report@review.org", "x@review", "@@review", "@review-2", "@review.net", "demo+@review"]) {
  assert.equal(hasAlias(text,"review"),false,text);
}
for (const text of ["请@review 看", "(@review)", "@review.", "@review，核对"]) {
  assert(hasAlias(text,"review"),text);
}
const secondary = { ...pill, agentId:"opencode", agentLabel:"OpenCode", uid:"two" };
const pickedRoutes = distinctPromptAliases([pill, secondary, { ...pill, alias:"review-2" }, secondary]);
assert.deepEqual(pickedRoutes.map(item=>item.alias),["review","review-3","review-2","review-3"]);
assert.equal(secondary.alias,"review");
const recorded = (text:string,targets:NonNullable<UserPrompt["promptTargets"]>):UserPrompt => ({
  type:"user_message", sessionId:"a", createdAt:"now",
  text:appendSubagentTargetHints(text,targets), promptTargets:targets,
});
const multiRoute = recorded("请 @review 和 @review-3 核对说明",pickedRoutes.slice(0,2));
assert.deepEqual(editedPrompt(multiRoute,"请 @review-3 核对说明 user@review.net").targets.map(item=>item.agentId),["opencode"]);
const reviewer = { ...pill, alias:"custom-local-22", agentId:"custom-local-22", agentLabel:"校对员", modelId:null, modelLabel:null };
const raw = "请 @custom-local-22 核对，发往 aa@custom-local-22.org";
const custom = recorded(raw,[reviewer]);
const fields = editablePrompt(promptParts(custom));
assert.equal(fields.display,"请 @校对员 核对，发往 aa@custom-local-22.org");
assert.equal(promptSummary(custom),fields.display);
const indexCustom = JSON.parse(JSON.stringify(persistableEventsForSession([custom],custom.sessionId)))[0];
assert.equal(indexCustom.searchText, fields.display);
assert.equal(indexCustom.text, custom.text);
assert.equal(fields.wire(fields.display),raw);
assert.equal(editedPrompt(custom,fields.wire(fields.display)).composed,custom.text);
assert.equal(editedPrompt(custom,fields.wire(fields.display.replace("@校对员",""))).targets.length,0);
const labelConflict = recorded(raw + " @校对员",[reviewer]);
assert.equal(editablePrompt(promptParts(labelConflict)).display,raw + " @校对员");

const marked = { ...a, marks: [{ id: "point", kind: "point" as const, nx: .15, ny: .74, comment: "这里\n保留" }] };
const ref = '<marionette-session-reference version="1" session="link1">\n\n## Session reference - 版式审查\n- Session ID: link1\n- Project: test\n\nText\n</marionette-session-reference>';
const body = "请看 [图片 #1] @review 文件 C:/readme.md";
const event: UserPrompt = {
  type:"user_message", sessionId:"a", createdAt:"2026-12-01T00:00:00Z", text:body,
  attachments:[marked], filePaths:["C:/readme.md"], promptTargets:[pill], messageId:"idx",
};
for (const locale of ["en","zh-CN"] as const) {
  const marks = formatImageMarksForSend([marked], locale);
  const full = { ...event, text:appendSubagentTargetHints([marks, body, ref].join("\n\n"), [pill]) };
  const persisted = JSON.parse(JSON.stringify(persistableEventsForSession([full],full.sessionId)));
  assert.equal(persisted[0].searchText, "请看 [图片 #1] @review 文件 C:/readme.md · 版式审查 · 这里\n保留");
  const [decoded] = parseTranscriptEvents(persisted);
  assert(!("searchText" in decoded!));
  assert(decoded?.type === "user_message");
  assert.equal(decoded.promptTargets?.[0]?.alias,"review");
  assert.deepEqual(decoded.filePaths,full.filePaths);
  assert.deepEqual(decoded.attachments,full.attachments);
  assert.deepEqual(editedPrompt(decoded,"移除委派").targets,[]);
  const parts = promptParts(full);
  assert.equal(parts.body,body);
  assert.equal(parts.annotations,marks);
  assert.deepEqual(parts.references,[{title:"版式审查", text:ref}]);
  assert.deepEqual(parts.targets, [pill]);
  assert.equal(editedPrompt(full,body).composed,full.text);
  assert.deepEqual(editedPrompt(full,body).filePaths,["C:/readme.md"]);
  assert.equal(promptSummary(full),"请看 图片 #1 @review 文件 C:/readme.md");
  assert.deepEqual(promptTextsFromEvents([full]),[promptSummary(full)]);
  const trimmed = editedPrompt(full,"只看 @review-two");
  assert.equal(trimmed.composed,[marks,"只看 @review-two",ref].join("\n\n"));
  assert.deepEqual(trimmed.filePaths,[]);
  assert.deepEqual(trimmed.targets,[]);
  assert.deepEqual(trimmed.attachments, [marked]);
  const legacy = { ...full, promptTargets:undefined };
  assert.equal(editedPrompt(legacy,body).composed,full.text);
  assert(!editedPrompt(legacy,body,false).composed.includes("marionette_delegate_task"));
  for (const text of [marks + " manual", "mail @review", ref+" later", ref.replace("ID: link1","ID: bad"),
    full.text.slice(marks.length+2).replace('model: "m"', 'model: "different"')]) {
    assert.equal(promptParts({...event,text}).body,text);
  }
}
const nextEvent: UserPrompt = { ...event, messageId:"new", text:"changed" };
const prefix: UserPrompt = { ...event, messageId:"prefix" };
const response: SessionEvent = {type:"assistant_message",sessionId:"a",createdAt:event.createdAt,text:"later"};
const events = [prefix,event,response];
assert.equal(planMessageEdit("b",events,event),null);
assert.equal(planMessageEdit("a",events,{...event,text:"stale"}),null);
assert.equal(planMessageEdit("a",events,{...event,createdAt:"stale"}),null);
assert.equal(planMessageEdit("a",events,{...event,messageId:"missing"}),null);
const plan = planMessageEdit("a",events,event)!;
assert.deepEqual(plan.before,[prefix]);
const raced = [...events,response];
assert.equal(plan.stage(raced,nextEvent),raced);
const staged = plan.stage(events,nextEvent);
assert.deepEqual(staged,[...events,nextEvent]);
assert.deepEqual(plan.reject(staged),events);
const fast = [...staged,response];
assert.equal(plan.reject(fast),fast);
assert.deepEqual(plan.commit(fast),[prefix,nextEvent,response]);
const conflict = [prefix, {...event},response,nextEvent];
assert.equal(plan.commit(conflict),conflict);
const oldEvent = {...event,messageId:undefined};
assert.equal(planMessageEdit("a",[oldEvent],oldEvent)?.original,oldEvent);
const cache = new Map<string,string>();
const store = {getItem:(key:string)=>cache.get(key) ?? null, setItem:(key:string,value:string)=>cache.set(key,value),
  removeItem:(key:string)=>cache.delete(key)} as unknown as Storage;
const dk = DRAFT_PREFIX+"a";
for (const key of [dk,UI_SNAPSHOT_KEY]) {
  const value = JSON.stringify({v:1,text:"recovered",savedAt:30,updatedAt:30});
  recoverSnapshot(store,{key,value,at:30});
  assert.equal(cache.get(key),value);
  recoverSnapshot(store,{key,value:JSON.stringify({savedAt:20,updatedAt:20}),at:20});
  assert.equal(cache.get(key),value);
  recoverSnapshot(store,{key,value:null,at:31});
  assert.equal(cache.has(key),key===UI_SNAPSHOT_KEY);
}
for(const key of ["other", DRAFT_PREFIX+"session-empty-a",DRAFT_PREFIX]) {
  recoverSnapshot(store,{key,value:JSON.stringify({savedAt:40}),at:40});
  assert.equal(cache.has(key),false);
}
console.log("PASS annotated prompt projection, edited history, grant metadata, concurrent delivery and draft recovery");

const sent = { ...event, sentAt:"2026-12-01T00:00:00Z" };
const timed = { ...response, durationMs:5, endedAt:"2026-12-01T00:00:00.555Z", createdAt:"2026-12-01T00:00:00.550Z" };
assert.deepEqual(replyTiming([sent, timed],1),{generated:5,elapsed:555});
assert.deepEqual(replyTiming([
  {...sent,sentAt:"1735000000000"},
  {...timed,createdAt:"1735000000550",endedAt:"1735000000555"},
],1), {generated:5,elapsed:555});
assert.equal(replyTiming([
  {...sent,sentAt:"grok-000001"},
  {...timed,createdAt:"grok-000002",endedAt:"grok-000003"},
],1)?.elapsed,null);
assert.deepEqual(replyTiming([timed],0),{generated:5,elapsed:null});
assert.equal(replyTiming([sent, timed, timed],2)?.elapsed,null);
assert.equal(replyTiming([{...sent,sentAt:"bad"},timed],1)?.elapsed,null);
assert.equal(replyTiming([{...timed,turnStats:{durationMs:5,ttftMs:14}}],0)?.elapsed,19);
