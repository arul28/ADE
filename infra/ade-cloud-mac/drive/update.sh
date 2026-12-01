# DAEX on a DAEX Cloud Mac: the update at each start. Sourced by supervise.sh
# after env.sh, and run once before the first brain of a session starts.
#
# A cloud Mac exists only while it runs (a stop deletes it, the drive stays),
# so each start is the moment to bring the drive's DAEX to its channel's
# newest build: no chat runs yet, and nothing is updated under one.
#
# - The channel is the running build's: a beta build follows the Beta feed,
#   a stable build the newest stable release (the drive's template is built
#   for its channel). Both feeds are plain release downloads: no GitHub API
#   call and no token.
# - It only moves forward. A feed that names the running build or an older one
#   changes nothing.
# - `brain update` downloads the release, checks it against the release's
#   SHA256SUMS and runs the new build once before it swaps anything in. Any
#   failure leaves the build that is there.
# - It is bounded: the download gets DAEX_UPDATE_SECONDS (default 120). An
#   update that has started to apply gets DAEX_UPDATE_APPLY_SECONDS more
#   (default 60), so it is never cut in the middle of the swap.
# - ADE_MIN_VERSION (the server's `mac_min_version_<channel>`) stays a floor:
#   when the newest build could not be had and the drive is older than it,
#   that release is installed instead.
#
# Every outcome starts a brain. The function returns 0 when the drive now runs
# the newest build (or already did), 1 otherwise; the caller only logs it.

DAEX_BETA_FEED_URL="${DAEX_BETA_FEED_URL:-https://github.com/arul28/DAEX/releases/download/beta-feed/beta.json}"
DAEX_STABLE_FEED_URL="${DAEX_STABLE_FEED_URL:-https://github.com/arul28/DAEX/releases/latest/download/release-manifest.json}"

# A top-level string value of the JSON on stdin ($1 is its key). The feeds and
# the update status are small, flat files DAEX writes itself.
daex_json_string() {
  tr ',{}' '\n\n\n' | sed -n -E "s/^[[:space:]]*\"$1\"[[:space:]]*:[[:space:]]*\"([^\"]*)\".*/\\1/p" | head -n 1
}

# The channel's newest release (1.2.3 or 1.2.3-beta.4) for a running version,
# or nothing when the feed can't be read.
daex_channel_newest() {
  local url="$DAEX_STABLE_FEED_URL" tag
  case "$1" in *-beta*) url="$DAEX_BETA_FEED_URL" ;; esac
  tag=$(curl -fsSL --max-time 20 "$url" 2>/dev/null | daex_json_string tag)
  tag=${tag#v}
  printf '%s\n' "$tag" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
}

# 0 when $2 is a newer build than $1 (an empty $1 is older than anything).
daex_is_newer() {
  [ -n "$2" ] && [ "$2" != "$1" ] && [ "$(daex_newest "$1" "$2")" = "$2" ]
}

# Stops an update cut short and drops what it left: its status would read
# "staging" forever, and its partial download is never used again.
daex_abandon_update() {
  pkill -P "$1" 2>/dev/null
  kill "$1" 2>/dev/null
  wait "$1" 2>/dev/null
  rm -rf "$ADE_HOME/runtime/updates" "$ADE_HOME/runtime/update-status.json"
}

# `brain update --version <v>`, bounded as above. 0 when it installed.
daex_install_bounded() {
  local version="$1" log="$2"
  local limit="${DAEX_UPDATE_SECONDS:-120}" apply="${DAEX_UPDATE_APPLY_SECONDS:-60}"
  local status="$ADE_HOME/runtime/update-status.json" waited=0 pid state
  rm -rf "$ADE_HOME/runtime/updates"
  "$daex_bin" brain update --version "$version" --no-restart --foreground >> "$log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$waited" -ge "$limit" ]; then
      state=$(daex_json_string state < "$status" 2>/dev/null)
      case "$state" in
        staged|applying|restarting)
          if [ "$waited" -ge $((limit + apply)) ]; then daex_abandon_update "$pid"; return 124; fi ;;
        *) daex_abandon_update "$pid"; return 124 ;;
      esac
    fi
    sleep 1
    waited=$((waited + 1))
  done
  wait "$pid"
}

daex_update_at_start() {
  local log="$1" newest result
  daex_pick
  newest=$(daex_channel_newest "$daex_running_version")
  if [ -n "$newest" ] && ! daex_is_newer "$daex_running_version" "$newest"; then
    echo "$(date -u +%FT%TZ) DAEX ${daex_running_version} is the channel's newest" >> "$log"
    return 0
  fi
  if [ -n "$newest" ]; then
    echo "$(date -u +%FT%TZ) updating DAEX ${daex_running_version:-none} to ${newest}" >> "$log"
    daex_install_bounded "$newest" "$log"
    result=$?
    daex_pick
    if [ "$result" = 0 ] && [ "$daex_running_version" = "$newest" ]; then
      echo "$(date -u +%FT%TZ) DAEX ${newest} installed" >> "$log"
      return 0
    fi
    echo "$(date -u +%FT%TZ) the update to ${newest} did not finish (exit ${result}); keeping ${daex_running_version:-the DAEX on this drive}" >> "$log"
  else
    echo "$(date -u +%FT%TZ) could not read the channel's newest build; keeping ${daex_running_version:-the DAEX on this drive}" >> "$log"
  fi
  # The server's floor, when the newest build could not be had.
  if daex_is_newer "$daex_running_version" "${ADE_MIN_VERSION:-}"; then
    echo "$(date -u +%FT%TZ) installing DAEX $ADE_MIN_VERSION (this drive has ${daex_running_version:-none})" >> "$log"
    daex_install_bounded "$ADE_MIN_VERSION" "$log" \
      || echo "$(date -u +%FT%TZ) installing DAEX $ADE_MIN_VERSION failed; starting ${daex_running_version:-the DAEX on this drive}" >> "$log"
    daex_pick
  fi
  return 1
}
