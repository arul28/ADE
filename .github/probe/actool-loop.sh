#!/bin/bash
# Probe only. $1 = label, $2 = "with16" to start Xcode 16.4's ibtoold first (as findActoolEnv does today), else "no16".
label="$1"; mode="$2"; N=${N:-8}
X26=$(ls -d /Applications/Xcode_26*.app | sort -V | tail -1)/Contents/Developer
cd "$GITHUB_WORKSPACE/apps/desktop"; pass=0; fail=0
for i in $(seq 1 $N); do
  pkill -f '/usr/bin/ibtoold' || true; sleep 2
  [ "$mode" = with16 ] && /usr/bin/xcrun actool --version >/dev/null 2>&1
  t=$(mktemp -d); cp -R build/icon.beta.icon "$t/AppIcon.icon"; mkdir "$t/out"
  s=$(date +%s)
  DEVELOPER_DIR="$X26" /usr/bin/xcrun actool "$t/AppIcon.icon" --compile "$t/out" --output-format human-readable-text --notices --warnings --errors \
    --output-partial-info-plist "$t/out/p.plist" --app-icon AppIcon --include-all-app-icons --enable-on-demand-resources NO \
    --development-region en --target-device mac --minimum-deployment-target 26.0 --platform macosx > "$t/log" 2>&1
  rc=$?; d=$(( $(date +%s) - s ))
  if [ $rc = 0 ] && [ -f "$t/out/Assets.car" ]; then pass=$((pass+1)); echo "RUN $label #$i PASS ${d}s"; else
    fail=$((fail+1)); echo "RUN $label #$i FAIL rc=$rc ${d}s"
    grep -v '^dyld\[' "$t/log" | grep -E "reason|rror|xception|closed|denied|Abort" | head -8 | sed 's/^/    /'
    [ $fail = 1 ] && { echo "    --- first failure, head:"; grep -v '^dyld\[' "$t/log" | head -30 | sed 's/^/    /'; }
  fi
  ps -axo pid=,ppid=,etime=,command= | grep -E "ibtoold|AssetCatalog" | grep -v grep | sed 's/^/    alive: /'
  rm -rf "$t"
done
echo "LOOP $label $mode pass=$pass fail=$fail" | tee -a "$GITHUB_STEP_SUMMARY"
exit 0
