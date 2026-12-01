# DAEX on a DAEX Cloud Mac: the screen. Sourced by supervise.sh after env.sh,
# and run before each brain start.
#
# The whole Mac is the lane's, so the agent drives its screen with `daex
# screen` as on a person's Mac: the runtime's own screen driver
# (`<runtime>/native/ade-desktop-driver`) captures with Screen Recording and
# acts with Accessibility. macOS asks a person to switch those on; a cloud Mac
# has nobody to ask, and every session starts with a new macOS (only the drive
# is kept), so this grants them again at each start.
#
# macOS holds the brain responsible for the driver it starts (the brain runs a
# private copy of the driver from a temporary folder), so the grant is the
# brain's: each DAEX binary on the drive (the template's and the one `brain
# update` installed). It relies on the provider image: System Integrity
# Protection off and `sudo` with no password. The grant is one row per service
# in the system's privacy database for the binary's real path, tied to that
# file's own code signature (its designated requirement), so another file at
# that path is not covered. The privacy daemon is restarted to read it.
#
# It fails closed and quiet: when System Integrity Protection is on, the
# database has another layout, or the binary is not signed by DAEX's own
# Developer ID team (a shell, another developer's file, an unsigned file), it
# writes nothing for it and logs one line. The screen then reports that
# permission is required. It writes only its own three rows (Screen
# Recording, Accessibility, event posting) and its own capture approvals, and
# running it again rewrites the same ones. A session counts as granted only
# when every binary got its grant and the privacy daemon restarted; otherwise
# the next brain start tries again.

# DAEX's Developer ID team, which signs every release binary (the same value
# as ADE_DEVELOPER_TEAM_ID in apps/desktop/src/main/services/native/nativeHelperPaths.ts).
daex_team_id="VQ372F39G6"
daex_tcc_db="/Library/Application Support/com.apple.TCC/TCC.db"
daex_tcc_columns="service client client_type auth_value auth_reason auth_version csreq policy_id indirect_object_identifier_type indirect_object_identifier indirect_object_code_identity flags last_modified"

# macOS also asks a person, at a binary's first capture and again each month,
# to let it "bypass the system private window picker" (replayd's approvals,
# per binary path). The provider image answers that for its own shells with a
# reminder date far away; this writes the same answer for DAEX's binaries. It
# is the user's own file and only DAEX's entries change. replayd reads it at
# the session's first capture, so it is written before the brain starts.
daex_screen_approvals="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
daex_approve_capture() {
  local key=":$1" entry now result=1
  case "$1" in *:*) return 1 ;; esac
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  entry=$(mktemp "${TMPDIR:-/tmp}/daex-approval.XXXXXX") || return 1
  # Dates as plist XML: PlistBuddy's own date parsing differs between macOS versions.
  cat > "$entry" <<APPROVAL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>kScreenCaptureAlertableUsageCount</key><integer>1</integer>
<key>kScreenCaptureApprovalLastAlerted</key><date>$now</date>
<key>kScreenCaptureApprovalLastUsed</key><date>$now</date>
<key>kScreenCapturePrivacyHintDate</key><date>2100-01-01T00:00:00Z</date>
<key>kScreenCapturePrivacyHintPolicy</key><integer>3153600000</integer>
</dict></plist>
APPROVAL
  mkdir -p "$(dirname "$daex_screen_approvals")"
  /usr/libexec/PlistBuddy -c "Delete $key" "$daex_screen_approvals" >/dev/null 2>&1
  /usr/libexec/PlistBuddy -c "Add $key dict" -c "Merge $entry $key" "$daex_screen_approvals" >/dev/null 2>&1 \
    && /usr/libexec/PlistBuddy -c "Print $key:kScreenCapturePrivacyHintDate" "$daex_screen_approvals" >/dev/null 2>&1 \
    && result=0
  rm -f "$entry"
  return "$result"
}

# Why the Mac takes no grant, or nothing when it does.
daex_screen_refusal() {
  local columns column
  csrutil status 2>/dev/null | grep -q 'disabled' || { echo "System Integrity Protection is on"; return; }
  columns=" $(sudo -n sqlite3 "$daex_tcc_db" "select name from pragma_table_info('access')" 2>/dev/null | tr '\n' ' ') "
  for column in $daex_tcc_columns; do
    case "$columns" in *" $column "*) ;; *) echo "the privacy database has another layout"; return ;; esac
  done
}

