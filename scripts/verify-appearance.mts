import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { migrateStored, resolveAttrs, type Scheme, type Style } from "../src/lib/appearance";

function storage(values: Record<string, string>): Record<string, string> {
  return { ...values };
}

function getFrom(values: Record<string, string>): (key: string) => string | null {
  return (key) => (key in values ? (values[key] ?? null) : null);
}

assert.deepEqual(migrateStored(getFrom(storage({}))), { style: "relaxed", scheme: "system" });
assert.deepEqual(migrateStored(getFrom(storage({ "marionette-theme": "dim" }))), {
  style: "classic",
  scheme: "dark",
});
assert.deepEqual(migrateStored(getFrom(storage({ "marionette-theme": "white" }))), {
  style: "classic",
  scheme: "light",
});
assert.deepEqual(migrateStored(getFrom(storage({ "agentshell-theme": "dim" }))), {
  style: "classic",
  scheme: "dark",
});
// Retired palette "light" maps to 纯白, so its scheme is light.
assert.deepEqual(migrateStored(getFrom(storage({ "marionette-theme": "light" }))), {
  style: "classic",
  scheme: "light",
});
assert.deepEqual(migrateStored(getFrom(storage({ "agentshell-theme": "white" }))), {
  style: "classic",
  scheme: "light",
});
assert.deepEqual(
  migrateStored(getFrom(storage({ "marionette-style": "compact", "marionette-scheme": "light", "marionette-theme": "dim" }))),
  { style: "compact", scheme: "light" },
);
assert.deepEqual(
  migrateStored(getFrom(storage({ "marionette-style": "classic", "marionette-scheme": "system" }))),
  { style: "classic", scheme: "system" },
);
console.log("  ok  migration cases");

function attrs(input: {
  style: Style;
  scheme: Scheme;
  systemDark?: boolean;
  maximized?: boolean;
  compactWhenMaximized?: boolean;
  detached?: boolean;
}) {
  return resolveAttrs({
    style: input.style,
    scheme: input.scheme,
    systemDark: input.systemDark ?? false,
    maximized: input.maximized ?? false,
    compactWhenMaximized: input.compactWhenMaximized ?? true,
    detached: input.detached ?? false,
  });
}

assert.deepEqual(attrs({ style: "classic", scheme: "dark" }), { theme: "dim", style: "classic", density: null });
assert.deepEqual(attrs({ style: "classic", scheme: "light", systemDark: true }), {
  theme: "white",
  style: "classic",
  density: null,
});
assert.deepEqual(attrs({ style: "classic", scheme: "dark", maximized: true, compactWhenMaximized: true, detached: true }), {
  theme: "dim",
  style: "classic",
  density: null,
});
assert.deepEqual(attrs({ style: "relaxed", scheme: "light" }), { theme: "white", style: "soft", density: null });
assert.deepEqual(attrs({ style: "relaxed", scheme: "dark" }), { theme: "dim", style: "soft", density: null });
assert.deepEqual(attrs({ style: "relaxed", scheme: "system", systemDark: false }), {
  theme: "white",
  style: "soft",
  density: null,
});
assert.deepEqual(attrs({ style: "relaxed", scheme: "system", systemDark: true }), {
  theme: "dim",
  style: "soft",
  density: null,
});
assert.deepEqual(attrs({ style: "compact", scheme: "light" }), { theme: "white", style: "soft", density: "compact" });
assert.deepEqual(attrs({ style: "relaxed", scheme: "dark", maximized: true, compactWhenMaximized: true }), {
  theme: "dim",
  style: "soft",
  density: "compact",
});
assert.deepEqual(attrs({ style: "relaxed", scheme: "dark", maximized: true, compactWhenMaximized: false }), {
  theme: "dim",
  style: "soft",
  density: null,
});
assert.deepEqual(attrs({ style: "relaxed", scheme: "dark", detached: true }), {
  theme: "dim",
  style: "soft",
  density: "compact",
});
console.log("  ok  resolveAttrs table");

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const tokensCss = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
for (const token of ["--sh-panel", "--sh-raise", "--sh-float", "--sh-sunk", "--sh-dark"]) {
  assert.match(
    tokensCss,
    new RegExp(`${token}:\\s*initial;`),
    `Classic ${token} must stay unresolved so component fallbacks apply`,
  );
}
const scriptMatch = /<script>\s*([\s\S]*?)<\/script>/i.exec(html);
assert.ok(scriptMatch?.[1], "index.html inline pre-paint script found");
const inlineScript = scriptMatch[1];

