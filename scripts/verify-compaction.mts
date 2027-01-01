import assert from "node:assert/strict";
import { extractAcpUpdateText, applyAcpPartToEvents } from "../src/lib/acpTranscript.ts";
import { parseTranscriptEvents } from "../src/lib/transcript.ts";
import type { SessionEvent } from "../src/lib/types.ts";

const now = new Date().toISOString();
const prompt = { type:"user_message", sessionId:"a", text:"Keep the plan", createdAt:now } as const;
let events: SessionEvent[] = [prompt];
function push(update: Record<string, unknown>, sid = "a") {
  const part = extractAcpUpdateText({ params: { update } });
  assert.equal(part?.role, "system");
  events = applyAcpPartToEvents(events, sid, part!);
}
function phase(status: string, fields: object = {}, sid = "a") {
  push({ sessionUpdate:"compaction_update", compactionId:"1", status, ...fields }, sid);
}
function chunk(text: string) {
  push({ sessionUpdate:"compaction_summary_chunk", compactionId:"1", content:{ type:"text", text } });
}
function notice(at: number) {
  const evt = events[at];
  assert.equal(evt.type, "notice");
  assert(evt.compaction);
  return evt;
}

phase("in_progress", { _meta:{ trigger:"manual", tokensBefore:241000 } });
const start = notice(1).createdAt;
phase("in_progress", {}, "b");
chunk("Keep");
push({sessionUpdate:"compaction_update",compactionId:"parallel",status:"completed"});
chunk(" ");
events.push({type:"assistant_message",sessionId:"a",text:"Untouched",createdAt:now});
chunk("the plan");
assert.equal(notice(1).description, "Keep the plan");
assert.equal(notice(2).description, "");
assert.equal(notice(3).compaction?.id, "parallel");
assert.equal(events.length, 5);
assert.match(notice(1).title, /241,000/);
assert(!notice(1).title.includes("→"));
const revived = parseTranscriptEvents(JSON.parse(JSON.stringify(events)))[1];
assert(revived.type==="notice" && revived.compaction?.status==="unknown");
phase("completed",{ _meta:{tokensAfter:60200} });
assert.equal(notice(1).compaction?.trigger,"manual");
assert.equal(notice(1).createdAt,start);
assert.equal(notice(1).description,"Keep the plan");
assert.match(notice(1).title, /241,000 → 60,200/);
const final = events;
chunk(" too late");
phase("in_progress");
phase("completed",{_meta:{tokensAfter:60200}});
assert.strictEqual(events,final);
phase("completed",{summary:[{type:"text",text:"final"},{type:"image",data:"ignore"},{type:"text",text:"plan"}]});
assert.equal(notice(1).description,"final\nplan");
assert.equal(events[4].text,"Untouched");
assert.strictEqual(events[0],prompt);
phase("failed",{error:"Try again"},"b");
assert.equal(notice(2).compaction?.error,"Try again");
assert.equal(notice(2).severity,"warning");
assert(!notice(2).title.includes("token"));
events.push({...prompt});
phase("cancelled",{error:"By user",tokensAfter:120});
assert.equal(notice(6).compaction?.status,"cancelled");
assert.match(notice(6).title,/120/);
assert(!notice(6).title.includes("→"));
assert.equal(notice(1).description,"final\nplan");
events = parseTranscriptEvents(JSON.parse(JSON.stringify(events)));
assert.equal(notice(2).compaction?.error,"Try again");
assert.equal(notice(1).description,"final\nplan");
assert.equal(notice(6).compaction?.status,"cancelled");
const legacy = {sessionUpdate:"session_info_update",_meta:{
  contextCompaction:{trigger:"auto",summary:"<button>plain text</button>",tokensBefore:-4,tokensAfter:"42"},
}};
push(legacy);
assert.equal(notice(7).description,"<button>plain text</button>");
assert.equal(notice(7).compaction?.trigger,"auto");
assert(!notice(7).title.includes("token"));
push(legacy);
assert.equal(events.length,8);
push({sessionUpdate:"compaction_update", compactionId:"new", status:"future", tokensBefore:Infinity, tokensAfter:45.6});
assert.equal(notice(8).compaction?.status,"unknown");
assert(!notice(8).title.includes("token"));
for (const content of [{type:"image",data:"skip"}, {type:"text",text:""}]) {
  assert.equal(extractAcpUpdateText({params:{update:{sessionUpdate:"compaction_summary_chunk",compactionId:"new",content}}}),null);
}
console.log("PASS compaction phases, interleaved IDs/sessions, whitespace, snapshots, counts, terminal events, replay, history");
