/**
 * Bundled skill regression: the spec-card skill exists, teaches the real
 * ```spec schema/limits (cross-checked against src/lib/specSchema.ts), and is
 * wired into the startup seeding path (so new users see it in 技能 without
 * configuring anything).
 *
 * Run: node scripts/verify-spec-skill.mjs
 */
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const skillPath = path.join(
  root,
  "src-tauri",
  "bundled-skills",
  "marionette-spec-cards",
  "SKILL.md",
);
const schemaPath = path.join(root, "src", "lib", "specSchema.ts");
const rustModulePath = path.join(root, "src-tauri", "src", "bundled_skills.rs");
const mainPath = path.join(root, "src-tauri", "src", "main.rs");

assert.ok(existsSync(skillPath), `missing bundled skill: ${skillPath}`);
// Git on Windows checks these files out with CRLF; the content checks and
// example fences below are written against the normalized LF form.
const readText = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const skill = readText(skillPath);
const schema = readText(schemaPath);
const rustModule = readText(rustModulePath);
const main = readText(mainPath);

// --- Frontmatter / discoverability -----------------------------------------
assert.match(skill, /^---\n/, "SKILL.md must start with frontmatter");
const front = skill.slice(0, skill.indexOf("\n---", 4));
assert.match(front, /^name:\s*spec-cards\s*$/m, "frontmatter name");
assert.match(front, /^description:\s*\S+/m, "frontmatter description");
assert.ok(
  skill.includes("```spec"),
  "skill must tell the agent the ```spec fence syntax",
);
assert.ok(
  rustModule.includes('id: "marionette-spec-cards"') &&
    rustModule.includes('include_str!("../bundled-skills/marionette-spec-cards/SKILL.md")'),
  "bundled_skills.rs must embed the SKILL.md",
);
assert.ok(
  rustModule.includes("bundled-skills.json"),
  "seed state file must be recorded for idempotent seeding",
);
assert.ok(
  main.includes("bundled_skills::seed_all()"),
  "startup must call bundled_skills::seed_all()",
);

// --- Content covers every spec type and action field ------------------------
for (const token of ["card", "table", "steps", "chart", "actions", "tone", "ok", "warn", "err", "dim"]) {
  assert.ok(skill.includes(token), `skill documentation misses \`${token}\``);
}
for (const state of ["done", "active", "todo", "error"]) {
  assert.ok(skill.includes(state), `skill documentation misses step state \`${state}\``);
}
for (const chart of ["bar", "line", "pie"]) {
  assert.ok(skill.includes(`"${chart}"`), `skill documentation misses chart kind \`${chart}\``);
}

// --- Limits match specSchema.ts --------------------------------------------
const rawLimit = Number(/SPEC_RAW_LIMIT\s*=\s*(\d+)/.exec(schema)?.[1]);
assert.ok(rawLimit > 0, "SPEC_RAW_LIMIT not found in specSchema.ts");
assert.ok(skill.includes(String(rawLimit)), `skill must state the raw JSON limit ${rawLimit}`);

const limitsBlock = /const LIMITS\s*=\s*\{([\s\S]*?)\}\s*as const/.exec(schema)?.[1] ?? "";
const limits = {};
for (const match of limitsBlock.matchAll(/(\w+):\s*(\d+)/g)) {
  limits[match[1]] = Number(match[2]);
}
assert.ok(Object.keys(limits).length > 10, "LIMITS block not parsed");
for (const key of ["title", "fields", "columns", "rows", "steps", "series", "points", "actions"]) {
  assert.ok(limits[key] > 0, `LIMITS.${key} missing`);
  assert.ok(
    skill.includes(String(limits[key])),
    `skill must document LIMITS.${key} = ${limits[key]}`,
  );
}

// --- Copyable examples are complete JSON triples ----------------------------
const exampleFences = [...skill.matchAll(/```spec\n([\s\S]*?)\n```/g)].map((m) => m[1]);
assert.ok(exampleFences.length >= 3 && exampleFences.length <= 4, `expected 2-3 examples plus a canvas, got ${exampleFences.length}`);
assert.equal(exampleFences.filter(json => JSON.parse(json).type === "canvas" && JSON.parse(json).version === 1).length, 1);
for (const [index, json] of exampleFences.entries()) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    assert.fail(`example #${index + 1} is not valid JSON: ${error.message}`);
  }
  assert.equal(typeof parsed.type, "string", `example #${index + 1} needs a type`);
}

console.log(`verify-spec-skill: OK (${exampleFences.length} examples)`);
