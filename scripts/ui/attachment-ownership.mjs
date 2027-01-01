/** C04: all fixtures and uploads are isolated; no native profile or agent. */
import assert from "node:assert/strict";

export async function runAttachmentOwnership({ page, open, q, press, pasteImage, shot }) {
  await open("?scene=ref");
  const choose = async text => {
    await page.locator(".session-row__select").filter({hasText:text}).first().click();
    await q(".composer__editor").waitFor();
  };
  const editor=()=>q(".composer__editor");
  const images=()=>page.locator(".composer-image");
  const a="测试改成 vitest", b="README 补安装说明";
  const dropSeen = (source="data:image/png;base64,AA==") => editor().evaluate((el,src)=>{
    const dt=new DataTransfer();
    dt.setData("application/x-marionette-seen-image",JSON.stringify({src,name:"fixture.png"}));
    el.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:dt}));
  },source);
  await choose(a);
  await editor().click();
  await page.keyboard.insertText("origin paste draft ");
  await page.evaluate(()=>{window.holdPastes={};});
  await pasteImage();
  await page.waitForFunction(()=>!!window.holdPastes[1]);
  assert(await q(".send-button--send").isDisabled(),"pending attachment must not be sent early");
  await choose(b);
  await editor().click();
  await page.keyboard.insertText("other session draft");
  await page.evaluate(()=>window.holdPastes[1]());
  await page.waitForTimeout(150);
  assert.equal(await images().count(),0,"late pasted image must not attach to the other session");
  assert.match(await editor().innerText(),/other session draft/);
  await choose(a);
  await images().first().waitFor();
  assert.match(await editor().innerText(),/origin paste draft/);
  await shot("ownership-paste-origin");
  await images().first().locator(".composer-image__open").click();
  await q(".image-annotator-backdrop").waitFor();
  await press("Escape");
  await q(".image-annotator-backdrop").waitFor({state:"detached"});
  await images().first().locator(".composer-image__remove").click();
  assert.equal(await images().count(),0,"source attachment must be removable before sending");
  await pasteImage();
  await page.waitForFunction(()=>!!window.holdPastes[2]);
  await page.evaluate(()=>window.holdPastes[2]());
  await images().first().waitFor();
  await editor().focus();
  await press("Control+Enter");
  await page.waitForFunction(()=>window.sent.length===1);
  assert.deepEqual(await page.evaluate(()=>window.lastSend.imagePaths),["C:/qa/capture-2.png"]);
  assert.deepEqual(await page.evaluate(()=>window.sent),["scene-session-vitest"]);

  // Seen-image drag materializes image bytes asynchronously through the same
  // saved-paste channel. It exercises the browser in-page drag, not OS/OLE.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await page.keyboard.insertText("origin drop draft ");
  await page.evaluate(()=>{window.holdPastes={};});
  await dropSeen();
  await page.waitForFunction(()=>!!window.holdPastes[1]);
  assert(await q(".send-button--send").isDisabled(),"a pending image drag must not allow a partial send");
  await choose(b);
  await editor().click();
  await page.keyboard.insertText("other drop draft");
  await page.evaluate(()=>window.holdPastes[1]());
  await page.waitForTimeout(150);
  assert.equal(await images().count(),0,"late dropped image must not attach to the other session");
  assert.match(await editor().innerText(),/other drop draft/);
  await choose(a);
  await images().first().waitFor({timeout:5000});
  assert.match(await editor().innerText(),/origin drop draft/);
  await shot("ownership-drop-origin");
  await images().first().locator(".composer-image__remove").click();
  assert.equal(await images().count(),0);
  assert.equal(await page.evaluate(()=>window.sent.length),0,"nothing is sent by switching or resolving attachments");

  // The paste and drag complete in reverse order but retain insertion order.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await page.keyboard.insertText("mixed source ");
  await page.evaluate(()=>{window.holdPastes={};});
  await pasteImage();
  await page.waitForFunction(()=>!!window.holdPastes[1]);
  await dropSeen();
  await page.waitForFunction(()=>!!window.holdPastes[2]);
  await choose(b);
  await page.evaluate(()=>window.holdPastes[2]());
  await page.waitForTimeout(100);
  assert.equal(await images().count(),0);
  await page.evaluate(()=>window.holdPastes[1]());
  await choose(a);
  await images().nth(1).waitFor();
  assert.equal(await images().count(),2);
  await images().first().locator(".composer-image__remove").click();
  await editor().focus(); await press("Control+Enter");
  await page.waitForFunction(()=>window.sent.length===1);
  assert.deepEqual(await page.evaluate(()=>window.lastSend.imagePaths),["C:/qa/capture-2.png"]);
  assert.deepEqual(await page.evaluate(()=>window.sent),["scene-session-vitest"]);

  // Failed image materialization while another conversation is selected must
  // be visible globally and must not insert into either draft.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await page.keyboard.insertText("failure source");
  await page.evaluate(()=>{window.holdPastes={}; window.holdPasteRejects={};});
  await pasteImage();
  await page.waitForFunction(()=>!!window.holdPasteRejects[1]);
  await choose(b);
  await page.evaluate(()=>window.holdPasteRejects[1]());
  await page.locator(".toast.is-error").filter({hasText:"fixture image save failed"}).waitFor();
  assert.equal(await images().count(),0);
  await choose(a);
  assert.match(await editor().innerText(),/failure source/);
  assert.equal(await images().count(),0);
  assert.equal(await page.evaluate(()=>window.sent.length),0);

  // A failed asynchronous drag reports the error after leaving its source.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await page.evaluate(()=>{window.holdPastes={}; window.holdPasteRejects={};});
  await dropSeen();
  await page.waitForFunction(()=>!!window.holdPasteRejects[1]);
  await choose(b);
  await page.evaluate(()=>window.holdPasteRejects[1]());
  await page.locator(".toast.is-error").filter({hasText:"导入图片失败"}).waitFor();
  assert.equal(await images().count(),0);
  await choose(a);
  assert.equal(await images().count(),0);
  assert.equal(await page.evaluate(()=>window.sent.length),0);

  // An unavailable remote image keeps its URL in the source and reports that
  // no image was attached. The fetch is an in-memory fixture, not a network.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await page.evaluate(()=>{
    const original=window.fetch;
    window.fetch=(input,...args) => String(input).startsWith("https://fixture.invalid/")
      ? new Promise(resolve=>{window.finishRemoteImage=()=>resolve(new Response("",{status:404}));})
      : original(input,...args);
  });
  await dropSeen("https://fixture.invalid/preview.png");
  await page.waitForFunction(()=>!!window.finishRemoteImage);
  await choose(b);
  await page.evaluate(()=>window.finishRemoteImage());
  await page.locator(".toast.is-error").filter({hasText:"导入图片失败"}).waitFor();
  assert.doesNotMatch(await editor().innerText(),/fixture\.invalid/);
  await choose(a);
  assert.match(await editor().innerText(),/https:\/\/fixture\.invalid\/preview\.png/);
  assert.equal(await images().count(),0);

  // HTML5 file-path drop is synchronous in browser preview. Check that a
  // non-image path remains in its own draft across a later session switch.
  await open("?scene=ref");
  await choose(a);
  await editor().click();
  await editor().evaluate(el=>{
    const dt=new DataTransfer();
    dt.setData("text/uri-list","file:///C:/qa/owned-file.txt");
    el.dispatchEvent(new DragEvent("drop",{bubbles:true,cancelable:true,dataTransfer:dt}));
  });
  await page.waitForFunction(()=>document.querySelector(".composer__editor")?.textContent.includes("owned-file.txt"));
  await choose(b);
  assert.doesNotMatch(await editor().innerText(),/owned-file\.txt/);
  await choose(a);
  assert.match(await editor().innerText(),/owned-file\.txt/);
  await editor().focus(); await press("Control+a"); await press("Backspace");
  assert.doesNotMatch(await editor().innerText(),/owned-file\.txt/);
  await page.keyboard.insertText("file removed before send");
  await press("Control+Enter");
  await page.waitForFunction(()=>window.sent.length===1);
  assert.deepEqual(await page.evaluate(()=>window.sentFiles ?? []),[],"removed path must not be sent");
  assert.deepEqual(await page.evaluate(()=>window.sent),["scene-session-vitest"]);
  console.log("PASS attachment ownership: delayed paste/drop, reverse completion, switched-session errors, review/removal and source-only sending");
}
