# Import the magpie engine source into third_party/magpie (build-only subset).
#
# Vendoring model (product decision 2026-10-16, updated 2026-10): Marionette ships
# the engine INSIDE the exe (compressed) as a factory seed. This importer snapshots
# the build-relevant subset of https://github.com/yetone/magpie (MIT) at a tag;
# updating the baked-in seed = re-run + tools\build-portable.bat.
#
# Default Tag is the latest *stable* GitHub release (non-prerelease). Pin with
# -Tag v0.1.xxxx or env MAGPIE_TAG. build-portable.bat calls this unless
# SKIP_MAGPIE_IMPORT=1.
#
# Kept: main.go, go.mod, go.sum, internal/, plugins/, LICENSE, README.md,
#       THIRD_PARTY_NOTICES (embedded by main.go; optional so old tags still pin),
#       third_party/ (upstream's own local go.mod replacements; optional, see below).
# Dropped: site/ (marketing, ~59MB), build/ (per-OS packaging assets),
#          .github/, docs/ — none of them are needed by the nogui build.
#          Also every testdata/ dir: the go tool ignores them by convention
#          (no runtime code reads them — checked), and upstream v0.1.6552 added
#          session-snapshot fixtures ~275 chars deep that neither Copy-Item
#          (PS 5.1, not longPathAware) nor this repo's git (no core.longpaths)
#          can handle.
#
# Usage:
#   powershell -File tools\import-magpie.ps1
#   powershell -File tools\import-magpie.ps1 -Tag v0.1.1319
param(
    [string]$Tag = ''
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $repoRoot 'third_party\magpie'

# Temp cleanup must never fail the build. A stale clone (a git child still
# finishing checkout) or the AV scanner holding a 100MB pack/index.lock makes
# Remove-Item throw; the directory is disposable and every run gets a fresh
# unique name, so retry a few times and then just walk away.
function Remove-TempBestEffort {
    param([string]$Path, [int]$Tries = 5)
    if (-not (Test-Path $Path)) { return }
    for ($i = 1; $i -le $Tries; $i++) {
        try { Remove-Item -Recurse -Force $Path -ErrorAction Stop; return }
        catch { if ($i -lt $Tries) { Start-Sleep -Milliseconds (200 * $i) } }
    }
    Write-Output "[import] warn: could not clean $Path (still locked); leaving it for a later run"
}

# Directory trees copy through robocopy, not Copy-Item: PS 5.1's Copy-Item is
# not longPathAware and dies mid-copy once a path passes MAX_PATH ("part of
# the path not found"), which upstream's ever-deeper session testdata hit at
# v0.1.6552 (~275 chars). testdata/ dirs are skipped at the same time — the
# go tool ignores them by convention so the build loses nothing, and vendoring
# them would plant >260-char paths into a repo whose git has no
# core.longpaths. robocopy exit codes 0-7 are success, 8+ are failure.
function Copy-TreeRobocopy {
    param([string]$Src, [string]$Dst)
    $null = New-Item -ItemType Directory -Path $Dst -Force
    # cmd /c for the same reason as the git clone below: under Stop, PS 5.1
    # turns a native command's stderr into a terminating error.
    $rcOut = cmd /c "robocopy `"$Src`" `"$Dst`" /E /R:2 /W:1 /NFL /NDL /NJH /NP /XD testdata 2>&1"
    if ($LASTEXITCODE -ge 8) {
        $rcOut | Where-Object { $_ } | Select-Object -Last 12 |
            ForEach-Object { Write-Output "  robocopy: $_" }
        throw "robocopy failed copying $Src -> $Dst (exit $LASTEXITCODE)"
    }
}

if (-not $Tag) {
    if ($env:MAGPIE_TAG -and $env:MAGPIE_TAG.Trim()) {
        $Tag = $env:MAGPIE_TAG.Trim()
    }
}

if (-not $Tag) {
    Write-Output "[import] resolving latest stable release from yetone/magpie ..."
    $headers = @{
        'Accept'     = 'application/vnd.github+json'
        'User-Agent' = 'Marionette-import-magpie'
    }
    try {
        $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/yetone/magpie/releases/latest' -Headers $headers
    } catch {
        throw "failed to query GitHub releases/latest: $_"
    }
    $Tag = [string]$release.tag_name
    if (-not $Tag) { throw 'GitHub releases/latest returned no tag_name' }
    Write-Output "[import] latest stable: $Tag"
}

# Unique temp workspace per run, deliberately: a previous aborted clone (or the
# AV scanner on its pack) can hold `index.lock`/`tmp_pack_*` open for minutes,
# and a shared fixed path turned that into "build fails before it starts"
# (2026-11-12). Nothing here needs a stable path, so never reuse one.
# Sweep corpses of earlier runs (best effort, same prefix).
Get-ChildItem $env:TEMP -Directory -Filter 'marionette-magpie-*' -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-TempBestEffort $_.FullName }
Get-ChildItem $env:TEMP -Directory -Filter 'marionette-import-magpie-*' -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-TempBestEffort $_.FullName }

