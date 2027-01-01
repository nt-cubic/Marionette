/**
 * Isolated browser regression journeys. Run from the repo root with
 * playwright-core resolvable via NODE_PATH and Edge installed (or set
 * MARIONETTE_UI_BROWSER). No Tauri profile, credentials or real agents.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "vite";
import { runAttachmentOwnership } from "./attachment-ownership.mjs";
import { historyExample } from "../e2e/history-fixture.mjs";
import { pagedHistory } from "../e2e/paged-history-fixture.mjs";
import { testPagedHistory } from "./paged-history.mjs";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const stages = process.argv.slice(2);
const run = name => !stages.length || stages.includes(name);
const output = process.env.MARIONETTE_UI_SHOTS;
if (output) mkdirSync(output, { recursive: true });
const fixtures = {
  name: "workbench-fixtures",
  resolveId(id) {
    if (id === "/workbench-markdown.js") return id;
  },
  load(id) {
    if (id !== "/workbench-markdown.js") return;
    return `
      import { createElement } from "react";
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { MarkdownBody } from "/src/components/MarkdownBody.tsx";
      import { CanvasOwner } from "/src/components/ConversationCanvas.tsx";
      const box = document.createElement("div");
      box.id = "markdown-fixture";
      document.body.appendChild(box);
      const root = createRoot(box);
      export const render = (text, props = {}, owner = null) => flushSync(() => root.render(
        createElement(CanvasOwner.Provider, { value: owner }, createElement(MarkdownBody, {text, immediate:true, ...props}))));
    `;
  },
  enforce: "pre",
  transform(code, id) {
    if (id.endsWith("src/lib/mockData.ts")) {
      return code.replace(/(export const (?:sessions|projects): \w+\[\] = )\[[\s\S]*?\n\];/g, "$1[];");
    }
    if (id.endsWith("src/app/useStaffController.ts")) {
      return code.replace("const readAtByStaff = useMemo(", "if(location.search.includes('staff-progress')) window.refreshRoster=refresh; const readAtByStaff = useMemo(");
    }
    if (id.endsWith("src/app/App.tsx")) {
      code = code.replace("const [eventsTick, setEventsTick]", `
        if(location.search.includes("command-test")) window.commandsFixture = {
          forget:forgetCapabilities,
          feed:(sessionId,raw)=>{
            const list = parseAvailableCommandsUpdate({params:{update:{sessionUpdate:"available_commands_update",availableCommands:raw}}});
            if(list) setSlashCommandsById(current=>({...current,[sessionId]:list}));
          }
        };
        const [eventsTick, setEventsTick]`);
      code = code.replace("sessionUsageByIdRef.current = sessionUsageById;",
        "$& if(location.search.includes('info-reading')) window.feedReading=(id,values)=>setSessionUsageById(prev=>({...prev,[id]:{...emptySessionUsage(),...values}}));");
      code = code.replace("const promptCards = usePromptCards({ pushDebug, updateSessionEvents });",
        "$& if (location.search.includes('test-prompts')) window.promptTest=promptCards;");
      code = code.replace("const [deliveryIssues] = useState(createDeliveryIssues);",
        "$& window.fixtureDelivery = { store: deliveryIssues, retry: acpRetryRef };");
      code = code.replace("needsYouIds={needsYouIds}",
        'needsYouIds={location.search.includes("pending-row") ? ["scene-session-greet-en-zh"] : needsYouIds}');
      code = code.replace("applyPromptLinkRef.current = applyPromptLink;",
        "$& window.proposeLink = raw => applyPromptLink(parseLaunchHandoffPayload(raw));");
      return code.replace(/\{ optionId: "reject", name: t\("sample\.reject"\), kind: "reject_once" \},/, '...(location.search.includes("no-reject") ? [] : [{ optionId: "reject", name: t("sample.reject"), kind: "reject_once" }]),');
    }
    if (id.endsWith("src/components/DeferredDialogs.tsx")) {
      return code.replace('(await import("./SettingsDialog"))',
        '(await (window.deferSettings ? new Promise((_,reject)=>window.rejectDialog=()=>reject(Error("fixture invalid dialog"))) : import("./SettingsDialog")))');
    }
    if (id.endsWith("src/components/TranscriptView.tsx")) {
      return 'import { useState as useFixtureState } from "react";\n' +
        code.replace("const listRef = useRef<HTMLDivElement>(null);", `
          const [broken, fail] = useFixtureState(false);
          window.failView = () => fail(true);
          if (broken) throw new Error("fixture invalid message");
          const listRef = useRef<HTMLDivElement>(null);`);
    }
    if (id.endsWith("src/lib/modelLibrary.ts")) {
      code = code.replace("settingsPreview ?? previewSourceScan;",
        'settingsPreview ?? previewSourceScan; if (location.search.includes("no-models")) scan = {sources:[],warnings:[],paths:[],aliases:{}};');
      return code.replace(/(export async function saveModelPreferences[^\n]+\{)/, '$1 if(window.rejectSave)throw Error("save refused");');
    }
    if (id.endsWith("src/lib/mockScene.ts")) {
      code += `
        if (location.search.includes("hire-empty")) sceneStaffSnapshot.staff=[];
        if (location.search.includes("hire-many")) sceneStaffSnapshot.staff.push(
          {...sceneStaffProfile,name:"阿淮",staffId:"scene-staff-second",sessionId:"scene-staff-second-chat"});
        if (location.search.includes("same-project-name")) {
          const other = sceneProjects.find(p => p.id === SCENE_PROJECT_MARIONETTE_ID);
          other.name = "demo-app";
          other.rootPath = "D:/review/demo-app";
          for (const session of sceneSessions.filter(s => s.projectId === other.id)) {
            session.cwd = other.rootPath;
            session.transcriptPath = session.transcriptPath.replace(MARIONETTE_ROOT,other.rootPath);
            session.handoffPath = session.handoffPath.replace(MARIONETTE_ROOT,other.rootPath);
          }
        }
        if (location.search.includes("picker-test")) {
          const current = sceneSessions.find(s => s.id === SCENE_SESSION_GREET_ID);
          current.agentId = "codex";
          current.status = "waiting";
          current.preferredModel = "gpt-6.2";
          current.preferredMode = null;
          sceneGreetingCapabilities.models = [
            { id:"gpt-6.2", label:"GPT-6.2" },
            { id:"gpt-6.1", label:"GPT-6.1" },
            { id:"gpt-6-luna", label:"GPT-6 Luna", description:"Fast and affordable model for everyday tasks" },
          ];
          sceneGreetingCapabilities.currentModel = "gpt-6.2";
          sceneGreetingCapabilities.effortOptions = [
            {id:"low", label:"Low"}, {id:"medium", label:"Medium"}, {id:"high", label:"High"},
            {id:"xhigh",label:"Extra high"}, {id:"persistent",label:"Persistent"}
          ];
          sceneGreetingCapabilities.speedOptions = [{id:"fast",label:"Fast"}];
          sceneGreetingCapabilities.currentSpeed = "fast";
          const imageCase = new URLSearchParams(location.search).get("image-input");
          if (imageCase) {
            sceneGreetingCapabilities.agentPromptImage = imageCase==="old" ? null : imageCase!=="agent";
            sceneGreetingCapabilities.modelImages = imageCase==="old" ? {} : {"gpt-6.2":imageCase!=="model"};
            window.imageCase = imageCase;
          }
          const models = sceneBridgeModels.models.filter(m => !m.modelId.startsWith("codex/"));
          const all = location.search.includes("big-list")
            ? Array.from({length:350},(_,i)=>"catalog-"+String(i+1).padStart(3,"0"))
            : ["deepseek-v4.1-pro","deepseek-v4.1-flash","glm-5.3","kimi-k3","mimo-v2.5"];
          all.forEach(name => models.push({entryId:"engine",modelId:"opencode-go/"+name,label:name,preset:"engine"}));
          for(const entryId of ["org-a","org-b"]) {
            models.push({entryId, modelId:"equal-id", label:"Private", preset:"openrouter"});
          }
          const sources = [...sceneBridgeModels.sources,
            {entryId:"team",preset:"openrouter",label:"OpenRouter",fromScan:false},
            ...["org-a","org-b"].map(entryId=>({entryId,preset:"openrouter",label:"Workspace",fromScan:false})),
          ];
          window.picker={binding:null,changes:[],catalog:{models,sources,note:null},reads:0};
        }
        if (location.search.includes("effort-test")) {
          const labels = location.search.includes("long-scale")
            ? ["low","medium","high","xhigh","max","extended","ultra-fast-2048","persistent"]
            : location.search.includes("reverse-scale") ? ["max","xhigh","high","medium","low"]
            : location.search.includes("only-one") ? ["high"]
            : location.search.includes("two-stops") ? ["low","high"] : ["default","low","high","max"];
          sceneGreetingCapabilities.effortOptions = labels.map(id => ({id, label:id}));
          if(location.search.includes("no-level")) sceneGreetingCapabilities.currentEffortId=null;
          if(location.search.includes("numbers")) Object.assign(sceneGreetingCapabilities, {
            effortOptions:[], currentEffortId:null, thinkingEffort:{min:0.1,max:0.9,default:0.4},currentEffort:0.4
          });
          if(location.search.includes("off-scale")) Object.assign(sceneGreetingCapabilities, {
            effortOptions:[], currentEffortId:null, effortConfigId:null, thinkingEffort:null
          });
          window.effortTest={writes:[], reject:false};
        }
        if(location.search.includes("older-option")) {
          for (let i=0;i<68;i++) sceneSessions.push({
            ...sceneSessions[0], id:"scene-ref-" + i, label: i === 67 ? "每月可用性复盘" : "历史周报 " + i,
            lastActiveAt:new Date(Date.UTC(2024,0,70-i)).toISOString(), status:"exited",
          });
        }
      `;
      return code
        .replace("return vitestTranscript;", `return !location.search.includes("edit-message") ? vitestTranscript : [
          { type:"user_message", sessionId, createdAt:eventTime(VITEST_START,10), messageId:"test-edit",
            text:'检查这个位置 [图片 #1] @opencode\\n\\n[Marionette subagent targets selected by the user — pass these exact parameters to marionette_delegate_task when delegating:\\n- OpenCode -> agentId: "opencode" (use default model)]',
            attachments:[{id:"qa-1",name:"review.png",path:"C:/qa/review.png",mimeType:"image/png",marks:[]}],
            promptTargets:[{alias:"opencode",agentId:"opencode",agentLabel:"OpenCode",modelId:null,modelLabel:null,sourceLabel:null}],
          },
          {type:"assistant_message", sessionId, agentId:"codex", agentLabel:"Codex",createdAt:eventTime(VITEST_START,20),
            text:"这条回复要保留直到确认。",durationMs:530}
        ];`)
        .replace(/(id: SCENE_SESSION_VITEST_ID,[\s\S]*?status: )"waiting"/,'$1(location.search.includes("queue") ? "running" : "waiting")')
        .replace(/(id: SCENE_SESSION_GREET_ID,[\s\S]*?status: )"running"/,'$1(location.search.includes("long-edit") ? "waiting" : "running")')
        .replace("return greetingTranscript;", `{
        if (location.search.includes("compact-row")) {
          const row = (state,description,offset) => ({
            sessionId, type:"notice", title:"压缩", text:description || "压缩",
            description, compaction:state, severity:"info", createdAt:eventTime(TURN_START,offset),
          });
          return [
            {type:"user_message",text:"保留测试结论，继续整理迁移清单。",createdAt:eventTime(TURN_START,-5000),sessionId},
            {type:"assistant_message",text:"14 个用例已全部通过。",createdAt:eventTime(TURN_START,-4000),sessionId},
            row({status:"completed", trigger:"manual", tokensBefore:241000, tokensAfter:60200},
              "已完成测试。\\n保留中英文用例和 README。",-3000),
            row({status:"failed",trigger:"auto",error:"任务超时，原消息仍可查看。"},"",-2000),
            {type:"assistant_message",text:"已整理迁移清单，原测试结果仍可查阅。",createdAt:eventTime(TURN_START,-1000),sessionId},
          ];
        }
        if (location.search.includes("history-preview")) {
          return ${JSON.stringify(historyExample)}.flatMap(([text,reply],i) => [
            {type:"user_message",text,createdAt:eventTime(TURN_START,i*60000-560000),sessionId},
            {type:"assistant_message",text:reply,
              createdAt:eventTime(TURN_START,i*60000-548000),sessionId}
          ]);
        }
        return !location.search.includes("long-history") ? greetingTranscript : [
          ...Array.from({length:200},(_,i)=>[
            {type:"user_message",text:"测试问题 " + i,createdAt:eventTime(TURN_START, i*10000 - 2100000),sessionId},
            {type:"assistant_message",text:"测试回复 " + i + " — " + "这是一条包含正文、换行和代码的记录。".repeat(i%14+1) + "\\n\\n**验收** 运行 \`npm run build\`。",createdAt:eventTime(TURN_START, i*10000 - 2099000),sessionId}
          ]).flat(), ...greetingTranscript
        ];
        }`);
    }
    if (id.endsWith("src/lib/links.ts")) {
      return code.replace('invoke<PreparedSend>("link_prepare_send", { fromId, text, kind })',
        'Promise.resolve({wire:text,text,relay:{kind,fromSessionId:fromId,fromLabel:"greet"}})');
    }
    if (id.endsWith("src/app/useProjectSpaces.ts")) {
      return code.replace('if (!isTauriRuntime()) return;', 'if (!isTauriRuntime()) {window.refreshSpaceBook = refresh; return;}');
    }
    if (id.endsWith("src/components/Composer.tsx")) {
      code = code.replace("!shortPane && isTauriRuntime()", '!shortPane && (isTauriRuntime() || location.search.includes("thumb-tray"))');
      return code.replace(/if \(!isTauriRuntime\(\)\) \{\s*flash\(t\("composer.desktopImage"\)\);/,'if (false) {')
        .replace(/if \(!isTauriRuntime\(\)\) \{\s*changeRange\(baseValue, start, end, pastedText\);/, 'if (false) {');
    }
    if (id.endsWith("src/lib/agentVersionCache.ts")) {
      return code.replace('if (!isTauriRuntime())', 'if (!isTauriRuntime() && !location.search.includes("delay-versions"))');
    }
    if (id.endsWith("src/components/ComputerShareDialog.tsx")) {
      return code.replace("const desktop = isTauriRuntime();", "const desktop = !!window.shareTest || isTauriRuntime();");
    }
    if (id.endsWith("src/lib/computer.ts")) {
      // Entirely synthetic window list. These routes never call the OS.
      return code
        .replace("  return listen<DriverProgress>", "  if (window.shareTest) return Promise.reject(Error('progress unavailable'));\n  return listen<DriverProgress>")
        .replace("export async function computerListShareable(): Promise<ShareableState | null> {", `$&
          if (window.shareTest) {
            const fixture = window.shareTest;
            const value = structuredClone(fixture.value);
            if (fixture.slow) await new Promise(r=>setTimeout(r,700));
            return value;
          }`)
        .replace('  await invoke("computer_revoke_all");', `  if (window.shareTest) {
          window.shareTest.stops++;
          if (window.shareTest.fail) throw Error("unconfirmed");
          return;
        }
$&`)
        .replace("  return invoke<{ installed: boolean }>", "  if (window.shareTest) return null;\n  return invoke<{ installed: boolean }>");
    }
    if (id.endsWith("src/lib/questionAttachments.ts")) {
      return code + `
        if (location.search.includes("test-prompts")) window.testFollowUps = {
          queue: queueQuestionAttachmentFollowUp, flush: flushQuestionAttachmentFollowUps,
          forget: forgetQuestionAttachmentFollowUps,
        };
      `;
    }
    if (id.endsWith("src/lib/api.ts")) {
      const inject = (fn, body) => {
        const pattern = new RegExp("(export async function " + fn + "\\([\\s\\S]*?\\)\\s*:\\s*Promise<[^\\n]+?>\\s*\\{)");
        assert(pattern.test(code), "Missing fixture target: " + fn);
        code = code.replace(pattern, "$1\n" + body + "\n");
      };
      inject("listAcpTerminals", `if (window.commandFixture) {
        const f = window.commandFixture;
        f.reads++;
        if (f.offline) throw Error("fixture temporarily unavailable");
        const rows = f.empty ? [] : sceneTerminals.map(row => f.finished
          ? {...row,running:false,exitStatus:{exitCode:0}} : {...row,outputTail:""});
        if (f.hold) {
          f.hold=false;
          await new Promise(resolve=>f.read=resolve);
        }
        return rows;
      }`);
      inject("killAcpTerminal", `if (window.commandFixture) {
        const f = window.commandFixture;
        f.stops.push([terminalId,sessionId]);
        await new Promise((yes,no)=>f.stop=ok=>{ f.stop=null; if(ok){ f.finished=true;yes(); }else no(Error("fixture stop failed")); });
        return;
      }`);
      inject("pickFiles", "if (window.pickedAnswerFiles) return window.pickedAnswerFiles;");
      inject("keepAwakeStatus", `if (window.awakeTest) {
        const test = window.awakeTest;
        test.count++;
        const state = test.next.shift();
        if (state==="delay") { await new Promise(resolve => setTimeout(resolve,6200));return {requested:true,state:"active"}; }
        if (state==="error") throw Error("worker offline");
        return {requested:true,state};
      }`);
      inject("projectSpaces", `if (location.search.includes("groups")) {
        window.books ||= {};
        return structuredClone(window.books[projectId] ||= {projectId, version:1, revision:0, spaces:[], members:{}});
      }`);
      inject("spaceChange", `if (window.books) {
        const book=window.books[projectId];
        if(expectedRevision!==book.revision)throw Error("spaces changed");
        const patch=structuredClone(mutation);
        if(window.failSpace)throw Error("blocked");
        if(patch.kind==="save"){
          if(!patch.space.id){
            patch.space.id="group-"+(1+book.spaces.length);patch.space.order=1+book.spaces.length;book.spaces.push(patch.space);
          }else book.spaces=book.spaces.map(s=>s.id===patch.space.id?patch.space:s);
          if(patch.sessionId)book.members[patch.sessionId]=patch.space.id;
        }else if(patch.kind==="move"){
          if(patch.spaceId)book.members[patch.sessionId]=patch.spaceId;else delete book.members[patch.sessionId];
        }else for(const g of book.spaces)g.order=patch.ids.indexOf(g.id)+1;
        book.revision++;return structuredClone(book);
      }`);
      inject("readSpaceInstructions",`if(window.books){
        if(file==="INSTRUCTIONS.md")return "请先核对主题与窄屏行为。";
        throw Error("invalid path");
      }`);
      inject("spaceFromSession", `if(window.books){
        const {emptySpace}=await import("./projectSpaces");
        return {...emptySpace(projectId),defaultAgentId:"codex",defaultModel:"gpt-6.2",skillOverrides:{one:true}};
      }`);
      inject("createSpaceSession", `if(window.books){
        const row={id:"s-fixture-" + Date.now(),projectId,agentId,label,status:"exited",cwd:"D:/demo-app",viewMode:"clean",
          startedAt:"",lastActiveAt:new Date().toISOString(),processId:null,transcriptPath:"",handoffPath:""};
        const book=window.books[projectId];
        if(expectedRevision!==book.revision)throw Error("spaces changed");
        book.members[row.id]=spaceId;book.revision++;
        return {...row,spaceId};
      }`);
      inject("spaceDraft",`if(window.books){
        window.sentDraft={excerpt,model};
        return {instructions:"改完后运行相关的 vitest 用例，核对失败原因。",focusPaths:["src"],referenceFiles:["docs/testing.md"]};
      }`);
      inject("scanProjectContext", `if(window.shareTest){
        const test=window.shareTest;
        test.scans.push(projectId);
        const {projectContext}=await import("./mockData");
        if(test.offline) return null;
        const result=structuredClone({...projectContext,projectId});
        const first=result.inventory.skills[0];
        result.inventory.skills=Array.from({length:23},(_,i)=>({...first,id:"tool-"+i,
          name:i===11?"Readme reviewer":"Entry "+i,sources:[i===11?"FixtureEditor":"Others"]}));
        result.selection.skills={...test.skills};
        if(test.hold)await new Promise(resolve=>test.release=resolve);
        return result;
      }`);
      inject("setProjectContextEnabled",`if(window.shareTest) {
        const test=window.shareTest;
        test.writes.push({projectId,kind,id,enabled});
        if(test.block)throw Error("blocked");
        if(kind==="skill")test.skills[id]=enabled;
        return;
      }`);
      inject("memoryGet",`if(window.privacyTest) {
        const test=window.privacyTest;
        const owner=window.privacyTest.shifted?"sound":"design";
        return {version:1,enabled:true,active:{sessionId,projectId:"demo-app",spaceId:owner},
          targets:[{id:"demo-app",name:"demo-app",spaces:[{id:owner,name:owner==="design"?"UI 设计":"声音",archived:false}]}],
          injection:{included:3,eligible:4,tokens:1860,unreadable:false},
          entries:structuredClone(test.entries.filter(e=>!e.spaceId||e.spaceId===owner))};
      }
      if(window.shareTest){
        const test=window.shareTest;
        test.reads++;
        test.store??=structuredClone(mockMemoryStore);
        return structuredClone(test.store);
      }`);
      inject("memoryDistillPreview",`if(window.books)return {excerpt:"Keep the tests. Remove this private note.", routes:{models:["ollama/local"],preferred:null}};
      if(window.shareTest){
        window.shareTest.previews.push(sessionId);
        return {routes:{models:["ollama/notes","demo/flash"],preferred:null},excerpt:"[用户] 优先使用中文回复。\\n[助手] 好的。\\n[用户] 这一行仅用于本次任务。"};
      }`);
      inject("memoryDistill",`if(window.shareTest){
        window.shareTest.target=model;window.shareTest.sent.push(excerpt);
        return {draft:"优先使用中文回复。"};
      }`);
      inject("memoryPin",`if(window.privacyTest){
        const entry=window.privacyTest.entries.find(e=>e.id===id);
        if(entry.updatedAtMs!==expected) throw Error("stale");
        entry.pinned=pinned;entry.updatedAtMs++;return;
      }`);
      inject("memoryRestore",`if(window.privacyTest){
        const entry=window.privacyTest.entries.find(e=>e.id===id);
        if(entry.updatedAtMs!==expected) throw Error("stale");
        entry.text="上一版约定";entry.updatedAtMs++;return;
      }`);
      inject("memoryAdd",`if(window.privacyTest){
        const test=window.privacyTest;
        if(!destination||destination.expectedSpace!==(test.shifted?"sound":"design"))throw Error("scope changed");
        test.saved.push({title,text,destination});
        const entry={...destination,enabled:true,id:"added-"+test.saved.length,source,title,text,updatedAtMs:240};
        test.entries.push(entry);return entry;
      }
      if(window.shareTest){
        const test=window.shareTest;
        test.saves.push({title,text,source});
        if(test.failSave)throw Error("blocked");
        const item={id:"mine",text,title,source,enabled:true,createdAtMs:100,updatedAtMs:200};
        test.store.entries.push(item);
        return item;
      }`);
      inject("memoryDelete",`if(window.shareTest){
        const test=window.shareTest;
        test.deletes.push({id,expected});
        test.store.entries=test.store.entries.filter(i=>i.id!==id);
        return;
      }`);
      inject("listProjects",`if(window.readFixture&&strict) {
        window.readFixture.calls.push("catalog");
        if(window.readFixture.locked.includes("catalog"))throw Error("projects.json busy");
      }`);
      inject("listProjectSessions",`if(window.readFixture) {
        window.readFixture.calls.push(projectId);
        if(window.readFixture.locked.includes(projectId))throw Error("index.json busy");
      }`);
      inject("listChatSessions",`if(window.readFixture&&strict) {
        window.readFixture.calls.push("chats");
        if(window.readFixture.locked.includes("chats"))throw Error("index.json busy");
      }`);
      inject("createSession","if(window.readFixture)window.readFixture.created++;");
      inject("chiefStaffProjectLimits", `if(window.hire) {
        if (window.hire.noAccess) throw Error("limits locked");
        return [
          { projectId:"scene-project-marionette", enabled:true, remoteMode:"approve_writes", selfModification:false, allowComputerUse:true },
          { projectId:"scene-project-seaside", enabled:false, remoteMode:"blocked" },
        ];
      }`);
      inject("chiefStaffSave", `if(window.hire) {
        const state = window.hire;
        state.writes.push(profile);
        if (state.refuse) throw Error("locked staff.json");
        if (state.slow) await new Promise(resolve=>state.release=resolve);
        const saved = {...profile, staffId:"employee-8", sessionId:"employee-8-chat"};
        state.saved=saved;
        return saved;
      }`);
      inject("chiefStaffList", `if(window.hire?.saved) return {paused:false,staff:[...sceneStaffSnapshot.staff,window.hire.saved]};`);
      inject("chiefStaffEnsureSession", `if(window.hire?.saved && staffId===window.hire.saved.staffId) {
        window.hire.reloads++; return window.hire.saved.sessionId;
      }`);
      inject("listChatSessions", `if (window.hire?.saved) {
        if (window.hire.noChat) return [];
        const row=window.hire.saved;
        return [...sceneChatSessions,{...sceneChatSessions[0],id:row.sessionId,origin:"chief",agentId:row.agentId,
          projectId:"project-chat",label:row.name+" · "+row.title,status:"exited"}];
      }`);
      inject("engineModelImages", 'if (window.imageCase==="bridge")return {"opencode-go/deepseek-v4.1-flash":false};');
      inject("bridgeListModels", `if (window.picker && agentId==="codex") {
        const state=window.picker;
        state.reads++;
        if(state.failScan)throw Error("catalog unavailable");
        const result=state.catalog;
        if(state.slowScan) {state.slowScan=false;await new Promise(resolve=>state.resumeScan=resolve);}
        return result;
      }`);
      inject("bridgeBind", `if(window.picker){
        const state=window.picker;
        state.changes.push({sessionId,selection});
        if(state.slow)await new Promise(resolve=>state.resumeBind=resolve);
        if(state.fail)throw Error("access denied");
        state.binding=selection;
        return;
      }`);
      inject("bridgeGetBinding",`if(window.picker)return window.picker.binding;`);
      inject("bridgeListModels", `if (window.review && agentId==="codex") {
        window.review.reads++;
        return {models:[{entryId:"engine",modelId:"opencode-go/deepseek",label:"DeepSeek",preset:"engine"}], note:null};
      }`);
      inject("pickFolderStrict", `if (window.projectTest) {
        if (window.projectTest.pickerFails) throw Error("picker unavailable");
        return null;
      }`);
      inject("addProject", `if (window.projectTest) {
        const state = window.projectTest;
        state.adds.push(path);
        if (path === "Missing") throw Error("Project path is not accessible: os error 2");
        if (path === "A file") throw Error("Project path must be a directory");
        if (path === "Read only") throw Error("Create .marionette/sessions failed: os error 5");
        if (state.pause) await new Promise(resolve=>state.resume=resolve);
        return {id:"scene-project-marionette",name:"Marionette",rootPath:path,createdAt:"1",lastOpenedAt:"2",shelf:"loaded"};
      }`);
      inject("listProjectSessions", 'if(window.projectTest?.readFails && projectId==="scene-project-marionette")throw Error("read error");');
      inject("deleteProject", `if(window.projectTest) {
        window.projectTest.removes.push(projectId);
        if (window.projectTest.removeFails) throw Error("write error");
      }`);
      inject("updateSessionPrefs", 'if(window.preferenceLog)window.preferenceLog.push({id:sessionId,prefs});');
      inject("deleteSession",`if(window.removeFixture) {
        const state=window.removeFixture; state.calls.push(sessionId);
        if (state.locked) throw Error("locked index.json");
        await new Promise(resolve=>state.release=resolve);
        return;
      }`);
      inject("deleteSession","if(window.projectTest)window.projectTest.deleted.push(sessionId);");
      inject("createSession","if(window.projectTest)window.projectTest.created++;");
      inject("createSession", `if(window.delayedProject){
        window.delayedProject.count++;
        await new Promise(r=>window.delayedProject.continue=r);
        throw Error("project folder offline");
      }`);
      inject("refreshExternalSessions", `if(window.syncFixture){
        const fixture=window.syncFixture;
        fixture.protected=protectedIds;
        fixture.calls++;
        if(fixture.calls===1)throw Error("source busy");
        await new Promise(r=>fixture.continue=r);
        const source=sceneSessions.find(row=>row.projectId===projectId);
        return {added:1,updated:0,preserved:1,failed:0,skipped:1,removed:0,redirected:[],updatedIds:[],sessions:[
          {...source,id:"ext-demo-kept",label:"新同步的外部记录",origin:"import",status:"exited"},
          {...source,label:"不应覆盖进行中的对话",status:"exited"},
        ]};
      }`);
      inject("createSession", `if (window.review) {
        const state = window.review;
        state.log.push("create");
        return {id:"new-review", projectId, agentId, label, cwd:"C:/qa", status:"exited",
          startedAt:"",lastActiveAt:new Date().toISOString(), transcriptPath:"memory",viewMode:"clean"};
      }`);
      inject("deleteSession",'if(window.review && sessionId==="new-review")window.review.log.push("discard");');
      inject("bridgeBind", `if (window.review && sessionId==="new-review") {
        const state = window.review;
        state.log.push(selection ? "bind" : "unbind");
        state.binding=selection;
      }`);
      inject("bridgeGetBinding", `if(window.review && sessionId==="new-review"){
        const state = window.review;
        return state.drift && state.log.includes("start") ? null : state.binding;
      }`);
      inject("startAcpSession", `if(window.review && sessionId==="new-review") {
        const state = window.review;
        state.log.push("start");
        if(state.delay)await new Promise(r=>state.finish=r);
        return state.caps;
      }`);
      inject("getSessionCapabilities", 'if(window.review && sessionId==="new-review")return window.review.caps;');
      inject("updateAcpSession", `if(window.effortTest) {
        const state=window.effortTest;
        state.writes.push({sessionId,config});
        if(state.reject)throw Error("effort rejected");
        if(state.wait) await new Promise(resolve=>state.resume=resolve);
        if (config.configId === "effort") {
          if(sceneGreetingCapabilities.thinkingEffort) {
            if(typeof config.value!=="number") throw Error("numeric value required");
            sceneGreetingCapabilities.currentEffort=config.value;
          } else sceneGreetingCapabilities.currentEffortId=config.value;
        }
        return null;
      }`);
      inject("updateAcpSession", `if(window.review && sessionId==="new-review") {
        const state = window.review;
        state.log.push(config.value);
        if(state.failMode && config.value==="read-only")throw Error("mode refused");
        return {};
      }`);
      inject("sendAcpPrompt", `if(window.queueSend)return window.queueSend(sessionId,text,filePaths);
      if(window.review && sessionId==="new-review"){
        const state = window.review;
        if(state.restart && !state.log.includes("exit")){
          state.log.push("exit");
          state.failMode = state.restart==="reject";
          throw Error("ACP session is not running");
        }
        state.log.push("dispatch");
      }`);
      inject("chiefTaskSend",`if(window.staffProbe) {
        const state = window.staffProbe;
        state.sent.push([taskId,message]);
        if (state.reject) return {ok:false,error:"worker_busy"};
        await new Promise(resolve=>state.release=resolve);
        state.release=null;
        return state.lateFailure ? {ok:false,error:"worker_busy"} : {ok:true};
      }`);
      inject("chiefTasksListAll",`if (location.search.includes("staff-progress")) {
        const state=window.staffProbe??={sent:[],reject:true,step:0};
        const tasks=structuredClone(sceneChiefTasks);
        const find = key => tasks.find(t=>t.taskId==="scene-staff-task-"+key);
        const running=find("tests");
        running.lastSummary="核对用例 "+state.step;
        running.updatedAt += state.step;
        running.lastEventAt += state.step;
        const wait=find("filter");
        wait.waitingReason="question";
        wait.lastSummary="是否保留英文标点？";
        if(state.workerReady)wait.workerSessionId="scene-session-greet-en-zh";
        if(state.done)Object.assign(wait,{status:"completed",waitingReason:null,lastSummary:"问题已处理"});
        const make=(t,suffix,title)=>({...t,taskId:t.taskId+suffix,requestId:t.requestId+suffix,
            workerSessionId:"worker"+suffix,title});
        tasks.push(make(running,"-other","检查兼容性"));
        for(let n=1;n<=5;n++) tasks.push(make(find("changes"),"-"+n,"上周交付 "+n));
        tasks.push({...wait,taskId:"unrelated",staffId:"foreign",title:"其他员工的任务"});
        return state.empty?[]:tasks;
      }
      if(location.search.includes("budget-test")){
        const tasks=structuredClone(sceneChiefTasks);
        const worker=tasks.find(t=>t.taskId==="scene-delegate-vitest-readme");
        const paused=location.search.includes("paused");
        Object.assign(worker,{budget:{state:paused?"paused":"warned",used:paused?90:60,hard:90,elapsedMs:720000,
          minutes:40,graceMinutes:15,warnedAtMs:600000,revision:paused?2:1,onHard:"handoff"},
          status:paused?"waiting_user":"running",waitingReason:paused?"budget":null,
          lastSummary:paused?"README.md 已更新。下一步核对 CONTRIBUTING.md。":"改 README.md"});
        return tasks;
      }`);
      inject("delegationBudgetAction",`if(location.search.includes("budget-test")){
        (window.budgetDecisions??=[]).push({taskId,revision,action});
        if(window.failAction)throw new Error("stale");
        await new Promise(resolve=>setTimeout(resolve,200));
        return {};
      }`);
      inject("delegationSendTask", 'if(window.workerReject)throw Error("worker busy");return {};');
      const holdReply = "if (window.holdReply) return window.holdReply(requestId);";
      inject("respondAcpPermission", holdReply + "window.approvals.push(optionId);return;");
      inject("respondAcpQuestion", "if (window.answered) window.answered.push({answers,declined});" + holdReply);
      inject("respondAcpPlanApproval", holdReply);
      inject("checkOutsideProjectPaths",'if(window.delayPaths){ window.pathCalls=(window.pathCalls||0)+1;await new Promise(r=>setTimeout(r,window.delayPaths)); }');
      inject("loadTranscriptPage", `
        if (location.search.includes("paged-history") && sessionId === "scene-session-greet-en-zh") {
          const events = window.pagedTranscript = (${pagedHistory.toString()})(sessionId, location.origin + "/test-export.png");
          return { events:events.slice(-800), totalLines:events.length, firstLine:events.length-800 };
        }
        if (location.search.includes("jump-fixture") && ["scene-session-vitest","scene-session-tray-monochrome"].includes(sessionId)) {
          await new Promise(r=>setTimeout(r,930));
          const firstLine = sessionId==="scene-session-vitest" ? 8 : 5000;
          return { events:[{sessionId,type:"user_message",createdAt:"2026-11-12T11:03:02.000Z",text:"窗口末尾"}],totalLines:firstLine+1,firstLine };
        }`);
      inject("loadTranscriptWindow", `
        if (window.pagedTranscript && sessionId === "scene-session-greet-en-zh") {
          const events = window.pagedTranscript;
          (window.pageReads ??= []).push([firstLine, count]);
          if (window.failPage) throw Error("page temporarily unavailable");
          await new Promise(resolve => { window.finishPage = resolve; });
          return { events:events.slice(firstLine,firstLine+count), totalLines:events.length, firstLine };
        }
        if (location.search.includes("jump-fixture")) {
          window.readWindows = [...(window.readWindows || []), [firstLine,count]];
          if(window.failPage)throw Error("cannot read older messages");
          if (window.deferSearchPage) await new Promise(resolve => { window.finishSearchPage = resolve; });
          const target = sessionId==="scene-session-vitest" ? 2 : 104;
          const events = Array.from({length:count}, (_,i)=>{
            const n=firstLine+i;
            const text=n===target ? "要找的旧消息" : "上下文第 "+(n+1)+" 条";
            return {sessionId,type:n%2?"assistant_message":"user_message",messageId:"old-"+n,text,
              createdAt:new Date(1790010034000+n*36000).toISOString()};
          });
          return {events,totalLines:sessionId==="scene-session-vitest"?9:5001,firstLine};
        }`);
      inject("transcriptSearch", `
        if (location.search.includes("jump-fixture")) {
          const near = query.includes("近");
          const sid = near ? "scene-session-vitest" : "scene-session-tray-monochrome";
          const n = near ? 2 : 104;
          return [{sessionId:sid,kind:"user_message",messageId:query.includes("消失")?"missing":"old-"+n,
            createdAt:new Date(1790010034000+n*36000).toISOString(),index:query==="旧位置" ? 5001 : n+1,snippet:query+"旧消息"}];
        }
        window.queries ??= [];
        window.queries.push(query);
        if(query==="部分结果" || query==="开始查找"){
          const hits = [{sessionId:"s",kind:"user_message",createdAt:"0",index:1,snippet:"İ"+query}];
          run.progress({hits, checked:2,total:7});
          window.lastScan = run.signal;
          await new Promise(r=>window.nextPage=r);
          if(query==="部分结果")throw Error("partial");
          return hits;
        }
        if (query === "失败查询" && window.failSearch) throw Error("search unavailable");
        if (query === "较早查询" || query === "失败查询") {
          await new Promise(r=>window.resolveSearch=r);
          return [{sessionId:"s",kind:"user",createdAt:"0",index:1,snippet:"旧结果"}];
        }
        if (query === "最新查询") return [{sessionId:"s",kind:"user",createdAt:"1",index:2,snippet:"这是最新查询结果"}];
      `);
      inject("listSessions", 'window.listCalls=(window.listCalls||0)+1;if(window.listCalls>40)return [];');
      inject("grantWorkspaceRoot", 'window.grants++;if(window.rejectGrant)throw Error("grant rejected");');
      inject("agentVersions", `window.versionProbes.push(checkRegistry ? "registry" : "local");
        if(location.search.includes("delay-versions")){
          const installed=window.installs ? "2.0.0" : "1.0.0";
          if(checkRegistry)await new Promise(r=>window.finishVersions=r);
          return [{id:"codex",package:"example",installed,latest:checkRegistry ? "2.0.0" : null, updateAvailable:checkRegistry && installed==="1.0.0",note:null}];
        }`);
      inject("listAgentCommands", "window.scans++;if(window.cold)await new Promise(r=>window.readyCatalog=r);return window.catalog;");
      inject("listAgents", `if(window.desktopRows)return [...mockAgents,...sceneAgents.filter(a=>a.id.startsWith("web-")),
        {...mockAgents[0],id:"custom-local",label:"Lighthouse",command:"local"}];`);
      inject("listChatSessions", `if(window.desktopRows)return [
        {id:"mari",projectId:"project-chat",origin:"chief",agentId:"opencode",label:"Mari",startedAt:"",lastActiveAt:"1",status:"exited",cwd:""}
      ];`);
      inject("agentPreflight", 'window.checks++;return {agentId,passed:true,checks:[{checkId:"path",label:"PATH",status:"pass",message:"ready"}]};');
      inject("installAgent", 'window.installs++;await new Promise(r=>window.finishInstall=r);const st=window.catalog.find(s=>s.id===agentId);st.status="installed";return {status:st};');
      inject("createChatSession", 'window.created.push(agentId);if(window.rejectCreate)throw Error("create rejected");');
      inject("savePastedImage", `
        const n = ++window.pasted;
        if (window.holdPastes) await new Promise((r, reject) => {
          window.holdPastes[n] = r;
          if (window.holdPasteRejects) window.holdPasteRejects[n] = () => reject(Error("fixture image save failed"));
        });
        return {path:"C:/qa/capture-"+n+".png",mimeType:"image/png",name:"capture.png",byteLength:10};`);
      inject("savePastedText", `
        if (window.stageText) return window.stageText(text);
        if (window.holdPastes) await new Promise(r => window.holdPastes.text = r);
        return {path:"C:/qa/notes.txt",byteLength:36000};`);
      inject("sendAcpPrompt", 'if(window.picker)window.picker.dispatched={at:performance.now(),binding:window.picker.binding};window.sentFiles=filePaths;window.lastSend = {text,imagePaths};window.sent.push(sessionId);if(window.rejectSend){await new Promise(r=>window.rejectNow=r);if(window.holdReason) throw PromptNotSent.fromIPC({code:"prompt_not_sent",message:window.holdReason});throw Error(window.rejectSend === "timeout" ? "timeout" : "test send rejected");}');
      return code;
    }
  }
};
// Vite treats port 0 as its default. Leave the desktop dev server on 5173.
const server = await createServer({
  // Concurrent Vite processes should not invalidate each other's lazy grammar modules.
  cacheDir: process.env.MARIONETTE_UI_CACHE_DIR || undefined,
  server: { host: "127.0.0.1", port: Number(process.env.MARIONETTE_UI_PORT) || 5273, strictPort: false, open: false, hmr: false, watch: null },
  plugins: [fixtures], logLevel: "error",
});
let browser;
try {
  await server.listen();
  const url = "http://127.0.0.1:" + server.httpServer.address().port;
  browser = await chromium.launch({ executablePath: process.env.MARIONETTE_UI_BROWSER ||
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", headless: true,
    args: ["--disable-background-networking", "--no-first-run", "--disable-sync"] });
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1280, height: 820 },
    deviceScaleFactor: Number(process.env.MARIONETTE_UI_SCALE) || 1 });
  const errors = [];
  page.setDefaultTimeout(12000);
  page.on("pageerror", e => { if (e.message === "fixture invalid message" && run("recovery")) return;
    if (e.message === "fixture invalid dialog" && run("dialog")) return; console.error(e.stack || e.message); errors.push(e.message); });
  await page.route("**/*", r => r.request().url().startsWith(url + "/") || /^(blob|data):/.test(r.request().url()) ? r.continue() : r.abort());
  await page.addInitScript(() => {
    if (location.search.includes("command-status")) window.commandFixture={reads:0,stops:[]};
    const testQueue = location.search.includes("pending-delivery");
    const reloadQueue = testQueue && performance.getEntriesByType("navigation")[0]?.type === "reload";
    const restoreSides = location.search.includes("keep-sides") && performance.getEntriesByType("navigation")[0]?.type === "reload";
    if (!reloadQueue && !restoreSides) localStorage.clear();
    // Most journeys exercise an open context rail. Set that user preference
    // explicitly; the rail-default journey checks the actual fresh default.
    if (!reloadQueue && !restoreSides && !location.search.includes("rail-default")) {
      localStorage.setItem("marionette-section-context", "open");
    }
    if (location.search.includes("read-error")) {
      window.readFixture={created:0,calls:[],locked:location.search.includes("catalog-broken")?["catalog"]:["scene-project-demo-app"]};
      if(location.search.includes("skip-chats"))window.readFixture.locked.push("chats");
    }
    if (testQueue && !reloadQueue) {
      localStorage.setItem("marionette-send-queue-v2:scene-session-greet-en-zh", JSON.stringify({
        pending:[{id:"outgoing",composed:"重新计算前请核对这些数字",agentId:"claude-code",imageAttachments:[],paused:"restored"}],
        scheduled:[],
      }));
    }
    // Fresh fixtures must not restore the previous scene. This also exercises
    // the fallback path when browser policy disables IndexedDB.
    if (!location.search.includes("crash-recovery")) Object.defineProperty(window,"indexedDB",{value:undefined});
    localStorage.setItem("marionette-language", location.search.includes("english") ? "en" : "zh-CN");
    window.versionProbes=[];
    window.approvals = []; window.grants = 0; window.pasted = 0; window.created = []; window.sent = []; window.checks = 0; window.scans = 0; window.installs = 0;
    window.catalog = [
      { id: "deepseek", status: "installed" },
      { id: "codex", status: location.search.includes("missing") ? "incomplete" : "installed", installable: true },
      { id: "claude-code", status: "installed" },
      { id: "pi", status: "missing", installable: true },
      { id: "grok-build", status: "missing", installable: false },
      { id: "zcode", status: "missing", installable: false, runtimeGate: "ZCode runtime" },
      { id: "opencode", status: "installed" },
    ];
    if (location.search.includes("extra-agent")) window.catalog.find(row=>row.id==="grok-build").status="installed";
    if (location.search.includes("clean-machine")) {
      window.catalog.forEach(agent => {agent.status = "missing";});
    }
    window.desktopRows = location.search.includes("desktop-rows");
    window.cold = window.desktopRows && location.search.includes("cold");
    if (window.desktopRows) {
      window.catalog.push({id:"web-chatgpt",status:"installed"},{id:"web-deepseek",status:"missing"});
      if (!location.search.includes("only-web")) window.catalog.push({id:"custom-local",status:"installed"});
    }
    if (location.search.includes("no-browser")) {
      window.catalog.filter(a=>a.id.startsWith("web-")).forEach(a=>a.status="missing");
    }
    if (location.search.includes("pending-restore")) {
      sessionStorage.removeItem("marionette-queue-started");
      const key = "scene-session-greet-en-zh";
      localStorage.setItem("marionette-queued-sends", JSON.stringify({
        [key]: [{ composed:"这条来自另一个对话", remote:true, imageAttachments:[],
          relay:{ text:"这条来自另一个对话", wire:"[routed] signed-off", relay:{ kind:"send",fromSessionId:"qa-source",fromLabel:"检查结果" } },
          composerSnap:{ reviewRoute:{ agentId:"claude-code", model:{id:"other-model",label:"Other"} },
            modeId:"default",modelId:"other-model" } }],
      }));
      localStorage.setItem("marionette-scheduled-sends",JSON.stringify({
        [key]: [{id:"past",atMs:Date.now()-60000,composed:"这条已经过期"},
          {id:"later",atMs:Date.now()+600000,composed:"有效的定时消息"}],
      }));
    }
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k, v) {
      if (window.outboxFull && k.startsWith("marionette-send-queue-v2:")) throw new DOMException("full","QuotaExceededError");
      if (window.storageFull && k.startsWith("marionette-composer-draft:")) throw new DOMException("full", "QuotaExceededError");
      return set.call(this,k,v);
    };
  });
  const q = s => page.locator(s).first();
  const pasteImage = () => q(".composer__editor").evaluate(el => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([1,2,3])],"capture.png",{type:"image/png"}));
    el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:dt}));
  });
  const shot = async label => {
    if (!output) return;
    await page.waitForTimeout(260);
    await page.screenshot({path: join(output, label + ".png"), animations:"disabled"});
  };
  const open = async (suffix = "?scene=ref") => {
    await page.goto(url + "/" + suffix, { waitUntil: "domcontentloaded", timeout: 35000 });
    try {
      await q(".app-shell").waitFor({ timeout: 45000 });
    } catch (error) {
      console.error("fixture startup failed:", await page.title(), (await page.locator("body").innerText()).slice(0, 1000));
      throw error;
    }
    await page.waitForTimeout(400);
  };
  const press = key => page.keyboard.press(key);
  const focus = selector => page.evaluate(s => !!document.activeElement?.matches(s), selector);
  if (run("spaces")) {
    await page.setViewportSize({width:1280,height:800});
    await open("?scene=ref&groups");
    const root=q('[data-project-id]:has(.project-row__select:has-text("demo-app"))');
    const dialog=q(".space-dialog");
    const name=dialog.locator("input[type=text]").first();
    const group=label=>root.locator(".space-section").filter({hasText:label}).first();
    const act=key=>q('[data-action="'+key+'"]').click();
    const done=async()=>{
      await dialog.locator(".project-dialog__submit").click();
      await dialog.waitFor({state:"hidden",timeout:3500});
    };
    const menu=async label=>{
      const head=group(label).locator(".space-section__head");await head.hover();
      await head.locator('[aria-haspopup="menu"]').click();
    };
    const projectMenu=async()=>{
      await root.locator(".project-row").first().hover();
      await root.locator(".project-row__more").first().click();
    };
    await root.locator(".session-row__select").filter({hasText:"vitest"}).first().click();
    await projectMenu();
    await act("new-space");
    await name.fill("UI 设计");
    await dialog.locator("textarea").first().fill("沿用项目的排版与配色，提交前检查窄屏。");
    await shot("spaces-new");
    await dialog.locator("summary").first().click();
    await dialog.locator(".space-instructions button").click();
    await q(".memory-review .project-dialog__cancel").click();
    assert.match(await dialog.locator("textarea").first().inputValue(),/沿用项目/);
    await dialog.locator(".space-instructions button").click();
    await q(".memory-review .project-dialog__submit").click();
    assert.match(await dialog.locator("textarea").first().inputValue(),/请先核对/);
    await done();
    const one=group("UI 设计");
    await one.waitFor();
    await page.evaluate(async()=>{
      const {cacheAgentCapabilities} = await import("/src/lib/capabilityCache.ts");
      const models=["gpt-6.2","writer"].map(id=>({id,label:id}));
      cacheAgentCapabilities("codex", {models,currentModel:"gpt-6.2",effortConfigId:"effort",
        effortOptions:["low","medium","high","max","vendor"].map(id=>({id,label:id}))},{handshake:true});
      cacheAgentCapabilities("codex", {models,currentModel:"writer",effortOptions:[]},{handshake:true});
    });
    const active=root.locator(".session-row.is-active").first();
    const drag=async target=>{
      const a=await active.locator(".session-row__select").boundingBox(),b=await target.boundingBox();
      await page.mouse.move(a.x+20,a.y+a.height/2);await page.mouse.down();
      await page.mouse.move(b.x+25,b.y+b.height/2,{steps:9});await page.mouse.up();
    };
    await drag(one.locator(".space-section__head"));
    await one.locator(".session-row.is-active").waitFor({timeout:3000});
    await one.locator(".space-section__title").click();
    assert.equal(await one.locator(".session-row").count(),0);
    await one.locator(".space-section__title").click();
    await drag(root.locator(".project-row").first());
    await page.waitForFunction(()=>!document.querySelector(".space-section .session-row.is-active"));
    await active.click({button:"right"});
    await act("capture");
    await dialog.locator(".space-dialog__from button").first().click();
    const review=q(".memory-review");
    await review.locator("textarea").fill("Keep the tests.");
    assert.equal(await page.evaluate(()=>window.sentDraft),undefined);
    await review.locator("select").first().selectOption("ollama/local");
    await review.locator(".project-dialog__submit").click();
    await name.fill("自动化测试");
    assert.deepEqual(await page.evaluate(()=>window.sentDraft),{excerpt:"Keep the tests.",model:"ollama/local"});
    await dialog.locator(".space-check input[type=checkbox]").first().check();
    const scale=dialog.locator(".space-effort [role=slider]");
    await scale.waitFor({timeout:3000});
    assert.equal(await scale.getAttribute("aria-valuemax"),"5");
    await scale.press("End");
    assert.match(await scale.getAttribute("aria-valuetext"),/Vendor/i);
    await dialog.locator(".space-effort button").click();
    assert.equal(await scale.getAttribute("aria-valuenow"),"0");
    await scale.press("End");
    await scale.press("ArrowLeft");
    assert.equal(await scale.getAttribute("aria-valuenow"),"4");
    await dialog.locator(".space-dialog__body").evaluate(el => el.scrollTop=0);
    await page.mouse.move(360,330);
    await shot("spaces-capture");
    await done();
    assert.equal(await page.evaluate(()=>window.books["scene-project-demo-app"].spaces[1].defaultEffortId),"max");
    const two=group("自动化测试");
    await two.locator(".session-row.is-active").waitFor({timeout:3000});
    await menu("自动化测试");await act("up");
    assert.match(await root.locator(".space-section__title").first().innerText(),/自动化测试/);
    await page.mouse.move(810,720);
    assert(await one.locator(".space-section__title.is-empty").isVisible());
    assert.equal(await one.locator("[aria-expanded]").count(), 0);
    assert.equal(await one.locator(".space-section__body").count(), 0);
    assert(await two.locator(".space-section__body").isVisible());
    await shot("spaces-shelf");
    await menu("自动化测试");await act("archive");await done();
    assert.equal(await two.count(),0);
    assert.equal(await active.count(),1);
    await projectMenu();
    await act("restore");
    await dialog.locator("select").selectOption({index:1});
    await done();
    await two.locator(".session-row.is-active").waitFor({timeout:3000});
    await active.click({button:"right"});await act("move-space");
    await dialog.locator("select").selectOption({label:"UI 设计"});
    await page.evaluate(()=>window.failSpace=true);
    await dialog.locator(".project-dialog__submit").click();
    await dialog.locator("[role=alert]").waitFor();
    assert.equal(await two.locator(".session-row.is-active").count(),1);
    await page.evaluate(()=>window.failSpace=false);
    await done();
    await one.locator(".session-row.is-active").waitFor({timeout:3000});
    await menu("自动化测试");await act("edit");
    await dialog.locator(".space-route").click();
    await q(".space-picker input[role=combobox]").waitFor();
    await shot("spaces-model");
    await press("Escape");await dialog.waitFor();
    assert.equal(await scale.getAttribute("aria-valuenow"),"4");
    await dialog.locator("select").first().selectOption("");
    assert.equal(await scale.count(),0);
    await dialog.locator("select").first().selectOption("codex");
    assert.equal(await scale.count(),0);
    await dialog.locator("footer .project-dialog__cancel").click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await dialog.waitFor({state:"hidden"});
    // A concurrent edit to a different group must not invalidate this form.
    const otherWindow = async label => page.evaluate(label=>{
      const book=window.books["scene-project-demo-app"];
      book.spaces.find(s=>s.name===label).instructions="另一个窗口的更新";
      book.revision++;
      return window.refreshSpaceBook(book.projectId);
    },label);
    await menu("自动化测试");await act("edit");
    await dialog.locator("textarea").first().fill("本地编辑");
    await otherWindow("UI 设计");
    await done();
    await menu("自动化测试");await act("edit");
    await dialog.locator("textarea").first().fill("给另一个分组保留这段说明");
    await otherWindow("自动化测试");
    await dialog.locator(".space-conflict").waitFor({timeout:3000});
    assert(await dialog.locator(".project-dialog__submit").isDisabled());
    await dialog.locator(".space-conflict button").click();
    assert.match(await name.inputValue(),/副本/);
    await done();
    const remote=await page.evaluate(()=>window.books["scene-project-demo-app"].spaces);
    assert.equal(remote.find(s=>s.name==="自动化测试").instructions,"另一个窗口的更新");
    assert.equal(remote.find(s=>s.name.includes("副本")).instructions,"给另一个分组保留这段说明");
    await one.locator(".space-section__head button").nth(1).click();
    await one.locator(".session-row.is-active").waitFor({timeout:5000});
    await page.waitForFunction(()=>Object.values(window.books).some(book=>Object.keys(book.members).some(id=>id.startsWith("s-fixture-"))));
    assert.equal(await page.locator(".space-section:not(.project-tree .space-section)").count(),0);
    console.log("spaces: create / drag / collapse / extract reviewed text / reorder / archive / restore / retry move");
  }
  if (run("scope")) {
    await page.setViewportSize({width:1366,height:788});
    await open("?scene=ref&groups");
    await page.evaluate(()=>window.privacyTest={saved:[],entries:[
      {id:"mine",title:"窄屏适配",source:"manual",enabled:true,spaceId:"design",projectId:"demo-app",hasPrevious:true,
        updatedAtMs:12,text:"保留窄屏操作"},
      {id:"base",title:"运行测试",source:"manual",enabled:true,projectId:"demo-app",updatedAtMs:14,text:"vitest"},
      {id:"private",title:"声音分组",source:"manual",enabled:true,projectId:"demo-app",spaceId:"sound",updatedAtMs:16,text:"hidden"},
      {id:"global",title:"回复语言",source:"manual",enabled:true,updatedAtMs:15,text:"中文"},
    ]});
    const rail=q("#context-memory");
    await q("#context-tab-shared").click();
    await rail.locator(".share-toggle").click();
    await rail.locator(".memory-receipt").waitFor();
    assert.equal(await rail.locator(".memory-entry").count(),3);
    assert(!(await rail.innerText()).includes("声音分组"));
    const actions=rail.locator(".memory-entry").first().locator(".memory-entry__actions button");
    await actions.first().click();
    await rail.locator(".is-pinned").waitFor();
    await actions.nth(1).click();
    await rail.locator(".panel-form .pill-action").first().click();
    await page.waitForFunction(()=>window.privacyTest.entries[0].text==="上一版约定");
    await shot("scope-list");
    const add=rail.locator(".panel-actions button").nth(1);
    await add.click();
    const editor=q(".memory-review");
    const select=editor.locator(".memory-scope select");
    assert.match(await select.locator("option:checked").textContent(),/UI 设计/);
    await select.selectOption({index:2});await editor.locator(".memory-global-notice").waitFor();
    await select.selectOption({index:0});
    await editor.locator("textarea").fill("保留主题色，字号跟随用户设置。");
    await shot("scope-save");
    await editor.locator(".project-dialog__submit").click();
    await editor.waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.privacyTest.saved[0].destination.spaceId),"design");
    const move=async shifted=>page.evaluate(shifted=>{
      window.privacyTest.shifted=shifted;
      window.books["scene-project-demo-app"].revision++;
      return window.refreshSpaceBook("scene-project-demo-app");
    },shifted);
    await add.click();
    await editor.locator("textarea").fill("换组时留在原窗口的草稿");
    await move(true);
    await editor.getByRole("button",{name:"查看新的保存位置"}).waitFor({timeout:3000});
    assert(await editor.locator(".project-dialog__submit").isDisabled());
    await editor.getByRole("button",{name:"查看新的保存位置"}).click();
    assert.match(await select.locator("option:checked").textContent(),/声音/);
    assert.equal(await editor.locator("textarea").inputValue(),"换组时留在原窗口的草稿");
    await editor.locator(".project-dialog__submit").click();
    await editor.waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.privacyTest.saved[1].destination.spaceId),"sound");
    await page.waitForFunction(()=>document.querySelector("#context-memory").textContent.includes("声音分组"));
    assert(!(await rail.innerText()).includes("窄屏适配"));
    await move(false);
    await rail.getByText("窄屏适配",{exact:false}).first().waitFor();
    await actions.nth(1).click();
    const draft=rail.locator(".panel-form textarea");
    await draft.fill("不应丢失或泄露的草稿");
    await move(true);
    await rail.getByText("声音分组",{exact:false}).first().waitFor();
    assert.equal(await draft.count(),0);
    assert(await add.isEnabled());
    await move(false);
    await draft.waitFor();
    assert.equal(await draft.inputValue(),"不应丢失或泄露的草稿");
    await page.evaluate(()=>{window.privacyTest.entries[0].updatedAtMs++;});
    await move(false);
    await rail.locator(".panel-form [role=alert]").waitFor({timeout:3000});
    assert(await rail.locator(".panel-form__actions button").last().isDisabled());
    console.log("scope: active isolation / pin / restore / default / global warning / changed group");
  }
  if (run("sharing")) {
    await page.setViewportSize({width:1280,height:820});
    await open();
    await page.evaluate(()=>window.shareTest={scans:[],writes:[],skills:{},reads:0,
      previews:[],sent:[],saves:[],deletes:[],failSave:true});
    const share = q("#context-view-shared");
    const field = q(".share-filter input");
    const memory = q("#context-memory");
    const preview = q(".memory-review textarea");
    const save = q(".memory-review .project-dialog__submit");
    const counts = () => page.evaluate(()=>[window.shareTest.sent.length,window.shareTest.saves.length,window.shareTest.deletes.length]);
    await q("#context-tab-shared").click();
    await field.waitFor();
    await q("#context-memory .memory-entry__origin").waitFor({state:"attached"});
    assert.equal(await share.locator('input[type=checkbox]:visible').count(),0);
    await shot("shared-initial");
    await field.fill("FixtureEditor");
    const skill = share.locator(".context-lend__row:visible");
    assert.equal(await skill.count(),1);
    assert((await skill.innerText()).includes("Readme reviewer"));
    await page.evaluate(()=>window.shareTest.block=true);
    await skill.click();
    await q(".toast.is-error").waitFor();
    await page.waitForFunction(()=>window.shareTest.scans.length===2);
    await page.waitForFunction(()=>document.querySelector("#context-project input[type=checkbox]:checked")!==null);
    assert(await skill.locator("input").isChecked());
    await page.evaluate(()=>window.shareTest.block=false);
    await skill.click();
    await page.waitForFunction(()=>window.shareTest.writes.length===2);
    assert.deepEqual(await page.evaluate(()=>window.shareTest.writes[1]),
      {projectId:await page.evaluate(()=>window.shareTest.scans[0]),kind:"skill",id:"tool-11",enabled:false});
    await field.fill("nothing-matches");
    assert((await share.innerText()).includes("没有匹配项"));
    await press("Escape");
    assert.equal(await field.inputValue(),"");
    await page.evaluate(()=>window.shareTest.offline=true);
    const rescan = q("#context-project .context-card__heading button");
    await rescan.click();
    await q("#context-project .share-error").waitFor();
    await page.evaluate(()=>window.shareTest.offline=false);
    await rescan.click();
    await q("#context-project .share-error").waitFor({state:"hidden"});
    await memory.locator(".share-toggle").click();
    assert.equal(await memory.locator(".memory-entry").first().locator("button").count(),0);
    await shot("shared-open");
    await memory.locator(".panel-actions button").first().click();
    await preview.waitFor();
    assert.deepEqual(await counts(),[0,0,0]);
    assert(!(await q(".memory-review").innerText()).includes("DeepSeek"));
    await shot("memory-review");
    await press("Escape");
    await preview.waitFor({state:"hidden"});
    assert.deepEqual(await counts(),[0,0,0]);
    await memory.locator(".panel-actions button").first().click();
    await preview.fill("只发送这句话");
    assert(await save.isDisabled());
    await q(".memory-review select").selectOption("ollama/notes");
    await save.click();
    await page.waitForFunction(()=>document.querySelector(".memory-review textarea")?.value==="优先使用中文回复。");
    await preview.fill("保留这份编辑稿");
    await save.click();
    await q('.memory-review [role="alert"]').waitFor();
    assert.equal(await preview.inputValue(),"保留这份编辑稿");
    assert.deepEqual(await counts(),[1,1,0]);
    await page.evaluate(()=>window.shareTest.failSave=false);
    await save.click();
    await preview.waitFor({state:"hidden"});
    assert.deepEqual(await counts(),[1,2,0]);
    assert.deepEqual(await page.evaluate(()=>window.shareTest.sent),["只发送这句话"]);
    assert.equal(await page.evaluate(()=>window.shareTest.target),"ollama/notes");
    const remove = memory.locator(".memory-entry").last().locator(".memory-entry__actions button").last();
    await remove.click();
    await q(".confirm-dialog").waitFor();
    await press("Escape");
    await q(".confirm-dialog").waitFor({state:"hidden"});
    assert.deepEqual(await counts(),[1,2,0]);
    await remove.click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await page.waitForFunction(()=>window.shareTest.deletes.length===1);
    assert.deepEqual(await page.evaluate(()=>window.shareTest.deletes),[{id:"mine",expected:200}]);
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent("marionette:reveal-plugins")));
    await q("#context-plugins .plugin-block").waitFor();
    await q("#context-tab-images").click();
    await shot("shared-images");
    await q("#context-tab-current").click();
    await q("#context-usage").waitFor();
    console.log("PASS project filter, failed permission toggle, editable local preview, cancel, save retry, guarded memory deletion and plugin reveal");
  }
  if (run("hire")) {
    await page.setViewportSize({width:960,height:590});
    await open();
    await page.evaluate(() => window.hire={writes:[],reloads:0,noAccess:true});
    const add = q(".staff-roster__head .shelf-group__add");
    const panel = q(".staff-dialog");
    const field = name => q('.staff-dialog [name="'+name+'"]');
    const submit = q(".staff-dialog__save");
    await add.click();
    await panel.waitFor();
    assert(await focus(".staff-dialog input[name=name]"));
    await field("name").fill("阿夏");
    await field("title").fill("界面校对");
    await press("Control+Enter");
    await q(".staff-dialog__error").waitFor();
    assert(await focus(".staff-dialog__access summary"));
    await page.evaluate(() => {window.hire.noAccess=false;});
    await q(".staff-dialog__access-body button").click();
    await q(".staff-project-access input").waitFor();
    await q(".staff-dialog__access summary").click();
    assert.match(await q(".staff-dialog__access summary").innerText(), /demo-app · 只读/);
    await shot("hire-filled");
    await q(".staff-dialog__access summary").click();
    const project = name => page.locator(".staff-project-access").filter({hasText:name}).first();
    assert(await project("Seaside").locator("input").isDisabled());
    await q(".staff-dialog__filter input").fill("marionette");
    await project("Marionette").locator("input").first().check();
    assert.equal(await project("Marionette").locator("select").inputValue(),"read_only");
    assert.equal(await project("Marionette").locator("option").count(),2);
    await project("Marionette").locator("select").selectOption("approve_writes");
    await project("Marionette").locator(".staff-project-access__policy input").check();
    await q(".staff-dialog__access summary").click();
    await q(".staff-dialog__advanced summary").click();
    const original = await field("agent").inputValue();
    await field("model").fill("my-first-choice");
    await field("agent").selectOption("codex");
    assert.equal(await field("model").inputValue(),"");
    await field("agent").selectOption(original);
    assert.equal(await field("model").inputValue(),"my-first-choice");
    await field("agent").selectOption("codex");
    await field("quietHours").fill("25:00-08:00");
    await field("maxTurnsPerTask").fill("");
    await q(".staff-dialog__advanced summary").click();
    await submit.click();
    assert(await focus("[name=maxTurnsPerTask]"));
    await field("maxTurnsPerTask").fill("55");
    await press("Control+Enter");
    assert(await focus("[name=quietHours]"));
    const visible = await page.evaluate(() => {
      const input=document.activeElement.getBoundingClientRect();
      const body=document.querySelector(".staff-dialog__body").getBoundingClientRect();
      return input.top>=body.top && input.bottom<=body.bottom;
    });
    assert(visible,"Error row must not cover the invalid field");
    await field("quietHours").fill("23:00-08:00");
    await field("telegramChatId").fill("1.234");
    await submit.click();
    assert(await focus("[name=telegramChatId]"));
    await field("telegramChatId").fill("");
    assert.equal(await page.evaluate(()=>window.hire.writes.length),0);
    await page.evaluate(()=>window.hire.refuse=true);
    await submit.click();
    await q(".staff-dialog__error").waitFor();
    assert.match(await q(".staff-dialog__error").innerText(),/staff.json/);
    await page.evaluate(()=>Object.assign(window.hire,{refuse:false,slow:true,noChat:true}));
    await field("name").focus();
    await press("Control+Enter");
    await press("Control+Enter");
    await page.waitForFunction(()=>!!window.hire.release);
    await press("Escape");
    await page.waitForTimeout(225);
    assert(await panel.isVisible());
    await page.evaluate(()=>window.hire.release());
    await panel.waitFor({state:"detached"});
    const saved = page.locator(".staff-row").filter({hasText:"阿夏"}).first();
    await saved.waitFor();
    await page.getByText(/员工已保存/).first().waitFor();
    const [writes,reloads,profile] = await page.evaluate(()=>[window.hire.writes.length,window.hire.reloads,window.hire.saved]);
    assert.deepEqual([writes,reloads,profile.model,profile.agentId,profile.maxTurnsPerTask],[2,0,null,"codex",55]);
    assert.deepEqual(profile.allowedProjects.map(p=>[p.remoteMode,p.allowComputerUse,p.selfModification]),
      [["read_only",false,false],["approve_writes",true,false]]);
    await page.evaluate(()=>window.hire.noChat=false);
    await saved.click();
    await page.waitForFunction(()=>window.hire.reloads===1);
    await page.locator(".editor-tab").filter({hasText:"阿夏"}).first().waitFor();
    assert.equal(await page.evaluate(()=>window.hire.writes.length),2);
    console.log("PASS hiring, permission ceilings, input validation, stale reads, retry without duplicate profiles");
  }
  if (run("staff-progress")) {
    await page.setViewportSize({width:1350,height:846});
    await open("?scene=ref&staff-progress");
    const mari=q(".staff-row");
    const work=q(".staff-work");
    const groupCounts=() => work.locator(".staff-work__count").allTextContents();
    const taskRow=name=>work.locator(".staff-work__row").filter({hasText:name}).first();
    const advance=patch=>page.evaluate(async patch=>{
      Object.assign(window.staffProbe,patch);
      await window.refreshRoster();
      await new Promise(requestAnimationFrame);
    },patch);
    await mari.click();
    await work.waitFor();
    await work.locator(".staff-work__row").first().waitFor();
    assert.deepEqual(await groupCounts(),["1","2","6"]);
    assert(!(await work.innerText()).includes("其他员工的任务"));
    assert.match(await work.locator(".staff-work__row").first().innerText(),/修 rime 英文过滤规则/);
    const pending=work.locator(".staff-work__quick").first();
    assert.equal(await pending.textContent(),"去回答");
    assert.match(await work.locator(".staff-work__row").first().innerText(),/等你回答问题/);
    await pending.click();
    await page.getByText("找不到任务对话，请检查项目是否可用。",{exact:true}).first().waitFor();
    await q(".toast__close").click();
    await taskRow("给 greetZh").click();
    const form=work.locator(".staff-work__send"), input=form.locator("input");
    await input.fill("只跑中文用例");
    await form.locator("button").click();
    await work.getByText("任务仍在执行，等本轮结束后再发送。",{exact:true}).first().waitFor();
    assert.equal(await input.inputValue(),"只跑中文用例");
    await work.locator(".staff-work__send-error").waitFor();
    await shot("staff-detail");
    await page.evaluate(()=>window.staffProbe.reject=false);
    await form.evaluate(el => { el.requestSubmit(); el.requestSubmit(); });
    await page.waitForFunction(()=>!!window.staffProbe.release);
    assert.equal(await page.evaluate(()=>window.staffProbe.sent.length),2);
    await input.fill("追加核对边界情况");
    await taskRow("检查兼容性").click();
    assert.equal(await input.inputValue(),"");
    await input.fill("另一条任务草稿");
    await page.evaluate(()=>window.staffProbe.release());
    await page.waitForFunction(()=>!document.querySelector(".staff-work__send button").disabled);
    assert.equal(await input.inputValue(),"另一条任务草稿");
    await taskRow("给 greetZh").click();
    assert.equal(await input.inputValue(),"追加核对边界情况");
    assert.equal(await work.locator(".staff-work__send-error").count(),0);
    await page.evaluate(()=>window.staffProbe.lateFailure=true);
    await form.evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>!!window.staffProbe.release);
    await input.fill("失败回执到达前的新想法");
    await page.evaluate(()=>window.staffProbe.release());
    await work.locator(".staff-work__send-error").waitFor();
    assert.equal(await input.inputValue(),"失败回执到达前的新想法");
    await page.evaluate(()=>window.staffProbe.lateFailure=false);
    await form.evaluate(el=>el.requestSubmit());
    await page.waitForFunction(()=>!!window.staffProbe.release);
    await page.evaluate(()=>window.staffProbe.release());
    await page.waitForFunction(()=>document.querySelector(".staff-work__send input").value==="");
    assert.equal(await work.locator(".staff-work__send-error").count(),0);
    await input.focus();
    await press("Escape");
    assert(await taskRow("给 greetZh").evaluate(el=>document.activeElement===el));
    await taskRow("上周交付 5").click();
    await work.locator(".staff-work__detail-close").click();
    assert(await taskRow("上周交付 5").evaluate(el=>document.activeElement===el));
    await pending.scrollIntoViewIfNeeded();
    for(let step=1;step<=20;step++) {
      await advance({step});
      assert.equal(await work.locator(".staff-work__row").filter({hasText:"给 greetZh"}).count(),1);
    }
    assert.deepEqual(await groupCounts(),["1","2","6"]);
    await shot("staff-focus");
    await advance({workerReady:true});
    await pending.click();
    await page.locator(".editor-tab.is-active").filter({hasText:"greet 中英文两版"}).first().waitFor();
    await advance({done:true});
    await mari.click();
    await work.waitFor();
    assert.deepEqual(await groupCounts(),["2","7"]);
    assert.equal(await mari.locator(".staff-row__pending").count(),0);
    await advance({empty:true});
    await work.getByText("暂无任务，可以在对话里直接分配工作。").waitFor();
    assert.equal(await work.locator(".staff-work__group").count(),0);
    console.log("PASS employee priority 1/2/6, foreign owner excluded, 20 updates, rejected/late sends, worker recovery, no stale pending or empty groups");
  }
  if (run("hire-scope")) {
    await page.setViewportSize({width:1120,height:740});
    const add = q(".staff-roster__head .shelf-group__add");
    const panel = q(".staff-dialog");
    const field = name=>panel.locator('[name="'+name+'"]');
    const confirm = q(".confirm-dialog");
    const close = async () => {
      await press("Escape");
      await panel.waitFor({state:"detached"});
      assert.equal(await confirm.count(),0);
    };
    const select = async () => {
      await add.click();
      await field("name").waitFor();
      await page.waitForFunction(()=>document.querySelectorAll(".staff-project-access input:disabled").length>0);
    };
    const numSelected = () => panel.locator(".staff-project-access input[type=checkbox]:checked").count();
    const fixture = async suffix => {
      await open("?scene=ref&rail-default&"+suffix);
      await page.evaluate(()=>window.hire={writes:[],reloads:0});
    };
    await fixture("hire-empty");
    await q(".staff-intro__add").click();
    await field("name").waitFor();
    await close();
    await q(".staff-intro__hide").click();
    await select();
    assert.equal(await numSelected(),1);
    await close();
    await page.locator(".chat-row__select").filter({hasText:"周报润色"}).first().click();
    await q(".chat-row.is-active").waitFor();
    await select();
    assert.equal(await numSelected(),0,"ordinary chat should have no project preselected");
    await field("name").fill("再清空");
    await field("name").fill("");
    await close();
    await fixture("hire-many");
    await page.waitForFunction(()=>document.querySelectorAll(".staff-row").length===2);
    await page.locator(".session-row__select").filter({hasText:"相机抖动换成曲线配置"}).first().click();
    await page.waitForFunction(()=>document.querySelector(".project-tab-filter__name")?.textContent==="Seaside");
    await select();
    const blocked = panel.locator(".staff-project-access").filter({hasText:"Seaside"}).locator("input").first();
    await page.waitForFunction(()=>document.querySelector(".staff-dialog__access summary")?.innerText.includes("未授权项目"));
    assert(await blocked.isDisabled() && !await blocked.isChecked(),"blocked project cannot be linked by default");
    assert.equal(await numSelected(),0);
    await field("name").fill("测试助手");
    const persona="只核对测试结果。\n列出失败用例和复现步骤。";
    await field("persona").fill(persona);
    await field("persona").focus();
    await field("persona").evaluate(el=>{
      for (const key of ["Enter","Escape"]) for (const options of [{isComposing:true},{keyCode:229}]) {
        el.dispatchEvent(new KeyboardEvent("keydown",{key,ctrlKey:true,bubbles:true,cancelable:true,...options}));
      }
    });
    await page.waitForTimeout(220);
    assert.equal(await confirm.count(),0);
    assert.equal(await page.evaluate(()=>window.hire.writes.length),0);
    await press("Escape");
    await confirm.waitFor();
    await shot("hire-draft-guard");
    await confirm.locator(".project-dialog__cancel").click();
    await confirm.waitFor({state:"detached"});
    assert.equal(await field("persona").inputValue(),persona);
    assert(await focus(".staff-dialog textarea[name=persona]"));
    await page.mouse.click(8,8);
    await confirm.waitFor();
    await press("Escape");
    await confirm.waitFor({state:"detached"});
    await panel.locator(".staff-dialog__footer button").first().click();
    await confirm.waitFor();
    await press("Escape");
    await confirm.waitFor({state:"detached"});
    await page.evaluate(()=>window.hire.slow=true);
    await field("name").focus();
    await press("Control+Enter");
    await press("Control+Enter");
    await page.waitForFunction(()=>!!window.hire.release);
    const writes=await page.evaluate(()=>window.hire.writes);
    assert.equal(writes.length,1);
    assert.equal(writes[0].persona,persona);
    assert.equal(writes[0].allowedProjects.length,0);
    await page.evaluate(()=>window.hire.release());
    await panel.waitFor({state:"detached"});
    console.log("PASS zero and multiple employees, chat/blocked scope, composition, draft guard, exact duties and single write");
  }
  if (run("hire-setup")) {
    await page.setViewportSize({width:810,height:580});
    await open("?scene=ref&clean-machine&desktop-rows&only-web&english");
    await page.evaluate(()=>document.documentElement.dataset.theme="dim");
    const add = q(".staff-roster__head .shelf-group__add");
    const save = q(".staff-dialog__save");
    const agent = q("#staff-agent");
    const field = q(".staff-dialog input[name=name]");
    await add.click();
    await field.fill("Proofreader");
    assert.equal(await agent.inputValue(),"");
    assert(await save.isDisabled());
    await agent.selectOption("web-chatgpt");
    assert(await save.isEnabled());
    await q(".staff-dialog__advanced summary").click();
    await q(".staff-dialog__duties textarea").fill("Please check the final argument.");
    await q(".staff-dialog__binding .staff-dialog__link").click();
    await q(".agent-admin__row").waitFor();
    assert.equal(await page.locator(".staff-dialog").count(),0);
    await press("Escape");
    await field.waitFor();
    assert.equal(await field.inputValue(),"Proofreader");
    assert.equal(await agent.inputValue(),"web-chatgpt");
    assert.equal(await q(".staff-dialog__duties textarea").inputValue(),"Please check the final argument.");
    await shot("hire-dark-english");
    await press("Escape");
    const discard = q(".confirm-dialog");
    await discard.waitFor();
    assert(await focus(".confirm-dialog button:first-child"));
    await press("Escape");
    await discard.waitFor({state:"detached"});
    assert.equal(await field.inputValue(),"Proofreader");
    assert.equal(await q(".staff-dialog__duties textarea").inputValue(),"Please check the final argument.");
    await q(".staff-dialog__head button").click();
    await discard.locator(".project-dialog__submit").click();
    await q(".staff-dialog").waitFor({state:"detached"});
    assert(await focus(".staff-roster__head .shelf-group__add"));
    await open("?scene=ref&clean-machine&desktop-rows&no-browser&only-web");
    await add.click();
    assert(await agent.isDisabled());
    assert(await save.isDisabled());
    await field.fill("资料助手");
    await page.setViewportSize({width:362,height:476});
    await shot("hire-first-setup");
    const size = await page.locator(".staff-dialog,.staff-dialog__body,.staff-dialog__panel").evaluateAll(
      els=>els.map(el=>[el.clientWidth,el.scrollWidth]));
    assert(size.every(([width,scroll])=>width+1>=scroll),JSON.stringify(size));
    await q(".staff-dialog__binding .staff-dialog__link").click();
    const row = page.locator(".agent-admin__row").filter({hasText:"Codex CLI"}).first();
    await row.locator(".agent-admin__identity").click();
    await row.locator(".agent-admin__primary").click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await page.waitForFunction(()=>!!window.finishInstall);
    await page.evaluate(()=>window.finishInstall());
    await page.waitForFunction(()=>window.catalog.some(a=>a.id==="codex"&&a.status==="installed"));
    await press("Escape");
    await field.waitFor();
    await page.waitForFunction(()=>document.getElementById("staff-agent")?.value==="codex");
    assert(await save.isEnabled());
    assert.equal(await field.inputValue(),"资料助手");
    await shot("hire-setup-done");
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS staff setup retains drafts across agent settings, explicit browser binding, keyboard focus, narrow windows");
  }
  if (run("remove-chat")) {
    await page.setViewportSize({width:1140,height:720});
    await open();
    await page.evaluate(()=>window.removeFixture={calls:[],locked:true});
    const row = page.locator(".session-row").filter({hasText:"测试改成 vitest"}).first();
    const editor = q(".composer__editor");
    const close = row.locator(".session-row__action--danger");
    const tab = page.locator(".editor-tab").filter({hasText:"测试改成 vitest"}).first();
    const remove = async () => {
      await row.hover();
      await close.click();
      await close.click();
      await row.waitFor({state:"detached"});
      await page.mouse.move(10,10);
    };
    await tab.click();
    await editor.focus();
    await page.keyboard.insertText("冰川草稿");
    await remove();
    const undo = page.locator(".toast__action").filter({hasText:"撤销"}).first();
    // Older notices are stacked out of view. Arrival of a busy batch must
    // neither evict Undo nor spend its eight-second window while covered.
    await undo.waitFor();
    await page.evaluate(async()=>{
      const {showToast,dismissToast}=await import("/src/lib/toast.ts");
      const ids = Array.from({length:10},(_,i)=>showToast({text:"notice-"+i,duration:30000}));
      window.uncover=()=>ids.forEach(id=>dismissToast(id));
    });
    await undo.waitFor({state:"hidden"});
    assert.equal(await undo.count(),1);
    await page.waitForTimeout(8200);
    assert.deepEqual(await page.evaluate(()=>window.removeFixture.calls),[]);
    await page.evaluate(()=>window.uncover());
    await undo.waitFor();
    await press("Control+k");
    await q(".command-palette").waitFor();
    await page.waitForTimeout(8200);
    assert.deepEqual(await page.evaluate(()=>window.removeFixture.calls),[]);
    await press("Escape");
    await q(".command-palette").waitFor({state:"hidden"});
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(8200);
    assert.deepEqual(await page.evaluate(()=>window.removeFixture.calls),[]);
    await page.evaluate(()=>{
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await shot("remove-undo");
    await undo.hover();
    await page.waitForTimeout(8300);
    assert.deepEqual(await page.evaluate(()=>window.removeFixture.calls),[]);
    await undo.click();
    await row.waitFor();
    assert.match(await editor.innerText(),/冰川草稿/);
    await remove();
    await editor.focus();
    await page.keyboard.insertText(" 继续补充");
    await row.waitFor();
    await q(".toast__close").click();
    await remove();
    await page.waitForFunction(()=>window.removeFixture.calls.length===1);
    await row.waitFor();
    await page.locator(".toast.is-error").filter({hasText:"未能删除对话"}).waitFor();
    assert.match(await editor.innerText(),/继续补充/);
    assert.doesNotMatch(await q(".toast.is-error").innerText(), /Error:|index\.json/);
    await shot("remove-refused");
    await page.evaluate(()=>window.removeFixture.locked=false);
    await remove();
    await page.waitForFunction(()=>!!window.removeFixture.release);
    const other=page.locator(".editor-tab").filter({hasText:"README"}).first();
    await other.click();
    await page.evaluate(()=>window.removeFixture.release());
    await tab.waitFor({state:"detached"});
    assert.equal(await row.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.removeFixture.calls),["scene-session-vitest","scene-session-vitest"]);
    assert(await other.evaluate(el=>el.classList.contains("is-active")));
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS deletion timer pauses, typing cancels, failed commit preserves draft, slow commit preserves active tab");
  }
  if (run("shelf-sync")) {
    await page.setViewportSize({width:1260,height:830});
    await open();
    const row=q(".project-row:not(.is-temporary)");
    const field=q(".composer__editor");
    await field.focus(); await page.keyboard.insertText("保留这条正在写的消息");
    const active=await q(".editor-tab.is-active").innerText();
    await page.evaluate(()=>{
      window.syncFixture={calls:0};
      window.delayedProject={count:0};
    });
    await row.hover();
    await row.locator(".project-row__action").first().dblclick();
    await page.waitForFunction(()=>!!window.delayedProject.continue);
    assert.equal(await page.evaluate(()=>window.delayedProject.count),1);
    await page.evaluate(()=>window.delayedProject.continue());
    await page.locator(".toast.is-error").filter({hasText:"新建对话"}).waitFor();
    await row.hover();
    await row.locator(".project-row__more").click();
    await q('.project-context-menu [data-action="refresh"]').click();
    const retry=page.locator(".toast__action").filter({hasText:"重试"}).first();
    await retry.click();
    await page.waitForFunction(()=>!!window.syncFixture.continue);
    await row.hover();
    await row.locator(".project-row__more").click();
    assert(await q('.project-context-menu [data-action="refresh"]').isDisabled());
    assert(await page.evaluate(()=>window.syncFixture.protected.includes("scene-session-greet-en-zh")));
    await press("Escape");
    await page.evaluate(()=>window.syncFixture.continue());
    await page.locator(".toast").filter({hasText:"新增 1 条"}).waitFor();
    await page.locator(".session-row").filter({hasText:"新同步的外部记录"}).first().waitFor();
    assert.equal(await q(".editor-tab.is-active").innerText(),active);
    assert.equal(await field.innerText(),"保留这条正在写的消息");
    assert.equal(await page.getByText("不应覆盖进行中的对话").count(),0);
    assert.equal(await page.evaluate(()=>window.syncFixture.calls),2);
    await shot("shelf-sync");
    console.log("PASS project create single flight and failed refresh retry preserve tabs, drafts and live rows");
  }
  if (run("excerpt")) {
    await page.setViewportSize({width:1280,height:820});
    await open();
    const source = await page.evaluate(async () => {
      const {buildSessionReference} = await import("/src/lib/sessionReference.ts");
      const {draftReferences} = await import("/src/lib/referenceDraft.ts");
      const {composerBuffer} = await import("/src/lib/composerBuffer.ts");
      const {guardSessionReferencePaths} = await import("/src/lib/sessionReferenceChip.ts");
      const sessionId = "demo-ref-typescript";
      const createdAt = new Date().toISOString();
      const row = { sessionId, createdAt };
      const session = { id:sessionId, label:"用 TypeScript 处理空标题",projectId:"demo", agentId:"codex",status:"exited",startedAt:createdAt,lastActiveAt:createdAt };
      const events = [
        { ...row, type:"user_message",text:"帮我过滤空标题，顺便清理多余的空格。" },
        { ...row, type:"assistant_message", text:"先清理每个标题的首尾空格，再过滤掉空字符串。\n\n~~~ts\nconst titles = rows.map(row => row.title.trim()).filter(Boolean);\n~~~" },
        { ...row, type:"user_message",text:"只保留前 3 个，文件在 D:\\Projects\\demo\\index.ts。" },
        { ...row, type:"assistant_message",text:"在过滤之后加上 **slice(0, 3)**，这样空标题不会占用名额。\n\n![示例](https://example.invalid/reference.png)" },
      ];
      const snapshot = buildSessionReference({session,events});
      const chip = draftReferences([{snapshot,target:{sessionId},status:"ready"}])[0];
      composerBuffer("scene-session-greet-en-zh").addReference(chip);
      return guardSessionReferencePaths(snapshot.text);
    });
    const button = q(".composer__attachment-pill--session button");
    await button.click();
    const box = q(".reference-preview");
    await box.waitFor();
    await shot("excerpt-zh");
    const rich = box.locator(".reference-preview__body");
    assert.equal(await rich.locator("article").count(),4);
    assert.equal(await rich.locator("img, a, iframe, video, object").count(),0);
    assert.match(await rich.innerText(),/过滤空标题/);
    assert.doesNotMatch(await rich.innerText(), /marionette-session-reference|Included scope|Invalid Date/);
    await box.locator(".reference-preview__bar button:last-child").click();
    assert.equal(await box.locator(".reference-preview__raw").textContent(),source);
    await box.locator(".reference-preview__bar button:first-child").click();
    await page.setViewportSize({width:350,height:396});
    await shot("excerpt-small");
    assert(await rich.evaluate(el=> el.clientHeight>=100 && el.scrollWidth<=el.clientWidth+1));
    await rich.focus();
    await press("End");
    await page.waitForTimeout(300);
    assert(await rich.evaluate(el=>el.scrollTop+el.clientHeight>=el.scrollHeight-2));
    await press("Escape");
    await box.waitFor({state:"detached"});
    assert(await button.evaluate(el=>document.activeElement===el));
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS rendered reference, inert URLs, exact send text, short-window scrolling and focus return");
  }
  if (run("shelf-activity")) {
    await page.setViewportSize({width:1240,height:768});
    for (const suffix of ["","&pstyle=classic&pending-row","&min-rails&english"]) {
      await open("?scene=ref"+suffix);
      const pending = suffix.includes("pending-row");
      const first=q(".session-row:has-text('greet')");
      const vitest=q(".session-row:has-text('vitest')");
      assert.equal(await first.locator(".shelf-row-status.is-waiting").count(),Number(pending));
      assert.equal(await first.locator(".is-busy").count(),Number(!pending));
      if (pending) {
        assert(await first.locator(".shelf-row-status.is-waiting").isVisible());
        assert.equal(await page.locator(".shelf-status--staff").count(),0,"single member needs no filter");
      }
      assert.equal(await vitest.locator(".shelf-row-status.is-waiting").count(),0,"connected after a reply is idle");
      for (const [kind,row] of [["session",vitest],["session",q(".session-row:has-text('README')")],
        ["chat",page.locator(".chat-row:visible").nth(1)]]) {
        const label = row.locator("strong").first();
        await row.scrollIntoViewIfNeeded();
        const before = await label.boundingBox();
        const bounds = await row.boundingBox();
        await row.hover({ position: { x:42, y:bounds.height/2 } });
        const actions = row.locator("."+kind+"-row__actions");
        await page.waitForFunction(el=>getComputedStyle(el).opacity === "1", await actions.elementHandle(), { timeout:1600 });
        const after = await label.boundingBox();
        const bar = await actions.boundingBox();
        assert.equal(await actions.evaluate(el=>getComputedStyle(el).opacity),"1");
        assert(Math.abs(after.x-before.x)<1.1 && Math.abs(after.y-before.y)<1.1,"title stays aligned "+suffix);
        assert(after.width>=24 && after.x+after.width <= bar.x+1 && bar.x+bar.width <= bounds.x+bounds.width+1,
          "unobstructed "+[suffix,kind,JSON.stringify({before,after,bar,bounds})].join(" "));
        if (kind==="chat" && !suffix) await shot("shelf-tail");
        await page.mouse.move(560,450);
      }
      if(pending)await shot("shelf-attention");
    }
    console.log("PASS idle vs approval, active status priority, hover targets and clipped titles in both styles and narrow shelf");
  }
  if (run("shelf-menu")) {
    const fits = async (menu, label) => {
      await menu.waitFor();
      await page.waitForTimeout(200);
      assert(await menu.evaluate(el => {
        const r=el.getBoundingClientRect();
        const item=document.activeElement?.getBoundingClientRect();
        return r.left >= 7 && r.top >= 7 && r.right <= innerWidth-7 && r.bottom <= innerHeight-7 &&
          el.contains(document.activeElement) && item.top >= r.top && item.bottom <= r.bottom;
      }), label+" menu within viewport, focused item visible");
    };
    for (const suffix of ["","&pstyle=classic&english","&min-rails&english"]) {
      await page.setViewportSize({width:1024,height:480});
      await open("?scene=ref"+suffix);
      const row = q(".project-row:not(.is-temporary)");
      const more = row.locator(".project-row__more");
      const menu = q(".project-context-menu");
      const name = row.locator(".project-row__select");
      await name.hover();
      assert(await row.evaluate(el => {
        const title = el.querySelector(".project-row__select").getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const actions = el.querySelector(".project-row__actions").getBoundingClientRect();
        return actions.left >= title.right - 1 && actions.top >= r.top - 1 &&
          actions.right <= r.right + 1 && actions.bottom <= r.bottom + 1;
      }), "stable project targets "+suffix);
      await more.click();
      await fits(menu,"project "+suffix);
      assert.deepEqual(await menu.locator("button").evaluateAll(rows=>rows.map(el=>el.dataset.action)),["new","new-space","folder","refresh","library","remove"]);
      if (!suffix) await shot("shelf-project");
      await press("ArrowUp");
      assert(await focus('[data-action="remove"]'));
      await press("Home");
      assert(await focus('[data-action="new"]'));
      await press("ArrowDown");
      assert(await focus('[data-action="new-space"]'));
      await press("ArrowDown");
      assert(await focus('[data-action="folder"]'));
      await press("Escape");
      await menu.waitFor({state:"detached"});
      assert(await focus(".project-row__more"));
      await name.click({button:"right"});
      await fits(menu,"context");
      await menu.locator('[data-action="remove"]').click();
      await q(".confirm-dialog").waitFor();
      await press("Escape");
      await q(".confirm-dialog").waitFor({state:"detached"});
      const session = q(".session-row:has([aria-haspopup='menu'])");
      await session.hover();
      await session.locator('[aria-haspopup="menu"]').click();
      const sessionMenu = q(".session-context-menu");
      await fits(sessionMenu,"session");
      await press("End");
      await fits(sessionMenu,"last session option");
      if (!suffix) await shot("shelf-session");
      await press("Escape");
      await sessionMenu.waitFor({state:"detached"});
      assert(await focus(".session-row__action"));
    }
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS shelf targets, shared menus, keyboard, focus return, short windows and classic style");
  }
  if (run("shelf-read")) {
    await page.setViewportSize({width:1040,height:660});
    await open("?scene=ref&read-error&skip-chats");
    const issue = q(".shelf-recovery");
    await issue.waitFor();
    assert.match(await issue.innerText(),/对话列表/);
    assert.match(await issue.innerText(),/demo-app/);
    assert.equal(await page.locator(".getting-started,.chat-list .shelf-start").count(),0);
    assert.equal(await page.locator(".session-row").filter({hasText:"测试改成 vitest"}).count(),0);
    assert(await page.locator(".project-row").filter({hasText:"Marionette"}).count());
    await shot("shelf-read");
    // The first mock tab provided Claude's handshake. Its index failed.
    // The remaining ZCode tab must keep its own agent, model and project.
    assert.match(await q(".conversation-start").innerText(), /这个对话使用 ZCode/);
    assert.match(await q(".composer-compact-hub").innerText(), /ZCode/);
    assert.doesNotMatch(await q(".composer").innerText(), /Claude|opus-5/);
    const goodBefore=await page.evaluate(()=>window.readFixture.calls.filter(id=>id==="scene-project-marionette").length);
    await page.evaluate(()=>window.readFixture.locked=[]);
    await q(".shelf-recovery button").click();
    await issue.waitFor({state:"detached"});
    await page.locator(".session-row").filter({hasText:"测试改成 vitest"}).waitFor();
    await page.locator(".chat-row").filter({hasText:"周报润色"}).first().waitFor();
    assert.equal(await page.evaluate(()=>window.readFixture.calls.filter(id=>id==="scene-project-marionette").length),goodBefore);
    await open("?scene=ref&read-error&catalog-broken");
    await issue.waitFor();
    assert.match(await issue.innerText(),/项目列表/);
    assert.equal(await page.locator(".project-row:not(.is-temporary)").count(),0);
    await page.locator(".chat-row__select").filter({hasText:"周报润色"}).first().click();
    const field=q(".composer__editor");
    await field.focus();
    await page.keyboard.insertText("保留这条草稿");
    await q(".shelf-recovery button").click();
    await page.locator(".toast.is-error").filter({hasText:"仍有列表"}).waitFor();
    await page.evaluate(()=>window.readFixture.locked=[]);
    await q(".shelf-recovery button").click();
    await issue.waitFor({state:"detached"});
    await page.locator(".project-row").filter({hasText:"demo-app"}).waitFor();
    assert.match(await field.innerText(),/保留这条草稿/);
    await open("?scene=ref&read-error");
    await issue.waitFor();
    const clicks=await page.evaluate(()=>window.readFixture.calls.length);
    await page.evaluate(()=>window.readFixture.locked=[]);
    await page.locator(".project-row").filter({hasText:"demo-app"}).first().locator(".project-row__select").click();
    await issue.waitFor({state:"detached"});
    assert.equal(await page.evaluate(()=>window.readFixture.calls.length),clicks+1);
    assert.equal(await page.evaluate(()=>window.readFixture.created),0);
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS partial shelves, targeted retry, preserved live drafts, no accidental first run or replacement chat");
  }
  if (run("highlight")) {
    await open("?clean-machine");
    await page.evaluate(async () => {
      const { render } = await import("/workbench-markdown.js");
      window.drawCode = (lang, code) => render("~~~" + lang + "\n" + code + "\n~~~");
      const Worker = window.Worker;
      window.workers = window.blocks = window.stops = 0;
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (window.rejectWorker) throw Error("disabled for test");
          super(url, options);
          ++window.workers;
          window.currentWorker = this;
        }
        postMessage(m) { ++window.blocks; super.postMessage(m); }
        terminate() { ++window.stops; super.terminate(); }
      };
      const later = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => {
        if (ms === 60000 && window.workers) window.releaseCode = fn;
        return later(fn, ms, ...args);
      };
      window.drawCode("constructor", "plain");
    });
    const draw = (lang, code) => page.evaluate(([lang, code]) => window.drawCode(lang, code), [lang, code]);
    const codeEl = q("#markdown-fixture .md-code pre");
    const highlighted = q("#markdown-fixture .md-code .shiki");
    const settle = async value => {
      try {
        await highlighted.waitFor({state:"attached"});
      } catch (error) {
        console.error("missing highlighting for", value, await page.evaluate(() => ({
          workers:window.workers, requests:window.blocks, stopped:window.stops,
          modules:performance.getEntriesByType("resource").filter(e=>e.responseStatus>=400).map(e=>[e.name,e.responseStatus]),
        })));
        throw error;
      }
      assert.equal((await codeEl.textContent()).trimEnd(), value);
    };
    await page.waitForTimeout(260);
    await draw("typescript", "a".repeat(65537));
    await page.waitForTimeout(280);
    assert.equal(await page.evaluate(()=>window.workers), 0);
    const sample = 'const title: string = "<b>Seaside</b>";';
    await draw("ts", sample);
    await settle(sample);
    assert.equal(await highlighted.locator("code").evaluate(el=>getComputedStyle(el).borderStyle),"none");
    const token = q("#markdown-fixture .shiki span[style*='--shiki-dark']");
    const color = theme => token.evaluate((el, t) => {
      document.documentElement.dataset.theme = t;
      return getComputedStyle(el).color;
    }, theme);
    assert.notEqual(await color("white"), await color("dim"));
    assert.equal(await page.locator("#markdown-fixture .shiki b").count(), 0);
    for (let i=0;i<4;i++) {
      await draw("typescript", sample + i);
      assert.equal((await codeEl.textContent()).trimEnd(), sample + i);
      assert.equal(await highlighted.count(), 0);
    }
    await settle(sample + 3);
    await draw("typescript", sample);
    assert.equal(await highlighted.count(), 1);
    assert.deepEqual(await page.evaluate(()=>[window.workers, window.blocks]), [1,2]);
    for (const [lang, code] of [["py","print('ok')"],["bash","echo ok"],["js","let a = 0"],["json",'{"id":1}'],["rs","fn main() {}"]]) {
      await draw(lang,code);
      await settle(code);
    }
    await page.evaluate(()=>{ window.releaseCode(); window.rejectWorker = true; });
    await draw("go","func next() {}");
    await page.waitForTimeout(300);
    assert.equal((await codeEl.textContent()).trimEnd(), "func next() {}");
    assert.equal(await highlighted.count(),0);
    await page.evaluate(()=>{ window.rejectWorker = false; });
    await draw("go","func retry() {}");
    await settle("func retry() {}");
    assert.deepEqual(await page.evaluate(()=>[window.workers, window.stops]), [2,1]);
    console.log("PASS deferred worker, both palettes, 7 grammars, live text, cache, idle disposal and blocked worker fallback");
  }
  if (run("desktop")) {
    // Native startup always includes an empty staff conversation. The command
    // catalogue returns late, with web apps ordered before custom local CLIs.
    await open("?clean-machine&desktop-rows&cold");
    await q(".getting-started").waitFor();
    assert.equal(await page.locator(".getting-started__primary").count(),0);
    assert.equal(await page.locator(".getting-started__agent").count(),0);
    await page.evaluate(() => { window.cold = false; window.readyCatalog(); });
    await q(".getting-started__agent.is-selected").getByText("Lighthouse").waitFor();
    await page.waitForFunction(()=>document.querySelector(".getting-started__brand img")?.naturalWidth > 0);
    assert.equal(await page.locator('.getting-started__agent[tabindex="0"]').count(), 1);
    await q(".getting-started__agent").focus();
    await press("ArrowDown");
    await q('.getting-started__agent[aria-checked="true"]:focus').getByText(/ChatGPT/).waitFor();
    await q(".getting-started__heading").getByText(/可能需要在浏览器/).waitFor();
    await press("Home");
    await q('.getting-started__agent[aria-checked="true"]:focus').getByText("Lighthouse").waitFor();
    await shot("desktop-first");
    await q(".getting-started__primary").click();
    await q(".getting-started__ready-agent").getByText("Lighthouse").waitFor();
    await q(".getting-started__note").getByText(/首次发送/).waitFor();
    await q(".getting-started__primary:focus").waitFor();
    await shot("desktop-ready");
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    await page.waitForFunction(()=>document.activeElement?.matches(".composer__editor"));
    await page.keyboard.insertText("快速输入");
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length>0);
    assert.equal(await page.evaluate(()=>window.lastSend.text),"快速输入");
    await q(".chat-section__new").click();
    await page.waitForFunction(()=>window.created.length===2 && document.activeElement?.matches(".composer__editor"));
    assert.deepEqual(await page.evaluate(()=>window.created),["custom-local","custom-local"]);
    await page.keyboard.insertText("@");
    await q(".composer-mention__options").waitFor();
    const options = await page.locator(".composer-mention__options [role=option]").allTextContents();
    assert.equal(options.length,2);
    assert.match(options[0],/Lighthouse/);
    assert.match(options[1],/ChatGPT/);
    await press("Escape");
    await q(".composer-mention").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.scans),1);
    await open("?clean-machine&desktop-rows&only-web");
    await q(".getting-started").getByText(/还没有可用的本地/).waitFor();
    assert.equal(await page.locator(".getting-started__agent.is-selected").count(),0);
    await shot("desktop-web");
    await q(".getting-started__skip").click();
    await q(".composer__editor").click();
    await page.keyboard.insertText("参考");
    await pasteImage();
    await q(".composer-image").waitFor();
    await page.keyboard.insertText("改写文案");
    assert(await q(".send-button--send").isDisabled());
    assert.equal(await page.locator(".send-button.is-ready").count(),0);
    await shot("draft-unbound");
    await q(".composer-select--agent").click();
    await q(".composer-menu--agent").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.created),[]);
    await q(".composer-menu--agent [role=option]").click();
    await page.waitForFunction(()=>document.activeElement?.matches(".composer__editor"));
    assert.deepEqual(await page.evaluate(()=>window.created),["web-chatgpt"]);
    await shot("draft-adopted");
    assert.equal(await page.locator(".composer-image").count(),1);
    assert.match(await q(".composer__editor").innerText(),/参考.*改写文案/s);
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length>0);
    assert.deepEqual(await page.evaluate(()=>window.lastSend.imagePaths),["C:/qa/capture-1.png"]);
    console.log("PASS desktop first run with Mari, delayed local scan, focus, immediate send, web opt-in and @ availability");
  }
  if (run("draft-paste")) {
    await page.setViewportSize({width:1240,height:840});
    await open("?scene=ref&keep-sides&rail-default");
    const editor=q(".composer__editor");
    await editor.waitFor();
    const select = async id => {
      const tab = '.editor-tab[data-tab-id="scene-session-' + id + '"]';
      await q(tab+' .editor-tab__select').click();
      await q(tab+'.is-active').waitFor({timeout:3500});
      await editor.waitFor();
    };
    const paste = async name => {
      await editor.evaluate((el,id)=>{
        const data=new DataTransfer();
        data.setData("text/plain",id+"迁移说明".repeat(3000));
        el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:data}));
      },name);
      await page.waitForFunction(id=>!!window.textPastes[id],name,{timeout:4000});
    };
    const setup=()=>page.evaluate(()=>{
      window.textPastes={};
      window.stageText=text=>new Promise((resolve,reject)=>{
        const id=text[0];
        const saved={path:"C:/qa/"+id+".txt",byteLength:new TextEncoder().encode(text).length};
        window.textPastes[id]={ok:()=>resolve(saved),bad:()=>reject(new Error("disk full"))};
      });
    });
    const storage=id=>page.evaluate(key=>JSON.parse(localStorage.getItem("marionette-composer-draft:v1:scene-session-"+key)),id);
    await setup();
    const a="greet-en-zh", b="vitest";
    await select(a);
    await editor.fill("校对这两份说明");
    await press("End");
    await paste("A");
    await paste("B");
    await page.evaluate(()=>window.textPastes.B.ok());
    assert(await q(".send-button--send").isDisabled());
    await select(b);
    await editor.fill("只看这段对话");
    await page.evaluate(()=>window.textPastes.A.ok());
    await page.waitForTimeout(400);
    assert.equal(await editor.innerText(),"只看这段对话");
    const first=await storage(a);
    assert.match(first.text,/校对这两份说明[\s\S]*A\.txt[\s\S]*B\.txt/);
    assert.deepEqual(first.filePaths,["C:/qa/A.txt","C:/qa/B.txt"]);
    await select(a);
    await editor.focus();
    await press("Control+End");
    await paste("C");
    await paste("D");
    await page.evaluate(()=>{window.textPastes.D.ok();window.textPastes.C.ok();});
    await page.waitForTimeout(400);
    const inFocus=await storage(a);
    assert.deepEqual(inFocus.filePaths,["C:/qa/A.txt","C:/qa/B.txt","C:/qa/C.txt","C:/qa/D.txt"]);
    assert.match(inFocus.text,/C\.txt[\s\S]*D\.txt/,"concurrent staging must honor paste order while typing");
    console.log("PASS reverse completion, with and without a tab switch, four file references in input order");
    await editor.focus();
    await page.evaluate(()=>{window.holdPastes={};});
    await pasteImage();
    await page.waitForFunction(()=>window.holdPastes[1]);
    await select(b);
    await page.evaluate(()=>{window.storageFull=true;window.holdPastes[1]();});
    await page.waitForTimeout(125);
    assert.equal(await page.locator(".composer-image").count(),0);
    assert.equal(await editor.innerText(),"只看这段对话");
    await select(a);
    await q(".composer-image").waitFor();
    await q(".composer__draft-warning").waitFor();
    await page.evaluate(()=>{window.storageFull=false;});
    await q(".composer__draft-warning button").click();
    await q(".composer__draft-warning").waitFor({state:"hidden"});
    assert.equal((await storage(a)).images[0].path,"C:/qa/capture-1.png");
    await page.reload({waitUntil:"domcontentloaded"});
    await select(b);
    assert.equal(await editor.innerText(),"只看这段对话");
    assert.equal(await page.locator(".composer-image").count(),0);
    await select(a);
    await q(".composer-image").waitFor();
    assert.deepEqual((await storage(a)).filePaths,inFocus.filePaths);
    console.log("PASS delayed image with quota failure, switch, re-save, reload, four references and other conversation intact");
    await setup();
    await editor.focus();
    await press("Control+End");
    await paste("E");
    await select(b);
    await page.evaluate(()=>window.textPastes.E.bad());
    await page.waitForTimeout(160);
    assert.equal(await editor.innerText(),"只看这段对话");
    await select(a);
    await page.waitForTimeout(250);
    assert.match(await editor.innerText(),/E迁移说明/,"failed file staging should preserve the paste in the original draft");
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    console.log("PASS failed staging keeps recoverable text in the source draft without sending");
    // E and F each fit the editor. Combining them would exceed the maximum
    // serialized draft. A rejected copy should also be retryable.
    await page.waitForTimeout(400);
    const prior=await storage(a);
    assert(prior.text.includes("E迁移说明"));
    await page.evaluate(()=>{
      window.copies=[];
      Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async value=>{
        window.copies.push(value);
        if(window.copies.length===1)throw Error("clipboard busy");
      }}});
    });
    await editor.focus();
    await press("Control+End");
    await paste("F");
    await page.evaluate(()=>window.textPastes.F.bad());
    const copy=page.locator(".toast__action").filter({hasText:"复制原文"}).first();
    await copy.waitFor({timeout:3400});
    assert.equal(await page.evaluate(()=>window.copies.length),0);
    assert.equal(await q(".composer__draft-warning").count(),0);
    assert.deepEqual(await storage(a),prior);
    await copy.click();
    await copy.click();
    assert(await page.evaluate(()=>window.copies.length===2 &&
      window.copies.every(text=>text==="F"+"迁移说明".repeat(3000))));
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await page.reload({waitUntil:"domcontentloaded"});
    await select(a);
    assert.equal((await storage(a)).text,prior.text);
    await q(".composer-image").waitFor();
    console.log("PASS oversized fallback protects saved draft, no implicit clipboard write, retry copies the original");
    await setup();
    await editor.focus();
    await press("Control+End");
    await page.evaluate(()=>{window.pasted=7;window.holdPastes={};});
    await paste("G");
    await pasteImage();
    await page.waitForFunction(()=>!!window.holdPastes[8]);
    await page.evaluate(()=>{window.holdPastes[8]();window.textPastes.G.ok();});
    await page.waitForTimeout(500);
    const last=await storage(a);
    assert.deepEqual(last.images.map(item=>item.path),["C:/qa/capture-1.png","C:/qa/capture-8.png"]);
    assert.deepEqual(last.filePaths,[...prior.filePaths,"C:/qa/G.txt"]);
    assert(last.text.lastIndexOf("\uFFF9")>last.text.indexOf("G.txt"));
    console.log("PASS image and text settling together preserve both attachments and their order");
  }
  if (run("draft")) {
    await open("?clean-machine&desktop-rows&only-web");
    await q(".getting-started__skip").click();
    const editor = q(".composer__editor");
    await editor.click();
    await page.keyboard.insertText("参考图片和附件");
    await page.evaluate(()=>window.holdPastes={});
    await pasteImage();
    await page.waitForFunction(()=>!!window.holdPastes[1]);
    await pasteImage();
    await page.waitForFunction(()=>!!window.holdPastes[2]);
    await editor.evaluate(el=>{
      const dt = new DataTransfer();
      dt.setData("text/plain","草稿内容".repeat(3000));
      el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:dt}));
    });
    await page.waitForFunction(()=>!!window.holdPastes.text);
    await q(".composer-select--agent").click();
    await q(".composer-menu--agent [role=option]").click();
    await page.waitForFunction(()=>window.created.length===1 && document.activeElement?.matches(".composer__editor"));
    await page.evaluate(()=>{window.holdPastes.text(); window.holdPastes[2]();});
    await press("Control+Enter");
    await page.waitForTimeout(100);
    assert(await q(".send-button--send").isDisabled());
    assert.equal(await page.locator(".composer-image").count(),0);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await page.evaluate(()=>window.holdPastes[1]());
    await page.locator(".composer-image").nth(1).waitFor();
    assert.match(await editor.innerText(),/参考图片和附件[\s\S]*notes\.txt/);
    await shot("draft-delayed");
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length===1);
    assert.deepEqual(await page.evaluate(()=>window.lastSend.imagePaths),["C:/qa/capture-1.png","C:/qa/capture-2.png"]);
    assert.deepEqual(await page.evaluate(()=>window.sentFiles),["C:/qa/notes.txt"]);
    await q(".composer__editor.is-empty").waitFor();
    assert.equal(await page.locator(".composer-image").count(),0);
    console.log("PASS delayed mixed pastes in event order, Agent switch, exactly one send with both images and file");
  }
  if (run("setup")) {
    await open("?clean-machine=1");
    await q(".getting-started").getByText(/还没有可用的/).waitFor();
    assert.equal(await page.locator(".getting-started__agent").count(),0);
    assert(!/OpenCode/.test(await q(".conversation-start").innerText()));
    assert.equal(await page.locator(".composer-select__agent-label").innerText(), "选一个 Agent");
    await shot("no-cli");
    await q(".getting-started__primary").click();
    const row = page.locator(".agent-admin__row").filter({hasText:"Codex CLI"}).first();
    await row.waitFor();
    assert.equal(await page.locator(".getting-started").count(),0,"the guide must release its portal while Settings is open");
    const surfaces = await page.evaluate(() => [".agent-admin__list", ".agent-admin__search"].map(
      selector => getComputedStyle(document.querySelector(selector)).boxShadow));
    assert.notEqual(surfaces[0], "none", "Soft settings list should match the other raised groups");
    assert(surfaces[1].includes("inset"), "Soft search field is recessed");
    await shot("first-install");
    await row.locator(".agent-admin__primary").click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await page.waitForFunction(() => !!window.finishInstall);
    await page.evaluate(() => window.finishInstall());
    await row.getByText("安装并验证成功").waitFor();
    await press("Escape");
    await q(".prefs-dialog").waitFor({state:"detached"});
    await q(".getting-started__ready-agent").getByText("Codex CLI").waitFor();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(()=>[window.installs,window.created]),[1,["codex"]]);
    await q(".chat-section__new").click();
    await page.waitForFunction(()=>window.created.length === 2);
    assert.deepEqual(await page.evaluate(()=>window.created),["codex","codex"]);
    await open("?extra-agent&no-models");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__path").click();
    await q(".settings-workspace .model-settings-dialog.is-embedded").waitFor();
    assert.equal(await page.locator(".getting-started").count(),0);
    await press("Escape");
    await q(".settings-workspace").waitFor({state:"detached"});
    await q(".getting-started__path:focus").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.created), []);
    console.log("PASS first launch without CLIs → Settings → verified agent → first chat, model setup and return");
  }
  if (run("quick")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?extra-agent");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__ready-agent").waitFor();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"hidden"});
    const field=q(".composer__editor");
    const delegate = q(".conversation-entry button");
    const ref = page.locator(".conversation-entry button").filter({hasText:"引用对话"});
    const search = q(".composer-mention__search");
    const picker = q(".composer-mention");
    const back = async () => {
      await press("Escape");
      await picker.waitFor({state:"detached"});
      assert(await focus(".composer__editor"));
    };
    const picked = async () => {
      await q(".composer-inline-pill").waitFor();
      assert.match(await field.textContent(),/原文 Codex|原文 子代理Codex/);
      await press("Control+z");
      await q(".composer-inline-pill").waitFor({state:"detached"});
      assert.equal(await field.textContent(),"原文");
    };
    await delegate.waitFor();
    assert.equal(await ref.count(),0);
    assert.equal(await page.locator(".staff-roster__head .shelf-group__add,.shelf-group__add-project").count(),0);
    await shot("entry-first");
    await field.focus();await page.keyboard.insertText("原文");
    await delegate.press("Enter");
    await search.waitFor();
    assert(await focus(".composer-mention__search"));
    await search.fill("no-agent-matches-123");
    await press("Enter");
    await q(".composer-mention__empty").waitFor();
    assert.equal(await field.textContent(),"原文");
    await back();
    await delegate.click();
    await search.fill("Codex");
    await shot("entry-filtered");
    await press("Enter");await picked();
    await delegate.click();
    await field.click();
    await picker.waitFor({state:"detached"});
    assert.equal(await field.textContent(),"原文");
    const chooser = page.waitForEvent("filechooser");
    await page.locator(".conversation-entry button").last().click();
    await (await chooser).setFiles([{name:"test01.png",mimeType:"image/png",buffer:Buffer.from([1,2,3])}]);
    await q(".composer-image").waitFor();
    await q(".composer-image__remove").click();
    await q(".composer-image").waitFor({state:"detached"});
    assert.equal(await field.textContent(),"原文");
    await open("?scene=ref&older-option");
    await q(".chat-section__new").click();
    await ref.waitFor();
    await shot("entry-ready");
    await page.setViewportSize({width:960,height:622});
    await field.focus();await page.keyboard.insertText("请参考前文");
    await ref.click();
    await search.fill("复盘 demo-app");
    const old = q(".composer-mention__options [role=option]");
    await old.waitFor();
    assert.match(await old.innerText(),/每月可用性复盘/);
    assert.match(await old.innerText(),/demo-app/);
    await search.fill("opus");
    await q(".composer-mention__empty").waitFor();
    await press("Enter");
    assert.equal(await page.locator(".composer-inline-pill").count(),0);
    await press("Shift+Tab");
    await q(".composer-mention__item").waitFor();
    await press("Shift+Tab");
    await search.fill("vitest");
    await q(".composer-mention__options [role=option]").waitFor();
    await shot("entry-reference");
    await press("Enter");
    const failed = q('.composer__attachment-pill--session[data-status="error"]');
    await failed.waitFor();
    assert.equal(await field.textContent(),"请参考前文");
    assert(await q(".send-button--send").isDisabled());
    await field.focus(); await press("Control+Enter");await page.waitForTimeout(200);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    assert.equal(await field.textContent(),"请参考前文");
    await shot("entry-unavailable");
    await q(".composer__attachment-x").click();
    await q(".send-button--send.is-ready").waitFor();
    assert(await focus(".composer__editor"));
    await press("Control+End"); await page.keyboard.insertText(" @");
    await q(".composer-mention").waitFor();await press("Shift+Tab");
    await page.keyboard.insertText("opus");
    await q(".composer-mention__empty").waitFor();
    await press("Enter");
    assert.equal(await page.locator(".composer-inline-pill").count(),0);
    await back();
    console.log("PASS start actions, no stray query, keyboard assignment, undo, attachments, explicit reference and blocked incomplete send");
  }
  if (run("welcome")) {
    await open("?extra-agent");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__ready-agent").waitFor();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"hidden"});
    const field = q(".composer__editor");
    assert.match(await q(".conversation-start").innerText(), /这个对话使用 Codex CLI/);
    const visibleMenu = async (selector, label) => {
      const menu = q(selector);
      await menu.waitFor();
      await page.waitForTimeout(155);
      const region = await menu.evaluate(el => {
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        return [el.contains(document.elementFromPoint(x,r.top+6)), el.contains(document.elementFromPoint(x,r.bottom-6)),
          ...[r.x,r.y,r.width,r.height].map(n=>Math.round(n))];
      });
      assert(region[0] && region[1],label + " " + selector + " " + region);
      const send = selector === ".composer-menu--send";
      if (send) {
        await press("ArrowDown");
        assert(await menu.evaluate(el=>el.contains(document.activeElement)));
        await press("End");
        assert(await menu.evaluate(el=> {
          const row = document.activeElement.getBoundingClientRect();
          return row.bottom <= el.getBoundingClientRect().bottom + 1;
        }), label+" keyboard reach");
      }
      await press("Escape");
      await menu.waitFor({state:"hidden"});
      if (send) assert(await q(".send-button--options").evaluate(el=>el===document.activeElement));
    };
    for(const [width,height] of [[1280,820],[1650,960],[960,580],[960,670]]) {
      await page.setViewportSize({width,height});
      await page.waitForTimeout(320);
      const label = width + "x" + height;
      const box = await q(".composer").boundingBox(), intro = await q(".conversation-start").boundingBox();
      const pane = await q(".center-workspace").boundingBox();
      assert(intro.y + intro.height + 3 < box.y, label + " intro clear of input");
      const bottom = pane.y + pane.height - (box.y + box.height);
      assert(bottom >= 11 && bottom <= 14 && box.height >= 86, label + " anchored above bottom inset");
      assert(Math.abs(box.width + 24 - Math.min(pane.width, 844)) <= 3, label + " centered row with content width cap");
      assert(Math.abs((box.x + box.width / 2) - (pane.x + pane.width / 2)) <= 2, label + " centered input");
      assert(await q(".composer").evaluate(el => {
        const rail = el.querySelector(".composer__mode-rail");
        const r = rail?.getBoundingClientRect();
        return getComputedStyle(el).boxShadow !== "none" && r?.width === 3 && r.height >= el.clientHeight - 1 &&
          getComputedStyle(rail).backgroundColor !== "rgba(0, 0, 0, 0)";
      }), label + " raised card and colored rail, even before mode discovery");
      await shot("welcome-" + label);
      if (await q(".composer-compact-hub").isVisible()) {
        assert.match(await q(".composer-compact-hub").innerText(), /Codex/);
        await q(".composer-compact-hub").click();
        await page.locator(".composer-menu--hub .composer-menu__hub-row").filter({hasText:"Agent"}).click();
      } else {
        await q(".composer-select--agent").click();
      }
      await visibleMenu(".composer-menu--agent", label);
      await q(".send-button--options").click();
      await visibleMenu(".composer-menu--send", label);
      await field.focus();
      await page.keyboard.insertText("@");
      await visibleMenu(".composer-mention", label);
      await press("Control+a"); await press("Backspace");
      await page.waitForTimeout(100);
      assert(await field.evaluate(el => el.classList.contains("is-empty")), label + " empty hint " + await field.innerHTML());
    }
    const grip = q(".composer__resize"), before = await grip.boundingBox();
    const start = async () => {
      await page.mouse.move(before.x+before.width/2, before.y+3);
      await page.mouse.down();
      await page.mouse.move(before.x+before.width/2, before.y+3-70, {steps:6});
      await page.waitForTimeout(145);
      const during = await grip.boundingBox();
      assert(Math.abs(before.y - during.y - 70)<3, "handle follows pointer");
    };
    const reset = async () => {
      await page.waitForTimeout(130);
      assert(Math.abs((await grip.boundingBox()).y-before.y)<2,"drag reset");
    };
    await start();
    await press("Escape");
    await page.mouse.up();
    await reset();
    await start();
    await page.mouse.up();
    await grip.dblclick();
    await reset();
    await page.setViewportSize({width:960,height:580});
    await grip.press("End");
    await page.waitForTimeout(200);
    await field.focus();
    await page.keyboard.insertText("@");
    await q(".composer-mention").waitFor();
    await page.waitForTimeout(175);
    assert(await field.evaluate(() => {
      const line = document.getSelection().getRangeAt(0).getBoundingClientRect();
      const popup = document.querySelector(".composer-mention").getBoundingClientRect();
      return (line.bottom <= popup.top || line.top >= popup.bottom) && line.height > 0;
    }), "picker clear of caret in a fully expanded field");
    await visibleMenu(".composer-mention", "expanded");
    await press("Control+a"); await press("Backspace");
    await grip.press("Home");
    await page.setViewportSize({width:960,height:670});
    await field.focus();
    await press("Shift+Enter");
    assert.equal(await field.textContent(), "\n");
    await press("Backspace");
    await q(".composer__editor.is-empty").waitFor();
    await page.keyboard.insertText("请比较");
    await pasteImage();
    await q(".composer-image").waitFor();
    await page.keyboard.insertText("和");
    await pasteImage();
    await page.waitForFunction(()=>document.querySelectorAll(".composer-image").length === 2);
    await page.keyboard.insertText("的间距。");
    const docked = await q(".composer").boundingBox();
    await shot("welcome-pills");
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length===1);
    await q(".conversation-start").waitFor({state:"detached"});
    const afterSend = await q(".composer").boundingBox();
    assert(Math.abs(docked.y + docked.height - afterSend.y - afterSend.height) < 1, "no jump on first send");
    assert.equal(docked.x, afterSend.x);
    assert.equal(docked.width, afterSend.width);
    assert.equal(await page.evaluate(()=>window.lastSend.imagePaths.length),2);
    console.log("PASS welcome field, three popup menus, narrow and wide, image chips into first message");
  }
  if (run("guide")) {
    await open("");
    await q(".getting-started__agent").waitFor();
    assert.equal(await page.locator(".getting-started__agent:visible").count(), 4);
    assert.equal(await page.locator(".getting-started__agents .getting-started__more").count(),0);
    await open("?extra-agent");
    await q(".getting-started__agents .getting-started__more").click();
    assert.equal(await page.locator(".getting-started__agent:visible").count(),5);
    assert.equal(await page.locator(".getting-started__agent").nth(3).evaluate(el=>el===document.activeElement),true);
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await page.evaluate(() => window.rejectCreate = true);
    await q(".getting-started__primary").click();
    await q(".getting-started__error").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("marionette-getting-started-v1")), null);
    await page.evaluate(() => window.rejectCreate = false);
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    await shot("empty");
    assert.deepEqual(await page.evaluate(() => window.created), ["codex", "codex"]);
    assert.equal(await q(".composer-select__agent-label").textContent(), "Codex CLI");
    await q(".composer__editor").click();
    await page.keyboard.insertText("第一版");
    const stored = () => page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage).find(k => k.startsWith("marionette-composer-draft:"))]).text);
    await page.waitForTimeout(500);
    assert.equal(await stored(), "第一版");
    await page.evaluate(() => window.storageFull = true);
    await page.keyboard.insertText("第二版");
    await q(".composer__draft-warning").waitFor();
    assert.equal(await stored(), "第一版");
    await shot("draft-failed");
    await page.evaluate(() => window.storageFull = false);
    await q(".composer__draft-warning button").click();
    assert.equal(await stored(), "第一版第二版");
    await q(".composer__draft-warning").waitFor({state:"hidden"});
    console.log("PASS first run, failed creation, retry, storage failure and recovery");
  }
  if (run("versions")) {
    await open("?scene=ref&missing=1&delay-versions");
    assert.deepEqual(await page.evaluate(()=>window.versionProbes),[]);
    const select = q(".composer-select--agent");
    await select.click();
    await press("Escape");
    assert.deepEqual(await page.evaluate(()=>window.versionProbes),[]);
    const reopen = () => page.evaluate(() => window.dispatchEvent(new CustomEvent("marionette:open-settings",{detail:"agent-management"})));
    await reopen();
    await page.waitForFunction(()=>window.finishVersions);
    const versionButton=q(".agent-admin__tools button");
    assert(await versionButton.isDisabled());
    assert.equal(await versionButton.getAttribute("aria-busy"),"true");
    assert(await page.getByRole("button",{name:"添加自定义 Agent"}).isEnabled());
    const row = page.locator(".agent-admin__row").filter({hasText:"Codex CLI"}).first();
    await row.locator(".agent-admin__identity").click();
    await row.getByText("检查环境").click();
    await row.locator(".agent-admin__report").waitFor();
    assert.equal(await page.evaluate(()=>window.checks),1);
    await row.locator(".agent-admin__primary").click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await page.waitForFunction(()=>window.finishInstall);
    await page.evaluate(()=>window.finishInstall());
    await row.getByText("安装并验证成功").waitFor();
    await row.getByText(/2\.0\.0/).first().waitFor();
    await press("Escape");
    await q(".prefs-dialog").waitFor({state:"detached"});
    await reopen();
    await versionButton.waitFor();
    await page.evaluate(()=>window.finishVersions());
    await page.waitForFunction(()=>document.querySelector(".agent-admin__tools button")?.getAttribute("aria-busy")==="false");
    assert.match(await row.innerText(),/2\.0\.0/);
    assert(!/1\.0\.0/.test(await row.innerText()));
    assert.equal(await row.locator(".agent-admin__primary").count(),0);
    assert.deepEqual(await page.evaluate(()=>window.versionProbes),["local","registry","local"]);
    console.log("PASS no startup version probes, independent diagnostics and installation during registry request, stale result ignored");
  }
  if (run("settings-power")) {
    await page.setViewportSize({width:1040,height:680});
    await open("?scene=ref&ppage=settings");
    const input=q(".prefs-search input");
    await input.waitFor();
    await page.evaluate(()=>{window.awakeTest={count:0,next:["pending","systemError"]};});
    await input.fill("防休眠");
    await input.press("Enter");
    const card=q("[data-keep-awake]");
    const status=card.locator('[role="status"]');
    const button=card.locator("button");
    await status.filter({hasText:"正在等待"}).waitFor();
    await status.filter({hasText:"未接受"}).waitFor({timeout:4900});
    assert.equal(await page.evaluate(()=>window.awakeTest.count),2);
    await shot("power-refused");
    const update=async (state,label)=>{
      await page.evaluate(state=>window.awakeTest.next.push(state),state);
      await button.click();
      await status.filter({hasText:label}).waitFor();
    };
    await update("active","已接受");
    await update("releaseUnconfirmed","未确认释放");
    await update("timeLimit","四小时");
    await update("error","暂不可用");
    await update("delay","正在读取");
    await status.filter({hasText:"暂不可用"}).waitFor();
    await update("battery","电池供电");
    await page.waitForTimeout(1420);
    assert((await status.innerText()).includes("电池供电"),"late success replaced the latest battery status");
    await shot("power-battery");
    await update("pending","正在等待");
    const before=await page.evaluate(()=>window.awakeTest.count);
    await input.fill("");
    await page.locator(".prefs-dialog__nav-item").filter({hasText:"快捷键"}).click();
    await page.waitForTimeout(1790);
    assert.equal(await page.evaluate(()=>window.awakeTest.count),before);
    console.log("PASS power status from settings search, pending then denied, retry, cap, failed release, timeout, stale reply and leaving the page");
  }
  if (run("settings-sharing")) {
    await page.setViewportSize({width:1050,height:680});
    await open("?scene=ref&ppage=settings");
    const body = q('.prefs-dialog__page[data-section="computer"]');
    const title = page.locator(".prefs-dialog__nav-item").filter({hasText:"电脑控制"});
    const other = page.locator(".prefs-dialog__nav-item").filter({hasText:"通用"});
    const install = body.locator(".computer-dialog__install button");
    const stop = body.locator(".project-dialog__submit--danger");
    const refresh = body.locator(".computer-dialog__foot-actions .computer-dialog__text-btn");
    const alert = body.locator('[role="alert"]');
    const status = body.locator('[role="status"]');
    await title.click();
    await body.waitFor();
    assert((await status.innerText()).includes("桌面客户端"));
    assert.equal(await body.locator("button").count(),0);
    await other.click();
    await page.evaluate(()=>{ window.shareTest={slow:false,value:null,stops:0,fail:true}; });
    await title.click();
    await status.filter({hasText:"无法确认"}).waitFor();
    assert.equal(await install.count(),0);
    await stop.click();
    await alert.filter({hasText:"无法确认是否已停止"}).waitFor();
    await shot("share-read-failed");
    await page.evaluate(()=>{ window.shareTest.value={driver:{installed:false},windows:[],shares:[]}; });
    await refresh.click();
    await install.waitFor();
    assert(await alert.isVisible());
    await install.click();
    await page.evaluate(()=>{ window.shareTest.fail=false; });
    await stop.click();
    await alert.waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.shareTest.stops),2);
    await shot("share-install");
    await page.evaluate(()=>{ window.shareTest.slow=true; });
    await refresh.click();
    assert(await install.isDisabled());
    await page.evaluate(()=>{
      window.shareTest.slow=false;
      window.shareTest.value={
        driver:{installed:true},shares:[],windows:[
          {title:"文档草稿 · 第三版",pid:1234,processImage:"notes.exe",windowId:1,grantable:true,shared:"none"},
          {title:"忽略的窗口",pid:1235,processImage:"other.exe",windowId:2,grantable:false,shared:"none"}
        ]};
    });
    await stop.click();
    await body.locator(".computer-window").first().waitFor();
    await page.waitForTimeout(820);
    assert.equal(await body.locator(".computer-window").count(),1);
    assert.equal(await install.count(),0);
    assert.equal(await body.locator(".computer-window__title").innerText(),"文档草稿 · 第三版");
    await shot("share-list");
    await page.evaluate(()=>{ window.shareTest.value.windows=[];window.shareTest.value.helperError="读取窗口列表失败"; });
    await refresh.click();
    await alert.filter({hasText:"读取窗口列表失败"}).waitFor();
    assert.equal(await body.locator(".computer-dialog__empty").count(),0);
    await page.evaluate(()=>{ window.shareTest.slow=true; });
    await refresh.click();
    await other.click();
    await page.waitForTimeout(760);
    assert.equal(await body.count(),0);
    console.log("PASS desktop-only preview, failed list and revoke, explicit install, unavailable events, fresh result beats old read, filtered windows, exit while reading");
  }
  if (run("settings-tour")) {
    const nav = page.locator(".prefs-dialog__nav-item");
    const panel = q(".prefs-dialog__page");
    const search = q(".prefs-search input");
    const failures = [];
    let keys;
    for (const [locale,style,scheme,width,height] of [
      ["zh","relaxed","light",1280,820], ["en","classic","dark",960,640],
      ["zh","classic","light",820,660], ["en","relaxed","dark",1120,720],
    ]) {
      await page.setViewportSize({width,height});
      await open("?scene=ref&ppage=settings&pstyle="+style+"&pscheme="+scheme+(locale==="en"?"&english":""));
      await search.waitFor();
      const titles = await nav.allInnerTexts();
      const searchTop = (await search.boundingBox()).y;
      const tag = [locale,style,scheme,width].join("-");
      const sections = [];
      for (const title of titles) {
        const item = page.getByRole("button",{name:title,exact:true}).and(nav);
        await item.click({timeout:4000});
        await item.and(page.locator('[aria-current="page"]')).waitFor({timeout:4000});
        await page.waitForTimeout(120);
        const key = await panel.getAttribute("data-section");
        sections.push(key);
        const metrics = await panel.evaluate(el => {
          const box = el.getBoundingClientRect();
          const descendants = [...el.querySelectorAll("button, [role=switch], input:not([type=hidden]), textarea, select")];
          const outside = descendants.filter(node => {
            const r=node.getBoundingClientRect();
            return r.width>2 && r.height>2 && (r.right>box.right+2 || r.left<box.left-2);
          }).map(n => n.tagName+"."+n.className+" "+(n.innerText||n.title||n.placeholder||"").slice(0,36));
          return {text:el.innerText.trim().slice(0,64).replace(/\s+/g," "),width:el.clientWidth,
            overflow:el.scrollWidth-el.clientWidth,outside:outside.slice(0,4)};
        });
        if (Math.abs((await search.boundingBox()).y - searchTop)>1 ||
            !await search.evaluate(el => {
              const box=el.getBoundingClientRect();
              return document.elementFromPoint(box.left+5,box.top+box.height/2)===el;
            })) failures.push({tag,key,issue:"search scrolled away"});
        await shot("settings-"+tag+"-"+key);
        await search.fill(title);
        const same = await item.count();
        const issues = [];
        if (!metrics.text) issues.push("empty");
        if (Math.abs((await search.boundingBox()).y - searchTop)>1) issues.push("search moved during filter");
        if (!same) issues.push("not found by page name");
        if (metrics.overflow>1 || metrics.outside.length) issues.push("outside panel");
        if (issues.length) failures.push({tag,key,title,issues,metrics});
        await search.fill("");
        if (!await item.evaluate(el => {
          const row=el.getBoundingClientRect(), list=el.closest("nav").getBoundingClientRect();
          return row.top >= list.top-1 && row.bottom <= list.bottom+1;
        })) failures.push({tag,key,issue:"filter reset lost active row"});
        console.log("      "+tag+" "+key+" "+title+" "+JSON.stringify(metrics));
      }
      assert(sections.length>=18);
      assert.equal(new Set(sections).size,sections.length);
      if (keys) assert.deepEqual(sections,keys);
      else keys = sections;
      await q(".prefs-return").click();
      await search.waitFor({state:"hidden"});
    }
    assert.deepEqual(failures,[]);
    console.log("PASS settings sections open by navigation, discoverable by label, controls within the page in both styles and locales");
  }
  if (run("settings-search")) {
    const input = q(".prefs-search input");
    // Hold the lazy import itself. The title bar is interactive long before
    // the navigation field exists on a cold start.
    const chunk = /\/components\/SettingsDialog\.tsx(\?|$)/;
    for (const moveAway of [false, true]) {
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      const hold = async route => { await pending; await route.continue(); };
      await page.route(chunk, hold);
      try {
        await open("?scene=ref&ppage=settings");
        await q(".prefs-pending").waitFor();
        assert.equal(await input.count(), 0);
        await press("Control+k");
        if (moveAway) await q(".settings-titlebar__return").focus();
        release();
        await input.waitFor({state:"visible"});
        assert(await focus(moveAway ? ".settings-titlebar__return" : ".prefs-search input"));
      } finally {
        release();
        await page.unroute(chunk, hold);
      }
    }
    assert(await q(".settings-workspace").isVisible());
    assert.equal(await page.locator(".project-dialog-backdrop:has(.prefs-dialog)").count(), 0);
    assert.equal(await q(".workspace-grid").getAttribute("aria-hidden"), "true");
    await q(".settings-titlebar__brand button").click();
    await input.waitFor({state:"hidden"});
    await press("Control+f");
    await input.waitFor({state:"visible"});
    assert(await focus(".prefs-search input"));
    await input.fill("select all");
    await press("Control+k");
    assert(await input.evaluate(el => el === document.activeElement));
    assert(await input.evaluate(el => el.selectionStart === 0 && el.selectionEnd === el.value.length));
    await input.fill("language");
    await page.locator(".prefs-search-results [role=option]").first().waitFor();
    await input.press("Enter");
    await page.locator('.prefs-dialog__page[data-section="general"] .prefs-search-target').waitFor();
    assert.equal(await page.locator('.prefs-search-target .prefs-row__title').innerText(), "语言");
    assert.equal(await page.locator('.prefs-search-target [role=radio]').first().evaluate(el => el === document.activeElement), true);
    await input.fill("dev server");
    await input.press("Enter");
    await page.locator('.prefs-dialog__page[data-section="browser"] .prefs-search-target').waitFor();
    assert.equal(await page.locator('.prefs-search-target .prefs-row__title').innerText(), "开发服务预览");
    await input.fill("服务");
    const opts = page.locator(".prefs-search-results [role=option]");
    assert((await opts.count()) >= 2);
    await input.press("ArrowDown");
    assert.equal(await opts.nth(1).getAttribute("aria-selected"), "true");
    await input.fill("qzx-no-setting");
    assert(await q(".prefs-nav-empty").isVisible());
    await input.press("Enter");
    assert(await q('.prefs-dialog__page[data-section="browser"]').isVisible());
    assert(await focus(".prefs-search input"));
    await input.fill("langauge");
    assert.equal(await q(".prefs-search-results .prefs-nav-group__title").innerText(), "近似匹配");
    assert.equal(await input.inputValue(), "langauge");
    await input.press("Enter");
    await q('.prefs-dialog__page[data-section="general"] .prefs-search-target').waitFor();
    const themeChoice = page.getByRole("radiogroup", {name:"界面明暗"}).locator('[aria-checked="true"]');
    const priorTheme = await themeChoice.innerText();
    await input.fill("深色 theme");
    await input.press("Enter");
    await page.waitForFunction(() => [...document.querySelectorAll(".prefs-search-target .prefs-row__title")]
      .some(row => row.textContent === "明暗"));
    assert.equal(await themeChoice.innerText(), priorTheme);
    await open("?scene=ref&ppage=settings&english");
    await input.fill("语言");
    await input.press("Enter");
    await page.locator('.prefs-dialog__page[data-section="general"] .prefs-search-target').waitFor();
    assert.equal(await page.locator('.prefs-search-target .prefs-row__title').innerText(), "Language");
    console.log("PASS settings search bilingual, location, focus and keyboard");
  }
  if (run("agents")) {
    // The settings tour ends in compact mode. This scenario exercises the
    // full-width Agent and model triggers; "welcome" covers the compact hub.
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&missing=1");
    const counts = () => page.evaluate(() => [window.scans, window.checks, window.installs]);
    const before = await counts();
    for(let i=0;i<3;i++) {
      await q(".composer-select--agent").click();
      assert(!/安装|检查|更新|Codex/.test(await q(".composer-menu--agent").innerText()));
      if (i === 0) await shot("agent-picker");
      const selected = await page.evaluate(() => document.activeElement.textContent);
      await press("ArrowDown");
      assert.notEqual(await page.evaluate(() => document.activeElement.textContent), selected);
      await press("Escape");
      assert(await focus(".composer-select--agent"));
    }
    assert.deepEqual(await counts(),before);
    await q(".composer-select--model").click();
    await q(".composer-menu__search input").waitFor();
    await press("Escape");
    assert(await focus(".composer-select--model"));
    await open("?scene=ref&ppage=settings&missing=1");
    await q(".prefs-search input").fill("安装");
    const settings = page.locator(".prefs-dialog__nav button").filter({hasText:"Agent 管理"}).first();
    await settings.click();
    const row = page.locator(".agent-admin__row").filter({hasText:"Codex CLI"}).first();
    await row.locator(".agent-admin__identity").click();
    await shot("agent-management");
    await row.locator(".agent-admin__primary").click();
    await q(".confirm-dialog .project-dialog__submit").click();
    await page.waitForFunction(() => !!window.finishInstall);
    await press("Escape");
    await q(".prefs-dialog").waitFor({state:"detached"});
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("marionette:open-settings", {detail:"agent-management"})));
    await row.getByRole("status").waitFor();
    await shot("agent-busy");
    await page.evaluate(() => window.finishInstall());
    await row.getByText("安装并验证成功").waitFor();
    assert.equal((await counts())[2],1);
    await row.getByText("检查环境").click();
    await row.locator(".agent-admin__report").waitFor();
    assert.equal((await counts())[1],1);
    await shot("agent-ready");
    console.log("PASS read-only selection, keyboard, settings search, install remount, diagnostics");
  }
  if (run("modal")) {
    await open("?scene=ref&ppage=settings");
    await page.getByText("添加来源").first().click();
    await page.getByText("自定义来源").first().click();
    await q(".custom-source-dialog").waitFor();
    for(let i=0;i<24;i++) {
      await press(i<12 ? "Tab" : "Shift+Tab");
      assert(await page.evaluate(() => !!document.activeElement.closest(".custom-source-dialog")));
    }
    await press("Escape");
    await q(".custom-source-dialog").waitFor({state:"detached"});
    assert.equal(await page.locator('[aria-modal=true]').count(),0);
    assert(await q(".settings-workspace").isVisible());
    assert(await page.evaluate(() => document.activeElement.textContent.includes("自定义来源") && document.activeElement.tagName==="BUTTON"));
    console.log("PASS nested focus and Escape");
  }
  if (run("budget")) {
    await page.setViewportSize({width:1280,height:820});
    for (const paused of [false,true]) {
      await open("?scene=ref&budget-test" + (paused?"&paused":""));
      await page.locator(".editor-tab__select").filter({hasText:"测试改成 vitest"}).first().click();
      const card=q(".event-card .worker-budget");
      const side=q("#context-agents .worker-budget");
      await side.waitFor();
      await page.mouse.move(1,1);
      assert.equal(await card.count(),0);
      assert((await side.innerText()).includes(paused ? "90/90" : "60/90"));
      if (paused) {
        await side.locator("summary").click();
        assert((await side.innerText()).includes("CONTRIBUTING"));
        assert.equal(await side.locator("button").count(),1);
      }
      await shot(paused?"budget-paused":"budget-warn");
      await q(".event-card .worker-budget__toggle").click();
      await card.waitFor();
      const decide=card.locator("button").nth(paused?0:1);
      await decide.evaluate(b=>{b.click();b.click()});
      await page.waitForTimeout(320);
      assert.equal(await decide.isDisabled(), true);
      assert.deepEqual(await page.evaluate(()=>window.budgetDecisions),[{
        taskId:"scene-delegate-vitest-readme",revision:paused?2:1,action:paused?"extend":"hold"
      }]);
    }
    console.log("PASS budget actions on parent card and rail, handoff review, double click");
  }
  if (run("workers")) {
    await open();
    await page.locator(".editor-tab__select").filter({hasText:"测试改成 vitest"}).first().click();
    await q(".event-card--subtask").waitFor();
    await page.mouse.move(1,1);
    await shot("workers");
    assert.equal(await page.locator(".subtask-card__progress").count(),1);
    assert.match(await q(".subtask-card__progress").innerText(), /1\/2.*README/);
    await q(".event-card--subtask.is-running .subtask-card__action").click();
    const reply = q(".subtask-card__reply input");
    await page.evaluate(()=>window.workerReject=true);
    await reply.fill("注意文档里的命令");
    await press("Enter");
    await q(".subtask-card__reply [role=alert]").waitFor();
    assert.equal(await reply.inputValue(),"注意文档里的命令");
    await shot("worker-error");
    await page.evaluate(()=>window.workerReject=false);
    await q(".subtask-card__reply button").click();
    await page.waitForFunction(()=>document.querySelector(".subtask-card__reply input")?.value==="");
    console.log("PASS parallel workers, accurate partial progress and preserved follow-up on failure");
  }
  if (run("dock-return")) {
    for (const style of ["relaxed","classic"]) {
      await page.setViewportSize({width:1320,height:800});
      await open("?scene=ref&rail-default&long-history&pstyle="+style+"&pscheme=light");
      const editor = q(".composer__editor"), list = q(".event-list");
      const draft = "先看这一段，保留草稿和选中的 Agent。";
      await editor.click();
      await press("Control+a");
      await page.keyboard.insertText(draft);
      await page.waitForTimeout(840);
      const pos=await list.boundingBox();
      await page.mouse.move(pos.x+pos.width/2,pos.y+pos.height/2);
      await page.mouse.wheel(0,-1800);
      await q(".scroll-to-bottom").waitFor();
      await page.waitForTimeout(600);
      const view=async()=>({
        draft:(await editor.innerText()).trim(),agent:(await q(".composer-select--agent").innerText()).trim(),
        row:await list.evaluate(el=>[Math.round(el.scrollTop),Math.round(el.scrollHeight),el.classList.contains("is-reading")]),
      });
      const held=await view();
      assert.equal(held.draft,draft);assert.ok(held.agent.length>0&&held.row[2]);
      const verify = async label=>{
        await editor.waitFor();
        await page.waitForTimeout(750);
        const next=await view();
        console.log("dock",style,label,held.row,next.row);
        assert.equal(next.draft,held.draft,label+" draft");
        assert.equal(next.agent,held.agent,label+" agent");
        assert(next.row[2]&&Math.abs(next.row[0]-held.row[0])<=2,label+" reading position");
      };
      await q(".app-dock__bottom > button:first-child").click();
      await q(".usage-page").waitFor();
      await shot("dock-usage-"+style);
      await press("Escape");
      await verify("usage");
      await q(".app-dock__bottom .engine-entry").click();
      await q(".engine-panel").waitFor();
      await shot("dock-engine-"+style);
      await press("Escape");
      await q(".engine-panel").waitFor({state:"hidden"});
      await verify("sharing");
      const policy=q(".composer-menu-anchor--mode .composer-mode-chip");
      const selection=await policy.innerText();
      await policy.click();
      await q(".composer-menu--mode").waitFor();
      assert.match(await q(".composer-menu--mode").innerText(),/默认权限|接受编辑|跳过权限/);
      await press("Escape");
      await q(".composer-menu--mode").waitFor({state:"hidden"});
      assert.equal(await policy.innerText(),selection);
      await verify("permission choices");
      await q(".app-dock__settings").click();
      await q(".settings-workspace").waitFor();
      await q(".prefs-search input").fill("安装");
      await page.locator(".prefs-dialog__nav button").filter({hasText:"Agent 管理"}).first().click();
      await q(".agent-admin__row").waitFor();
      await q(".prefs-return").click();
      await verify("agent settings");
      await shot("dock-return-"+style);
    }
    console.log("PASS both styles retain reading position, draft and agent after usage, sharing, permission choices and agent settings");
  }
  if (run("long")) {
    await open("?scene=ref&long-history");
    const list = q(".event-list");
    const gap = () => list.evaluate(n=>n.scrollHeight-n.clientHeight-n.scrollTop);
    await page.waitForTimeout(850);
    assert(await gap() < 6,"opens at latest");
    const pos = await list.boundingBox();
    await page.mouse.move(pos.x+pos.width/2,pos.y+pos.height/2);
    await page.mouse.wheel(0,-1800);
    await q(".scroll-to-bottom").waitFor();
    const delta = await gap();
    assert(delta > 600);
    await page.waitForTimeout(800);
    assert(await gap()>600);
    await shot("reading");
    await q(".scroll-to-bottom").click();
    await page.waitForFunction(()=>{const n=document.querySelector(".event-list");return n.scrollHeight-n.clientHeight-n.scrollTop<4;});
    const count = await list.locator(".event-card").count();
    assert(count < 200 && count > 0,"virtualized history: " + count);
    console.log("PASS 200 turns, reader holds position, jump to latest, " + count + " mounted cards");
  }
  if (run("jump")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&long-history&long-edit");
    const editor = q(".composer__editor");
    const input = q(".jump-bar input");
    const rail = q(".message-outline__rail");
    const rows = page.locator(".jump-list__row");
    const selected = q(".jump-list__row.is-active");
    const hasCursor = async () => {
      await page.waitForFunction(() => {
        const list = document.querySelector(".jump-list");
        const row = document.getElementById(document.activeElement?.getAttribute("aria-activedescendant"));
        if (!list || !row) return false;
        const r = row.getBoundingClientRect(), b = list.getBoundingClientRect();
        return r.top >= b.top-1 && r.bottom <= b.bottom+1;
      },null,{timeout:4000});
    };
    await editor.focus();
    await page.keyboard.insertText("这行还没写完");
    assert.equal(await rows.count(),0);
    await press("Control+Alt+j");
    await input.waitFor();
    assert(await rows.count()>=200);
    await hasCursor();
    await shot("jump-history");
    await press("Home");
    await hasCursor();
    assert.match(await selected.innerText(),/测试问题 0/);
    await press("ArrowUp");
    await hasCursor();
    await press("End");
    const stamp = await selected.locator("time").textContent();
    assert(stamp.includes(":"));
    await input.fill(stamp);
    assert(await rows.count()>0 && await rows.count()<200);
    await input.fill("测试问题 51");
    assert.equal(await rows.count(),1);
    await input.evaluate(el=>el.dispatchEvent(new KeyboardEvent("keydown",{bubbles:true,isComposing:true,key:"Enter"})));
    assert(await input.isVisible());
    await press("Enter");
    await input.waitFor({state:"detached"});
    const target = q(".is-locate-hit .event-card--user_message");
    await target.waitFor({timeout:3000});
    assert.match(await target.innerText(),/测试问题 51/);
    assert(await target.evaluate(el=>{
      const b=el.closest(".event-list").getBoundingClientRect(),r=el.getBoundingClientRect();
      return r.top>=b.top-1 && r.bottom<=b.bottom+1;
    }),"the actual prompt must be in view");
    assert(await focus(".composer__editor"));
    await rail.hover();
    const head = q(".message-outline__panel-head");
    await head.waitFor();
    await q(".message-outline__panel-foot").waitFor();
    assert.equal(await input.count(),0);
    assert.equal(await rows.last().locator(".message-outline__idx").textContent(),String(await rows.count()));
    assert(await focus(".composer__editor"));
    await shot("jump-history-preview");
    await head.click();
    await input.waitFor();
    assert(await focus(".jump-bar input"));
    await page.mouse.move(25,25);
    await page.waitForTimeout(260);
    await input.fill("没有这个问题");
    await q(".jump-list__empty").waitFor();
    await press("Escape");
    await input.waitFor({state:"detached"});
    assert(await focus(".composer__editor"));
    assert.equal(await editor.innerText(),"这行还没写完");
    await press("Control+Alt+j");
    await input.waitFor();
    await press("Control+f");
    await q(".find-bar input").waitFor();
    assert.equal(await input.count(),0);
    await press("Control+Alt+j");
    await input.waitFor();
    assert.equal(await page.locator(".find-bar input").count(),0);
    await q(".event-card--user_message:visible").first().click();
    await input.waitFor({state:"detached"});
    await open("?scene=ref&edit-message");
    await page.locator(".editor-tab__select").filter({hasText:"测试改成 vitest"}).first().click();
    await page.getByText("这条回复要保留直到确认。",{exact:true}).first().waitFor();
    await press("Control+Alt+j");
    await input.waitFor();
    assert.equal(await selected.locator(".jump-list__text").innerText(),"检查这个位置 [图片 #1] @opencode");
    assert(!(await selected.getAttribute("title")).includes("marionette_delegate_task"));
    console.log("PASS jump to virtualized prompts, filter by actual time, keyboard, hover, IME, focus and clean prompt previews");
  }
  if (run("long-edit")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&long-history&long-edit");
    const list = q(".event-list");
    await page.waitForTimeout(700);
    const last = list.locator(".event-card--user_message").filter({hasText:"测试问题 199"}).first();
    await last.locator(".event-card__edit").click();
    const draft = "这段修改要保留，稍后再回来。";
    const input = q(".event-card__edit-input");
    await input.fill(draft);
    await input.evaluate(el => el.setSelectionRange(2,6));
    const pos = await list.boundingBox();
    await page.mouse.move(pos.x+pos.width*.6,pos.y+pos.height*.6);
    await page.mouse.wheel(0,-12000);
    await input.waitFor({state:"detached"});
    const editor = q(".composer__editor");
    await editor.focus();
    await list.evaluate(n=>n.scrollTop=n.scrollHeight);
    await input.waitFor({state:"attached"});
    assert.equal(await input.inputValue(),draft,"row recycling must not erase edits");
    assert(await focus(".composer__editor"),"remount must not steal focus");
    await input.focus();
    assert.deepEqual(await input.evaluate(n=>[n.selectionStart,n.selectionEnd]),[2,6]);
    const tab = name=>page.locator(".editor-tab__select").filter({hasText:name}).first();
    await tab("测试改成 vitest").click();
    await input.waitFor({state:"hidden"});
    await tab("greet 中英文两版").click();
    await input.waitFor({state:"attached"});
    assert.equal(await input.inputValue(),draft,"switching tabs must keep an unsent edit");
    await input.focus();
    assert.deepEqual(await input.evaluate(n=>[n.selectionStart,n.selectionEnd]),[2,6]);
    await press("Escape");
    await last.locator(".event-card__edit").waitFor();
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    console.log("PASS editing across virtual history recycling, retained selection and no focus theft");
  }
  if (run("dialog")) {
    await open();
    const field = q(".composer__editor");
    await field.click();
    await page.keyboard.insertText("设置打开失败后，保留这段草稿。");
    const settings = () => page.evaluate(()=>window.dispatchEvent(new CustomEvent("marionette:open-settings",{detail:"agent-management"})));
    await page.evaluate(()=>window.deferSettings=true);
    await settings();
    await q(".prefs-pending[role=status]").waitFor();
    await page.evaluate(()=>window.rejectDialog());
    await q(".view-recovery.is-settings[role=alert]").waitFor();
    assert(await q(".view-recovery.is-settings button").isVisible());
    await shot("dialog-error");
    await press("Escape");
    await q(".view-recovery").waitFor({state:"detached"});
    assert.match(await field.innerText(),/保留这段草稿/);
    await page.evaluate(()=>window.deferSettings=false);
    await settings();
    await q(".agent-admin__tools").waitFor();
    await press("Escape");
    await q(".prefs-dialog").waitFor({state:"detached"});
    assert.match(await field.innerText(),/保留这段草稿/);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    console.log("PASS delayed settings, failed import and reopening preserve the draft");
  }
  if (run("recovery")) {
    await open();
    const field = q(".composer__editor");
    await field.click();
    await page.keyboard.insertText("待发送的内容");
    await page.evaluate(()=>window.failView());
    await q(".view-recovery.is-transcript").waitFor();
    await shot("recovery");
    assert(await q(".context-panel").isVisible());
    assert.match(await field.innerText(),/待发送的内容/);
    await q(".view-recovery button").click();
    await q(".activity-live__toggle").waitFor();
    assert.match(await field.innerText(),/待发送的内容/);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await page.evaluate(async()=>{
      const {showToast} = await import("/src/lib/toast.ts");
      showToast({text:"fixture failure",detail:"test error",tone:"error",duration:300});
    });
    await q(".toast").waitFor();
    await q(".toast").waitFor({state:"detached"});
    await q(".sidebar-footer__button.is-notify-on, .sidebar-footer__button.is-notify-off").click();
    await q(".prefs-errors summary").click();
    await page.getByText("test error",{exact:true}).first().waitFor();
    await shot("recent-errors");
    await q(".prefs-errors button").click();
    assert.equal(await page.locator(".prefs-errors").count(),0);
    console.log("PASS localized transcript recovery preserves editor without resending, transient error history");
  }
  if (run("settings")) {
    await page.setViewportSize({width:960,height:640});
    await open("?scene=ref&ppage=settings");
    const save = q(".model-library-dialog__footer .model-library-dialog__btn--primary");
    await q(".model-settings__model").waitFor();
    await shot("settings-small");
    assert(await save.isDisabled());
    assert.equal(await page.locator(".model-settings__model [role=switch]").count(),0);
    const clipped = () => page.locator(".model-library-dialog__dial-name, .model-library-dialog__dial-reset").evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1 || n.scrollHeight>n.clientHeight+1).map(n=>n.innerText));
    assert.deepEqual(await clipped(),[]);
    await page.locator(".model-library-dialog__source").filter({hasText:"DeepSeek"}).first().click();
    await shot("settings-source");
    await q(".model-library-dialog__model label").click();
    assert(await save.isEnabled());
    await q(".prefs-dialog__nav-item").click();
    await page.getByText("继续编辑",{exact:true}).first().waitFor();
    await shot("unsaved");
    await press("Escape");
    await page.getByText("继续编辑",{exact:true}).first().waitFor({state:"detached"});
    assert(await save.isEnabled());
    await page.evaluate(()=>window.rejectSave=true);
    await save.click();
    await page.getByText(/save refused/).first().waitFor();
    await shot("save-failed");
    assert(await save.isEnabled());
    await page.evaluate(()=>window.rejectSave=false);
    await save.click();
    assert(await save.isDisabled());
    await q(".prefs-dialog__nav-item").click();
    await q(".prefs-styles").waitFor();
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS narrow settings, read-only list, guarded navigation and save recovery");
  }
  if (run("locate")) {
    await open("?scene=ref&jump-fixture");
    const choose = async query => {
      await press("Control+k");
      await q(".command-palette input").fill(query);
      await q(".command-palette [data-key^='b:']").click();
      await q(".command-palette").waitFor({state:"hidden"});
    };
    await choose("最近");
    await q(".search-location").waitFor();
    await q(".is-locate-hit").getByText("要找的旧消息").waitFor({timeout:4000});
    assert.deepEqual(await page.evaluate(()=>window.readWindows),[[0,8]]);
    await shot("search-near");
    const draft = "切回后接着写";
    const editor = q(".composer__editor");
    const back = page.locator(".toast__action").filter({hasText:"返回原对话"});
    await editor.focus();
    await page.keyboard.insertText(draft);
    await choose("更远");
    await q(".search-location").waitFor();
    await q(".search-location button").click();
    await page.getByText("已取消定位。").first().waitFor();
    await back.click();
    await page.locator(".editor-tab.is-active").filter({hasText:"vitest"}).waitFor();
    await page.waitForTimeout(1100);
    assert.match(await editor.innerText(), /切回后接着写/);
    assert.equal(await page.locator(".search-location").count(),0);
    assert.deepEqual(await page.evaluate(()=>window.readWindows),[[0,8]]);
    assert.equal(await page.locator(".search-excerpt").count(),0);
    await choose("更远");
    await q(".search-excerpt article[aria-current]").getByText("要找的旧消息").waitFor({timeout:4000});
    assert.deepEqual(await page.evaluate(()=>window.readWindows),[[0,8],[99,11]]);
    assert.equal(await page.locator(".event-list .event-card--user_message").count(),1);
    await shot("search-excerpt");
    await press("Escape");
    await q(".search-excerpt").waitFor({state:"detached"});
    // The tail was loaded, but the disk index lagged behind the file.
    // Keep cancellation available during the second, read-only lookup.
    await page.evaluate(()=>{window.deferSearchPage=true;});
    await choose("旧位置");
    await page.waitForFunction(()=>typeof window.finishSearchPage==="function");
    await q(".search-location button").click({timeout:2500});
    await page.evaluate(()=>{window.deferSearchPage=false;window.finishSearchPage();});
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".is-locate-hit,.search-excerpt,.search-location").count(),0);
    await choose("消失");
    await page.getByText(/没能定位到这条消息/).first().waitFor({timeout:4000});
    assert.equal(await page.locator(".search-excerpt").count(),0);
    await open("?scene=ref&jump-fixture&paged-history&long-edit");
    const originList = q(".event-list");
    await originList.evaluate(el=>{el.scrollTop=142;});
    await page.waitForTimeout(350);
    await choose("最近");
    await q(".search-location").waitFor();
    await page.locator(".editor-tab__select").filter({hasText:"greet"}).first().click();
    await page.waitForTimeout(1150);
    assert.equal(await page.locator(".is-locate-hit,.search-excerpt,.search-location").count(),0);
    assert.deepEqual(await page.evaluate(()=>window.readWindows||[]),[]);
    await editor.focus();
    await page.keyboard.insertText(draft);
    await originList.evaluate(el=>{el.scrollTop=142;});
    await page.waitForTimeout(450);
    const sourceBefore = await originList.evaluate(el=>[el.scrollTop,el.scrollHeight,el.classList.contains("is-reading")]);
    console.log("Before changing conversations",JSON.stringify(sourceBefore));
    await page.evaluate(()=>window.failPage=true);
    await choose("最近");
    await page.getByText(/更早的消息没有读完/).first().waitFor({timeout:4000});
    assert.equal(await page.locator(".event-list__older-btn").count(),1);
    await back.click();
    await page.locator(".editor-tab.is-active").filter({hasText:"greet"}).waitFor();
    assert.match(await editor.innerText(), /切回后接着写/);
    await page.waitForTimeout(400);
    const sourceAfter = await originList.evaluate(el=>[el.scrollTop,el.scrollHeight,el.classList.contains("is-reading")]);
    console.log("Returned to the original conversation",JSON.stringify(sourceAfter));
    assert(sourceBefore[2] && sourceAfter[2] && Math.abs(sourceAfter[0]-sourceBefore[0])<=1.1);
    await page.evaluate(()=>window.failPage=false);
    await choose("最近");
    await q(".is-locate-hit").getByText("要找的旧消息").waitFor({timeout:4000});
    console.log("PASS search jumps wait for slow hydration, cancel through fallback, restore the source draft, handle stale ids and retry failed pages");
  }
  if (run("search")) {
    await open();
    await press("Control+k");
    const input = q(".command-palette input");
    await input.fill("@Mari");
    await q(".command-palette [data-key^='a:staff-']").waitFor();
    await input.dispatchEvent("keydown",{key:"Enter",code:"Enter",isComposing:true,bubbles:true});
    assert(await input.isVisible(),"IME confirmation must not open staff");
    await shot("staff-finder");
    await input.fill("较早查询");
    await page.waitForFunction(()=>!!window.resolveSearch);
    await input.fill("最新查询");
    await q(".command-palette__row [class$='__meta'] b").waitFor();
    await page.evaluate(()=>window.resolveSearch());
    await page.waitForTimeout(100);
    assert.match(await q(".command-palette__list").innerText(),/这是最新查询结果/);
    assert.doesNotMatch(await q(".command-palette__list").innerText(),/旧结果/);
    await input.fill("开始查找");
    await q(".command-palette__progress").getByText(/2 \/ 7/).waitFor();
    assert.equal(await q(".command-palette__row [class$='__meta'] b").innerText(),"开始查找");
    await input.fill("部分结果");
    await page.waitForFunction(()=>window.lastScan.aborted);
    await page.evaluate(()=>window.nextPage());
    await q(".command-palette__progress").waitFor();
    await page.evaluate(()=>window.nextPage());
    await q(".command-palette__error").waitFor();
    assert(await q(".command-palette [data-key^='b:']").isVisible());
    await page.evaluate(()=>window.failSearch=true);
    await input.fill("失败查询");
    assert.equal(await page.locator(".command-palette [data-key^='b:']").count(),0);
    await q(".command-palette__error").waitFor();
    await shot("search-error");
    await page.evaluate(()=>{window.failSearch=false;window.resolveSearch=null});
    await q(".command-palette__error button").click();
    assert(await focus(".command-palette input"));
    await page.waitForFunction(()=>!!window.resolveSearch);
    await page.evaluate(()=>window.resolveSearch());
    await q(".command-palette [data-key^='b:']").waitFor();
    assert.equal(await page.evaluate(()=>window.queries.filter(q=>q==="失败查询").length),2);
    await input.fill("@Mari");
    await press("Enter");
    await q(".command-palette").waitFor({state:"hidden"});
    await q(".staff-row.is-active, .staff-chat, .staff-session, .staff-row[aria-current=true]").waitFor({timeout:3000});
    console.log("PASS @staff discovery, IME, out-of-order search, failure recovery and keyboard navigation");
  }
  if (run("discover")) {
    await open();
    await press("Control+k");
    await q(".command-palette input").waitFor();
    await shot("palette");
    assert(await q(".command-palette__group [data-key]").evaluate(el=>el.dataset.key.startsWith("s:")));
    await q(".command-palette input").fill("依赖");
    await page.getByText("Agent 管理",{exact:true}).first().waitFor();
    await press("Escape");
    await q(".composer__editor").click();
    await page.keyboard.insertText("@");
    const picker = q(".composer-mention");
    await picker.waitFor();
    await shot("delegate");
    assert.equal(await q(".composer-mention__switch button").getAttribute("aria-pressed"),"true");
    await press("Shift+Tab");
    await shot("reference");
    assert.equal(await q(".composer-mention__switch button:nth-child(2)").getAttribute("aria-pressed"),"true");
    await press("Shift+Tab");
    await press("Enter");
    await q(".composer-inline-pill").waitFor();
    await page.keyboard.insertText(" 核对这次改动，确认改动范围。");
    await shot("assigned");
    await q(".composer-select--model").click();
    await shot("models");
    await press("Escape");
    await open("?scene=ref&ppage=ask");
    await q(".ask-card").waitFor();
    await shot("ask");
    assert.equal(await page.locator(".ask-card__attach-hint:visible").count(),0);
    await open("?scene=ref&ppage=memo");
    await q(".rail-owner").waitFor();
    await shot("memo");
    await page.setViewportSize({width:960,height:640});
    await open("?scene=ref&ppage=settings");
    await shot("settings-small");
    console.log("PASS recent sessions, command synonyms, @ switching, delegation pill, questions and rail context");
  }
  if (run("prompt-race")) {
    await open("?scene=ref&test-prompts");
    await page.waitForFunction(()=>window.promptTest);
    await page.evaluate(async () => {
      const settle = () => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const replies = [];
      window.holdReply = id => new Promise(resolve=>replies.push({id,resolve}));
      for(const [group,set,send,value] of [
        ["permissions","setPermissionPrompt","handlePermissionChoose","reject"],
        ["questions","setAskPrompt","handleAskDecline",undefined],
        ["plans","setPlanApproval","handlePlanApproval","abandon"],
      ]) {
        const card = name => ({sessionId:"prompt-fixture",requestId:group+name,title:name,planMarkdown:"Plan",options:[],questions:[]});
        const a = card("A"), b = card("B");
        const head = () => window.promptTest[group][0];
        const answer = prompt => group==="permissions" ? window.promptTest[send](value) : window.promptTest[send](prompt,value);
        window.promptTest[set](a);
        await settle();
        const old = answer(a);
        void answer(a);
        await settle();
        if (!head()?.busy || replies.length!==1 || replies[0].id!==a.requestId) throw Error("duplicate submit "+group);
        window.promptTest[set](b);
        await settle();
        if (head()?.busy || head()?.prompt!==b) throw Error("new card disabled "+group);
        const current = answer(b);
        replies.shift().resolve();
        await old;
        await settle();
        if (!head()?.busy || head()?.prompt!==b || replies[0]?.id!==b.requestId) throw Error("late callback removed current "+group);
        replies.shift().resolve();
        await current;
        await settle();
        if (head() || replies.length) throw Error("did not settle "+group);
        // A duplicate delivery, another tab, and a third pending request in A.
        const c = {...card("C"),sessionId:"other-session"};
        window.promptTest[set](a);
        window.promptTest[set]({...a});
        window.promptTest[set](c);
        window.promptTest[set](b);
        await settle();
        if (head()?.prompt!==a || window.promptTest[group].length!==3) throw Error("bad queue "+group);
        window.promptTest.prioritizePrompt(c.sessionId, c.requestId);
        await settle();
        if (head()?.prompt!==c) throw Error("notice did not switch to requested prompt "+group);
        window.promptTest.prioritizePrompt(a.sessionId, a.requestId);
        window.promptTest.dismissPrompts(b.sessionId,b.requestId);
        await settle();
        if (head()?.prompt!==a || window.promptTest[group].length!==2) throw Error("wrong timeout "+group);
        window.promptTest.dismissPrompts(a.sessionId);
        await settle();
        if (head()?.prompt!==c || window.promptTest[group].length!==1) throw Error("other tab cleared "+group);
        window.promptTest.dismissPrompts(c.sessionId);
        await settle();
      }
    });
    console.log("PASS same-frame double submit, out-of-order replies, duplicate prompts, timeout and session exit for all three kinds");
  }
  if (run("prompt-files")) {
    await open("?scene=ref&test-prompts");
    await page.waitForFunction(()=>window.testFollowUps);
    await page.evaluate(async()=>{
      const {queue,flush,forget}=window.testFollowUps;
      const posted=[], pending=[];
      const sleep=()=>new Promise(resolve=>setTimeout(resolve,35));
      window.queueSend=(sid,text,files)=>new Promise((resolve,reject)=>{
        posted.push([sid,text,files].join("/")); pending.push({resolve,reject});
      });
      const attach=(sid,key)=>queue(sid,{kind:"question-attachments",text:key,paths:[key+".txt"]});
      const check=expected=>{
        if(posted.join(" ")!==expected)throw Error("expected "+expected+" got "+posted.join(" "));
      };
      attach("a","first");
      const onSubmit=flush("a");
      const onComplete=flush("a");
      attach("a","second");
      attach("b","other");
      const independent=flush("b");
      await sleep();
      check("a/first/first.txt b/other/other.txt");
      pending.pop().resolve();
      await independent;
      pending.shift().resolve();
      await sleep();
      check("a/first/first.txt b/other/other.txt a/second/second.txt");
      pending.shift().resolve();
      await Promise.all([onSubmit,onComplete]);
      if(await flush("a")!==0)throw Error("duplicate still queued");
      posted.length=0;
      attach("a","old");
      const old=flush("a").catch(()=>{});
      await sleep();
      forget("a");
      attach("a","new");
      pending.shift().reject(Error("previous owner stopped"));
      await old;
      const next=flush("a");
      await sleep();
      check("a/old/old.txt a/new/new.txt");
      pending.shift().resolve();
      await next;
      posted.length=0;
      attach("a","queued");
      const denied=flush("a").catch(()=>{});
      const retry=flush("a");
      await sleep();
      check("a/queued/queued.txt");
      pending.shift().reject(Error("turn is still active"));
      await denied;
      await sleep();
      check("a/queued/queued.txt a/queued/queued.txt");
      pending.shift().resolve();
      await retry;
    });
    console.log("PASS attachment sends serialized by session, concurrent completion, independent chat, stale error and boundary retry");
  }
  if (run("prompt-drafts")) {
    await page.setViewportSize({width:1280,height:850});
    await open("?scene=ref&test-prompts&ppage=ask");
    await q(".ask-card").waitFor();
    const switchBack = async target => {
      await q('.editor-tab[data-tab-id="scene-session-vitest"] .editor-tab__select').click();
      await target.waitFor({state:"hidden", timeout:3000});
      await press("Escape");
      await q('.editor-tab[data-tab-id="scene-session-greet-en-zh"] .editor-tab__select').click();
      await target.waitFor({timeout:4000});
    };
    await page.evaluate(()=>{
      window.answered=[];
      window.pickedAnswerFiles=["D:/Fixture/校对 01.md","D:/Fixture/校对 01.md"];
      window.holdReply=async () => { if(window.answered.length===1) throw new Error("simulated answer failure"); };
    });
    const input=q(".ask-card__other input").first();
    await input.fill("保留光标两边的空隙");
    await input.press("Escape");
    assert.deepEqual(await page.evaluate(()=>window.answered),[],"Escape while typing must not decline a question");
    await q(".ask-card__attach-add").click();
    await q(".ask-card__attach-item").waitFor();
    await switchBack(input);
    assert.equal(await input.inputValue(),"保留光标两边的空隙");
    assert.equal(await q(".ask-card__attach-item").count(),1);
    await q(".ask-card__btn--primary").click();
    await q(".event-card--ask_prompt [role=alert]").waitFor({timeout:3500});
    assert.equal(await q(".ask-card__attach-item").count(),1);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await shot("answer-draft");
    await q(".ask-card__btn--primary").click();
    await page.waitForFunction(()=>window.sent.length>0);
    const receipt=await page.evaluate(()=>({answers:window.answered,sent:window.sent,files:window.sentFiles}));
    assert.equal(receipt.answers.length,2);
    assert.deepEqual(receipt.answers[0],receipt.answers[1]);
    assert.equal(receipt.answers[0].answers[0].typed,"保留光标两边的空隙");
    assert(!JSON.stringify(receipt.answers).includes("01.md"));
    assert.deepEqual(receipt.sent,["scene-session-greet-en-zh"]);
    assert.deepEqual(receipt.files,["D:/Fixture/校对 01.md"]);
    await open("?scene=ref&test-prompts&ppage=plan");
    const modify=q(".plan-approval-card__btn--ghost");
    await modify.waitFor();
    await modify.click();
    const edit=q(".plan-approval-card__textarea");
    await edit.fill("先确认第二个里程碑。");
    await page.evaluate(()=>{ window.planCalls=[]; window.holdReply=id => window.planCalls.push(id); });
    await edit.press("Escape");
    assert.deepEqual(await page.evaluate(()=>window.planCalls),[],"Escape while typing must not abandon a plan");
    await switchBack(edit);
    assert.equal(await edit.inputValue(),"先确认第二个里程碑。");
    await shot("plan-draft");
    console.log("PASS typed answer, single file and plan feedback through tab switches, Escape in other tab leaves them alone, only one accepted follow-up");
  }
  if (run("prompt-escape")) {
    await open("?scene=ref&test-prompts&ppage=plan");
    await q(".plan-approval-card").waitFor();
    for (const explicitRefusal of [false, true]) {
      await page.evaluate(explicit => {
        const cards=window.promptTest;
        const current=cards.plans[0].prompt;
        const options=[
          {kind:"reject_always",optionId:"persistent",name:"永久拒绝"},
          {kind:"allow_once",optionId:"grant",name:"Cancel / 取消"},
        ];
        if (explicit) options.unshift({kind:"reject_once", optionId:"this-time", name:"仅拒绝本次"});
        cards.dismissPrompts(current.sessionId,current.requestId);
        cards.setPlanApproval({...current,permissionOptions:options});
      },explicitRefusal);
      const label=explicitRefusal?"仅拒绝本次":"Cancel / 取消";
      await page.locator(".plan-approval-card__btn").filter({hasText:label}).first().waitFor({timeout:3000});
      await page.evaluate(()=>document.activeElement?.blur());
      await press("Escape");
      await page.waitForTimeout(150);
      assert.deepEqual(await page.evaluate(()=>window.approvals),explicitRefusal?["this-time"]:[]);
    }
    console.log("PASS plan Escape uses explicit one-time refusal only, ignores labels and permanent actions");
  }
  if (run("prompt-retry")) {
    await page.setViewportSize({width:1130,height:740});
    for (const [type,button,alert] of [
      ["perm",".permission-dialog__actions button:first-child",".permission-dialog [role=alert]"],
      ["ask",".ask-card__btn--primary",".event-card--ask_prompt [role=alert]"],
      ["plan",".plan-approval-card__btn--danger",".plan-approval-card [role=alert]"],
    ]) {
      await open("?scene=ref&test-prompts&ppage="+type);
      await q(button).first().waitFor();
      await page.evaluate(()=>{
        window.submissions=[];
        window.holdReply=async id=>{
          window.submissions.push(id);
          if(window.submissions.length===1) throw new Error("fixture offline");
        };
      });
      if(type==="ask") await q(".ask-card__option").first().click();
      await q(button).first().click();
      await q(alert).waitFor({timeout:4500});
      if(type==="ask") assert(await q(".ask-card__option.is-selected").count());
      assert(await q(button).first().isEnabled());
      await shot("retry-"+type);
      await q(button).first().click();
      await q(alert).waitFor({state:"hidden",timeout:4500});
      await q(button).first().waitFor({state:"hidden",timeout:4500});
      const calls=await page.evaluate(()=>window.submissions);
      assert(calls.length===2 && calls[0] && calls[0]===calls[1],type+" retry must go to the same request");
    }
    console.log("PASS failed permission, question and plan remain visible, keep their selection and retry to the same request");
  }
  if (run("permissions")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&ppage=perm");
    await q(".permission-dialog").waitFor();
    assert(await focus(".permission-dialog"));
    assert.match(await q(".permission-dialog__source").innerText(),/greet/);
    await shot("permission");
    await press("Enter");
    assert.deepEqual(await page.evaluate(()=>window.approvals),[]);
    for (let i=0;i<6;i++) {
      await press("Tab");
      assert(await focus(".permission-dialog button"));
    }
    await press("Escape");
    await q(".permission-dialog").waitFor({state:"hidden"});
    assert.deepEqual(await page.evaluate(()=>window.approvals),["reject"]);
    await open("?scene=ref&ppage=perm&no-reject");
    await q(".permission-dialog").waitFor();
    assert.equal(await page.locator(".permission-dialog button").count(),2);
    await press("Escape");
    await page.waitForTimeout(120);
    assert.deepEqual(await page.evaluate(()=>window.approvals),[]);
    assert(await q(".permission-dialog").isVisible());
    console.log("PASS permission identity, focus trap and no implicit grant");
  }
  if (run("pending-delivery")) {
    const key = "marionette-send-queue-v2:scene-session-greet-en-zh";
    const data = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)),key);
    const action = q(".queued-strip__action");
    for (const problem of ["reject","preflight","timeout","reload"]) {
      await open("?scene=ref&long-edit&pending-delivery&test=" + problem);
      await action.waitFor();
      await page.evaluate(mode => {
        window.rejectSend = mode;
        if (mode === "preflight") window.holdReason = "图片 #1 读取失败";
      }, problem);
      const replies = await page.locator(".event-card--assistant_message").count();
      await action.click();
      await page.waitForFunction(()=>!!window.rejectNow);
      const inFlight = await data();
      assert.equal(inFlight.sending.id,"outgoing");
      assert.equal(inFlight.pending.length,0);
      if (problem === "reload") {
        await page.reload({ waitUntil:"domcontentloaded" });
        await q(".app-shell").waitFor();
      } else await page.evaluate(()=>window.rejectNow());
      const uncertain = problem === "timeout" || problem === "reload";
      await q('[data-hold="'+(uncertain ? "uncertain" : "failed")+'"]').waitFor();
      const copy = await data();
      assert(!copy.sending);
      assert.equal(copy.pending.length,1);
      assert.equal(copy.pending[0].composed,"重新计算前请核对这些数字");
      if (problem === "preflight") {
        await q(".toast.is-error").waitFor();
        assert.equal(await page.locator(".event-card--assistant_message").count(), replies);
        assert.equal(await page.locator(".event-card--user_message").filter({hasText:copy.pending[0].composed}).count(),0);
      }
      assert.equal(await page.evaluate(()=>window.sent.length),problem==="reload"?0:1);
      await page.evaluate(()=>{window.rejectSend=false;window.sent=[];});
      if (uncertain) {
        await action.click();
        await q(".confirm-dialog").waitFor();
        await shot("queue-check");
        await press("Escape");
        await q(".confirm-dialog").waitFor({state:"hidden"});
        assert.equal(await page.evaluate(()=>window.sent.length),0);
        await action.click();
        await q(".confirm-dialog .project-dialog__submit").click();
      } else await action.click();
      await page.waitForFunction(()=>window.sent.length===1);
      await page.waitForFunction(k=>!localStorage.getItem(k), key);
      await q(".queued-strip").waitFor({state:"detached"});
      assert.equal(await page.evaluate(()=>window.sent.length),1);
    }
    console.log("PASS delivery survives refusal, lost acknowledgement and reload, explicit resend only");
  }
  if (run("pending-restore")) {
    await open("?scene=ref&long-edit&pending-restore");
    const key = "marionette-send-queue-v2:scene-session-greet-en-zh";
    const data = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)),key);
    const rows = page.locator(".queued-strip__row");
    assert.equal(await rows.count(),3);
    const stored = await data();
    assert.equal(stored.pending[0].relay.wire,"[routed] signed-off");
    assert.equal(stored.pending[0].composerSnap.reviewRoute.model.id,"other-model");
    assert.equal(stored.pending[1].paused,"expired");
    assert.equal(stored.scheduled.length,1);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await rows.first().locator(".queued-strip__action").click();
    await page.locator(".toast").filter({hasText:"重新选择"}).first().waitFor();
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    assert.equal((await data()).pending.length,1);
    await q(".composer__editor").focus();
    await page.keyboard.insertText("这次请只跑一个用例");
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length===1);
    assert.match(await page.evaluate(()=>window.lastSend.text), /请只跑一个用例/);
    assert.equal((await data()).pending[0].paused,"expired");
    assert.equal((await data()).scheduled.length,1);
    console.log("PASS legacy queue migration, expired items stay paused and changed reviewer never receives the quote");
  }
  if (run("pending")) {
    await page.setViewportSize({width:1280,height:820});
    await open();
    const editor = q(".composer__editor");
    const data = () => page.evaluate(() => JSON.parse(localStorage.getItem("marionette-send-queue-v2:scene-session-greet-en-zh")));
    const add = async (text, scheduled=true) => {
      await editor.focus();
      if (text) await page.keyboard.insertText(text);
      await q(".send-button--options").click();
      if (scheduled) await q(".composer-menu__schedule button").click();
      else await page.locator(".composer-menu--send .composer-menu__queue-row").last().click();
      await q(".composer-menu--send").waitFor({state:"hidden"});
      await page.waitForTimeout(170);
    };
    await add("请核对 D:/outside/demo.txt ");
    await q(".path-grant").waitFor();
    await press("Escape");
    await q(".path-grant").waitFor({state:"hidden"});
    assert.match(await editor.innerText(), /outside/);
    assert.equal(await data(),null);
    await editor.focus();
    await press("Control+a");
    await press("Backspace");
    await page.evaluate(()=>window.outboxFull=true);
    await add("汇总剩余的改动");
    assert.match(await editor.innerText(), /汇总/);
    assert.equal(await data(),null);
    await page.evaluate(()=>window.outboxFull=false);
    await add("");
    await q(".queued-strip").waitFor();
    assert.equal((await data()).scheduled.length,1);
    await add("再看看多语言排版",true);
    await add("先检查已有的 3 个测试用例",false);
    await add("最后列出可以合并的变更",false);
    const saved = await data();
    for (const item of [...saved.pending,...saved.scheduled]) {
      assert.equal(item.retryDraft?.text,item.composed,"Each queued prompt keeps its editable draft");
    }
    const rows = page.locator(".queued-strip__row");
    assert.equal(await rows.count(),4);
    await rows.nth(1).locator(".queued-strip__preview").focus();
    await press("Alt+ArrowUp");
    await page.waitForTimeout(80);
    assert.match((await data()).pending[0].composed,/最后/);
    assert(await focus(".queued-strip__row:first-child .queued-strip__preview"));
    await rows.nth(3).locator(".queued-strip__remove").click();
    assert.equal((await data()).scheduled.length,1);
    assert.match((await data()).scheduled[0].composed,/汇总/);
    await page.locator(".toast button").filter({hasText:"撤销"}).last().click();
    assert.equal((await data()).scheduled.length,2);
    await rows.nth(2).locator(".queued-strip__preview").click();
    assert.match(await rows.nth(2).innerText(),/opus-5.5/i);
    await page.keyboard.press("Escape");
    assert.equal(await rows.nth(2).locator(".queued-strip__preview").getAttribute("aria-expanded"),"false");
    await page.waitForTimeout(500);
    assert(!await page.locator(".toast.is-error").count());
    assert(!await page.locator(".rail-bg:has-text('greet')").count());
    await shot("pending");
    for (const width of [1280,960]) {
      await page.setViewportSize({width,height:660});
      await page.waitForTimeout(300);
      assert(await q(".queued-strip").evaluate(el => el.clientWidth >= el.scrollWidth &&
        el.getBoundingClientRect().y >= document.querySelector(".event-list").getBoundingClientRect().bottom - 2),
        "the waiting list fits without covering the conversation");
    }
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await q(".queued-strip__head button").click();
    await q(".queued-strip__head button").click();
    await q(".queued-strip").waitFor({state:"detached"});
    assert.equal(await data(),null);
    console.log("PASS waiting and scheduled messages, path grant, failed save, keyboard reorder, cancel and undo");
  }
  if (run("delay")) {
    await page.setViewportSize({width:1280,height:820});
    await open();
    const field = q(".composer__editor");
    await field.click();
    await page.keyboard.insertText("请核对 D:/outside/demo.txt ");
    for (const delay of [80,500,2000,10000]) {
      await page.evaluate(value=>{window.delayPaths=value;window.pathCalls=0;},delay);
      await field.focus();
      await press("Control+Enter");
      if (delay >= 500) {
        await press("Control+Enter");
        assert.equal(await q(".send-button--send").getAttribute("aria-busy"),"true");
        assert(await q(".send-button--send").isDisabled());
      }
      if (delay>=2000) {
        await q(".composer__submitting").waitFor();
        if (delay===10000) {
          await page.getByText(/无需重复发送/).first().waitFor();
          await shot("delayed");
        }
      } else {
        assert.equal(await page.locator(".composer__submitting").count(),0);
      }
      await q(".path-grant").waitFor({timeout:12000});
      await press("Escape");
      await q(".path-grant").waitFor({state:"detached"});
      await q('.send-button--send[aria-busy="false"]').waitFor();
      assert.equal(await page.evaluate(()=>window.pathCalls),1);
      assert.equal(await page.locator(".composer__submitting").count(),0);
      assert.match(await field.innerText(), /outside/);
    }
    console.log("PASS 80ms, 500ms, 2s, 10s path checks, no duplicate submission, status cleared");
  }
  if (run("grant")) {
    await open();
    const field = q(".composer__editor");
    await field.click();
    await page.keyboard.insertText("请核对 D:/outside/demo.txt ");
    await field.evaluate(el => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([1,2,3])],"capture.png",{type:"image/png"}));
      el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:dt}));
    });
    await q(".composer-image").waitFor();
    await page.waitForTimeout(350);
    const raw = () => page.evaluate(()=>localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("marionette-composer-draft:"))));
    const initial = await raw();
    assert.equal(JSON.parse(initial).images.length,1);
    await press("Control+Enter");
    await q(".path-grant").waitFor();
    await shot("grant");
    await press("Escape");
    await q(".path-grant").waitFor({state:"hidden"});
    assert.equal(await raw(),initial);
    assert(await q(".composer-image").isVisible());
    assert.equal(await page.evaluate(()=>window.grants),0);
    await page.evaluate(()=>window.rejectGrant=true);
    await field.focus();
    await press("Control+Enter");
    await q(".path-grant .project-dialog__submit").click();
    await q(".path-grant").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    assert.equal(await raw(),initial);
    assert.equal(await page.evaluate(()=>window.grants),1);
    console.log("PASS grant cancellation and failure preserve the original text and attachments");
  }
  if (run("stop")) {
    for (const suffix of ["?scene=ref","?scene=ref&pstyle=classic&english=1"]) {
      await page.setViewportSize({width:1280,height:760});
      await open(suffix);
      const editor = q(".composer__editor");
      await editor.focus();
      await page.keyboard.insertText("先保留这条草稿");
      const stop = q(".send-button--stop");
      await stop.waitFor();
      for (const width of [1550,1280,1070,960]) {
        await page.setViewportSize({width,height:720});
        await page.waitForTimeout(120);
        const hit = await page.locator(".composer .send-button:visible").evaluateAll(buttons=>buttons.every(btn=>{
          const box=btn.getBoundingClientRect();
          return btn.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
        }));
        assert(hit,"all busy controls should be clickable at " + width);
        if(width===1280 && !suffix.includes("english")) await shot("stop-and-keep");
      }
      await q(".send-button--options").click();
      await q(".composer-menu--send .composer-menu__queue-row").waitFor();
      await press("Escape");
      await q(".composer-menu--send").waitFor({ state:"hidden" });
      await stop.click();
      await stop.waitFor({state:"hidden"});
      assert.match(await editor.innerText(),/先保留这条草稿/);
      assert(await focus(".composer__editor"));
      assert.equal(await page.evaluate(()=>window.sent.length),0);
    }
    const checks = await page.evaluate(async () => {
      const {composerBuffer,rememberSubmittedDraft,returnSubmittedDraft} = await import("/src/lib/composerBuffer.ts");
      const {readStoredDraft} = await import("/src/lib/promptDraft.ts");
      const results=[];
      for (const test of ["empty","changed","pending","storage-full","other-view","wrong-message"]) {
        const id="stop-"+test;
        const buffer=composerBuffer(id);
        const off=buffer.subscribe(()=>{});
        const event={type:"user_message",text:"[internal metadata]",createdAt:"now"};
        buffer.setText("review C:/qa/file.md");
        buffer.droppedPaths.add("C:/qa/file.md");
        const finish=buffer.beginSend(false);
        rememberSubmittedDraft(id,event);
        finish(true);
        if(test==="changed")buffer.setText("next draft");
        if(test==="pending")buffer.beginPaste();
        if(test==="storage-full")window.storageFull=true;
        if(test==="other-view"){
          const {writeStoredDraft}=await import("/src/lib/promptDraft.ts");
          writeStoredDraft(id,{text:"already there"});
        }
        const ok=returnSubmittedDraft(id,{...event,index:0,createdAt:test==="wrong-message"?"later":"now"});
        window.storageFull=false;
        const stored=readStoredDraft(id);
        results.push([test,ok,buffer.snapshot().message.text,stored?.text,stored?.filePaths?.[0]]);
        off();
      }
      return results;
    });
    assert.deepEqual(checks[0],["empty",true,"review C:/qa/file.md","review C:/qa/file.md","C:/qa/file.md"]);
    assert(checks.slice(1).every(row=>row[1]===false));
    assert.equal(checks[1][2],"next draft");
    assert.equal(checks[4][3],"already there");
    console.log("PASS stop without resending, draft recovery, pending paste and concurrent writes");
  }
  if (run("review")) {
    await open();
    const share = q(".event-card__share");
    await page.evaluate(async () => {
      const {cacheAgentCapabilities} = await import("/src/lib/capabilityCache.ts");
      const {recordLastUsedDefaults} = await import("/src/lib/recentModels.ts");
      cacheAgentCapabilities("codex", { models: [
        {id:"local/first",label:"标准版"},
        {id:"local/expert",label:"深度复核"},
        {id:"local/long",label:"特长文本校对"}], currentModel:"local/first" }, {handshake:true});
      recordLastUsedDefaults("codex", {modelId:"local/first",modeId:"full-access"});
    });
    await share.click();
    const find = q(".send-to-menu input");
    await find.waitFor();
    assert(await focus(".send-to-menu input"));
    await q(".send-to-menu__title button").click();
    await q(".send-to-menu__models").waitFor();
    await shot("review-agents");
    const row = page.locator(".send-to-menu__row").filter({hasText:"Codex"}).first();
    await row.locator(".send-to-menu__main").focus();
    await press("ArrowRight");
    assert(await focus(".send-to-menu input"));
    assert.equal(await page.locator(".send-to-menu__main").count(),3);
    await find.fill("no-such-model");
    await press("Enter");
    assert.equal(await page.locator(".send-to-menu__main").count(),0);
    await find.fill("深度");
    await shot("review-models");
    await press("Enter");
    assert(await focus(".send-to-menu__main"));
    await press("Escape");
    await q(".send-to-menu__models").waitFor();
    await find.fill("local/long");
    assert.match(await q(".send-to-menu__main").innerText(), /特长文本/);
    await press("ArrowDown");
    await press("Tab");
    assert(await focus(".send-to-menu *"));
    await press("Escape");
    await q(".send-to-menu").waitFor({state:"hidden"});
    assert(await focus(".event-card__share"), "focus should return to the originating message");
    assert.deepEqual(await page.evaluate(()=>[window.sent.length,window.created.length]),[0,0]);
    console.log("PASS review picker, named-model search, keyboard navigation and cancellation");
  }
  if (run("review-route")) {
    await page.setViewportSize({width:1330,height:820});
    for (const outcome of ["cancel","drift","reject","replace"]) {
      await open("?scene=ref&review-route");
      await page.evaluate(async kind => {
        window.review = {
          log:[], reads:0, delay:kind==="cancel", drift:kind==="drift",
          restart:kind==="reject"||kind==="replace"?kind:null,
          caps:{ currentModel:"native", models:[{id:"native",label:"Model"}],
            currentMode:"ordinary",modes:[{id:"read-only",label:"Read Only"}],modeConfigId:"mode",
            effortOptions:[],speedOptions:[],permissionOptions:[] },
        };
        const { getBridgeModels, invalidateBridgeModels } = await import("/src/lib/bridge.ts");
        invalidateBridgeModels("codex");
        await getBridgeModels("codex");
      },outcome);
      const before = await page.locator(".composer__editor").count();
      await q(".event-card__share").click();
      await q(".send-to-menu__title button").click();
      const row = page.locator(".send-to-menu__row").filter({hasText:"Codex"}).first();
      await row.locator(".send-to-menu__models").click();
      assert.equal(await page.evaluate(()=>window.review.reads),1,"opening a review must not restart discovery");
      await q(".send-to-menu input").fill("opencode-go/deepseek");
      await q(".send-to-menu__main").click();
      const log = () => page.evaluate(()=>window.review.log);
      if (outcome==="cancel") {
        await q(".toast button:has-text('取消')").click();
        await page.evaluate(()=>window.review.finish());
        await page.waitForFunction(()=>window.review.log.includes("discard"));
        assert.equal(await page.locator(".composer__editor").count(),before);
        assert.deepEqual(await log(),["create","bind","start","unbind","discard"]);
      } else {
        await page.waitForFunction(()=>document.querySelector(".relay-receipt.is-accepted,.relay-receipt.is-failed"))
          .catch(async error => {
            await shot("receipt-missing");
            console.error("receipt",outcome,await log(),await page.locator(".relay-receipt, .view-recovery, .toast").allTextContents());
            throw error;
          });
        const events = await log();
        assert.deepEqual(events.slice(0,3),["create","bind","start"]);
        if (outcome==="replace") {
          assert(events.includes("exit") && events.slice(events.indexOf("exit")+1).includes("read-only"));
          assert.equal(events.filter(s=>s==="dispatch").length,1);
          assert(await q(".relay-receipt.is-accepted").isVisible());
          await shot("review-split");
        } else {
          assert(!events.includes("dispatch"), events.join(" → "));
          const receipt = q(".relay-receipt.is-failed");
          assert(await receipt.isVisible());
          assert.match(await receipt.innerText(), outcome === "drift" ? /重新选择/ : /权限模式/);
          assert.equal(await receipt.getByText("重试").count(), outcome === "drift" ? 0 : 1);
          assert.equal(await page.locator(".link-relay").count(),0,"an undelivered quote must not be replayed from history");
          await page.evaluate(async () => (await import("/src/lib/i18n.ts")).applyLocale("en"));
          await page.waitForFunction(() => /recipient again|permission mode/i.test(document.querySelector(".relay-receipt")?.innerText ?? ""));
          assert.equal(await receipt.getByText("Retry").count(), outcome === "drift" ? 0 : 1);
        }
      }
    }
    console.log("PASS review cancel, changed binding, rejected mode and pre-prompt reconfiguration after process loss");
  }
  if (run("relay")) {
    await open("?scene=ref&queue=1");
    await q(".shelf-search__hint").click();
    await q(".command-palette").waitFor();
    await press("Escape");
    await q(".command-palette").waitFor({state:"hidden"});
    const choose = async (pattern, inspect=false) => {
      await q(".event-card__share").click();
      await q(".send-to-menu input").waitFor();
      if(inspect) {
        await q(".send-to-menu__mode button:nth-child(2)").click();
        assert.match(await q(".send-to-menu p").textContent(), /后续/);
        await q(".send-to-menu__mode button:nth-child(1)").click();
        await shot("send-once");
      }
      await q(".send-to-menu input").fill(pattern);
      await press("ArrowDown");
      await press("Enter");
      await q(".send-to-menu").waitFor({state:"hidden"});
    };
    await choose("vitest",true);
    await q(".relay-receipt.is-queued").waitFor();
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await page.evaluate(()=>window.rejectSend = true);
    await choose("README");
    await page.waitForFunction(()=>!!window.rejectNow);
    await q(".relay-receipt.is-preparing").waitFor();
    assert(!await page.getByText(/已发到/).count());
    await page.evaluate(()=>window.rejectNow());
    await q(".relay-receipt.is-failed").waitFor();
    assert(!await page.getByText(/已发到/).count());
    await shot("relay-failed");
    const readsBeforeRetry = await page.evaluate(()=>window.listCalls ?? 0);
    await page.evaluate(()=>window.rejectSend = false);
    await q(".relay-receipt.is-failed button").click();
    await q(".relay-receipt.is-accepted").waitFor();
    assert.match(await q(".relay-receipt.is-accepted").innerText(), /已发到/);
    await page.evaluate(()=>{window.rejectNow=null;window.rejectSend="timeout";});
    await choose("托盘");
    await page.waitForFunction(()=>!!window.rejectNow);
    await page.evaluate(()=>window.rejectNow());
    await q(".relay-receipt.is-uncertain").waitFor();
    assert(!await q(".relay-receipt.is-uncertain").getByText("重试").count());
    await shot("relay-status");
    const reads = await page.evaluate(()=>window.listCalls ?? 0);
    assert(reads > 0 && reads < 30 && reads - readsBeforeRetry <= 3,
      "missing worker sessions must not loop on relay retry: " + readsBeforeRetry + " → " + reads);
    console.log("PASS relay delayed acknowledgement, queued, failure, retry, unknown delivery");
  }
  if (run("transcript")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&edit-message");
    await page.locator(".editor-tab__select").filter({hasText:"测试改成 vitest"}).first().click();
    const original = page.locator(".event-card--user_message").filter({hasText:"检查这个位置"}).first();
    const answer = page.getByText("这条回复要保留直到确认。",{exact:true}).first();
    await answer.waitFor();
    assert.equal(await original.locator(".prompt-chip").count(),2);
    assert.equal(await original.locator(".prompt-attachment").count(),1);
    await original.locator(".event-card__edit").click();
    const input = q(".event-card__edit-input");
    assert.equal(await input.inputValue(),"检查这个位置 [图片 #1] @opencode");
    await press("Escape");
    await page.waitForFunction(()=>document.activeElement?.matches(".event-card__edit"));
    await press("Enter");
    await input.waitFor();
    assert.equal(await page.locator(".event-card__edit-form .user-image-card").count(),1);
    await input.fill("重写 [图片 #1] @opencode");
    await input.dispatchEvent("keydown",{key:"Enter",ctrlKey:true,isComposing:true});
    await input.dispatchEvent("keydown",{key:"Escape",isComposing:true});
    assert(await input.isVisible());
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await page.evaluate(()=>window.rejectSend=true);
    await press("Control+Enter");
    await press("Control+Enter");
    await page.waitForFunction(()=>window.rejectNow);
    assert.equal(await page.evaluate(()=>window.sent.length),1);
    assert(await q(".event-card__edit-confirm").isDisabled());
    assert(await answer.isVisible());
    const first = await page.evaluate(()=>window.lastSend);
    assert.deepEqual(first.imagePaths,["C:/qa/review.png"]);
    assert.match(first.text,/agentId: "opencode"/);
    assert(!first.text.includes("这条回复要保留"));
    await page.evaluate(()=>{window.rejectSend=false;window.rejectNow()});
    await page.waitForFunction(()=>!document.querySelector(".event-card__edit-confirm")?.disabled);
    assert(await answer.isVisible());
    assert.equal(await input.inputValue(),"重写 [图片 #1] @opencode");
    await input.fill("只看 [图片 #1] 这句话");
    assert.equal(await page.locator(".event-card__edit-form .prompt-attachment").count(),0);
    await shot("resend");
    await q(".event-card__edit-confirm").click();
    await input.waitFor({state:"detached"});
    await answer.waitFor({state:"detached"});
    const last = await page.evaluate(()=>window.lastSend);
    assert.deepEqual(last.imagePaths,first.imagePaths);
    assert.match(last.text,/只看 \[图片 #1\] 这句话/);
    assert(!last.text.includes("marionette_delegate_task"));
    assert.equal(await page.evaluate(()=>window.sent.length),2);
    assert.equal(await page.locator(".event-card--user_message .prompt-chip").count(),1);
    console.log("PASS message chips, IME, refused edit rollback, duplicate submit, retained image and removed routing");
  }
  if (run("paged-history")) await testPagedHistory({ page, open, q, press, shot });
  if (run("info-reading")) {
    const ring = q(".session-info-ring");
    const popover = q(".composer-menu--info");
    const copy = popover.locator(".si-pop__copy, .session-info__copy");
    const feed = (values,id="scene-session-greet-en-zh") => page.evaluate(({id,values})=>window.feedReading(id,values),{id,values});
    const waitForText = value => page.waitForFunction(v=>document.querySelector(".composer-menu--info")?.innerText.includes(v),value);
    const assertUnknown = async () => {
      assert(!/%/.test(await ring.getAttribute("aria-label")));
      assert.equal(await popover.locator(".si-pop__bar,.session-info__bar").count(),0);
      assert(!/NaN|Infinity|undefined|null/.test(await popover.innerText()));
    };
    for (const [style, scheme] of [["relaxed","light"],["classic","dark"]]) {
      await page.setViewportSize({width:1160,height:740});
      await open("?scene=ref&rail-default&info-reading&pstyle="+style+"&pscheme="+scheme);
      await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async v=>{window.infoText=v;}}}));
      await ring.click();
      await waitForText("48k / 200k");
      assert.match(await ring.getAttribute("aria-label"), /24%/);
      await copy.click();
      assert.match(await page.evaluate(()=>window.infoText),/48k \/ 200k · 24% · Agent 最近上报/);
      await shot("info-full-"+style);
      await feed({contextUsed:15400,contextUsedSource:"usage"});
      await waitForText("已用 15.4k");
      await waitForText("上限未知");
      await assertUnknown();
      await feed({contextUsed:80000,contextUsedSource:"turn",contextSize:120000,contextSizeSource:"model"});
      await waitForText("上限 120k");
      await waitForText("占用量未知");
      await assertUnknown();
      await copy.click();
      const partial = (await page.evaluate(()=>window.infoText)).split("\n")[1];
      assert(!partial.includes("%") && !partial.includes("80k") && partial.includes("上限来自模型目录"));
      await shot("info-part-"+style);
      await feed({});
      await waitForText("暂无数据");
      await assertUnknown();
      await feed({contextUsed:0, contextSize:50000,contextSizeSource:"usage"});
      await waitForText("0 / 50k");
      assert.match(await ring.getAttribute("aria-label"), /0%/);
      // On reselect the mock Opus catalog supplies 1M. Only a usage_update takes precedence over it.
      const fromCatalog = style==="relaxed";
      await feed({contextUsed:13000, contextSize:100000, contextSizeSource:fromCatalog?"model":"usage",
        contextUsedSource:fromCatalog?"prompt":"usage"});
      await waitForText(fromCatalog ? "上次请求的输入量" : "Agent 最近上报");
      await waitForText("13k / 100k");
      await page.keyboard.press("Escape");
      await popover.waitFor({state:"hidden"});
      const project=q('[data-project-id="scene-project-marionette"] .project-row__toggle');
      if (await project.getAttribute("aria-expanded")!=="true") await project.click();
      await page.locator(".session-row__select").filter({hasText:"托盘图标改成单色"}).first().click();
      await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "Marionette");
      await ring.click();
      await waitForText("暂无数据");
      await assertUnknown();
      await feed({contextUsed:36000,contextSize:90000},"scene-session-tray-monochrome");
      await waitForText("36k / 90k");
      await q(".project-tab-filter__trigger").click();
      await q(".project-tab-filter__menu").getByRole("option",{name:"demo-app"}).click();
      await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "demo-app");
      await ring.click();
      await waitForText(fromCatalog ? "13k / 1M" : "13k / 100k");
      assert.match(await ring.getAttribute("aria-label"), fromCatalog ? /1%/ : /13%/);
      assert.equal((await popover.innerText()).includes("上限来自模型目录"), fromCatalog);
      assert(!(await popover.innerText()).includes("36k"));
    }
    console.log("PASS context usage vs turn totals, missing data, exact zero, copy, project switch and return in Soft and Classic");
  }
  if (run("compact-row")) {
    for (const [width,style,scheme,lang] of [[1240,"relaxed","light",""],[960,"classic","light",""],[1050,"classic","dark","&english=1"],[960,"relaxed","dark",""]]) {
      await page.setViewportSize({width,height:742});
      await open("?scene=ref&rail-default&compact-row&long-edit&pstyle="+style+"&pscheme="+scheme+lang);
      const summary=q(".turn-compaction summary");
      await summary.waitFor();
      assert.match(await summary.innerText(),lang ? /Manual/ : /手动/);
      assert.equal(await page.locator(".turn-compaction[open]").count(),0);
      await summary.focus();
      await page.keyboard.press("Enter");
      const button=q(".turn-compaction[open] button");
      await button.waitFor();
      // Isolated page only. Never change the OS clipboard in a UI test.
      await page.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:async value=>{window.copiedSummary=value;}}}));
      await button.click();
      assert.equal(await page.evaluate(()=>window.copiedSummary),"已完成测试。\n保留中英文用例和 README。");
      await q(".turn-compaction.is-failed summary").click();
      assert.equal(await page.locator(".turn-compaction[open]").count(),2);
      assert(await page.locator(".turn-compaction").evaluateAll(rows=>rows.every(r=>r.scrollWidth<=r.clientWidth+1)));
      await shot("compact-"+style+"-"+scheme);
      await summary.focus();
      await page.keyboard.press("Space");
      await q(".turn-compaction:not(.is-failed) button").waitFor({state:"hidden"});
    }
    console.log("PASS inline compaction details keyboard, summary-only copy and width in both styles and themes");
  }
  if (run("history-preview")) {
    await page.setViewportSize({width:1240,height:744});
    await open("?scene=ref&rail-default&pstyle=relaxed&pscheme=light&history-preview&long-edit");
    const rail = q(".message-outline__rail"), preview = q(".message-outline__panel.is-preview");
    const editor = q(".composer__editor");
    await editor.click();
    await rail.hover();
    await preview.waitFor();
    assert.equal(await rail.locator(".message-outline__rail-dot").count(),8);
    assert.equal(await preview.locator(".message-outline__idx").count(),9);
    assert.equal(await preview.locator(".message-outline__panel-head span").innerText(),"9 条消息");
    await preview.locator(".message-outline__panel-foot").waitFor();
    assert(await preview.locator(".jump-list").evaluate(el => el.scrollTop>0 && el.scrollHeight-el.scrollTop-el.clientHeight<=1));
    assert(await focus(".composer__editor"));
    await shot("navigation-history-nine");
    if (output) {
      const panel = await q(".message-outline").boundingBox();
      const group = await q(".editor-tab-group.is-project-scope").boundingBox();
      const plus = await q(".editor-tab__new").boundingBox();
      await page.screenshot({path:join(output,"history-nine.png"),animations:"disabled",
        clip:{x:panel.x-26,y:panel.y-18,width:panel.width+64,height:panel.height+40}});
      await page.screenshot({path:join(output,"history-tabs.png"),animations:"disabled",
        clip:{x:group.x-10,y:group.y-8,width:plus.x+plus.width-group.x+18,height:group.height+16}});
    }
    await preview.locator(".jump-list__row").nth(5).click();
    await preview.waitFor({state:"detached"});
    await page.locator(".is-locate-hit .event-card--user_message").filter({hasText:"英文名字里"}).waitFor();
    assert(await focus(".composer__editor"));
    await rail.hover();
    await preview.waitFor();
    await page.mouse.move(90,360);
    await preview.waitFor({state:"detached"});
    assert(await focus(".composer__editor"));
    console.log("PASS nine-message history, last row, two-line prompts, mouse jump, leave and focus");
  }
  if (run("navigation-narrow")) {
    await page.setViewportSize({width:960,height:720});
    await open("?scene=ref&pstyle=relaxed&pscheme=light");
    const picker = q(".project-tab-filter__trigger");
    const strip = q(".editor-tabs__tablist");
    const assertTabVisible = async () => {
      const check = await strip.evaluate(el=>{
        const rect = selector => el.querySelector(selector).getBoundingClientRect();
        const a=rect(".project-tab-filter__trigger"), b=rect(".editor-tab.is-active"), c=rect(".editor-tab__new");
        return {rects: [el.scrollLeft, el.clientWidth,el.scrollWidth,el.getBoundingClientRect().left,a.left,a.right,b.left,b.right,c.left],
          menu:a.left >= el.getBoundingClientRect().left-1, first:b.left>=a.right-1, close:b.right<=c.left+1,
          clickable:el.querySelector(".project-tab-filter__trigger").contains(document.elementFromPoint(a.left+a.width/2,a.top+a.height/2))};
      });
      const {rects,...visible} = check;
      assert.deepEqual(visible,{menu:true,first:true,close:true,clickable:true},"strip and tab bounds "+rects.join(", "));
    };
    await press("Control+3");
    await page.locator(".editor-tab.is-active").filter({hasText:"vitest"}).waitFor();
    await shot("navigation-narrow");
    await assertTabVisible();
    await picker.click();
    await q(".project-tab-filter__menu").waitFor();
    await press("Escape");
    await press("Control+1");
    await page.locator(".editor-tab.is-active").filter({hasText:"greet"}).waitFor();
    await shot("navigation-narrow-first");
    await assertTabVisible();
    const tab = label => page.locator(".editor-tab__select").filter({hasText:label}).first();
    const active = label => page.locator('.editor-tab.is-active[aria-selected="true"]').filter({hasText:label}).waitFor();
    await tab("vitest").press("Enter");
    await active("vitest");
    await tab("greet").press("Space");
    await active("greet");
    await tab("vitest").click();
    await active("vitest");
    await tab("vitest").dblclick();
    await q(".editor-tab__rename").waitFor();
    await press("Escape");
    await q(".editor-tab__rename").waitFor({state:"detached"});
    await active("vitest");
    await assertTabVisible();
    console.log("PASS narrow strip keeps picker and close controls visible, Enter and Space switch tabs, double-click still renames");
  }
  if (run("navigation")) {
    await page.setViewportSize({width:1460,height:840});
    for (const [style,scheme] of [["relaxed","light"],["classic","light"],["relaxed","dark"],["classic","dark"]]) {
      await open("?scene=ref&rail-default&pstyle="+style+"&pscheme="+scheme);
      const tag = "navigation-"+style+"-"+scheme;
      const project = q(".project-tab-filter__trigger");
      if(style === "relaxed") {
        const grouped = await project.evaluate(el => {
          const group = el.closest(".editor-tab-group");
          const selected = group?.querySelector(".editor-tab.is-active");
          if(!group || !selected) return false;
          const outer = group.getBoundingClientRect(), tab = selected.getBoundingClientRect();
          return getComputedStyle(group).boxShadow.includes("inset") && getComputedStyle(selected).boxShadow !== "none"
            && outer.height === 30 && tab.height === 26 && tab.top - outer.top === 2 && !group.querySelector(".editor-tab__new");
        });
        assert(grouped, tag + " project name and active tab must share one recessed track");
      }
      await project.hover();
      const hover = await project.evaluate(el => {
        const s = getComputedStyle(el);
        const active = document.querySelector(".project-tree .session-row.is-active");
        const group = document.querySelector(".project-tree .project-row.is-active");
        const gs = group && getComputedStyle(group);
        if (gs && gs.borderLeftWidth !== "0px" && gs.borderLeftColor !== "rgba(0, 0, 0, 0)") {
          return ["unexpected project border",gs.borderLeftColor];
        }
        return [s.borderWidth, s.outlineStyle, getComputedStyle(active, "::before").content];
      });
      assert.deepEqual(hover,["0px","none","none"],tag + " active session and project hover");
      await shot(tag);
      await project.focus();
      await press("ArrowDown");
      await q(".project-tab-filter__menu").waitFor();
      const search = q(".project-tab-filter__search");
      assert(await focus(".project-tab-filter__search"));
      const active = q('.project-tab-filter__option[aria-selected="true"]');
      assert.equal(await active.innerText(),"demo-app");
      await shot(tag+"-projects");
      await press("ArrowDown");
      assert(await focus(".project-tab-filter__option"));
      await press("ArrowUp");
      assert(await focus(".project-tab-filter__search"));
      await search.fill("not-a-project-name");
      await q(".project-tab-filter__empty").waitFor();
      await press("Escape");
      await q(".project-tab-filter__trigger:focus").waitFor();
      await q(".composer__editor").click();
      const rail = q(".message-outline__rail");
      await rail.hover();
      await q(".message-outline__panel-head").waitFor();
      assert.equal(await q(".message-outline__rail-dot").evaluate(el => getComputedStyle(el).borderRadius),"50%");
      assert.equal(await page.locator(".message-outline__panel-foot").count(),0);
      await shot(tag+"-outline");
      await rail.click();
      const row = q(".jump-list__row.is-active");
      await row.waitFor();
      assert.equal(await row.evaluate(el=>getComputedStyle(el).boxShadow),"none");
      assert(await row.evaluate(el=>getComputedStyle(el).backgroundColor !== "rgba(0, 0, 0, 0)"));
      await shot(tag+"-search");
      await press("Escape");
    }
    console.log("PASS project hover, keyboard, neutral selection and outline in Soft and Classic, both themes");
  }
  if (run("project-menu")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref");
    const trigger = q(".project-tab-filter__trigger"), menu = q(".project-tab-filter__menu");
    const expandProject = async id => {
      const button = q(`[data-project-id="${id}"] .project-row__toggle`);
      if (await button.getAttribute("aria-expanded") !== "true") await button.click();
    };
    await expandProject("scene-project-marionette");
    await page.locator(".session-row__select").filter({hasText:"托盘图标改成单色"}).first().click();
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "Marionette");
    await expandProject("scene-project-demo-app");
    await page.locator(".session-row__select").filter({hasText:"greet 中英文两版"}).first().click();
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "demo-app");
    assert.equal(await page.locator(".editor-tab:visible").filter({hasText:"托盘图标改成单色"}).count(), 0);
    await trigger.click();
    await menu.waitFor();
    assert.equal(await trigger.getAttribute("aria-expanded"), "true");
    assert(await menu.evaluate(el => {
      const r=el.getBoundingClientRect(); return el.parentElement === document.body && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight;
    }), "project menu must be visible inside the viewport");
    await q(".project-tab-filter__search").fill("Marionette");
    await menu.getByRole("option", {name:"Marionette"}).click();
    await menu.waitFor({state:"detached"});
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "Marionette");
    await page.locator(".editor-tab.is-active").filter({hasText:"托盘图标改成单色"}).waitFor();
    await trigger.click();
    await press("Escape");
    await menu.waitFor({state:"detached"});
    await trigger.click();
    await menu.waitFor();
    await page.mouse.click(1200, 760);
    await menu.waitFor({state:"detached"});
    const opened = await page.evaluate(async () => {
      const files = await import("/src/lib/openFile.ts");
      return files.openInDocTabIfEligible("D:/fixture/README.md");
    });
    assert.equal(opened, true);
    const documentTab = page.locator(".editor-tab.is-doc .editor-tab__select").filter({hasText:"NOTES.md"});
    const sourceTab = page.locator(".editor-tab__select").filter({hasText:"托盘图标改成单色"}).first();
    const onlyActive = async name => {
      await page.locator('.editor-tab.is-active[aria-selected="true"]').filter({hasText:name}).waitFor();
      assert.equal(await page.locator('.editor-tab[aria-selected="true"]').count(), 1);
    };
    await onlyActive("README.md");
    await sourceTab.press("Enter");
    await onlyActive("托盘图标改成单色");
    // An outside-project document only follows the selection while active.
    assert.equal(await page.locator(".editor-tab.is-doc").filter({hasText:"README.md"}).count(), 0);
    assert(await page.evaluate(async () =>
      (await import("/src/lib/openFile.ts")).openInDocTabIfEligible("D:/Projects/Marionette/NOTES.md")));
    await onlyActive("NOTES.md");
    await sourceTab.press("Enter");
    await onlyActive("托盘图标改成单色");
    await documentTab.press("Space");
    await onlyActive("NOTES.md");
    // Dropping a nonselected session back onto the same strip cancels drag.
    // Its trailing pointer click must not select it over the document.
    const box = await sourceTab.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 34, y + 1, { steps: 6 });
      await q(".tab-tear-ghost").waitFor();
      await page.mouse.move(x + 3, y, { steps: 3 });
    } finally {
      await page.mouse.up();
    }
    await q(".tab-tear-ghost").waitFor({state:"detached"});
    await onlyActive("NOTES.md");
    await trigger.click();
    await q(".project-tab-filter__search").fill("demo-app");
    await menu.getByRole("option", {name:"demo-app"}).click();
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__name")?.textContent === "demo-app");
    await page.locator(".editor-tab.is-active").filter({hasText:"greet 中英文两版"}).waitFor();
    assert.equal(await page.locator(".editor-tab:visible").filter({hasText:"托盘图标改成单色"}).count(), 0);
    console.log("PASS project switcher portal, search, restored tab, active document, keyboard, drag cancellation, Escape and outside click");

    await open("?scene=ref&same-project-name&rail-default&pstyle=relaxed&pscheme=light");
    await expandProject("scene-project-marionette");
    await page.locator(".session-row__select").filter({hasText:"托盘图标改成单色"}).first().click();
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__trigger")?.title === "D:/review/demo-app");
    await trigger.click();
    await menu.waitFor();
    assert.equal(await menu.locator(".project-tab-filter__path").count(), 2);
    assert.equal(await menu.getByRole("option",{selected:true}).getAttribute("title"),"D:/review/demo-app");
    assert.equal(await trigger.locator(".project-owner-hint").innerText(), "review");
    assert.equal(await page.locator('[data-project-id="scene-project-demo-app"] .project-row__content .project-owner-hint').innerText(), "Projects");
    await shot("navigation-duplicates");
    const query = q(".project-tab-filter__search");
    await query.fill("Demo-App");
    await press("Enter");
    assert(await focus(".project-tab-filter__option"), "an ambiguous name must wait for explicit selection");
    await query.click();
    await query.fill("d:/projects/demo-app");
    assert.equal(await menu.getByRole("option").count(),1);
    await press("Enter");
    await menu.waitFor({state:"detached"});
    await page.waitForFunction(() => document.querySelector(".project-tab-filter__trigger")?.title === "D:\\Projects\\demo-app");
    await page.locator(".editor-tab.is-active").filter({hasText:"greet 中英文两版"}).waitFor();
    await trigger.click();
    await menu.getByRole("option",{name:/review/}).click();
    await page.locator(".editor-tab.is-active").filter({hasText:"托盘图标改成单色"}).waitFor();
    for (const width of [1280, 960, 700, 560]) {
      await page.setViewportSize({width,height:720});
      await page.waitForTimeout(270);
      assert(await trigger.locator(".project-owner-hint").evaluate(el =>
        el.textContent === "review" && el.clientWidth >= el.scrollWidth && el.clientHeight > 0
      ), "project cue hidden after switch at width " + width);
      if (width === 700) await shot("navigation-same-project-narrow");
    }
    console.log("PASS duplicate project titles, owner in toolbar and shelf, path search, explicit Enter and returning to the correct tab");
  }
  if (run("projects")) {
    await page.setViewportSize({width:1280,height:820});
    await open();
    const launch=q(".shelf-group__add-project");
    const form=q(".project-open"), field=q("#project-path"), accept=q(".project-open .project-dialog__submit");
    const browse=q(".project-open .project-dialog__browse");
    const row=q('[data-project-id="scene-project-marionette"]');
    const remove=async target=>{
      await target.locator(".project-row").first().hover();
      await target.locator(".project-row__more").click();
      await q('.project-context-menu [data-action="remove"]').click();
      await q(".confirm-dialog .project-dialog__submit").click();
      await q(".confirm-dialog").waitFor({state:"detached"});
    };
    await page.evaluate(()=>window.projectTest={adds:[],removes:[],created:0,deleted:[],pickerFails:true});
    await launch.click();
    await form.waitFor();
    assert(await focus("#project-path"));
    assert(await accept.isDisabled());
    for(let i=0;i<7;i++){await press("Tab");assert(await focus(".project-open :focus"));}
    await press("Escape");
    await form.waitFor({state:"detached"});
    assert(await focus(".shelf-group__add"));
    await launch.click();
    await field.fill("  ");
    assert(await accept.isDisabled());
    await browse.click();
    await form.getByText(/选择器没有打开/).waitFor();
    for (const [value,reason] of [["Missing",/找不到这个文件夹/],["A file",/这里需要一个文件夹/],["Read only",/请检查写入权限/]]) {
      await field.fill(value);
      await press("Enter");
      await form.getByText(reason).waitFor();
      assert.equal(await field.inputValue(),value);
    }
    await shot("project-error");
    const chosen = "D:/My Project/Marionette";
    await field.fill('"'+chosen+'"');
    await page.evaluate(()=>window.projectTest.readFails=true);
    await accept.click();
    await form.getByText(/读不到这个项目的对话/).waitFor();
    assert.equal(await page.evaluate(()=>window.projectTest.created),0);
    await page.evaluate(()=>{window.projectTest.readFails=false;window.projectTest.pause=true;});
    await field.focus();
    await press("Enter");
    await press("Enter");
    await press("Escape");
    assert(await accept.isDisabled());
    await page.evaluate(()=>{window.projectTest.pause=false;window.projectTest.resume();});
    await form.waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(()=>window.projectTest.adds.slice(3)),[chosen,chosen]);
    await page.locator(".editor-tab__select").filter({hasText:"托盘图标改成单色"}).first().waitFor();
    await page.evaluate(()=>window.projectTest.removeFails=true);
    await remove(row);
    await page.getByText(/未能更新项目列表/).first().waitFor();
    assert(await row.isVisible());
    await page.evaluate(()=>window.projectTest.removeFails=false);
    await remove(row);
    await row.waitFor({state:"detached"});
    const demo=q('[data-project-id="scene-project-demo-app"]');
    await demo.locator(".project-row").first().hover();
    await demo.locator(".project-row__more").click();
    await q('.project-context-menu [data-action="remove"]').click();
    await q(".project-removal__issue").filter({hasText:/项目里还有任务在运行/}).waitFor();
    assert(await q(".confirm-dialog .project-dialog__submit").isDisabled());
    await page.keyboard.press("Escape");
    await q(".confirm-dialog").waitFor({ state:"detached" });
    await launch.click();
    await field.fill(chosen);
    await accept.click();
    await form.waitFor({state:"detached"});
    await row.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.projectTest.deleted),[]);
    assert.equal(await page.evaluate(()=>window.projectTest.created),0);
    assert.deepEqual(await page.evaluate(()=>window.projectTest.removes),["scene-project-marionette","scene-project-marionette"]);
    await open("?scene=ref&english");
    await launch.click();
    await form.getByText("Add project",{exact:true}).first().waitFor();
    const helper = q("#project-path-help");
    assert.equal(await helper.evaluate(el=>getComputedStyle(el).paddingLeft), "0px");
    assert(await field.evaluate(el => el.clientWidth > 290));
    assert.equal(await field.evaluate(el=>el.offsetHeight),await browse.evaluate(el=>el.offsetHeight));
    await shot("project-open-en");
    const size = () => form.evaluate(el=>[el.offsetWidth,el.offsetHeight]);
    const before = await size();
    await field.fill("Missing");
    await page.evaluate(()=>window.projectTest={adds:[]});
    await press("Enter");
    await q(".project-open [role=alert]").waitFor();
    assert.deepEqual(await size(),before);
    await page.evaluate(()=>document.documentElement.dataset.theme="dim");
    await page.setViewportSize({width:640,height:500});
    await shot("project-error-dark");
    await page.setViewportSize({width:1280,height:820});
    await press("Escape");
    console.log("PASS project chooser cancel, write and index errors, repeated add, busy hold and no deletes");
  }
  if (run("canvas")) {
    await page.setViewportSize({ width: 1340, height: 780 });
    await open("?scene=ref&psplit=1");
    await page.getByText("这个对话使用 Pi",{exact:true}).first().waitFor();
    const panes = page.locator("[data-spec-session]:visible");
    const left = panes.first().locator(".."), right = panes.nth(1).locator("..");
    const editor = right.locator(".composer__editor");
    await editor.focus();
    await page.keyboard.insertText("右侧草稿保持不动");
    const draft = await editor.innerText();
    const prior = await left.locator(".composer__editor").innerText();
    await left.evaluate(async pane => {
      const {render} = await import("/workbench-markdown.js");
      const box = document.getElementById("markdown-fixture");
      pane.querySelector("[data-spec-session]").append(box);
      const spec = { type:"canvas",version:1,title:"测试范围",groups:[
        {id:"security",title:"核对项",items:[
          {id:"a",title:"保留本地草稿",text:"不自动发送",tags:["重启"]},
          {id:"b",title:"不选这一项",tags:["其他"]}]}]};
      const body=["原文","```spec",JSON.stringify(spec),"```",""].join("\n");
      const reply = {};
      const count = () => box.querySelectorAll(".md-canvas").length;
      const literal = text => {
        if (box.querySelector(".md-spec") || !box.querySelector(".md-code") || !box.textContent.includes(text)) {
          throw Error("spec example was activated or lost " + box.innerHTML.slice(0,720));
        }
      };
      render(body, {literalSpecs:true});
      literal("保留本地草稿");
      render(body.split("\n").map(line=>"> "+line).join("\n"));
      literal("保留本地草稿");
      render(["````markdown",body,"````"].join("\n"));
      literal("保留本地草稿");
      render(body.replace("```spec","```json"));
      literal("保留本地草稿");
      const end = body.lastIndexOf("```");
      for (let i = 1; i < end + 3; i++) {
        render(body.slice(0, i), {streaming:true}, reply);
        if (box.querySelector(".md-canvas, .md-spec__src")) throw Error("partial spec exposed while streaming");
      }
      render(body.slice(0, end), {}, reply);
      if (!box.querySelector(".md-spec__src") || count()) throw Error("missing close should keep literal source");
      render(body.replaceAll("```","~~~"), {}, reply);
      if (count() !== 1) throw Error("tilde fence");
      render(body + "\n" + body, {}, reply);
      if (count() !== 2) throw Error("same title cards should be independent");
      box.querySelector(".md-canvas__select").click();
      await new Promise(requestAnimationFrame);
      render("");
      render(body, {}, {});
      if (box.querySelector('[aria-checked=true]')) throw Error("cross-reply selection");
      render("");
      render(body + "\n" + body, {}, reply);
      if (box.querySelectorAll('[aria-checked=true]').length !== 1) throw Error("lost or duplicated canvas state on remount");
      render("");
      render(body.replace("本地草稿","另一版本"), {}, reply);
      if (box.querySelector('[aria-checked=true]')) throw Error("cross-version selection");
      render("");
      const current = {};
      window.progressCanvas = suffix=>render(body+suffix,{streaming:!suffix},current);
      window.progressCanvas("");
    });
    const card = left.locator(".md-canvas");
    await card.getByRole("checkbox").first().evaluate(el=>el.click());
    await card.getByLabel("筛选项目").fill("重启");
    await card.evaluate(el=>{
      for(const x of ["接","接下","接下来"]) window.progressCanvas(x);
      if (el!==document.querySelector("#markdown-fixture .md-canvas")) throw Error("remounted on text");
    });
    assert.equal(await card.getByLabel("筛选项目").inputValue(),"重启");
    assert.equal(await card.getByRole("checkbox").first().getAttribute("aria-checked"),"true");
    await editor.focus();
    const quote = card.locator(".md-canvas__quote");
    await quote.evaluate(el=>el.click());
    const preview = left.locator(".composer-incoming");
    await preview.waitFor();
    assert.equal(await right.locator(".composer-incoming").count(),0);
    assert.match(await preview.innerText(),/引用画布到「.+」/);
    await preview.locator(".composer-incoming__summary").evaluate(el=>el.click());
    const text = await preview.locator(".composer-incoming__detail").innerText();
    assert.match(text,/测试范围/);
    assert.match(text,/保留本地草稿/);
    assert.doesNotMatch(text,/不选这一项/);
    await preview.locator(".composer-incoming__dismiss").evaluate(el=>el.click());
    await preview.waitFor({state:"detached"});
    assert.equal(await left.locator(".composer__editor").innerText(), prior);
    await quote.evaluate(el=>el.click());
    await preview.locator(".composer-incoming__add").evaluate(el=>el.click());
    await preview.waitFor({state:"detached"});
    assert.match(await left.locator(".composer__editor").innerText(),/保留本地草稿/);
    assert.equal(await editor.innerText(),draft);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    console.log("PASS streaming canvas, split prefill with different focused pane, preview, cancel and insert without sending");
  }
  if (run("delivery")) {
    await page.setViewportSize({ width: 1330, height: 780 });
    await open("?scene=ref&psplit=1");
    await page.getByText("这个对话使用 Pi", {exact:true}).first().waitFor();
    const panes = page.locator("[data-spec-session]:visible");
    assert(await panes.count() >= 2);
    const left = panes.first(), right = panes.nth(1);
    const id = await left.getAttribute("data-spec-session");
    const second = await right.getAttribute("data-spec-session");
    assert.notEqual(id, second);
    const editor = right.locator("..").locator(".composer__editor");
    await editor.focus();
    await page.keyboard.insertText("留住右边的草稿");
    const draft = await editor.innerText();
    await page.evaluate(([id, second]) => {
      const { store, retry } = window.fixtureDelivery;
      window.retries = [];
      retry.current = (sid, kind) => { window.retries.push([sid,kind]); return true; };
      store.report({ sessionId:id, kind:"gap" });
      store.report({ sessionId:id, kind:"handler-failed" });
      store.report({ sessionId:id, kind:"replay-failed" });
      store.report({ sessionId:second, kind:"publish-failed" });
    },[id,second]);
    const leftButton = left.locator(".conversation-history-error button");
    const rightButton = right.locator(".conversation-history-error button");
    await leftButton.waitFor();
    assert.equal(await editor.evaluate(el=>el===document.activeElement),true);
    assert.equal(await leftButton.innerText(),"重试读取");
    assert.equal(await rightButton.innerText(),"刷新显示");
    await leftButton.evaluate(el=>{el.click();el.click();});
    await page.waitForFunction(()=>window.retries.length===1);
    assert(await leftButton.isDisabled());
    await rightButton.click();
    assert.deepEqual(await page.evaluate(()=>window.retries),[[id,"replay-failed"],[second,"publish-failed"]]);
    await page.evaluate(([id, second])=>{
      const {store} = window.fixtureDelivery;
      store.recovered(second,"publish-failed");
      store.report({sessionId:id, kind:"replay-failed"});
    },[id,second]);
    await rightButton.waitFor({state:"detached"});
    assert(await leftButton.isEnabled());
    await leftButton.click();
    const recovered = kind => page.evaluate(([id,k])=>window.fixtureDelivery.store.recovered(id,k), [id,kind]);
    await recovered("replay-failed");
    await left.getByRole("button",{name:"重新处理",exact:true}).click();
    await recovered("handler-failed");
    await left.locator(".conversation-history-error").getByText("关闭",{exact:true}).click();
    await leftButton.waitFor({state:"detached"});
    assert.deepEqual(await page.evaluate(()=>window.retries.slice(2)),[[id,"replay-failed"],[id,"handler-failed"]]);
    assert.equal(await editor.innerText(),draft);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    await page.evaluate(id => window.fixtureDelivery.store.saveResult(id, false), second);
    await rightButton.waitFor();
    assert.equal(await rightButton.innerText(), "重试保存");
    assert.equal(await leftButton.count(), 0);
    await rightButton.click();
    await page.waitForFunction(() => document.querySelector("[data-issue=save-failed] button:enabled"));
    for (const width of [1330, 1010, 1690]) {
      await page.setViewportSize({width, height:780});
      const inside = await right.locator("[data-issue=save-failed]").evaluate(el => {
        const box = el.getBoundingClientRect(), parent = el.parentElement.getBoundingClientRect();
        const button = el.querySelector("button").getBoundingClientRect();
        return box.width <= 821 && box.left >= parent.left && box.right <= parent.right + 1 &&
          button.left >= box.left && button.right <= box.right + 1 && el.scrollWidth <= el.clientWidth + 1;
      });
      assert(inside, "save retry must remain inside its own " + width + "px split view");
    }
    await page.evaluate(id => window.fixtureDelivery.store.saveResult(id, true), second);
    await rightButton.waitFor({state:"detached"});
    assert.equal(await editor.innerText(),draft);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    assert.equal(await page.evaluate(()=>window.retries.length),4);
    console.log("PASS split delivery notice priorities, scoped retries, repeated failure, dismissal, local save, no draft or prompt changes");
  }
  if (run("insert")) {
    await open("?scene=ref&edit-message");
    const editor=q(".composer__editor");
    const action=text=>page.evaluate(prompt=>window.dispatchEvent(
      new CustomEvent("marionette:spec-action",{detail:prompt})),text);
    const line="改完后保留原来的入口。";
    await action(line);
    await page.waitForFunction(value=>document.querySelector(".composer__editor").textContent===value,line);
    await editor.focus();
    await press("Control+End");
    await page.keyboard.insertText(" @");
    await q(".composer-mention").waitFor();
    await press("Enter");
    await q(".composer-inline-pill").waitFor();
    await pasteImage();
    await q(".composer-image").waitFor();
    const before=await editor.innerText();
    const unchanged=async()=>{
      assert.equal(await editor.innerText(),before,"the original draft and all its chips must survive");
      assert.equal(await page.locator(".composer-inline-pill").count(),1);
      assert.equal(await page.locator(".composer-image").count(),1);
    };
    await action("不需要这一段。");
    await page.waitForTimeout(150);
    await unchanged();
    const prompt=q(".composer-incoming");
    await prompt.waitFor();
    await prompt.locator(".composer-incoming__dismiss").click();
    await unchanged();
    await action("再核对一次快捷键。");
    await prompt.waitFor();
    await shot("prefill");
    await prompt.locator(".composer-incoming__add").click();
    await prompt.waitFor({state:"detached"});
    assert.match(await editor.innerText(),/保留原来的入口.*再核对一次快捷键/s);
    assert.equal(await page.locator(".composer-inline-pill").count(),1);
    assert.equal(await page.locator(".composer-image").count(),1);
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    assert(await focus(".composer__editor"));
    console.log("PASS non-destructive prefill with inline targets, images, dismiss and append");
  }
  if (run("link")) {
    await page.setViewportSize({ width: 1270, height: 790 });
    await open();
    const field = q(".composer__editor");
    await field.focus(); await page.keyboard.insertText("原来的内容");
    const send = async values => page.evaluate(args =>
      window.proposeLink("marionette://new?" + new URLSearchParams({v:"1",session:"scene-session-greet-en-zh",...args})),values);
    await page.evaluate(() => { window.preferenceLog=[]; });
    await send({prompt:"不应插入",session:"miss",model:"wrong"});
    await page.getByText(/找不到链接指定/).first().waitFor();
    assert.equal(await page.locator(".composer-incoming").count(),0);
    await send({prompt:"外部\u200b内容",model:"DeepSeek",auto_send:"1",permission:"allow"});
    await q(".composer-incoming").waitFor();
    const msg=await q(".composer-incoming").innerText();
    assert.match(msg, /1 个/);
    assert.match(msg,/忽略/);
    assert.match(msg,/DeepSeek/);
    assert.match(msg,/外部内容/);
    await q(".composer-incoming__dismiss").click();
    assert.equal(await field.innerText(),"原来的内容");
    await send({prompt:"只插入文字",model:"DeepSeek"});
    const findModel = q(".composer-incoming__note button");
    if (await findModel.isVisible()) {
      await findModel.click();
      await page.waitForFunction(()=>document.querySelector(".composer-menu__search input")?.value==="DeepSeek");
      await press("Escape");
    }
    await q(".composer-incoming__row .composer-incoming__add").click();
    await page.waitForFunction(()=>document.querySelector(".composer__editor")?.textContent.includes("只插入文字"));
    assert.equal(await field.textContent(), "原来的内容\n\n只插入文字");
    assert.deepEqual(await page.evaluate(()=>[window.preferenceLog,window.sent,window.created]),[[],[],[]]);
    console.log("PASS prompt links preserve the draft, model and permissions, warn on removals and never send");
  }
  if (run("checkpoint")) {
    const openSnapshot=()=>open("?scene=ref&crash-recovery");
    await openSnapshot();
    const field=q(".composer__editor");
    await field.click();
    await page.keyboard.insertText("意外退出前的草稿 ");
    await pasteImage();
    await q(".composer-image").waitFor();
    await page.waitForTimeout(540);
    // The next document starts with localStorage deliberately cleared by the
    // test harness. Only the committed recovery record can supply this draft.
    await openSnapshot();
    await q(".composer-image").waitFor();
    assert.match(await field.innerText(),/意外退出前的草稿/);
    await field.focus();
    await press("Control+a");
    await press("Backspace");
    await page.waitForTimeout(530);
    await openSnapshot();
    assert(!/意外退出前的草稿/.test(await field.innerText()));
    assert.equal(await page.locator(".composer-image").count(),0);
    console.log("PASS recovery after localStorage loss and a cleared draft stays empty");
  }
  if (run("undo")) {
    await page.setViewportSize({ width:1280, height:820 });
    await open("?extra-agent&thumb-tray");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    const field=q(".composer__editor"), chips=page.locator(".composer-image");
    const snapshot = () => field.evaluate(el=>({
      text:el.textContent,
      images:[...el.querySelectorAll("[data-image-id]")].map(el=>el.dataset.imageId),
      targets:[...el.querySelectorAll(".composer-inline-pill")].map(el=>el.dataset.pillUid),
    }));
    await field.focus();
    await page.keyboard.type("test");
    await press("Control+z");
    assert.equal(await field.textContent(),"");
    await press("Control+y");
    assert.equal(await field.textContent(),"test");
    await press("Control+a");
    await page.keyboard.insertText("请对比 ");
    await pasteImage();
    await chips.first().waitFor();
    await page.keyboard.insertText(" 和 ");
    await pasteImage();
    await chips.nth(1).waitFor();
    await page.keyboard.insertText("，看看怎样更清楚。 @");
    await q(".composer-mention").waitFor();
    const text=await snapshot();
    await press("Enter");
    await q(".composer-inline-pill").waitFor();
    const original=await snapshot();
    assert.equal(original.images.length,2);
    assert.equal(original.targets.length,1);
    await press("Control+z"); assert.deepEqual(await snapshot(),text);
    await press("Control+Shift+z"); assert.deepEqual(await snapshot(),original);
    await q(".composer-thumbnail-wrap").hover();
    await q(".composer-thumbnail__remove").click();
    const reduced=await snapshot();
    assert.deepEqual(reduced.images,[original.images[1]]);
    assert.match(reduced.text,/图片 #1/);
    assert(!reduced.text.includes("#2"));
    await press("Control+z"); assert.deepEqual(await snapshot(),original);
    await press("Control+y"); assert.deepEqual(await snapshot(),reduced);
    await field.evaluate(el=>el.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,inputType:"historyUndo"})));
    assert.deepEqual(await snapshot(),original);
    await press("Control+a");
    await press("Backspace"); assert.equal(await field.textContent(),"");
    await press("Control+z"); assert.deepEqual(await snapshot(),original);
    await press("Control+End"); await page.keyboard.insertText("结尾");
    const branch=await snapshot();
    await press("Control+y"); assert.deepEqual(await snapshot(),branch);
    assert(branch.text.endsWith("结尾"));
    await q("[data-pill-remove]").click();
    assert.equal((await snapshot()).targets.length,0);
    await press("Control+z"); assert.deepEqual(await snapshot(),branch);
    await q(".chat-section__new").click();
    await page.waitForFunction(()=>window.created.length===2);
    await field.focus(); await press("Control+z");
    assert.equal(await field.textContent(),"");
    await page.locator(".chat-row:not(.is-active)").first().click();
    await page.waitForFunction(()=>document.querySelectorAll(".composer-image").length===2);
    assert.deepEqual(await snapshot(),branch);
    await field.focus();
    await press("Control+y");
    assert.equal((await snapshot()).targets.length,0);
    await press("Control+z");
    assert.deepEqual(await snapshot(),branch);
    await press("Control+z");
    assert.deepEqual(await snapshot(),original);
    await press("Control+y");
    assert.deepEqual(await snapshot(),branch);
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length === 1 && !document.querySelector(".composer-image"));
    await press("Control+z"); await press("Control+y");
    assert.equal(await field.textContent(),"");
    assert.equal(await page.evaluate(()=>window.lastSend.imagePaths.length),2);
    console.log("PASS one undo timeline for typing, thumbnail removal, native selection, @ targets, branching and send boundary");
  }
  if (run("not-sent")) {
    await open("");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    const editor = q(".composer__editor");
    await editor.click();
    await page.keyboard.insertText("核对原图，不要猜");
    await pasteImage();
    await q(".composer-image").waitFor();
    const original = await editor.textContent();
    const begin = async () => {
      await page.evaluate(() => {
        window.rejectNow=null;
        window.rejectSend=true;
        window.holdReason="无法读取图片 #1，请重新添加或移除后再发送。";
      });
      await editor.focus();
      await press("Control+Enter");
      await page.waitForFunction(()=>window.rejectNow && !document.querySelector(".composer-image"));
    };
    const fail = () => page.evaluate(() => { window.rejectSend=false; window.rejectNow(); });
    await begin();
    await fail();
    await q(".composer-image").waitFor();
    assert.equal(await editor.textContent(), original);
    await q(".toast.is-error").waitFor();
    assert.equal(await page.locator(".event-card--user_message").count(),0);
    await shot("returned-image");
    await begin();
    await editor.focus();
    await page.keyboard.insertText("继续写的新内容");
    await fail();
    await q('.queued-strip__tag[data-hold="failed"]').waitFor();
    assert.equal(await editor.textContent(), "继续写的新内容");
    assert.equal(await page.locator(".event-card--user_message").count(),0);
    const hold = await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("marionette-send-queue-v2:"))
      .flatMap(k=>JSON.parse(localStorage.getItem(k)).pending));
    assert.equal(hold.length,1);
    assert.equal(hold[0].paused,"failed");
    assert.equal(hold[0].imageAttachments.length,1);
    assert.match(hold[0].composed,/核对原图/);
    await shot("held-image");
    const edit=q(".queued-strip__edit");
    await edit.click();
    assert.equal(await editor.textContent(), "继续写的新内容");
    assert(await edit.isVisible());
    await editor.focus();
    await press("Control+a");
    await press("Backspace");
    await page.waitForTimeout(400);
    await edit.click();
    await q(".composer-image").waitFor();
    assert.equal(await editor.textContent(), original);
    assert(await editor.evaluate(el=>document.activeElement===el));
    assert.equal(await page.locator(".queued-strip__row").count(),0);
    assert.equal(await page.evaluate(()=>window.sent.length),2);
    console.log("PASS rejected prompt reclaims image and original text, protects a newer draft, holds for explicit retry");
  }
  if (run("image-input")) {
    const editor = q(".composer__editor");
    const warning = q(".composer__image-advice");
    const chip = q(".composer-image");
    for (const kind of ["agent","model","old","bridge","supported"]) {
      await page.setViewportSize({width:1280,height:820});
      await open("?scene=ref&picker-test&image-input="+kind);
      assert.equal(await warning.count(),0);
      await editor.click();
      await page.keyboard.insertText("保留图和文字草稿");
      await pasteImage();
      await chip.waitFor();
      if(kind==="bridge") {
        await q(".composer-select--model").click();
        await q(".model-picker__head input").fill("OpenCode V4.1 Flash");
        await press("Enter");
        await page.waitForFunction(()=>window.picker.binding?.modelId==="opencode-go/deepseek-v4.1-flash");
      }
      await page.waitForTimeout(200);
      const reason = await warning.count() ? await warning.getAttribute("data-reason") : null;
      const expected = kind==="old" ? "unknown" : kind==="supported" ? null : kind;
      assert.equal(reason,expected,"draft image support "+kind);
      assert.deepEqual(await page.evaluate(()=>window.sent),[]);
      assert.match(await editor.innerText(),/保留图和文字草稿/);
      if(kind==="model" || kind==="bridge") {
        if(kind==="model") await page.setViewportSize({width:920,height:650});
        if (kind==="bridge") {
          const success = q(".composer__feedback[data-tone=ok]");
          await success.waitFor();
          assert.equal(await success.getAttribute("role"),"status");
          assert.match(await success.innerText(),/DeepSeek V4\.1 Flash/);
          assert(await success.evaluate(el => {
            const r = el.getBoundingClientRect(), crew = el.closest(".composer-slot__input")?.querySelector(".crew__trigger")?.getBoundingClientRect();
            return r.right <= innerWidth && (!crew || r.left >= crew.right);
          }));
        } else assert.equal(await page.locator(".composer__feedback").count(),0);
        await shot("image-input-"+kind);
        assert(await warning.evaluate(n=>n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().bottom<=innerHeight));
      }
      await chip.locator(".composer-image__remove").click();
      await warning.waitFor({state:"detached"});
      assert.match(await editor.innerText(),/保留图和文字草稿/);
    }
    console.log("PASS attachment advice follows agent, model, older unknown, shared route, supported input and removal");
  }
  if (run("attachment-ownership")) {
    await runAttachmentOwnership({page,open,q,press,pasteImage,shot});
  }
  if (run("images")) {
    await open("");
    await page.locator(".getting-started__agent").filter({hasText:"Codex"}).click();
    await q(".getting-started__primary").click();
    await q(".getting-started__primary").click();
    await q(".getting-started").waitFor({state:"detached"});
    const field = q(".composer__editor");
    const paste = pasteImage;
    const chips = page.locator(".composer-image");
    await field.click();
    await page.keyboard.insertText("请对比改动前后，看看层级是否清楚。");
    await press("Home");
    for (let i=0;i<6;i++) await press("ArrowRight");
    await paste();
    await chips.first().waitFor();
    await press("ArrowRight");
    await paste();
    await chips.nth(1).waitFor();
    assert.equal(await page.locator(".image-annotator-backdrop").count(),0);
    await shot("images");
    const baseHeight = await q(".composer").evaluate(n=>n.offsetHeight);
    await press("End");
    await press("Shift+Enter");
    await page.keyboard.insertText("请只看输入区。");
    await page.waitForTimeout(160);
    const inline = await field.evaluate(el => {
      const area = el.getBoundingClientRect();
      const pills = [...el.querySelectorAll(".composer-image")].map(n=>n.getBoundingClientRect());
      return [el.offsetHeight,el.scrollHeight,el.scrollTop,pills.every(b=>b.top>=area.top-1 && b.bottom<=area.bottom+1)];
    });
    assert(inline[0]>=42 && inline[1]<=inline[0]+1 && inline[2]<=1 && inline[3], JSON.stringify(inline));
    await shot("multiline");
    await page.keyboard.insertText("\n".repeat(20)+"长段落");
    assert(await field.evaluate(el => el.scrollHeight > el.offsetHeight && el.offsetHeight<=136));
    await press("Control+Home");
    await press("End");
    await press("Control+Shift+End");
    await press("Backspace");
    await page.waitForTimeout(180);
    assert.equal(await q(".composer").evaluate(n=>n.offsetHeight),baseHeight);
    assert.deepEqual(await field.evaluate(el => [...el.childNodes].map(n=>n.nodeType===3?n.textContent:n.querySelector("button")?.textContent)),
      ["请对比改动前","图片 #1","后","图片 #2","，看看层级是否清楚。"]);
    await page.waitForTimeout(450);
    const snapshot = await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith("marionette-composer-draft:")))));
    assert.equal(snapshot.images.length,2);
    const shape = await field.evaluate(el => {
      const editor = el.getBoundingClientRect();
      return [...el.querySelectorAll(".composer-image")].map(n=>{const b=n.getBoundingClientRect();return Math.max(0,b.bottom-editor.bottom,editor.top-b.top)});
    });
    assert(shape.every(v=>v<1.1), "pill clipping: "+JSON.stringify(shape));
    const copy = await field.evaluate(el => {
      const dt = new DataTransfer();
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      el.dispatchEvent(new ClipboardEvent("cut",{bubbles:true,cancelable:true,clipboardData:dt}));
      window.restoreCopy=()=>el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData:dt}));
      return dt.getData("text/plain");
    });
    assert.equal(copy,"请对比改动前[图片 #1]后[图片 #2]，看看层级是否清楚。");
    assert.equal(await chips.count(),0);
    await page.evaluate(()=>window.restoreCopy());
    await chips.nth(1).waitFor();
    await press("Home");
    for(let i=0;i<9;i++) await press("ArrowRight");
    await press("Backspace");
    assert.equal(await chips.count(),1);
    await press("Home");
    await paste();
    await chips.nth(1).waitFor();
    await chips.last().locator(".composer-image__remove").click();
    assert.equal(await chips.count(),1);
    await chips.first().locator(".composer-image__open").click();
    await q(".image-annotator-backdrop").waitFor();
    await press("Escape");
    await q(".image-annotator-backdrop").waitFor({state:"hidden"});
    await field.click();
    await press("End");
    await paste();
    await chips.nth(1).waitFor();
    await press("Control+Enter");
    await page.waitForFunction(()=>window.lastSend!=null);
    const sent = await page.evaluate(()=>window.lastSend);
    assert.deepEqual(sent.imagePaths,["C:/qa/capture-3.png","C:/qa/capture-4.png"]);
    assert(!/[\uFFF9\uFFFC]/.test(sent.text),sent.text);
    assert(sent.text.includes("[图片 #1]请对比改动前后，看看层级是否清楚。[图片 #2]"),sent.text);
    await page.waitForTimeout(220);
    // A sent draft sheds its image advisory. Measure the resize gesture
    // relative to the composer as it is when the pointer goes down.
    assert.equal(await page.locator(".composer__image-advice").count(),0);
    const beforeResize = await q(".composer").evaluate(n=>n.offsetHeight);
    assert(beforeResize <= baseHeight);
    const resizeGrip = await q(".composer__resize").boundingBox();
    const dragX=resizeGrip.x + resizeGrip.width / 2;
    const dragY=resizeGrip.y + resizeGrip.height / 2;
    await page.mouse.move(dragX, dragY);
    await page.mouse.down();
    await page.mouse.move(dragX, dragY - 90, {steps:5});
    // A re-render while dragging must not reset the selected height.
    await page.evaluate(()=>window.dispatchEvent(new Event("resize")));
    await page.mouse.up();
    await page.waitForTimeout(220);
    const manualHeight = await q(".composer").evaluate(n=>n.offsetHeight);
    assert(manualHeight > beforeResize + 70,[manualHeight,beforeResize].join(" "));
    await field.click();
    await page.keyboard.insertText("a\nb\nc");
    assert.equal(await q(".composer").evaluate(n=>n.offsetHeight),manualHeight);
    await q(".composer-expand").click();
    await page.waitForTimeout(220);
    assert(await q(".composer").evaluate(n=>n.offsetHeight) < manualHeight);
    console.log("PASS inline images, multiline growth, drag resize, draft, remove, annotate, send");
  }
  if (run("surface")) {
    await page.setViewportSize({width:1280,height:820});
    for (const style of ["normal","dim","compact","classic"]) {
      await open("?scene=ref&pstyle=" + (["dim","normal"].includes(style) ? "relaxed" : style) + "&pscheme=" + (style === "dim" ? "dark" : "light"));
      assert.equal(await page.locator("html").getAttribute("data-theme"), style==="dim" ? "dim" : "white");
      assert.equal(await page.locator("html").getAttribute("data-style"), style==="classic" ? "classic" : "soft");
      assert.equal(await page.locator("html").getAttribute("data-density"), style==="compact" ? "compact" : null);
      await q(".activity-live__toggle").waitFor();
      await shot(style);
      const visible = s => q(s).evaluate(n => Number(getComputedStyle(n).opacity) > 0 && n.clientWidth > 0);
      assert(await visible(".shelf-group__actions"));
      assert(await visible(".chat-section__new"));
      if (style !== "classic") {
        const positions = await page.locator(".shelf-group__add:visible, .chat-section__new:visible")
          .evaluateAll(controls=>controls.map(e=>Math.round(e.getBoundingClientRect().right)));
        assert(positions.length >= 2 && new Set(positions).size===1, "shelf creation buttons align " + positions.join(","));
        const surface = await q(".left-rail").evaluate(el => getComputedStyle(el).backgroundImage);
        assert.match(surface,/radial-gradient/, "Soft rail preserves the signature corner tint");
      }
      assert.equal(await page.locator(".activity-timeline:visible").count(),0);
      await q("#context-usage .quota-dial").waitFor();
      assert(await page.locator("#context-usage .quota-dial:visible").count() >= 3);
      await q(".activity-live__toggle").click();
      await q(".activity-timeline").waitFor();
      if(style==="normal") await shot("expanded");
      await q(".activity-live__toggle").click();
    }
    console.log("PASS workbench hierarchy, live timeline and visible quota dials across styles");
  }
  if (run("language")) {
    await page.setViewportSize({width:960,height:640});
    await open("?scene=ref&ppage=settings&pstyle=relaxed&pscheme=dark&english=1");
    assert.equal(await page.locator("html").getAttribute("data-theme"),"dim");
    assert.equal(await page.locator("html").getAttribute("lang"),"en");
    await q(".model-settings__model").waitFor();
    const fitsWorkspace = () => q(".settings-workspace").evaluate(el=>{
      const box=el.getBoundingClientRect();
      return box.left>=0 && box.top>=0 && box.right<=innerWidth+1 && box.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1;
    });
    assert(await fitsWorkspace(), "settings workspace must fit at 960 × 640");
    await shot("settings-en");
    await page.evaluate(()=>window.dispatchEvent(new CustomEvent("marionette:open-settings",{detail:"agent-management"})));
    await q(".agent-admin__tools").waitFor();
    assert(await fitsWorkspace(), "agent management must scroll within its pane");
    await shot("agents-en");
    await press("Escape");
    await q(".prefs-dialog").waitFor({state:"detached"});
    await shot("workbench-en");
    assert(await q(".editor-tab__new").isVisible());
    assert.equal(await q(".composer__editor").getAttribute("contenteditable"),"true");
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS English, dark mode, 960px settings and workbench");
  }
  if (run("commands")) {
    await page.setViewportSize({width:1100,height:720});
    const editor=q(".composer__editor");
    const menu=q(".composer-slash:not(.composer-mention)");
    const names=menu.locator(".composer-slash__name");
    const status=menu.locator(".composer-slash__hint");
    const codex="scene-session-vitest";
    const change=async text=>{
      await editor.click();
      await press("Control+a");
      await page.keyboard.insertText(text);
      await menu.waitFor().catch(async error=>{
        await shot("commands-missing");
        console.error("No menu for",text,await editor.innerText(),await q(".editor-tab.is-active").innerText());
        throw error;
      });
    };
    const feed=raw=>page.evaluate(([sid,raw])=>window.commandsFixture.feed(sid,raw),[codex,raw]);
    await open("?scene=ref&rail-default&command-test");
    await page.locator(".editor-tab__select").filter({hasText:"测试改成 vitest"}).first().click();
    await page.locator(".editor-tab.is-active").filter({hasText:"vitest"}).waitFor();
    await change("/sta");
    assert.match(await status.innerText(),/本地建议.*Codex/);
    assert.equal(await names.first().textContent(),"/status");
    const catalog=Array.from({length:30},(_,i)=>({name:"tool"+i,description:"status"}));
    catalog.push({name:"/status-new",description:"检查进度"},{name:"status"},{name:"/status"},
      {name:"/"},{name:"line\nbreak"},{name:"x".repeat(130),description:"特别长的命令"});
    await feed(catalog);
    await status.filter({hasText:"来自"}).waitFor();
    assert.deepEqual((await names.allTextContents()).slice(0,2),["/status-new","/status"]);
    await change("/status");
    assert.deepEqual((await names.allTextContents()).slice(0,2),["/status","/status-new"]);
    assert.equal(await names.count(),12);
    await press("ArrowDown");
    assert.equal(await menu.locator('[aria-selected=true] .composer-slash__name').textContent(),"/status-new");
    await feed([{name:"status-only"}]);
    await names.filter({hasText:"status-only"}).waitFor();
    await press("Tab");
    assert.equal((await editor.innerText()).trim(),"/status-only");
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await feed(catalog);
    await change("/");
    await shot("commands-live");
    await change("/xxx");
    assert(await menu.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
    await press("Escape");
    await menu.waitFor({state:"hidden"});
    await feed([]);
    await change("/mo");
    assert.match(await status.innerText(),/本地建议.*Codex/);
    assert.equal(await names.first().textContent(),"/model");
    await feed({error:"unavailable"});
    assert.equal(await names.first().textContent(),"/model");
    await feed([{name:"model-live"}]);
    await status.filter({hasText:"来自"}).waitFor();
    await page.evaluate(sid=>window.commandsFixture.forget(sid),codex);
    await status.filter({hasText:"本地建议"}).waitFor();
    assert.equal(await names.first().textContent(),"/model");
    await press("Enter");
    assert.equal((await editor.innerText()).trim(),"/model");
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await feed([{name:"check-one"},{name:"check-two"}]);
    await change("/check");
    await press("ArrowDown");
    await press("Enter");
    assert.equal((await editor.innerText()).trim(),"/check-two");
    assert.equal(await page.evaluate(()=>window.sent.length),0);
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length===1);
    assert.equal(await page.evaluate(()=>window.sent[0]),codex);
    assert.equal((await page.evaluate(()=>window.lastSend.text)).trim(),"/check-two");
    console.log("PASS live and local command sources, refresh during choice, empty, malformed and expired catalogs, exact send target");
  }
  if (run("catalog-retry")) {
    await page.setViewportSize({width:1280,height:820});
    const toggle = q(".composer-select--model");
    const input = q(".model-picker__head input");
    const issue = q(".model-picker__problem");
    const retry = issue.locator("button");
    const options = page.locator(".model-picker__list button");
    await open("?scene=ref&picker-test");
    await toggle.click();
    await input.waitFor();
    await input.fill("OpenCode V4.1");
    await options.first().waitFor();
    await press("Escape");
    await page.evaluate(()=>{
      const now = Date.now;
      Date.now = () => now()+20000; // expire the 15s catalog cache without sleeping
      window.picker.slowScan = true;
    });
    await toggle.click();
    await input.fill("OpenCode V4.1");
    await page.waitForFunction(()=>!!window.picker.resumeScan);
    await issue.waitFor({timeout:12000}); // real catalog deadline
    assert.match(await issue.innerText(),/显示.*记录/);
    assert.equal(await options.count(),2);
    assert(await options.first().isDisabled());
    await press("Enter");
    assert(await issue.isVisible());
    assert.deepEqual(await page.evaluate(()=>window.picker.changes),[]);
    await shot("catalog-retry");
    await input.fill("GPT-6.2");
    assert(await options.first().isEnabled());
    await input.fill("OpenCode V4.1");
    await page.evaluate(()=>{
      const state = window.picker;
      state.catalog={...state.catalog,models:state.catalog.models.filter(m=>!m.modelId.endsWith("v4.1-pro"))};
    });
    await retry.click();
    await issue.waitFor({state:"hidden"});
    assert.equal(await input.inputValue(),"OpenCode V4.1");
    await page.evaluate(()=>window.picker.resumeScan());
    await page.waitForTimeout(180);
    assert.equal(await options.count(),1);
    assert(await options.first().isEnabled());
    assert.match(await options.first().innerText(),/Flash/i);
    assert(await focus(".model-picker__head input"));
    await press("Enter");
    await page.waitForFunction(()=>window.picker.binding?.modelId==="opencode-go/deepseek-v4.1-flash");
    assert.deepEqual(await page.evaluate(()=>[window.picker.reads,window.picker.changes.length,window.sent.length]),[3,1,0]);

    await open("?scene=ref&picker-test&fresh");
    await page.evaluate(()=>{window.picker.failScan=true});
    await toggle.click();
    await issue.waitFor();
    assert.match(await issue.innerText(),/暂时无法读取/);
    assert.equal(await page.locator(".model-picker__sources button").filter({hasText:"OpenCode Go"}).count(),0);
    await page.evaluate(()=>{window.picker.failScan=false;window.picker.catalog={models:[],sources:[],note:null}});
    await retry.click();
    await issue.waitFor({state:"hidden"});
    assert.equal(await options.count(),3);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    console.log("PASS 8s catalog timeout, cached timestamp, shared read-only, native available, same query on retry, late response ignored, cold failure vs empty");
  }
  if (run("catalog-large")) {
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&picker-test&big-list");
    const toggle = q(".composer-select--model");
    await toggle.click();
    const search = q(".model-picker__head input");
    await search.waitFor();
    await page.locator(".model-picker__sources button").filter({hasText:"OpenCode Go"}).first().click();
    const list = page.locator(".model-picker__list button");
    assert.equal(await list.count(),350);
    const clock = () => page.evaluate(()=>performance.now());
    const start = await clock();
    await search.fill("Go catalog-350");
    assert.equal(await list.count(),1);
    assert.match(await list.innerText(),/catalog-350/i);
    const searchMs = Math.round(await clock()-start);
    await shot("catalog-350");
    const expected = {entryId:"engine",modelId:"opencode-go/catalog-350"};
    await press("Enter");
    await page.waitForFunction(()=>document.querySelector(".composer-select--model")?.innerText.includes("OpenCode Go"));
    assert.deepEqual(await page.evaluate(()=>window.picker.binding),expected);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    await q(".composer__editor").click();
    await page.keyboard.insertText("仅测试目标绑定");
    const beforeSend = await clock();
    await press("Control+Enter");
    await page.waitForFunction(()=>window.sent.length===1);
    const result = await page.evaluate(()=>({sent:window.sent,...window.picker.dispatched,text:window.lastSend.text}));
    assert.deepEqual(result.sent,["scene-session-greet-en-zh"]);
    assert.deepEqual(result.binding,expected);
    // A new ACP process may receive the prior transcript before the current turn.
    assert.equal(result.text.trim().split("\n").at(-1),"仅测试目标绑定");
    assert.equal(result.text.split("仅测试目标绑定").length,2);
    console.log("PASS 350 shared models, filtered last, confirmed binding, one mock send", {searchMs, dispatchMs:Math.round(result.at-beforeSend)});
  }
  if (run("model-picker")) {
    const menu=q(".composer-menu--models"), toggle=q(".composer-select--model");
    const list=page.locator(".model-picker__list button");
    const search = q(".model-picker__head input");
    const source = name => page.locator(".model-picker__sources button").filter({hasText:name}).first();
    const chosen = name => menu.locator('button[aria-selected=true]').filter({hasText:name});
    const pick = name => list.filter({hasText:name}).first().click();
    const enter=async()=>{
      await toggle.click();
      await search.waitFor();
      await page.waitForTimeout(220);
      assert(await focus(".model-picker__head input"));
      assert(await menu.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=0 && r.left>=0 && r.right<=window.innerWidth+1 && r.bottom<=window.innerHeight+1 &&
          el.scrollWidth<=el.clientWidth+1;
      }));
    };
    const changes = () => page.evaluate(()=>window.picker.changes.map(change=>change.selection));
    const openPicker = async (suffix="") => {
      await open("?scene=ref&picker-test"+suffix);
      await enter();
      await source("OpenCode Go").waitFor();
    };
    const photo = async name => {
      if (output) await menu.screenshot({path:join(output,name+".png"),animations:"disabled"});
    };

    await page.setViewportSize({width:1280,height:820});
    await openPicker();
    assert.equal(await chosen("GPT-6.2").count(),1);
    await press("ArrowLeft");
    assert(await focus(".model-picker__sources button[aria-pressed=true]"));
    await press("ArrowDown");
    assert.equal(await source("OpenCode Go").getAttribute("aria-pressed"),"true");
    assert.equal(await list.count(),5);
    assert.match(await q(".composer-route").innerText(),/Codex CLI.*GPT-6.2/s);
    await press("ArrowRight");
    assert(await focus(".model-picker__head input"));
    await search.fill("equal-id");
    assert.equal(await list.count(),2);
    assert.match(await list.nth(0).innerText(),/Workspace · 1/);
    assert.match(await list.nth(1).innerText(),/Workspace · 2/);
    await search.fill("no hits at all");
    await press("Enter");
    assert.equal(await list.count(),0);
    assert(await q(".model-picker__empty").isVisible());
    await search.fill("openCode   V4.1");
    assert.equal(await list.count(),2);
    assert.equal(await source("OpenCode Go").getAttribute("aria-pressed"),"true");
    await search.evaluate(el=>el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true})));
    assert.deepEqual(await changes(),[]);
    await page.evaluate(()=>{window.picker.slow=true;});
    await press("Enter");
    await page.waitForFunction(()=>!!window.picker.resumeBind);
    assert(!await menu.count());
    const expected = {entryId:"engine",modelId:"opencode-go/deepseek-v4.1-flash"};
    assert.deepEqual(await changes(),[expected]);
    assert(!/OpenCode Go/.test(await toggle.innerText()));
    const field = q(".composer__editor");
    await field.focus();
    await page.keyboard.insertText("测试切换，保留草稿");
    await press("Enter");
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    assert.match(await field.innerText(),/保留草稿/);
    await page.evaluate(()=>{window.picker.slow=false;window.picker.resumeBind()});
    await page.waitForFunction(()=>document.querySelector(".composer-select--model")?.innerText.includes("OpenCode Go"));
    await enter();
    assert.equal(await source("OpenCode Go").getAttribute("aria-pressed"),"true");
    assert.equal(await chosen("DeepSeek V4.1 Flash").count(),1);
    assert.match(await q(".composer-route").innerText(),/Codex CLI.*OpenCode Go/s);
    await shot("model-picked");
    await photo("model-picked-menu");
    assert(await q(".model-picker__sources").evaluate(rail=>{
      const bounds=rail.getBoundingClientRect();
      return [...rail.children].every(child=>{
        const rect=child.getBoundingClientRect();
        const mid=rect.y+rect.height/2;
        return mid<bounds.top || mid>bounds.bottom ||
          (rect.y>=bounds.y-1 && rect.bottom<=bounds.bottom+1);
      });
    }),"opening the current source must reveal complete rows");
    await source("OpenAI").click();
    await page.evaluate(()=>{window.picker.fail=true});
    await pick("GPT-6.1");
    await q(".toast.is-error").waitFor();
    assert.match(await toggle.innerText(),/OpenCode Go/);
    await page.evaluate(()=>{window.picker.fail=false});
    await enter();
    await source("Workspace · 2").click();
    await pick("equal-id");
    await page.waitForFunction(()=>window.picker.binding?.entryId==="org-b");
    await enter();
    await search.fill("equal-id");
    assert.equal(await menu.locator('button[aria-selected=true]').count(),1);
    assert.equal(await chosen("Workspace · 2").count(),1);
    await search.fill("");
    await source("OpenRouter").click();
    await q(".model-picker__custom input").fill("  custom/fast-v1  ");
    await press("Enter");
    await page.waitForFunction(()=>window.picker.binding?.entryId==="team");
    assert.deepEqual((await changes()).at(-1),{entryId:"team",modelId:"custom/fast-v1"});
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    await enter();
    assert.equal(await source("OpenRouter").getAttribute("aria-pressed"),"true");
    assert.equal(await q(".model-picker__custom input").inputValue(),"custom/fast-v1");
    await source("最近使用").click();
    assert.match(await q(".model-picker__list").innerText(),/Workspace · 2/);
    assert.doesNotMatch(await q(".model-picker__list").innerText(),/Workspace · 1/);
    await pick("DeepSeek V4.1 Flash");
    await page.waitForFunction(()=>window.picker.binding?.entryId==="engine");
    assert.deepEqual((await changes()).at(-1),expected);
    assert(!await page.evaluate(()=>window.sent.length));

    // An old result finishing after a credential change may not repopulate the
    // cache, win a re-opened picker, or cause a redundant third read.
    assert.deepEqual(await page.evaluate(async()=>{
      const {getBridgeModels,invalidateBridgeModels,peekBridgeModels}=await import("/src/lib/bridge.ts");
      const state=window.picker;
      const before=state.reads;
      state.slowScan=true;
      invalidateBridgeModels("codex");
      const old=getBridgeModels("codex");
      state.catalog={models:[],sources:[],note:"refresh"};
      invalidateBridgeModels("codex");
      const fresh=await getBridgeModels("codex");
      state.resumeScan();
      const late=await old;
      const again=await getBridgeModels("codex");
      return [fresh.note,late.note,again===fresh,peekBridgeModels("codex")===fresh,state.reads-before];
    }),["refresh","refresh",true,true,2]);
    await openPicker("&pstyle=classic");
    await source("OpenCode Go").click();
    await photo("model-go-classic");
    await press("Escape");
    assert(await focus(".composer-select--model"));

    await page.setViewportSize({width:968,height:552});
    await openPicker("&english&pstyle=relaxed&pscheme=dark");
    await source("OpenCode Go").click();
    await photo("model-go-night");
    await press("Escape");
    await page.evaluate(async()=>{
      window.picker.catalog={models:[],sources:[],note:null};
      const {invalidateBridgeModels}=await import("/src/lib/bridge.ts");
      invalidateBridgeModels("codex");
    });
    await enter();
    assert.equal(await q(".model-picker__sources").count(),0);
    assert.equal(await list.count(),3);
    assert((await q(".model-picker__body").boundingBox()).height<=122);
    await photo("model-one-source");
    await press("Escape");
    await page.setViewportSize({width:1280,height:820});
    console.log("PASS model picker, global search, exact account, custom id, keyboard, composition, slow bind, protected prompt and refused unbind");
  }
  if (run("effort")) {
    const slider = q(".effort-scale__control"), menu = q(".composer-menu--models");
    const start = async (flags, count) => {
      await open("?scene=ref&effort-test&"+flags);
      await q(".composer-select--model").click();
      await menu.waitFor();
      await page.waitForTimeout(300);
      if (count) {
        assert.equal(await slider.getAttribute("aria-valuemax"),String(count));
        assert.equal(await page.locator(".effort-scale__track > span").count(),count);
        assert(await q(".effort-scale").evaluate(el=>el.scrollWidth<=el.clientWidth));
      } else assert(!await slider.count());
    };
    const writes = () => page.evaluate(()=>window.effortTest.writes.map(e=>e.config.value));
    const confirm = async values => {
      await page.waitForFunction(n=>window.effortTest.writes.length>=n,values.length,{timeout:3000});
      await page.waitForTimeout(110);
      assert.deepEqual(await writes(),values);
    };
    const picture = async name => {
      if (!output) return;
      await menu.screenshot({path: join(output, name + ".png"), animations:"disabled"});
    };
    const track = async () => {
      const {x,y,width,height}=await q(".effort-scale__track").boundingBox();
      return fraction => page.mouse.move(x+width*fraction,y+height/2,{steps:4});
    };
    await start("pstyle=classic",4);
    await picture("effort-classic");
    const classicWidth = (await menu.boundingBox()).width;
    await press("Escape");
    await q(".composer-select--effort").click();
    await slider.waitFor();
    assert(await focus(".effort-scale__control"));
    await press("Home");
    await confirm(["default"]);
    await press("Escape");
    assert(await focus(".composer-select--effort"));

    await start("pstyle=relaxed&long-scale",8);
    assert.equal((await menu.boundingBox()).width,classicWidth);
    await picture("effort-eight");
    const move = await track();
    await move(0.25);
    await page.mouse.down();
    await move(1);
    const w = (await q(".effort-scale__track").boundingBox()).width;
    await move(6/7);
    assert.equal((await q(".effort-scale__track").boundingBox()).width,w);
    assert.equal(await q(".effort-scale__value").innerText(),"ultra-fast-2048");
    assert.deepEqual(await writes(),[]);
    await page.mouse.up();
    await confirm(["ultra-fast-2048"]);
    assert.equal(await slider.getAttribute("aria-valuenow"),"7");
    await move(0);
    await page.mouse.down();
    await move(.5);
    await slider.evaluate(el=>el.dispatchEvent(new PointerEvent("pointercancel",{bubbles:true})));
    await page.mouse.up();
    assert.deepEqual(await writes(),["ultra-fast-2048"]);
    assert.equal(await slider.getAttribute("aria-valuenow"),"7");
    await slider.focus();
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.down("ArrowLeft");
    assert.deepEqual(await writes(),["ultra-fast-2048"]);
    assert.equal(await slider.getAttribute("aria-valuenow"),"5");
    await page.keyboard.up("ArrowLeft");
    await confirm(["ultra-fast-2048","max"]);
    await press("End");
    await confirm(["ultra-fast-2048","max","persistent"]);
    await press("End");
    await confirm(["ultra-fast-2048","max","persistent"]);
    await page.evaluate(()=>window.effortTest.reject=true);
    await press("Home");
    await confirm(["ultra-fast-2048","max","persistent","low"]);
    assert.equal(await slider.getAttribute("aria-valuenow"),"8");

    await start("pstyle=relaxed&pscheme=dark&reverse-scale&english",5);
    assert.equal(await q("html").getAttribute("data-theme"),"dim");
    await picture("effort-night");
    await slider.focus();
    await press("ArrowRight");
    await confirm(["xhigh"]);
    await page.keyboard.down("ArrowLeft");
    await press("Escape");
    await page.keyboard.up("ArrowLeft");
    assert(!await menu.count());
    await confirm(["xhigh"]);
    await start("two-stops",2);
    await slider.focus();
    await press("ArrowDown");
    await confirm(["low"]);
    await start("only-one",1);
    assert.equal(await slider.getAttribute("aria-disabled"),"true");
    await start("numbers",3);
    await slider.focus();
    await press("End");
    await page.waitForTimeout(250);
    assert.equal((await writes()).at(-1),.9);
    await start("off-scale",0);
    assert.equal(await q(".composer-select--effort").count(),0);
    console.log("PASS adaptive effort, two to eight levels, unknown id, classic, dark English, mouse drag/cancel, keyboard, numeric, rejection and unsupported");
  }
  if (run("command-status")) {
    await page.setViewportSize({width:1320,height:820});
    await open("?scene=ref&command-status");
    const heading = q("#context-tasks .rail-heading");
    if (await heading.getAttribute("aria-expanded")==="false") await heading.click();
    const row = page.locator(".rail-bg").filter({hasText:"rime"});
    const stop = row.locator("button.rail-ib");
    await stop.waitFor({timeout:6000});
    assert.match(await row.innerText(),/命令/);
    const update = flags => page.evaluate(flags=>{
      Object.assign(window.commandFixture,flags);
      document.dispatchEvent(new Event("visibilitychange"));
    },flags);
    await update({offline:true});
    await row.getByText("核对中").waitFor();
    await update({offline:false});
    await row.getByText("核对中").waitFor({state:"hidden"});
    await stop.evaluate(b=>{b.click();b.click()});
    await row.getByText("停止中").waitFor();
    assert.equal(await stop.isDisabled(),true);
    await page.waitForFunction(()=>!!window.commandFixture.stop);
    await page.evaluate(()=>window.commandFixture.stop(false));
    await page.getByText("未能确认命令已停止，正在刷新任务列表。").first().waitFor();
    await row.getByText("停止中").waitFor({state:"hidden"});
    assert.equal(await stop.isEnabled(),true);
    await update({hold:true});
    await page.waitForFunction(()=>!!window.commandFixture.read);
    await stop.click();
    await page.waitForFunction(()=>!!window.commandFixture.stop);
    await page.evaluate(()=>window.commandFixture.stop(true));
    await stop.waitFor({state:"detached"});
    await page.evaluate(()=>window.commandFixture.read());
    await page.waitForTimeout(220);
    assert.equal(await stop.count(),0,"an older snapshot must not restore Stop");
    assert.deepEqual(await page.evaluate(()=>window.commandFixture.stops),
      Array(2).fill(["scene-terminal-rime-test","scene-session-greet-en-zh"]));
    await update({empty:true});
    await row.waitFor({state:"detached"});
    console.log("PASS quiet command, failed poll, recovery, double stop, failed stop, exact owner, late read and confirmed empty");
  }
  if (run("sections")) {
    const left = q(".rail-toggle--left"), right = q(".rail-toggle--right");
    const heading = section => q(section+" .rail-heading");
    const fold = q("button.chat-section__title");
    const check = async (button, expanded) => assert.equal(await button.getAttribute("aria-expanded"),String(expanded));
    const settle = async () => {
      await q(".app-shell").waitFor();
      await page.waitForTimeout(550);
    };
    await page.setViewportSize({width:1280,height:820});
    await open("?scene=ref&keep-sides");
    const paths = [[".si-sec",".si-env__project"],["#context-tasks",".rail-task"],
      ["#context-agents",".rail-agent__main"],["#context-changes",".rail-file"]];
    const quota = q("#context-usage .quota-dial");
    const diameter = (await quota.boundingBox()).width;
    for (const [section,item] of paths) {
      const button = heading(section);
      await check(button,false);
      assert.equal(await page.locator(item+":visible").count(),0);
      await button.focus();
      await press("Space");
      await check(button,true);
      await q(item).waitFor();
    }
    assert.equal((await quota.boundingBox()).width, diameter);
    await shot("all-sections");
    for (const [section] of paths.slice(0,-1)) await heading(section).click();
    await fold.click();
    await check(fold,false);
    assert.equal(await page.locator(".chat-row:visible").count(),0);
    await right.click();
    await check(right,false);
    await page.reload({waitUntil:"domcontentloaded"});
    await settle();
    await check(right,false);
    await check(fold,false);
    await shot("without-context");
    await right.click();
    await page.waitForTimeout(360);
    await check(heading("#context-changes"),true);
    await check(heading("#context-tasks"),false);
    await heading("#context-changes").click();
    await fold.focus();
    await press("Enter");
    await check(fold,true);
    assert.equal(await page.locator(".chat-row:visible").count(),3);
    assert(await q(".chat-list").evaluate(el=>el.scrollHeight<=el.clientHeight+1),"no clipped final chat or extra scrollbar");
    await page.setViewportSize({width:970,height:660});
    await page.waitForTimeout(320);
    // The side we explicitly opened has priority for this window only.
    await check(left,false);
    await check(right,true);
    await page.reload({waitUntil:"domcontentloaded"});
    await settle();
    await check(left,true);
    await check(right,false);
    await page.setViewportSize({width:1280,height:820});
    await page.waitForTimeout(320);
    await check(left,true);
    await check(right,true);
    await check(fold,true);
    await q(".chat-row").first().click();
    await q(".chat-row.is-active").waitFor();
    const selected = await q(".chat-row.is-active strong").innerText();
    await page.locator(".session-row__select").filter({hasText:"测试改成 vitest"}).first().click();
    await fold.click();
    await check(fold,false);
    const tab = page.locator(".editor-tab__select").filter({hasText:selected}).first();
    if (!await tab.isVisible()) {
      await q(".project-tab-filter__trigger").click();
      await q(".project-tab-filter__menu").getByRole("option", {name:"聊天", exact:true}).click();
    }
    await tab.click();
    await q(".chat-row.is-active").waitFor();
    await check(fold,true);
    await left.click();
    await page.reload({waitUntil:"domcontentloaded"});
    await settle();
    await check(left,false);
    await left.click();
    console.log("PASS side sections fold independently, restore explicit choices, reveal the current chat, preserve quota geometry and recover after auto-fit");
  }
  if (run("rail-default")) {
    await page.setViewportSize({width:1280,height:800});
    await open("?scene=ref&keep-sides&rail-default");
    const right = q(".rail-toggle--right");
    assert.equal(await right.getAttribute("aria-expanded"), "false");
    assert.equal(await q(".context-panel").isVisible(), false);
    assert.equal(await page.evaluate(() => localStorage.getItem("marionette-section-context")), null);
    await right.click();
    assert.equal(await right.getAttribute("aria-expanded"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("marionette-section-context")), "open");
    await page.reload({waitUntil:"domcontentloaded"});
    await q(".app-shell").waitFor();
    assert.equal(await right.getAttribute("aria-expanded"), "true");
    await right.click();
    assert.equal(await right.getAttribute("aria-expanded"), "false");
    assert.equal(await page.evaluate(() => localStorage.getItem("marionette-section-context")), "closed");
    await page.reload({waitUntil:"domcontentloaded"});
    await q(".app-shell").waitFor();
    assert.equal(await right.getAttribute("aria-expanded"), "false");
    console.log("PASS default closed context rail and explicit open/closed preferences");
  }
  if (run("rails")) {
    const left = q(".rail-toggle--left"), right = q(".rail-toggle--right");
    const visible = async (a,b,label) => {
      await page.waitForTimeout(270);
      assert.deepEqual([await left.getAttribute("aria-expanded"),await right.getAttribute("aria-expanded")],
        [String(a), String(b)],label);
      assert.deepEqual([await q(".left-rail").isVisible(),await q(".context-panel").isVisible()],[a,b],label);
      const blocked = await page.locator([
        ".rail-toggle",".sidebar-search input",".shelf-search__hint",".window-controls__btn",".context-panel__tab",
        ".editor-tab__new",".editor-tab.is-active .editor-tab__select",".split-workspace__switch button"
      ].map(s=>s+":visible").join(",")).evaluateAll(nodes=>nodes.filter(el=>{
        const r=el.getBoundingClientRect();
        return ![0.2,0.5,0.8].every(at=>el.contains(document.elementFromPoint(r.x+at*r.width,r.y+r.height/2)));
      }).map(el=>el.className));
      assert.deepEqual(blocked,[],label+" clickable");
    };
    const grip = side => q(".panel-resizer--" + side);
    const drag = async (side, delta, interrupt) => {
      const {x, y, width, height} = await grip(side).boundingBox();
      const midX = x + width / 2, midY = y + height / 2;
      await page.mouse.move(midX, midY);
      await page.mouse.down();
      await page.mouse.move(midX + delta, midY, {steps: 4});
      if (interrupt) await interrupt();
      await page.mouse.up();
      assert(!(await q("body.is-panel-resizing").count()));
    };
    const widths = async (l, r) => {
      await page.waitForTimeout(190);
      assert.deepEqual(await q(".workspace-grid").evaluate(el =>
        ["left","right"].map(side => parseInt(el.style.getPropertyValue("--"+side+"-panel-width")))), [l,r]);
      assert.deepEqual(await q(".workspace-grid").evaluate(() => JSON.parse(localStorage.getItem("marionette-layout"))),
        {leftWidth:l,rightWidth:r});
      for (const [side,width] of [["left",l],["right",r]]) {
        assert.equal(Number(await grip(side).getAttribute("aria-valuenow")),width);
      }
      await visible(true,true,"resize " + l + "/" + r);
    };
    for(const scene of ["", "&psplit=1", "&pstyle=classic", "&english&min-rails"]) {
      await page.setViewportSize({width:1280,height:800});
      await open("?scene=ref" + scene);
      await visible(true,true,"wide "+scene);
      await left.focus();
      await press("Space");
      await visible(false,true,"without shelf "+scene);
      assert(await focus(".rail-toggle--left"));
      await right.click();
      await visible(false,false,"without rails "+scene);
      if (scene.includes("split")) await shot("split-full");
      await left.click();
      await right.click();
      await visible(true,true,"restored "+scene);
      if (scene.includes("min-rails")) {
        const initial = Number(await grip("left").getAttribute("aria-valuenow"));
        await drag("left", 26);
        await widths(initial + 26, 292);
        await drag("left", -52, () => press("Escape"));
        await drag("right", -88, () => page.evaluate(() => window.dispatchEvent(new Event("blur"))));
        await widths(initial + 26, 292);
        await drag("left", -160);
        await drag("right", 80);
        await widths(180,280);
        await page.mouse.move(640,500);
        assert(await q(".shelf-search__hint svg").isVisible());
        assert(await q(".sidebar-search input").evaluate(input => {
          const ctx = document.createElement("canvas").getContext("2d");
          ctx.font = getComputedStyle(input).font;
          return ctx.measureText(input.placeholder).width <= input.clientWidth;
        }), "the complete search hint must fit at 180px");
        await shot("rails-min");
        await q(".shelf-search__hint").click();
        await q(".command-palette").waitFor();
        await press("Escape");
        await grip("left").focus();
        await press("ArrowRight");
        await grip("right").focus();
        await press("ArrowLeft");
        await press("Shift+ArrowRight");
        await widths(188,287);
        await press("Enter");
        await grip("left").dblclick();
        await widths(248,292);
        // At 1200px both rails fit with the 46px app dock; the right
        // resize must still reserve the shelf and the minimum center width.
        await page.setViewportSize({width:1200,height:700});
        await page.waitForTimeout(270);
        await drag("right", -210);
        await widths(248,414);
        await grip("left").focus();
        await press("End");
        await widths(248,414);
        continue;
      }
      await page.setViewportSize({width:960,height:640});
      await visible(false,true,"explicit right at 960 "+scene);
      await left.click();
      await visible(true,false,"shelf at 960 "+scene);
      if (!scene) await shot("narrow-chat");
      await page.setViewportSize({width:1280,height:800});
      await visible(true,true,"wide again "+scene);
      assert(await page.locator("#context-usage .quota-dial:visible").count() >= 3);
    }
    console.log("PASS both rails reachable by keyboard and mouse across narrow, wide, split, classic and minimum widths");
  }
  if (run("layout")) {
    await open("?scene=ref&psplit=1");
    await page.getByText("这个对话使用 Pi", {exact:true}).first().waitFor();
    const hit = () => page.locator(".send-button--send:visible").evaluateAll(nodes => nodes.map(btn => {
      const rect = btn.getBoundingClientRect();
      return [0.25, 0.5, 0.75].every(f => btn.contains(document.elementFromPoint(rect.left+f*rect.width,rect.top+rect.height/2)));
    }));
    for (const width of [1280,1140,1120,1060,1024,980,960,1280]) {
      await page.setViewportSize({ width, height:width === 960 ? 640 : 820 });
      await page.waitForTimeout(340);
      if (width === 960 || width === 1280) await shot("panes-" + width);
      assert.deepEqual(await hit(),[true,true,true],String(width));
      if(width===960) {
        const covered=await page.locator(".app-dock button").evaluateAll(nodes=>nodes.filter(n=>{
          const b=n.getBoundingClientRect();return !n.contains(document.elementFromPoint(b.left+b.width/2,b.bottom-4));
        }).map(n=>n.innerText));
        assert.deepEqual(covered,[]);
      }
      for(const selector of [".editor-tab__new",".editor-tab.is-active .editor-tab__select"]) {
        const unreachable = await page.locator(selector + ":visible").evaluateAll(nodes=>nodes.filter(n=>{
          const b=n.getBoundingClientRect();return !n.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
        }).map(n=>n.outerHTML.slice(0,90)));
        assert.deepEqual(unreachable,[],width+"px "+selector);
      }
    }
    assert.equal(await page.locator(".workspace-grid.is-right-collapsed").count(),0);
    const firstInput = page.locator(".composer__editor:visible").first();
    await firstInput.click();
    await page.keyboard.insertText("三分屏里的很长草稿。".repeat(80));
    await page.setViewportSize({width:960,height:640});
    await page.waitForTimeout(380);
    const separator = q(".composer__resize");
    await separator.press("End");
    await page.waitForTimeout(220);
    assert.deepEqual(await hit(),[true,true,true],"tall editor in split");
    await separator.press("Home");
    await page.waitForTimeout(220);
    assert.deepEqual(await hit(),[true,true,true],"long split draft");
    await page.setViewportSize({width:960,height:410});
    const buttons = page.locator(".split-workspace__switch button");
    await buttons.first().waitFor();
    await shot("stacked");
    for (const button of await buttons.all()) {
      await button.click();
      await page.waitForTimeout(150);
      assert.deepEqual(await hit(),[true]);
    }
    await page.setViewportSize({width:980,height:680});
    await page.waitForTimeout(360);
    assert((await firstInput.innerText()).includes("三分屏里的很长草稿"));
    await open();
    await shot("narrow");
    const name = q(".composer-compact-hub__label");
    assert(await name.evaluate(n => n.clientWidth >= n.scrollWidth));
    console.log("PASS split controls, stacked views, rail restoration, compact model label");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
