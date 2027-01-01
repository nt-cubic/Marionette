import assert from "node:assert/strict";
import type { TabGroup } from "../src/lib/tabGroups.ts";
import { projectMenuOptions, projectMenuPath, projectOwnerHints, projectSessionToRestore, projectTabGroups } from "../src/lib/projectTabFilter.ts";

const groups: TabGroup[] = [
  { key: "project:a", kind: "project", label: "A", projectId: "a", tabIds: ["a-1", "a-2"], lastActiveAt: 2 },
  { key: "project:b", kind: "project", label: "B", projectId: "b", tabIds: ["b-1"], lastActiveAt: 1 },
  { key: "group:chat", kind: "chat", label: "Chat", tabIds: ["chat-1"], lastActiveAt: 4 },
  { key: "group:surface", kind: "surface", label: "", tabIds: ["memo"], lastActiveAt: 0 },
];

assert.deepEqual(projectTabGroups(groups, "a", "a-2").map((group) => group.key), ["project:a"]);
assert.deepEqual(projectTabGroups(groups, "b", "a-2").map((group) => group.tabIds), [["a-2"], ["b-1"]]);
assert.deepEqual(projectTabGroups(groups, "a", "b-1").map((group) => group.tabIds), [["a-1", "a-2"], ["b-1"]]);
assert.deepEqual(projectTabGroups(groups, "b", "chat-1").map((group) => group.key), ["project:b", "group:chat"]);
assert.deepEqual(projectTabGroups(groups, "project-chat", "a-1").map((group) => group.tabIds), [["a-1"], ["chat-1"]]);
assert.deepEqual(projectTabGroups(groups, "b", "memo").map((group) => group.key), ["project:b", "group:surface"]);
assert.equal(projectSessionToRestore("a", ["a-1", "a-2"], new Map([["a", "a-2"]])), "a-2");
assert.equal(projectSessionToRestore("a", ["a-1"], new Map([["a", "closed"]])), "a-1");
assert.equal(projectSessionToRestore("missing", [], new Map()), null);
const roots = [
  {id:"a",name:"Ａpp",rootPath:"D:\\work\\app"},
  {id:"b",name:"app",rootPath:"D:\\review\\app"},
  {id:"c",name:"review",rootPath:"D:\\misc\\review"},
  {id:"d",name:"Chat",rootPath:"C:\\Chat"},
];
const menu = (query: string) => projectMenuOptions(roots, "Chat", query);
assert.deepEqual(menu("").map(row=>row.pathHint),["",roots[0].rootPath,roots[1].rootPath,"",roots[3].rootPath]);
assert.deepEqual(menu(" APP ").map(row=>row.id),["a","b"]);
assert.deepEqual(menu("review").map(row=>row.id),["c","b"]);
assert.deepEqual(menu("d:/REVIEW").map(row=>row.pathHint),[roots[1].rootPath]);
assert.deepEqual(menu("D:\\misc").map(row=>row.pathHint),[roots[2].rootPath]);
assert.deepEqual(menu("missing"),[]);
const owners = projectOwnerHints(roots,"Chat");
assert.deepEqual([...owners], [["a","work"],["b","review"],["d","C:"]]);
const nested = [
  {id:"1", name:"试验台", rootPath:"D:\\研发 部\\原型\\前端\\试验台"},
  {id:"2", name:"试验台", rootPath:"D:/研发 部/交付/前端/试验台"},
  {id:"3", name:"试验台", rootPath:"D:\\维护 部\\交付\\前端\\试验台\\"},
];
assert.deepEqual([...projectOwnerHints(nested,"聊天")], [["1","原型"],["2","研发 部/交付"],["3","维护 部/交付"]]);
assert.equal(projectOwnerHints(nested.slice(0,1),"聊天").size,0);
assert.equal(projectMenuPath("C:\\some-very-long-path\\研发 部\\交付\\前端\\试验台","研发 部/交付"),"…\\研发 部\\交付\\前端\\试验台");
assert.equal(projectMenuPath("D:/work/app","work"),"D:/work/app");
assert.equal(projectMenuPath("D:/some-very-long-path/only-one","missing"),"D:/some-very-long-path/only-one");
console.log("Project filter checks passed: tab isolation, restore, duplicate names, path hints and search ordering.");