function runPrePaint(values: Record<string, string>, search: string, systemDark: boolean) {
  const attributes = new Map<string, string>();
  const style: Record<string, string> = {};
  const documentElement = {
    setAttribute(name: string, value: string) {
      attributes.set(name, String(value));
    },
    removeAttribute(name: string) {
      attributes.delete(name);
    },
    style,
  };
  const sandbox = {
    localStorage: {
      getItem(key: string) {
        return key in values ? (values[key] ?? null) : null;
      },
    },
    document: { documentElement },
    location: { search },
    URLSearchParams,
    window: {
      matchMedia(query: string) {
        return { matches: systemDark, media: query };
      },
    },
  };
  vm.runInNewContext(inlineScript, sandbox, { filename: "index.html" });
  return {
    theme: attributes.get("data-theme") ?? null,
    style: attributes.get("data-style") ?? null,
    density: attributes.get("data-density") ?? null,
    colorScheme: style.colorScheme ?? null,
  };
}

const cases: Array<{
  values: Record<string, string>;
  search: string;
  systemDark: boolean;
  detached: boolean;
}> = [
  { values: {}, search: "", systemDark: false, detached: false },
  { values: {}, search: "", systemDark: true, detached: false },
  { values: {}, search: "?detached=abc", systemDark: false, detached: true },
  { values: {}, search: "?detachedSurface=memo", systemDark: true, detached: true },
  { values: {}, search: "?detachedSurfaceDoc=README.md", systemDark: false, detached: true },
  { values: { "marionette-theme": "white" }, search: "", systemDark: false, detached: false },
  { values: { "marionette-theme": "dim" }, search: "", systemDark: true, detached: false },
  { values: { "agentshell-theme": "white" }, search: "?detached=memo", systemDark: true, detached: true },
  { values: { "agentshell-theme": "light" }, search: "", systemDark: true, detached: false },
  {
    values: { "marionette-style": "classic", "marionette-scheme": "light" },
    search: "?detachedSurface=memo",
    systemDark: false,
    detached: true,
  },
  { values: { "marionette-style": "relaxed", "marionette-scheme": "dark" }, search: "", systemDark: false, detached: false },
  {
    values: { "marionette-style": "relaxed", "marionette-scheme": "system" },
    search: "",
    systemDark: true,
    detached: false,
  },
  {
    values: { "marionette-style": "compact", "marionette-scheme": "light" },
    search: "",
    systemDark: false,
    detached: false,
  },
];

for (const testCase of cases) {
  const migrated = migrateStored(getFrom(testCase.values));
  const expected = resolveAttrs({
    style: migrated.style,
    scheme: migrated.scheme,
    systemDark: testCase.systemDark,
    maximized: false,
    compactWhenMaximized: true,
    detached: testCase.detached,
  });
  const actual = runPrePaint(testCase.values, testCase.search, testCase.systemDark);
  assert.deepEqual(
    actual,
    {
      theme: expected.theme,
      style: expected.style,
      density: expected.density,
      colorScheme: expected.theme === "white" ? "light" : "dark",
    },
    `pre-paint script agrees for ${JSON.stringify(testCase)}`,
  );
}
console.log("  ok  index.html pre-paint script mirrors appearance.ts");

console.log("\nall checks passed");
