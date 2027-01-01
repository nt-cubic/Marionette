/** Offline hook test: fixture-only IPC; no Tauri, profile, real agent or network. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const fixture = {
  name: "shelf-recovery-fixture",
  enforce: "pre",
  resolveId(id, importer) {
    if (id === "virtual:shelf-recovery-test") return "\0shelf-recovery-test.js";
    if (importer?.replaceAll("\\", "/").endsWith("/src/app/useShelfRecovery.ts") && id === "../lib/api") return "\0shelf-api.js";
  },
  load(id) {
    if (id === "\0shelf-api.js") return `
      export const CHAT_PROJECT_ID = "project-chat";
      export const listProjects = () => window.fixture.read("catalog");
      export const listChatSessions = () => window.fixture.read("chat");
      export const listProjectSessions = id => window.fixture.read(id);
    `;
    if (id !== "\0shelf-recovery-test.js") return;
    return `
      import React, { useRef, useState } from "react";
      import { createRoot } from "react-dom/client";
      import { useShelfRecovery } from "/src/app/useShelfRecovery.ts";
      const initialProjects = [
        {id:"slow",name:"Slow",rootPath:"C:/fixture/slow"},
        {id:"good",name:"Good",rootPath:"C:/fixture/good"}
      ];
      function Fixture() {
        const [projects, setProjects] = useState(initialProjects);
        const [rows, setRows] = useState([{id:"old",projectId:"slow"}]);
        const projectsRef=useRef(projects); projectsRef.current=projects;
        const rowsRef=useRef(rows); rowsRef.current=rows;
        const shelf=useShelfRecovery(value => {
          window.fixture.restores.push(value);
          setProjects(current => [...current,...value.projects.filter(p=>!current.some(x=>x.id===p.id))]);
          setRows(current => [...current,...value.sessions.filter(p=>!current.some(x=>x.id===p.id))]);
        }, () => new Set(rowsRef.current.map(r=>r.id)), () => projectsRef.current);
        window.harness={
          read:()=>shelf.readSessions(initialProjects,false),
          retry:()=>shelf.notice?.retry(),
          removeProject:id=>{ shelf.forgetProject(id); setProjects(current=>current.filter(p=>p.id!==id)); },
          moveProject:(id,rootPath)=>setProjects(current=>current.map(p=>p.id===id?{...p,rootPath}:p)),
          removeSession:id=>setRows(current=>current.filter(r=>r.id!==id)),
          get:()=>({notice:shelf.notice,rows,projects}),
        };
        return React.createElement("main", {id:"ready"}, "ready");
      }
      createRoot(document.getElementById("root")).render(React.createElement(Fixture));
    `;
  },
  transform(code,id) {
    if (id.replaceAll("\\", "/").endsWith("/src/lib/shelfRead.ts"))
      return code.replace("SHELF_READ_BUDGET_MS = 1800", "SHELF_READ_BUDGET_MS = 600");
  },
  configureServer(server) {
    server.middlewares.use((req,res,next)=>{
      if (req.url !== "/shelf-fixture") return next();
      res.setHeader("Content-Type","text/html");
      res.end('<div id="root"></div><script type="module" src="/@id/virtual:shelf-recovery-test"></script>');
    });
  },
};
const server=await createServer({server:{host:"127.0.0.1",port:5291,strictPort:false,hmr:false,watch:null},plugins:[fixture],logLevel:"error"});
let browser;
try {
  await server.listen();
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
  browser=await chromium.launch({executablePath:process.env.MARIONETTE_UI_BROWSER || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true,args:["--disable-background-networking","--no-first-run","--disable-sync"]});
  const page=await browser.newPage();
  await page.route("**/*",route => route.request().url().startsWith(origin+"/") ? route.continue() : route.abort());
  await page.addInitScript(()=>{
    const held = {};
    window.fixture = {
      held, calls:[], restores:[], mode:"hold",
      read(id) {
        this.calls.push(id);
        if (id === "chat") return Promise.resolve([]);
        if (id === "good") return Promise.resolve([{id:"good-row",projectId:"good"}]);
        if (id === "slow" && this.mode === "hold") return new Promise((resolve,reject)=>{ held[id]={resolve,reject}; });
        if (id === "slow" && this.mode === "fail") return Promise.reject(Error("offline"));
        if (id === "slow") return Promise.resolve([{id:"old",projectId:"slow"},{id:"late",projectId:"slow"}]);
        return Promise.resolve([]);
      },
    };
  });
  await page.goto(origin+"/shelf-fixture",{waitUntil:"domcontentloaded",timeout:45000});
  await page.locator("#ready").waitFor({timeout:45000});
  const initial=await page.evaluate(()=>window.harness.read());
  assert.deepEqual(initial.sessions.map(r=>r.id),["good-row"]);
  assert.deepEqual(initial.issue.groups.map(p=>p.id),["slow"]);
  await page.waitForFunction(()=>window.harness.get().notice?.groups.length===1);
  await page.evaluate(()=>{void window.harness.retry();});
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(id=>id==="slow").length),1,"retry shares the still-running read");
  await page.evaluate(()=>{window.harness.removeSession("old");window.harness.removeProject("slow");});
  await page.waitForFunction(()=>!window.harness.get().projects.some(p=>p.id==="slow"));
  await page.evaluate(()=>window.fixture.held.slow.resolve([{id:"old",projectId:"slow"},{id:"late",projectId:"slow"}]));
  await page.waitForTimeout(150);
  const state=await page.evaluate(()=>window.harness.get());
  assert(!state.rows.some(row=>row.id==="old" || row.id==="late"),"deleted session/project must not return from late IPC");
  assert(!state.projects.some(p=>p.id==="slow"));
  assert(!state.notice || !state.notice.groups.some(p=>p.id==="slow"));

  // A session removed during a retry must stay removed even when its project remains.
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator("#ready").waitFor({timeout:45000});
  await page.evaluate(()=>window.harness.read());
  await page.waitForFunction(()=>window.harness.get().notice?.groups.length===1);
  await page.evaluate(()=>window.fixture.held.slow.resolve([]));
  await page.waitForTimeout(40);
  await page.evaluate(()=>{void window.harness.retry();});
  await page.waitForFunction(()=>window.fixture.calls.filter(id=>id==="slow").length===2 && !!window.fixture.held.slow);
  await page.evaluate(()=>window.harness.removeSession("old"));
  await page.waitForFunction(()=>!window.harness.get().rows.some(row=>row.id==="old"));
  await page.evaluate(()=>window.fixture.held.slow.resolve([{id:"old",projectId:"slow"},{id:"late",projectId:"slow"}]));
  try { await page.waitForFunction(()=>window.harness.get().rows.some(row=>row.id==="late"), null, {timeout:2500}); }
  catch (error) {
    console.error("retry fixture state", await page.evaluate(()=>({state:window.harness.get(),calls:window.fixture.calls,restores:window.fixture.restores})));
    throw error;
  }
  const afterDelete=await page.evaluate(()=>window.harness.get());
  assert(!afterDelete.rows.some(row=>row.id==="old"),"a deleted session must not be resurrected");
  assert(afterDelete.projects.some(p=>p.id==="slow"));
  assert.equal(afterDelete.notice,null);

  // Moving a registration while an old-path retry is in flight rejects that reply.
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator("#ready").waitFor({timeout:45000});
  await page.evaluate(()=>window.harness.read());
  await page.waitForFunction(()=>window.harness.get().notice?.groups.length===1);
  await page.evaluate(()=>window.fixture.held.slow.resolve([]));
  await page.waitForTimeout(40);
  await page.evaluate(()=>{void window.harness.retry();});
  await page.waitForFunction(()=>window.fixture.calls.filter(id=>id==="slow").length===2);
  await page.evaluate(()=>window.harness.moveProject("slow","C:/fixture/moved"));
  await page.waitForFunction(()=>window.harness.get().projects.some(p=>p.id==="slow" && p.rootPath.endsWith("moved")));
  await page.evaluate(()=>window.fixture.held.slow.resolve([{id:"wrong-root",projectId:"slow"}]));
  await page.waitForFunction(()=>window.harness.get().notice?.groups.some(p=>p.rootPath.endsWith("moved")) && !window.harness.get().notice.busy);
  assert(!(await page.evaluate(()=>window.harness.get().rows)).some(row=>row.id==="wrong-root"));
  await page.evaluate(()=>{window.fixture.mode="ok"; void window.harness.retry();});
  await page.waitForFunction(()=>window.harness.get().notice===null);
  assert((await page.evaluate(()=>window.harness.get().rows)).some(row=>row.id==="late"));

  // A failed source is retried on demand; healthy sources and Chat are not reread.
  await page.reload({waitUntil:"domcontentloaded"});
  await page.locator("#ready").waitFor({timeout:45000});
  await page.evaluate(()=>{window.fixture.mode="fail";});
  const failed=await page.evaluate(()=>window.harness.read());
  assert.deepEqual(failed.issue.groups.map(p=>p.id),["slow"]);
  await page.waitForFunction(()=>window.harness.get().notice?.groups.length===1);
  const callsBefore=await page.evaluate(()=>window.fixture.calls.slice());
  await page.evaluate(()=>{window.fixture.mode="ok"; window.harness.retry();});
  await page.waitForFunction(()=>window.harness.get().notice===null);
  const callsAfter=await page.evaluate(count=>window.fixture.calls.slice(count),callsBefore.length);
  assert.deepEqual(callsAfter,["slow"]);
  assert((await page.evaluate(()=>window.harness.get().rows)).some(row=>row.id==="late"));
  console.log("shelf hook fixture: partial startup, single flight, targeted retry and independent deletion guards ok");
} finally {
  await browser?.close();
  await server.close();
}
