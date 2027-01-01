import assert from "node:assert/strict";
import { normalizeCredentialScan } from "../src/lib/credentialScan";

const scan = normalizeCredentialScan({
  codex: { agent: "codex", restricted: true, entries: [{ id: "codex/login" }], note: "unverified" },
  opencode: { agent: "opencode", entries: [{ id: "opencode/plan" }] },
  claude: { agent: "claude", entries: [], note: "profile missing" },
  grok: { agent: "grok", entries: [], error: "unreadable" },
});
assert.deepEqual(scan.sources.map(x => x.status), ["restricted", "found", "missing", "restricted"]);
assert.equal(scan.sources[0]!.detail, "unverified");
assert.deepEqual(scan.entries?.map(e => e.id), ["opencode/plan"]);
assert.equal(normalizeCredentialScan(scan), scan);
assert.throws(() => normalizeCredentialScan({}));
assert.throws(() => normalizeCredentialScan(null));
console.log("PASS credentials: profile-only indication is not a login, scan errors and confirmed entries stay independent");
