/** History on a fresh connection is a bounded view of the same dialog. */
import assert from "node:assert/strict";
import { buildHistoryInjection, pendingHandoff, withHandoffAttachment, withHistoryInjection } from "../src/lib/sessionHistory.ts";
import type { SessionEvent } from "../src/lib/types.ts";

const id = "selected";
const row = (type: string, text: string, sessionId=id) => ({type,text,sessionId} as SessionEvent);
const pair = (n:number) => [row("user_message","Q"+n+"."),row("assistant_message","A"+n+".")];
const build = (events:SessionEvent[]) => buildHistoryInjection(events,id);
const prefix = (events:SessionEvent[]) => {
  const text=build(events);
  assert.ok(text);
  return text;
};
for(const count of [1,39,40,41,45,160]) {
  const events=Array.from({length:count},(_,i)=>[
    ...pair(i+1),row("user_message","another","ignored"),row("assistant_message","**Interrupted.**"),
    row("thought","not for replay"),
  ]).flat();
  const copy=JSON.stringify(events);
  const text=prefix(events);
  const expected=Array.from({length:Math.min(40,count)},(_,i)=>Math.max(1,count-39)+i);
  for(const label of ["Q","A"]){
    assert.deepEqual([...text.matchAll(new RegExp(label+"(\\d+)\\.","g"))].map(m=>Number(m[1])),expected);
  }
  assert.equal(text.includes("(earlier turns omitted)"),count>40);
  assert.ok(!/Interrupted|another|not for replay/.test(text));
  assert.equal(copy,JSON.stringify(events));
}
assert.equal(build([]),null);
assert.equal(build([row("notice","not a reply"),row("user_message","foreign","other")]),null);
assert.equal(build([row("assistant_message","**Agent error**")]),null);
const huge=Array.from({length:6000},(_,i)=>row("tool_call","tool-"+i+" "+"x".repeat(180)));
const long=prefix([...pair(1),row("user_message","last prompt"),...huge,row("assistant_message","last reply")]);
assert.ok(long.includes("last prompt")&&long.includes("last reply")&&long.includes("tool-5999"));
assert.ok(!long.includes("tool-0 ") && !long.includes("A1."));
assert.ok(long.length<28500);
const many=prefix(Array.from({length:40},(_,i)=>[
  row("user_message","Q"+i+"."+"x".repeat(1700)),row("assistant_message","A"+i+"."+"y".repeat(1200))
]).flat());
assert.ok(many.includes("Q39.")&&many.includes("A39.")&&!many.includes("Q0."));
assert.equal(many.split("User:\n").length,many.split("Assistant:\n").length);
assert.ok(many.length<28500);
const unicode=prefix([row("user_message","ab"+"🕊".repeat(2500)+"更正：只读"), row("assistant_message","🕊".repeat(3000))]);
assert.ok(unicode.includes("更正：只读"));
assert.ok(!/[\ud800-\udfff]/u.test(unicode));
const pending={type:"handoff_prepared",sessionId:id,prompt:"Keep the draft",handoffPath:"test.md",targetAgentId:"next"} as SessionEvent;
const handoff=pendingHandoff([pending],id);
const local=build([pending]);
assert.equal(local,null);
assert.ok(withHistoryInjection(local,withHandoffAttachment(handoff,"Review",{compact:!!local})).includes("Keep the draft"));
assert.equal(pendingHandoff([pending,...pair(2)],id),null);
console.log("Recent local history: complete pairs, boundaries, isolation, 6000 tools, character cap, Unicode and handoff passed");