# The name must stay SHORT. Upstream ships a 181-char test fixture path
# (internal/gateway/testdata/qoder-*/…/agent-*.jsonl); TEMP base is ~34 chars,
# so a verbose per-run suffix pushes the checkout past Windows MAX_PATH and
# git dies with "Filename too long" (2026-11-12 — the untagged release bump to
# v0.1.3833 added that fixture). 8 hex chars is plenty to dodge collisions.
$tmp = Join-Path $env:TEMP ("marionette-magpie-" + [guid]::NewGuid().ToString('N').Substring(0, 8))

Write-Output "[import] shallow clone $Tag ..."
# cmd /c: PS 5.1 turns git's stderr progress into a terminating error under Stop.
# Keep git's own output: on failure it is the only thing that says why (unknown
# tag, path too long, network) — swallowing it turned a 5-second diagnosis into
# guesswork.
$cloneOut = cmd /c "git -c core.longpaths=true clone --depth 1 --branch $Tag https://github.com/yetone/magpie.git `"$tmp`" 2>&1"
if ($LASTEXITCODE -ne 0) {
    $cloneOut | Where-Object { $_ -and ($_ -notmatch 'Updating files:') } | Select-Object -Last 12 |
        ForEach-Object { Write-Output "  git: $_" }
    Remove-TempBestEffort $tmp
    throw "git clone failed for tag $Tag"
}

if (Test-Path $dest) {
    try {
        Remove-Item -Recurse -Force $dest -ErrorAction Stop
    } catch {
        # Unlike the temp dir this one MUST be wiped (stale files would mix with
        # the new tag), so fail — but say what to do about it.
        throw "cannot wipe $dest before import (a running build/dev instance or the AV scanner is holding it): $($_.Exception.Message)"
    }
}
New-Item -ItemType Directory -Path $dest | Out-Null

foreach ($item in @('main.go', 'go.mod', 'go.sum', 'internal', 'plugins', 'LICENSE', 'README.md')) {
    $src = Join-Path $tmp $item
    if (-not (Test-Path $src)) { throw "upstream is missing expected item: $item" }
    if (Test-Path $src -PathType Container) {
        Copy-TreeRobocopy $src (Join-Path $dest $item)
    } else {
        Copy-Item -Force $src $dest
    }
}

# THIRD_PARTY_NOTICES: main.go carries it with `//go:embed` (upstream >= the
# release that added in-binary third-party notices, v0.1.18xx). Without it the
# nogui build dies with `pattern THIRD_PARTY_NOTICES: no matching files found`.
# Optional on purpose: older tags have neither the file nor the embed directive,
# so pinning one must keep working.
$notices = Join-Path $tmp 'THIRD_PARTY_NOTICES'
if (Test-Path $notices) {
    Copy-Item -Force $notices $dest
} else {
    Write-Output "[import] note: $Tag has no THIRD_PARTY_NOTICES (older upstream does not embed it)"
}

# Upstream vendors patched dependencies under its own third_party/ and points at
# them from go.mod (`replace ... => ./third_party/jsonschema`, added in
# v0.1.37xx). Missing that folder kills the Go build with
# "replacement directory ./third_party/jsonschema does not exist", long before
# anything Marionette-side runs — so carry it whenever the tag has one.
# Optional on purpose: older tags have no third_party/ at all and must keep pinning.
$upstreamThirdParty = Join-Path $tmp 'third_party'
if (Test-Path $upstreamThirdParty) {
    Copy-TreeRobocopy $upstreamThirdParty (Join-Path $dest 'third_party')
    $tpNames = (Get-ChildItem $upstreamThirdParty -Name) -join ', '
    Write-Output "[import] upstream third_party/ vendored (local go.mod replacements): $tpNames"
} else {
    Write-Output "[import] note: $Tag has no upstream third_party/ (no local go.mod replacements)"
}

# Guard: every local path replacement in go.mod must resolve inside the subset we
# copied. This is what caught the v0.1.3727 break — fail here with a clear message
# instead of a bare Go error ten minutes into the portable build.
$goModText = [IO.File]::ReadAllText((Join-Path $dest 'go.mod'))
$localReplaces = @([regex]::Matches($goModText, '(?m)^replace\s+(\S+)\s*=>\s*(\.\.?[\\/][^\s]*)') |
    ForEach-Object { [pscustomobject]@{ Module = $_.Groups[1].Value; Path = $_.Groups[2].Value } })
