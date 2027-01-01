/**
 * Aggregate runner for the repo's ad-hoc verification scripts (audit P1-E).
 * Runs every script that works offline; scripts needing a live UI, a real
 * engine binary, or an installed zcode-acp-server are excluded on purpose.
 *
 * Usage: npm run verify
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const dir = path.dirname(fileURLToPath(import.meta.url));

// Needs a running UI/engine, a real engine binary, real credentials, or an
// npm-installed adapter. These stay explicit because the aggregate is offline.
// (verify-durability-e2e launches an isolated instance of the app and binds
// two local ports — it is run on its own, see scripts/README.md.
// shoot-readme drives a real browser AND rewrites the tracked images under
// docs/screenshots/ — on 2026-12-06 a failed run left five of them blank.)
const EXCLUDE = new Set([
  "check-ui.mjs",
  "diag-snapshot.mts",
  "t13-real-key-reconcile.mjs",
  "verify-engine-contract.mts",
  "verify-model-source-engine.mjs",
  "verify-rust-sku-e2e.mjs",
  "verify-durability-e2e.mjs",
  "shoot-readme.mjs",
  "patch-zcode-acp-personal-models.mjs",
  // This maintenance command clones or fetches a sibling repository.
  "upstream-watch.mts",
  "verify-all.mjs",
]);

const env = { ...process.env, MARIONETTE_VERIFY_LOCALE: "zh-CN" };

const scripts = readdirSync(dir)
  .filter((f) => (f.endsWith(".mts") || f.endsWith(".mjs")) && !EXCLUDE.has(f))
  .sort();

const failed = [];
for (const script of scripts) {
  // .mjs runs on plain Node; .mts scripts import ../src/* without extensions,
  // which native ESM resolution rejects - they need tsx (as scripts/README says).
  // npx is a .cmd shim, so on Windows it must go through a shell - with every
  // argument quoted, or spaces in the node path break the command line.
  const scriptPath = path.join(dir, script);
  let run;
  if (script.endsWith(".mts")) {
    run = spawnSync(`npx tsx "${scriptPath}"`, {
      stdio: ["ignore", "inherit", "inherit"],
      shell: true,
      env,
    });
  } else {
    run = spawnSync(process.execPath, [scriptPath], {
      stdio: ["ignore", "inherit", "inherit"],
      env,
    });
  }
  const ok = run.status === 0 && !run.error;
  console.log(`\n[verify] ${ok ? "PASS" : "FAIL"} ${script}`);
  if (run.error) console.error(`[verify] spawn error: ${run.error.message}`);
  // The code tells a failed assertion (1) from a process that never ran.
  if (!ok) failed.push(`${script} (exit ${run.status ?? run.signal})`);
}

console.log(`\n[verify] ${scripts.length - failed.length}/${scripts.length} scripts passed.`);
if (failed.length > 0) {
  console.error(`[verify] failed: ${failed.join(", ")}`);
  process.exit(1);
}
