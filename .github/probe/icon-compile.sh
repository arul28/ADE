#!/bin/bash
# Probe only: compile build/icon.beta.icon with the release script, log Xcode helpers before/after,
# then stop this runner's Xcode 26 ibtoold so the next step starts clean. Never fails the step.
label="$1"; shift
cd "$GITHUB_WORKSPACE/apps/desktop"
echo "::group::[$label] helpers before"; ps -axo pid=,ppid=,etime=,command= | grep -E "ibtoold|AssetCatalog|oahd" | grep -v grep; echo "::endgroup::"
b=$(mktemp -d); mkdir -p "$b/App.app/Contents/Resources"; plutil -create xml1 "$b/App.app/Contents/Info.plist"
start=$(date +%s)
"$@" node -e '
const m = require("./scripts/mac-icon-composer.cjs");
try { m.applyMacIconComposerIcon(process.argv[1], { configuredIcon: "build/icon.beta.icns", searchDirs: [process.cwd()], env: { ...process.env, ADE_MAC_ICON_COMPOSER: "required" } }); console.log("RESULT ok"); }
catch (e) { console.log("RESULT fail " + e.message.split("\n")[0]); process.exitCode = 1; }
' "$b/App.app" > "$b/out.log" 2>&1
rc=$?
grep -v '^dyld\[' "$b/out.log" | tail -40
echo "dyld root lines: $(grep -c 'missing from root' "$b/out.log")"
echo "::group::[$label] helpers after"; ps -axo pid=,ppid=,etime=,command= | grep -E "ibtoold|AssetCatalog|oahd" | grep -v grep; echo "::endgroup::"
r=$([ $rc = 0 ] && echo PASS || echo FAIL)
echo "PROBE $label $r $(( $(date +%s) - start ))s" | tee -a "$GITHUB_STEP_SUMMARY"
pkill -f 'Xcode_26[^/]*\.app/Contents/Developer/usr/bin/ibtoold' || true
rm -rf "$b"; exit 0
