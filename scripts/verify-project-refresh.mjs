/** Offline hook regression. IPC and events are in-memory fixtures only. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
const {chromium}=createRequire(import.meta.url)("playwright-core");
const plugin={
  name:"project-refresh-fixture", enforce:"pre",
  resolveId(id,importer) {
    const source=importer?.replaceAll("\\","/") ?? "";
    if(id==="virtual:project-refresh-fixture") return "\0project-refresh-fixture.js";
    if((source.endsWith("/src/app/useProjectSharing.ts")||source.endsWith("/src/app/useProjectSpaces.ts")) && id==="../lib/api") return "\0project-refresh-api.js";
    if(source.endsWith("/src/app/useProjectSpaces.ts") && id==="@tauri-apps/api/event") return "\0project-refresh-event.js";
  },
  load(id) {
    if(id==="\0project-refresh-api.js") return `
      export const isTauriRuntime=()=>true;
      export const scanProjectContext=id=>window.fixture.read("context",id);
      export const projectSpaces=id=>window.fixture.read("space",id);
      export const setProjectContextEnabled=id=>window.fixture.read("write",id);
      export const spaceChange=(id,revision)=>window.fixture.read("mutation",id);
    `;
    if(id==="\0project-refresh-event.js") return `export const listen=(event,cb)=>window.fixture.listen(event,cb);`;
    if(id!=="\0project-refresh-fixture.js") return;
    return `
      import React, {useState} from "react";
      import {createRoot} from "react-dom/client";
      import {useProjectSharing} from "/src/app/useProjectSharing.ts";
      import {useProjectSpaces} from "/src/app/useProjectSpaces.ts";
      const root=createRoot(document.getElementById("root"));
      function Fixture() {
        const [project,setProject]=useState("a"), [visible,setVisible]=useState(true);
        const [projects,setProjects]=useState([{id:"a",rootPath:"C:/fixture/a",name:"A"},{id:"b",rootPath:"C:/fixture/b",name:"B"}]);
        const sharing=useProjectSharing(project,visible);
        const spaces=useProjectSpaces(projects,project,book=>window.fixture.published.push(book),()=>{});
        window.harness={
          sharing,spaces,changeProject:setProject,visible:setVisible,
          remove:id=>setProjects(rows=>rows.filter(p=>p.id!==id)),
          add:(id,path)=>setProjects(rows=>[...rows,{id,name:id,rootPath:path}]),
          unmount:()=>root.unmount(),
        };
        return React.createElement("main",{id:"ready"},"ready");
      }
      root.render(React.createElement(Fixture));
    `;
  },
  configureServer(server) {server.middlewares.use((req,res,next)=>{if(req.url!=="/project-refresh-fixture")return next();res.setHeader("Content-Type","text/html");res.end('<div id="root"></div><script type="module" src="/@id/virtual:project-refresh-fixture"></script>');});},
};
const server=await createServer({server:{host:"127.0.0.1",port:5292,strictPort:false,hmr:false,watch:null},plugins:[plugin],logLevel:"error"});
let browser;
try {
  await server.listen();
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
  browser=await chromium.launch({executablePath:process.env.MARIONETTE_UI_BROWSER||"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true,args:["--disable-background-networking","--no-first-run","--disable-sync"]});
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route("**/*",r=>r.request().url().startsWith(origin+"/")?r.continue():r.abort());
  await page.addInitScript(()=>{
    const listeners=new Map();
    window.fixture={
      calls:[],published:[],
      read(kind,id) { return new Promise((resolve,reject)=>this.calls.push({kind,id,resolve,reject})); },
      listen(name,callback) { listeners.set(name,callback); return Promise.resolve(()=>listeners.delete(name)); },
      emit(name,payload) { listeners.get(name)?.({payload}); },
      count(kind,id) {return this.calls.filter(row=>row.kind===kind&&row.id===id).length;},
      complete(kind,id,n,value) {const row=this.calls.filter(row=>row.kind===kind&&row.id===id)[n-1]; if(!row)throw Error("missing fixture call");row.resolve(value);},
      fail(kind,id,n) {this.calls.filter(row=>row.kind===kind&&row.id===id)[n-1].reject(Error("offline"));},
      context(id,marker) {return {projectId:id,marker,inventory:{skills:[{id:"skill",name:"Skill"}],mcpServers:[]},selection:{skills:{},mcpServers:{}}};},
      book(id,revision) {return {projectId:id,revision,version:1,spaces:[],members:{}};},
    };
  });
  await page.goto(origin+"/project-refresh-fixture",{waitUntil:"domcontentloaded",timeout:45000});
  await page.locator("#ready").waitFor({timeout:45000});
  await page.waitForFunction(()=>window.fixture.count("context","a")===1 && window.fixture.count("space","a")===1 && window.fixture.count("space","b")===1);
  await page.evaluate(()=>{
    for(let i=0;i<100;i++) {
      window.dispatchEvent(new Event("marionette:project-context-changed"));
      window.fixture.emit("marionette-spaces-changed","a");
    }
  });
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(()=>window.fixture.count("context","a")),1);
  assert.equal(await page.evaluate(()=>window.fixture.count("space","a")),1);
  await page.evaluate(()=>{
    window.fixture.complete("context","a",1,window.fixture.context("a","stale"));
    window.fixture.complete("space","a",1,window.fixture.book("a",1));
    window.fixture.complete("space","b",1,window.fixture.book("b",1));
  });
  await page.waitForFunction(()=>window.fixture.count("context","a")===2 && window.fixture.count("space","a")===2);
  await page.evaluate(()=>{
    window.fixture.complete("context","a",2,window.fixture.context("a","fresh"));
    window.fixture.complete("space","a",2,window.fixture.book("a",2));
  });
  await page.waitForFunction(()=>window.harness.sharing.context?.marker==="fresh" && window.harness.spaces.books.get("a")?.revision===2);
  assert.equal(await page.evaluate(()=>window.harness.spaces.books.get("b")?.revision),1);

  await page.evaluate(()=>window.fixture.emit("marionette-spaces-changed","a"));
  await page.waitForFunction(()=>window.fixture.count("space","a")===3);
  await page.evaluate(()=>window.fixture.fail("space","a",3));
  await page.waitForFunction(()=>window.harness.spaces.issues.has("a"));
  assert.equal(await page.evaluate(()=>window.harness.spaces.books.get("a")?.revision),2,"failed reads retain the last book");
  await page.evaluate(()=>{void window.harness.spaces.refresh("a");});
  await page.waitForFunction(()=>window.fixture.count("space","a")===4);
  await page.evaluate(()=>window.fixture.complete("space","a",4,window.fixture.book("a",3)));
  await page.waitForFunction(()=>window.harness.spaces.books.get("a")?.revision===3 && !window.harness.spaces.issues.has("a"));

  // An old project's queued invalidation cannot overwrite a new identity with the same ID.
  await page.evaluate(()=>window.fixture.emit("marionette-spaces-changed","a"));
  await page.waitForFunction(()=>window.fixture.count("space","a")===5);
  await page.evaluate(()=>window.harness.remove("a"));
  await page.waitForFunction(()=>!window.harness.spaces.books.has("a"));
  await page.evaluate(()=>window.harness.add("a","C:/fixture/new-a"));
  await page.waitForFunction(()=>window.fixture.count("space","a")===6);
  await page.evaluate(()=>{
    window.fixture.complete("space","a",5,window.fixture.book("a",99));
    window.fixture.complete("space","a",6,window.fixture.book("a",1));
  });
  await page.waitForFunction(()=>window.harness.spaces.books.get("a")?.revision===1);
  assert(!(await page.evaluate(()=>window.fixture.published.some(book=>book.projectId==="a"&&book.revision===99))));

  // A late mutation cannot hand an old project's book to a new project owner.
  await page.evaluate(()=>{
    const book=window.harness.spaces.books.get("a");
    window.fixture.mutationResult=window.harness.spaces.mutate(book,{kind:"fixture"})
      .then(()=>"accepted",()=>"rejected");
  });
  await page.waitForFunction(()=>window.fixture.count("mutation","a")===1);
  await page.evaluate(()=>window.harness.remove("a"));
  await page.waitForFunction(()=>!window.harness.spaces.books.has("a"));
  await page.evaluate(()=>window.harness.add("a","C:/fixture/third-a"));
  await page.waitForFunction(()=>window.fixture.count("space","a")===7);
  await page.evaluate(()=>{
    window.fixture.complete("mutation","a",1,window.fixture.book("a",100));
    window.fixture.complete("space","a",7,window.fixture.book("a",1));
  });
  assert.equal(await page.evaluate(()=>window.fixture.mutationResult),"rejected");
  await page.waitForFunction(()=>window.harness.spaces.books.get("a")?.revision===1);
  assert(!(await page.evaluate(()=>window.fixture.published.some(book=>book.projectId==="a"&&book.revision===100))));

  // Old context scans must not block or replace another project's selection.
  await page.evaluate(()=>window.dispatchEvent(new Event("marionette:project-context-changed")));
  await page.waitForFunction(()=>window.fixture.count("context","a")===3);
  await page.evaluate(()=>window.harness.changeProject("b"));
  await page.waitForFunction(()=>window.fixture.count("context","b")===1);
  await page.evaluate(()=>window.fixture.complete("context","b",1,window.fixture.context("b","current")));
  await page.waitForFunction(()=>window.harness.sharing.context?.marker==="current");
  await page.evaluate(()=>window.fixture.complete("context","a",3,window.fixture.context("a","late")));
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>window.harness.sharing.context?.marker),"current");

  // Failed context reads leave the previous result and explicit retry works.
  await page.evaluate(()=>window.dispatchEvent(new Event("marionette:project-context-changed")));
  await page.waitForFunction(()=>window.fixture.count("context","b")===2);
  await page.evaluate(()=>window.fixture.fail("context","b",2));
  await page.waitForFunction(()=>window.harness.sharing.failed);
  assert.equal(await page.evaluate(()=>window.harness.sharing.context?.marker),"current");
  await page.evaluate(()=>{void window.harness.sharing.refresh("b");});
  await page.waitForFunction(()=>window.fixture.count("context","b")===3);
  await page.evaluate(()=>window.fixture.complete("context","b",3,window.fixture.context("b","retry")));
  await page.waitForFunction(()=>!window.harness.sharing.failed && window.harness.sharing.context?.marker==="retry");

  // Hide/reopen while a scan is running queues exactly one current scan.
  await page.evaluate(()=>window.dispatchEvent(new Event("marionette:project-context-changed")));
  await page.waitForFunction(()=>window.fixture.count("context","b")===4);
  await page.evaluate(()=>window.harness.visible(false));
  await page.waitForTimeout(40);
  await page.evaluate(()=>window.harness.visible(true));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(()=>window.fixture.count("context","b")),4);
  await page.evaluate(()=>window.fixture.complete("context","b",4,window.fixture.context("b","hidden-old")));
  await page.waitForFunction(()=>window.fixture.count("context","b")===5);
  assert.notEqual(await page.evaluate(()=>window.harness.sharing.context?.marker),"hidden-old");
  await page.evaluate(()=>window.fixture.complete("context","b",5,window.fixture.context("b","reopened")));
  await page.waitForFunction(()=>window.harness.sharing.context?.marker==="reopened");

  // A read requested during a write waits; it cannot revert the user's toggle.
  await page.evaluate(()=>window.harness.sharing.toggle("skill","skill",true));
  await page.waitForFunction(()=>window.fixture.count("write","b")===1);
  await page.evaluate(()=>window.dispatchEvent(new Event("marionette:project-context-changed")));
  await page.waitForTimeout(40);
  assert.equal(await page.evaluate(()=>window.fixture.count("context","b")),5);
  assert.equal(await page.evaluate(()=>window.harness.sharing.context?.selection.skills.skill),true);
  await page.evaluate(()=>window.fixture.complete("write","b",1,undefined));
  await page.waitForFunction(()=>window.fixture.count("context","b")===6);
  await page.evaluate(()=>{const value=window.fixture.context("b","after-write");value.selection.skills.skill=true;window.fixture.complete("context","b",6,value);});
  await page.waitForFunction(()=>window.harness.sharing.context?.marker==="after-write");
  assert.equal(await page.evaluate(()=>window.harness.sharing.context?.selection.skills.skill),true);

  const before=await page.evaluate(()=>window.fixture.published.length);
  await page.evaluate(()=>{window.fixture.emit("marionette-spaces-changed","b");});
  await page.waitForFunction(()=>window.fixture.count("space","b")===2);
  await page.evaluate(()=>window.harness.unmount());
  await page.evaluate(()=>window.fixture.complete("space","b",2,window.fixture.book("b",4)));
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>window.fixture.published.length),before,"unmounted hooks must not publish late replies");
  console.log("project refresh: bursts, final reread, project isolation, failure retry, moved owner and unmount ok");
} finally { await browser?.close(); await server.close(); }
