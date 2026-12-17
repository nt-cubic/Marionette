/**
 * Every child process the app starts in the background must be told not to
 * open a console window: the release build is a windowed program, so a console
 * child without CREATE_NO_WINDOW pops a terminal on the user's screen
 * (2026-12-16: the Codex version probe opened several at every launch).
 *
 * Usage: node scripts/verify-no-console-windows.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../src-tauri/src/", import.meta.url));
// Helpers that set the flag themselves on the Command handed to them
// (`run_codex_catalog_probe` in acp_emit.rs sets creation_flags before it runs).
const HIDDEN = /CREATE_NO_WINDOW|hide_console|creation_flags|no_window|output_with_kill_timeout|prepare_command|configure_stdio|run_codex_catalog_probe/;

const bad = [];
let seen = 0;
for (const name of readdirSync(root, { recursive: true })) {
  const file = String(name).replaceAll("\\", "/");
  if (!file.endsWith(".rs") || /(^|\/)tests\.rs$/.test(file)) continue;
  const source = readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n");
  const shipped = source.split(/\n#\[cfg\(test\)\]\n(?:#\[[^\n]*\]\n)*(?:pub(?:\([a-z]+\))? )?mod \w+ \{/)[0];
  const lines = shipped.split("\n");
  lines.forEach((line, index) => {
    if (/^\s*\/\//.test(line)) return;
    const program = line.match(/\bCommand::new\(([^)]*)/);
    if (!program || /"(which|sh|\/bin\/sh|open|xdg-open)"/.test(program[1])) return;
    seen += 1;
    // The flag may sit anywhere between here and the end of this function.
    let top = index;
    while (top > 0 && !/^\s*(?:pub(?:\([a-z]+\))? )?(?:async )?fn /.test(lines[top])) top -= 1;
    const close = `${lines[top].match(/^\s*/)[0]}}`;
    let bottom = index;
    while (bottom < lines.length && lines[bottom] !== close) bottom += 1;
    const scope = lines.slice(Math.max(top, index - 6), bottom);
    if (!HIDDEN.test(scope.join("\n"))) bad.push(`${file}:${index + 1}  ${line.trim()}`);
  });
}

if (bad.length > 0) {
  console.error(`✗ ${bad.length} background process(es) would open a console window:\n  ${bad.join("\n  ")}`);
  process.exit(1);
}
console.log(`✓ no console windows: ${seen} process starts checked`);
