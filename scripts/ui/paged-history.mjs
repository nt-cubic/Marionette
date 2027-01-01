import assert from "node:assert/strict";

/** Keep the same text under the reader while a real history page is applied. */
export async function testPagedHistory({ page, open, q, press, shot }) {
  await page.setViewportSize({width:1320,height:900});
  const path = "**/test-export.png";
  await page.route(path, route => route.fulfill({
    contentType:"image/svg+xml",
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="540" height="210"><rect width="540" height="210" fill="#e7edf2"/><path d="M28 170L164 60L286 117L472 32" fill="none" stroke="#218671" stroke-width="5"/></svg>'
  }));
  try {
    await open("?scene=ref&rail-default&paged-history&long-edit");
    await page.evaluate(() => {
      window.historyResizeErrors = [];
      window.addEventListener("error", event => {
        if (event.message?.startsWith("ResizeObserver loop")) window.historyResizeErrors.push(event.message);
      });
    });
    const list = q(".event-list");
    const older = q(".event-list__older-btn");
    const editor = q(".composer__editor");
    const question = "检查导出的明细和预览图。";
    const row = page.locator("[data-unit-key]").filter({hasText:question}).first();
    const code = q(".md-code");
    const image = q(".md-image-card img");
    const scrollTop = () => list.evaluate(el => { el.scrollTop=0; });
    await editor.focus();
    await page.keyboard.insertText("别弄丢这份草稿");
    await scrollTop();
    await row.waitFor({timeout:6000});
    await older.waitFor();
    await page.waitForFunction(() => document.querySelector(".md-image-card img")?.naturalWidth>0);
    await image.click();
    await q(".seen-viewer").waitFor();
    await press("Escape");
    await q(".seen-viewer").waitFor({state:"detached"});
    await q(".md-code__more").click();
    assert(await code.evaluate(el=>!el.classList.contains("is-folded")));
    await scrollTop();
    await q(".activity-panel summary").click();
    await q(".activity-panel[open]").waitFor();
    await scrollTop();
    await page.waitForTimeout(400);
    await scrollTop();
    const inspect = () => page.evaluate(text => {
      const list = document.querySelector(".event-list");
      const card = [...list.querySelectorAll(".event-card--user_message")].find(row=>row.textContent.includes(text));
      const open = list.querySelector(".activity-panel[open]");
      return {
        top:card ? card.getBoundingClientRect().top-list.getBoundingClientRect().top : null,
        code:!!list.querySelector(".md-code:not(.is-folded)"), tool:!!open,
        image:!!list.querySelector(".md-image-card img")?.naturalWidth,
        index:card?.closest("[data-unit-index]")?.dataset.unitIndex, scroll: list.scrollTop
      };
    }, question);
    const before = await inspect();
    assert(before.top!==null && before.top>=0 && before.top<120 && before.tool && before.code && before.image, JSON.stringify(before));
    await shot("paged-history-before");
    // A failed read leaves the same first row and all controls ready for retry.
    await page.evaluate(()=>{window.failPage=true;});
    await older.click();
    await page.waitForFunction(()=>window.pageReads?.length===1 && !document.querySelector(".event-list__older-btn")?.disabled);
    await page.evaluate(()=>{window.failPage=false;});
    assert.deepEqual(await inspect(),before);
    await older.click();
    await page.waitForFunction(()=>typeof window.finishPage==="function");
    await page.evaluate(text=>{
      const list=document.querySelector(".event-list");
      const row=[...list.querySelectorAll(".event-card--user_message")].find(el=>el.textContent.includes(text));
      const img=list.querySelector(".md-image-card img");
      const orig=row.getBoundingClientRect().top;
      const check=()=>{
        window.pageFrames.push({connected:row.isConnected, image:img.isConnected, drift:row.getBoundingClientRect().top-orig});
        if (window.pageFrames.length<30) requestAnimationFrame(check);
      };
      window.pageFrames=[];
      window.finishPage();
      requestAnimationFrame(check);
    },question);
    await page.waitForFunction(()=>window.pageFrames.length===30);
    const after = await inspect();
    const drift = await page.evaluate(()=>({
      worst:Math.max(...window.pageFrames.map(x=>Math.abs(x.drift))),
      missing:window.pageFrames.filter(x=>!x.connected||!x.image).length
    }));
    console.log("Earlier page",JSON.stringify({before,after,drift}));
    await shot("paged-history-after");
    assert.deepEqual(await page.evaluate(()=>window.pageReads),[[200,800],[200,800]]);
    assert.equal(drift.missing,0,"the current message and preview stay mounted");
    assert(drift.worst<=1.1,"the first visible message never moves by more than one pixel");
    assert(after.tool && after.code && after.image && after.index==="600","expanded cards stay open on the original turn");
    await scrollTop();
    await page.locator(".event-card--user_message").filter({hasText:"核对导出记录 51。"}).first().waitFor();
    assert.equal(await q(".activity-panel").getAttribute("open"),null,"a new row does not inherit the old disclosure");
    // Scroll away while the second read is in flight. The original button
    // disappears when the last prefix arrives. Keep the current row, not the
    // one that was visible at click time.
    await page.evaluate(()=>{window.finishPage = null;});
    await older.click();
    await page.waitForFunction(()=>typeof window.finishPage==="function");
    await list.evaluate(el=>{el.scrollTop+=1220;});
    await page.waitForTimeout(290);
    const moving = await list.evaluate(async el=>{
      const top = el.getBoundingClientRect().top;
      const anchor = [...el.querySelectorAll(".event-card--user_message")].find(row=>{
        const box = row.getBoundingClientRect();
        return box.top>=top && box.bottom<=top+el.clientHeight;
      });
      if (!anchor) throw Error("no readable question after scrolling");
      const original = anchor.getBoundingClientRect().top;
      const first = Number(anchor.closest("[data-unit-index]").dataset.unitIndex);
      window.finishPage();
      let worst = 0;
      for (let i=0;i<30;i++) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        worst=Math.max(worst, Math.abs(anchor.getBoundingClientRect().top-original));
      }
      return {connected:anchor.isConnected,first,last:Number(anchor.closest("[data-unit-index]")?.dataset.unitIndex),worst};
    });
    console.log("Last page while reading",JSON.stringify(moving));
    assert(moving.connected && moving.first>0 && moving.last-moving.first===150 && moving.worst<=1.1);
    assert.equal(await older.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.pageReads),[[200,800],[200,800],[0,200]]);
    await press("Control+Alt+j");
    const search = q(".jump-bar input");
    await search.waitFor();
    assert.equal(await page.locator(".jump-list__row").count(),450);
    await search.fill(question);
    await press("Enter");
    const hit = q(".is-locate-hit .event-card--user_message");
    await hit.waitFor({timeout:3500});
    assert.match(await hit.innerText(),/检查导出的明细/);
    await page.waitForTimeout(440);
    const target = await inspect();
    assert(target.top!==null && target.top>=0 && target.top<300, "locate after prepend "+JSON.stringify(target));
    await q(".scroll-to-bottom").click();
    await page.waitForTimeout(1250);
    const end = await list.evaluate(el=>({
      remaining:el.scrollHeight-el.clientHeight-el.scrollTop,
      reading:el.classList.contains("is-reading"),
      last:el.querySelector("[data-unit-index='1349']")?.innerText.slice(0,80),
    }));
    console.log("Return to latest",JSON.stringify(end));
    assert(!end.reading && Math.abs(end.remaining)<=1.1 && end.last?.includes("第 450 份记录已核对。"));
    assert.equal(await q(".scroll-to-bottom").count(),0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    try {
      await scrollTop();
      await q(".scroll-to-bottom").waitFor();
      await page.waitForFunction(() => document.querySelector("[data-unit-index='0']"));
      const gap = await list.evaluate(el => {
        document.querySelector(".scroll-to-bottom").click();
        return el.scrollHeight - el.clientHeight - el.scrollTop;
      });
      assert(Math.abs(gap) <= 1.1, "reduced motion goes straight to the current end");
      const direct = await list.evaluate(async el => {
        const samples = [];
        const spacer = el.querySelector(".event-list__virt-spacer");
        const css = getComputedStyle(spacer);
        // Any positive transition on the spacer's height can put it a
        // frame behind the row measurements, even a duration under 1ms.
        const transition = [css.transitionProperty, css.transitionDuration];
        for (let frame = 0; frame < 20; frame++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          samples.push({
            remaining: el.scrollHeight - el.clientHeight - el.scrollTop,
            reading: el.classList.contains("is-reading"),
            last: !!el.querySelector("[data-unit-index='1349']"),
            mismatch: Math.abs(parseFloat(spacer.style.height) - parseFloat(css.height)),
          });
        }
        return {
          transition,
          maxMismatch: Math.max(...samples.map(s => s.mismatch)),
          settled: samples.slice(-8).every(s => !s.reading && s.last && Math.abs(s.remaining) <= 1.1),
          gaps: samples.map(s => Math.round(s.remaining)),
        };
      });
      console.log("Reduced motion return",JSON.stringify(direct));
      const [properties, durations] = direct.transition;
      const timed = durations.split(",").some(value => parseFloat(value) > 0);
      assert(!(timed && /(^|,\s*)(all|height)(,|$)/.test(properties)), "reduced motion must not animate virtual spacer height");
      assert(direct.maxMismatch <= 1.1, "virtual spacer keeps pace with its measured height");
      assert(direct.settled, "reduced motion stays on the last row");
      assert.equal(await q(".scroll-to-bottom").count(),0);
    } finally {
      await page.emulateMedia({ reducedMotion: null });
    }
    assert.match(await editor.innerText(),/别弄丢这份草稿/);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    assert.deepEqual(await page.evaluate(() => window.historyResizeErrors), [], "no skipped resize deliveries during paging or jumps");
    console.log("PASS 1,800 events, failed page and retry, expanded code, image, tools, draft, jump, reduced motion and no resize loops");
  } finally { await page.unroute(path); }
}