foreach ($r in $localReplaces) {
    $resolved = Join-Path $dest $r.Path
    if (-not (Test-Path $resolved)) {
        throw "go.mod replaces $($r.Module) with local dir '$($r.Path)' but it was not imported — add that upstream folder to the copy list in tools\import-magpie.ps1"
    }
}
if ($localReplaces.Count -gt 0) {
    Write-Output ("[import] go.mod local replacements OK: {0}" -f (($localReplaces | ForEach-Object { $_.Path }) -join ', '))
}

# Version stamp consumed by the portable build (engine-embedded/VERSION).
[IO.File]::WriteAllText((Join-Path $dest 'VERSION'), "$Tag`n")

# ── Marionette engine seed patch ────────────────────────────────────────────
# The shipped exe embeds a SLIM gateway-only magpie (see tools\magpie-seed\
# main_seed.go): stock `internal/cli.Main` keeps the whole multi-agent manager
# reachable from main (58MB raw / 19.6MB UPX at v0.1.1877); the seed main
# serves only the model-share gateway (~38MB / ~12MB UPX). This script wipes
# third_party\magpie on every import, so the patch is re-applied here:
#   1. main_seed.go copied in (build tag `marionette_seed`)
#   2. stock main.go gets the matching `!marionette_seed` guard
# build-portable.bat compiles with `-tags "nogui marionette_seed"`. Upstream
# refactors of the serve path surface as compile errors in main_seed.go —
# loud, never silent.
$seedSrc = Join-Path $PSScriptRoot 'magpie-seed\main_seed.go'
if (-not (Test-Path $seedSrc)) { throw 'tools\magpie-seed\main_seed.go missing — the seed patch cannot be applied' }
Copy-Item -Force $seedSrc (Join-Path $dest 'main_seed.go')
$mainGo = Join-Path $dest 'main.go'
$mainText = [IO.File]::ReadAllText($mainGo)
if ($mainText -notmatch '(?m)^//go:build !marionette_seed') {
    [IO.File]::WriteAllText($mainGo, "//go:build !marionette_seed`r`n`r`n" + $mainText)
    Write-Output '[import] seed patch applied: !marionette_seed guard on main.go + main_seed.go'
} else {
    Write-Output '[import] seed patch: main.go already carries the guard (upstream merged it?)'
}

# Codex ACP encodes effort as model[effort] (gpt-5.6-luna[xhigh]). Stock magpie
# GroupFor only peels Claude Code's [1m] window mark, so a share alias saved
# under the bare builtin name 404s. Replay the helper + swap the stock peels.
$providerDir = Join-Path $dest 'internal\provider'
$peelSrc = Join-Path $PSScriptRoot 'magpie-seed\marionette_peel.go'
$peelTest = Join-Path $PSScriptRoot 'magpie-seed\marionette_peel_test.go'
if (-not (Test-Path $peelSrc)) { throw 'tools\magpie-seed\marionette_peel.go missing — Codex effort peel cannot be applied' }
Copy-Item -Force $peelSrc (Join-Path $providerDir 'marionette_peel.go')
if (Test-Path $peelTest) {
    Copy-Item -Force $peelTest (Join-Path $providerDir 'marionette_peel_test.go')
}
Get-ChildItem $providerDir -Filter *.go | ForEach-Object {
    if ($_.Name -eq 'marionette_peel.go' -or $_.Name -eq 'marionette_peel_test.go') { return }
    $text = [IO.File]::ReadAllText($_.FullName)
    $next = $text.Replace('strings.TrimSuffix(strings.TrimSpace(id), "[1m]")', 'peelAgentModelMark(id)')
    $next = $next.Replace('strings.TrimSuffix(strings.TrimSpace(ref), "[1m]")', 'peelAgentModelMark(ref)')
    if ($next -ne $text) {
        [IO.File]::WriteAllText($_.FullName, $next)
        Write-Output ("[import] seed patch: Codex [effort] peel in {0}" -f $_.Name)
    }
}

