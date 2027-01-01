/** Startup is quiet offline. Manual clicks still see a result and never race for an install marker. */
import assert from "node:assert/strict";
import { createAppUpdateChecks } from "../src/lib/appUpdateChecks.ts";
import type { AppUpdateInfo } from "../src/lib/api.ts";

const offline: AppUpdateInfo = {
  currentVersion:"1.1.7", latestVersion:null, releaseUrl:null, assetName:null, assetUrl:null, notes:null,
  note:"connection unavailable", updateAvailable:false, applyFailed:false,
};
const failedCopy={...offline,note:"previous update failed",applyFailed:true};
const update={...offline,note:null,latestVersion:"1.2.0",updateAvailable:true};
for(const result of [offline,null,{...offline,note:null},{...offline,latestVersion:"1.1.8",note:"no matching build"}]){
  const client=createAppUpdateChecks(async()=>result);
  assert.equal(await client.startup(),null);
  assert.equal(await client.manual(),result);
}
for(const result of [failedCopy,update,{...update,applyFailed:true,note:"previous failure"}]){
  const client=createAppUpdateChecks(async()=>result);
  assert.equal(await client.startup(),result);
}
let calls=0;
const slow=createAppUpdateChecks(async()=>{calls++;return failedCopy});
const startup=slow.startup();
const click=slow.manual();
assert.equal(click,slow.manual());
assert.equal(await startup,null);
assert.equal(await click,failedCopy);
assert.equal(calls,1);
assert.equal(await slow.startup(),null);
assert.equal(calls,1);
assert.equal(await slow.manual(),failedCopy);
assert.equal(calls,2);
let attempts=0;
const unavailable=createAppUpdateChecks(async()=>{
  if (++attempts===1) throw Error("temporarily unavailable");
  return update;
});
assert.equal(await unavailable.startup(),null);
assert.equal(await unavailable.manual(),update);
assert.equal(await unavailable.startup(),null);
assert.equal(attempts,2);
console.log("PASS silent offline startup, manual check, failed install, available version, concurrent click, late timer and retry");
