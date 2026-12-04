#!/usr/bin/env bash
set -euo pipefail
binary="$(dirname -- "$(readlink -f -- "$0")")/$(basename -- "$0").bin"
# The persistent AppImage CLI shim enters here after the image is mounted.
if [[ "${ADE_APPIMAGE_CLI:-}" == 1 ]]; then
  resources="$(dirname -- "$binary")/resources"
  if [[ -f "$resources/ade-cli/channel" ]]; then
    channel=$(tr -d '[:space:]' < "$resources/ade-cli/channel")
    if [[ "$channel" == alpha || "$channel" == beta ]]; then
      export ADE_PACKAGE_CHANNEL="${ADE_PACKAGE_CHANNEL:-$channel}"
      if [[ -z "${DAEX_HOME:-}" && -z "${ADE_HOME:-}" ]]; then
        if [[ "$channel" == alpha ]]; then
          if [[ -d "$HOME/.daex-alpha" ]]; then
            if [[ -L "$HOME/.daex-alpha" ]]; then
              if [[ -d "$HOME/.ade-alpha" && ! -L "$HOME/.ade-alpha" ]] \
                && [[ "$(readlink -f -- "$HOME/.daex-alpha")" != "$(readlink -f -- "$HOME/.ade-alpha")" ]]; then
                export ADE_HOME="$HOME/.ade-alpha"
              else
                export ADE_HOME="$HOME/.daex-alpha"
              fi
            elif [[ -d "$HOME/.ade-alpha" && ! -L "$HOME/.ade-alpha" ]] \
              && [[ ! -e "$HOME/.daex-alpha/projects.json" && ! -e "$HOME/.daex-alpha/secrets" ]] \
              && [[ -e "$HOME/.ade-alpha/projects.json" || -e "$HOME/.ade-alpha/secrets" ]]; then
              export ADE_HOME="$HOME/.ade-alpha"
            else
              export ADE_HOME="$HOME/.daex-alpha"
            fi
          elif [[ -d "$HOME/.ade-alpha" ]]; then
            export ADE_HOME="$HOME/.ade-alpha"
          else
            export ADE_HOME="$HOME/.daex-alpha"
          fi
        elif [[ -d "$HOME/.daex-beta" ]]; then
          export ADE_HOME="$HOME/.daex-beta"
        else
          export ADE_HOME="$HOME/.ade-beta"
        fi
      fi
      if [[ "$channel" == alpha ]]; then channel_label=Alpha; else channel_label=Beta; fi
      export ADE_DESKTOP_APP_NAME="${ADE_DESKTOP_APP_NAME:-ADE $channel_label}"
    fi
  fi
  export ELECTRON_RUN_AS_NODE=1
  export NODE_PATH="$resources/app.asar.unpacked/node_modules:$resources/app.asar/node_modules${NODE_PATH:+:$NODE_PATH}"
  export ADE_AGENT_SKILLS_DIRS="${ADE_AGENT_SKILLS_DIRS:-$resources/agent-skills}"
  exec "$binary" "$resources/ade-cli/cli.cjs" "$@"
fi
if [[ "${ELECTRON_RUN_AS_NODE:-}" == 1 ]]; then
  exec "$binary" "$@"
fi
args=()
for arg in "$@"; do
  # electron-builder's AppRun may inject this flag without the user's consent.
  [[ "$arg" == --no-sandbox ]] || args+=("$arg")
done
if [[ "${ADE_ALLOW_NO_SANDBOX:-}" == 1 ]]; then
  echo 'DAEX: Chromium sandbox disabled by ADE_ALLOW_NO_SANDBOX=1.' >&2
  exec "$binary" --no-sandbox ${args[@]+"${args[@]}"}
fi
if ! unshare -Ur true 2>/dev/null; then
  # No AppArmor profile is offered for the AppImage: it can only match a path
  # under /tmp, which any local user could create to get the same exception.
  help_url='https://daex.dev/docs/getting-started/linux#if-the-appimage-will-not-start'
  message="DAEX can't start from this AppImage.

Your system blocks the security sandbox an AppImage needs, which is normal on Ubuntu 24.04 and newer. Install the DAEX .deb instead. It has the permission it needs.

Steps and downloads: $help_url"
  echo "DAEX: $message" >&2
  echo 'DAEX: To accept the risk and run without the sandbox, start DAEX with ADE_ALLOW_NO_SANDBOX=1.' >&2
  open_help=
  if command -v zenity >/dev/null 2>&1; then
    zenity --question --title='DAEX' --width=520 --ok-label='Open help' --cancel-label='Close' --text="$message" && open_help=1
  elif command -v kdialog >/dev/null 2>&1; then
    kdialog --title 'DAEX' --yes-label 'Open help' --no-label 'Close' --yesno "$message" && open_help=1
  elif command -v xmessage >/dev/null 2>&1; then
    xmessage "$message" || true
  fi
  [[ -z "$open_help" ]] || xdg-open "$help_url" >/dev/null 2>&1 || true
  exit 1
fi
exec "$binary" ${args[@]+"${args[@]}"}