# Grants one binary Screen Recording, Accessibility and event posting. Prints
# why not and returns 1 when it can't.
daex_grant_screen_to() {
  local binary requirement blob service client
  # macOS records the file's real path: ~/.ade is a link into ~/drive.
  binary=$(realpath "$1" 2>/dev/null) && [ -x "$binary" ] || { echo "the binary is missing"; return 1; }
  requirement=$(codesign -d -r- "$binary" 2>&1 | sed -n 's/^designated => //p')
  # DAEX's own signature only: never an Apple binary (a shell, an interpreter),
  # another developer's file or an unsigned one.
  case "$requirement" in
    *"anchor apple generic"*"certificate leaf[subject.OU] = $daex_team_id"*) ;;
    *) echo "it is not signed by DAEX's Developer ID"; return 1 ;;
  esac
  case "$requirement" in
    *'identifier "com.apple.'*) echo "it is an Apple binary"; return 1 ;;
  esac
  blob=$(printf '%s' "$requirement" | csreq -r- -b /dev/stdout 2>/dev/null | xxd -p | tr -d '\n')
  [ -n "$blob" ] || { echo "its requirement could not be compiled"; return 1; }
  client=$(printf '%s' "$binary" | sed "s/'/''/g")
  for service in kTCCServiceScreenCapture kTCCServiceAccessibility kTCCServicePostEvent; do
    sudo -n sqlite3 "$daex_tcc_db" "insert or replace into access ($(echo "$daex_tcc_columns" | tr ' ' ',')) values ('$service', '$client', 1, 2, 4, 1, X'$blob', NULL, 0, 'UNUSED', NULL, 0, strftime('%s','now'))" >/dev/null 2>&1 \
      || { echo "the privacy database refused the write"; return 1; }
  done
  daex_approve_capture "$binary" || { echo "the capture approval could not be written"; return 1; }
}

# Grants each DAEX binary on the drive, once per brain start. Skips the work
# when the same files were granted this session (a brain restart, an update
# that changed nothing); a run that did not finish is tried again at the next
# start.
daex_grant_screen() {
  local log="$1" binary label stamp="" granted=0 failed=0 refusal marker="$HOME/.daex-boot/screen-granted"
  for binary in "$daex_image_ade" "$daex_home_ade"; do
    [ -x "$binary" ] && stamp="$stamp $binary:$(stat -L -f %m:%z "$binary" 2>/dev/null)"
  done
  [ -n "$stamp" ] || return 0
  [ -f "$marker" ] && [ "$(cat "$marker")" = "$stamp" ] && return 0
  refusal=$(daex_screen_refusal)
  if [ -n "$refusal" ]; then
    echo "$(date -u +%FT%TZ) screen: no grant: $refusal" >> "$log"
    return 0
  fi
  for binary in "$daex_image_ade" "$daex_home_ade"; do
    [ -x "$binary" ] || continue
    label="the template's DAEX"
    [ "$binary" = "$daex_home_ade" ] && label="the updated DAEX"
    if refusal=$(daex_grant_screen_to "$binary"); then
      granted=$((granted + 1))
    else
      failed=$((failed + 1))
      echo "$(date -u +%FT%TZ) screen: no grant for $label: $refusal" >> "$log"
    fi
  done
  [ "$granted" -gt 0 ] || return 0
  # tccd reads its database when it starts: restart it (launchd starts it again
  # on the next check). None running reads the new rows when it starts.
  if ! sudo -n killall tccd >/dev/null 2>&1 && pgrep -x tccd >/dev/null 2>&1; then
    echo "$(date -u +%FT%TZ) screen: the privacy daemon did not restart" >> "$log"
    return 0
  fi
  [ -x "$daex_runtime/native/ade-desktop-driver" ] || echo "$(date -u +%FT%TZ) screen: this DAEX carries no screen driver" >> "$log"
  echo "$(date -u +%FT%TZ) screen: granted Screen Recording and Accessibility to $granted DAEX build(s)" >> "$log"
  [ "$failed" = 0 ] || return 0
  mkdir -p "$(dirname "$marker")"
  echo "$stamp" > "$marker"
}