# ollama.com answers a request body over its cap with a 400 that says it never
# read the body ("ollama: failed to read request body (ref: ...)") — words
# byteCapRefusal (body_cap.go) doesn't know, so a Codex session whose inline
# screenshots passed ~32 MB got the same 400 every turn and could neither go
# on nor compact (2026-11-12). The helper is ours; the stock line that decides
# "is this a byte-cap refusal" is swapped here, in both places it decides it
# (the fit loop, and the fallback that says the 413). A refactor that moves
# that line makes this throw — loud, never silent.
$capDir = Join-Path $dest 'internal\gateway'
$capSrc = Join-Path $PSScriptRoot 'magpie-seed\marionette_body_cap.go'
$capTest = Join-Path $PSScriptRoot 'magpie-seed\marionette_body_cap_test.go'
if (-not (Test-Path $capSrc)) { throw 'tools\magpie-seed\marionette_body_cap.go missing - the ollama byte-cap patch cannot be applied' }
Copy-Item -Force $capSrc (Join-Path $capDir 'marionette_body_cap.go')
if (Test-Path $capTest) {
    Copy-Item -Force $capTest (Join-Path $capDir 'marionette_body_cap_test.go')
}
$capGo = Join-Path $capDir 'body_cap.go'
if (-not (Test-Path $capGo)) { throw 'internal\gateway\body_cap.go missing - upstream moved the byte-cap fit; recheck the Marionette patch' }
$capText = [IO.File]::ReadAllText($capGo)
# Two anchor shapes, both kept alive: upstream v0.1.6463 (13e3c7e9c) split the
# decision so `explicit` takes the vendor's own words and `bedrock`/`page` only
# fire when it did not (body length renamed `body` -> `cur`). Hooking `explicit`
# keeps the semantics the old `!(...)` swap had: when our helper fires, bedrock
# and page both stay false. Pinned older tags still carry the single-line shape.
$capAnchorNew = 'explicit := byteCapRefusal(res.StatusCode, b)'
$capSwappedNew = 'explicit := byteCapRefusal(res.StatusCode, b) || marionetteUnreadBodyOverCap(res.StatusCode, b, len(cur))'
$capAnchorOld = 'page := !byteCapRefusal(res.StatusCode, b)'
$capSwappedOld = 'page := !(byteCapRefusal(res.StatusCode, b) || marionetteUnreadBodyOverCap(res.StatusCode, b, len(body)))'
if ($capText.Contains($capSwappedNew) -or $capText.Contains($capSwappedOld)) {
    Write-Output '[import] seed patch: ollama unread-body refusal already counted as a byte cap'
} elseif ($capText.Contains($capAnchorNew)) {
    [IO.File]::WriteAllText($capGo, $capText.Replace($capAnchorNew, $capSwappedNew))
    Write-Output '[import] seed patch: ollama unread-body refusal counted as a byte cap (body_cap.go)'
} elseif ($capText.Contains($capAnchorOld)) {
    [IO.File]::WriteAllText($capGo, $capText.Replace($capAnchorOld, $capSwappedOld))
    Write-Output '[import] seed patch: ollama unread-body refusal counted as a byte cap (body_cap.go)'
} else {
    throw 'internal\gateway\body_cap.go: neither byte-cap anchor found - "explicit := byteCapRefusal(res.StatusCode, b)" (upstream >= v0.1.6463) nor "page := !byteCapRefusal(res.StatusCode, b)" (older); upstream rewrote the fit again, fix tools\magpie-seed\marionette_body_cap.go'
}

@(
    "Vendored from https://github.com/yetone/magpie (MIT) at tag $Tag on $(Get-Date -Format yyyy-MM-dd).",
    "Imported by tools\import-magpie.ps1 — default Tag is GitHub latest stable; pass -Tag or MAGPIE_TAG to pin.",
    "Subset only: build inputs for the nogui CLI, plus upstream third_party/ when the tag ships local go.mod replacements. Upstream site/, build/, .github/, docs/ are intentionally absent, as are testdata/ dirs (ignored by the go tool; their fixture paths outgrow MAX_PATH).",
    "Marionette patch: main_seed.go (build tag marionette_seed) is the slim gateway-only main; import re-applies it. See tools\magpie-seed\main_seed.go.",
    "Marionette patch: marionette_peel.go peels Codex [effort] (and Claude [1m]) in GroupFor so share aliases match. See tools\magpie-seed\marionette_peel.go.",
    "Marionette patch: marionette_body_cap.go counts ollama.com's 'failed to read request body' 400 as a byte-cap refusal, so a Codex turn over the cap drops its oldest images instead of stalling. See tools\magpie-seed\marionette_body_cap.go.",
    "License: LICENSE (MIT) in this folder."
) | Set-Content (Join-Path $dest 'MARIONETTE-VENDOR.md')

Remove-TempBestEffort $tmp
$size = (Get-ChildItem $dest -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
Write-Output ("[import] done: {0}  ({1:N1} MB)  tag={2}" -f $dest, $size, $Tag)
