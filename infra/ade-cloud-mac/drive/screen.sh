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
# database has another layout, or the binary's signature can't give a
# requirement (or names an Apple binary, such as a shell), it writes nothing
# and logs one line. The screen then reports that permission is required.
# It writes only its own three rows (Screen Recording, Accessibility, event
# posting) and running it again rewrites the same rows.

daex_tcc_db="/Library/Application Support/com.apple.TCC/TCC.db"
daex_tcc_columns="service client client_type auth_value auth_reason auth_version csreq policy_id indirect_object_identifier_type indirect_object_identifier indirect_object_code_identity flags last_modified"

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
  # A developer's signature only: never an Apple binary (a shell, an interpreter) or an unsigned file.
  case "$requirement" in
    *"anchor apple generic"*) ;;
    *) echo "its signature gives no developer requirement"; return 1 ;;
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
}

# Grants each DAEX binary on the drive. Skips the work when the same files
# were seen this session (a brain restart, an update that changed nothing).
daex_grant_screen() {
  local log="$1" binary label stamp="" granted=0 refusal marker="$HOME/.daex-boot/screen-granted"
  for binary in "$daex_image_ade" "$daex_home_ade"; do
    [ -x "$binary" ] && stamp="$stamp $binary:$(stat -L -f %m:%z "$binary" 2>/dev/null)"
  done
  [ -n "$stamp" ] || return 0
  [ -f "$marker" ] && [ "$(cat "$marker")" = "$stamp" ] && return 0
  mkdir -p "$(dirname "$marker")"
  echo "$stamp" > "$marker"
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
      echo "$(date -u +%FT%TZ) screen: no grant for $label: $refusal" >> "$log"
    fi
  done
  [ "$granted" -gt 0 ] || return 0
  # tccd reads its database when it starts: restart it (launchd starts it again on the next check).
  sudo -n killall tccd >/dev/null 2>&1 || true
  [ -x "$daex_runtime/native/ade-desktop-driver" ] || echo "$(date -u +%FT%TZ) screen: this DAEX carries no screen driver" >> "$log"
  echo "$(date -u +%FT%TZ) screen: granted Screen Recording and Accessibility to $granted DAEX build(s)" >> "$log"
}
