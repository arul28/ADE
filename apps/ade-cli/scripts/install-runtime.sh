#!/usr/bin/env sh
set -eu

repo="${ADE_RELEASE_REPO:-arul28/DAEX}"
version="${ADE_VERSION:-latest}"
# Releases are tagged "v1.2.129"; a bare "1.2.129" means the same release.
case "$version" in
  [0-9]*) version="v$version" ;;
esac
install_dir="${ADE_INSTALL_DIR:-}"
ade_home="${ADE_HOME:-$HOME/.ade}"
# The env file is sourced from any directory, so the home must be absolute.
case "$ade_home" in
  /*) ;;
  *)
    ade_home="$PWD/${ade_home#./}"
    ADE_HOME="$ade_home"
    export ADE_HOME
    ;;
esac

die() {
  printf '%s\n' "ade install: $*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

detect_target() {
  os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m | tr '[:upper:]' '[:lower:]')"

  case "$os" in
    darwin) platform="darwin" ;;
    linux) platform="linux" ;;
    *) die "unsupported OS: $os" ;;
  esac

  case "$arch" in
    arm64|aarch64) cpu="arm64" ;;
    x86_64|amd64) cpu="x64" ;;
    *) die "unsupported architecture: $arch" ;;
  esac

  printf '%s-%s\n' "$platform" "$cpu"
}

download() {
  url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$out"
  elif command -v wget >/dev/null 2>&1; then
    wget -q "$url" -O "$out"
  else
    die "missing curl or wget"
  fi
}

# Same as download(), but with a visible progress bar on stderr. The runtime
# binary and its native archive are ~150 MB together, and downloading them
# silently is what made the installer look frozen for the first 30 seconds.
# stdout/stderr still point at the terminal under `curl | sh`.
download_with_progress() {
  dl_url="$1"
  dl_out="$2"
  dl_label="$3"
  printf '  %s\n' "$dl_label" >&2
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar "$dl_url" -o "$dl_out"
  elif command -v wget >/dev/null 2>&1; then
    # `--show-progress` is GNU wget >= 1.16 and busybox wget rejects it outright.
    # That flag used to sit on a best-effort, Darwin-only path; it is now on the
    # required Linux runtime download, where an Alpine or slim container image
    # with no curl would fail the whole install over a progress bar. Plain
    # busybox wget already reports progress on stderr, so the fallback loses
    # nothing but GNU's verbose header noise.
    if wget --help 2>&1 | grep -q -- '--show-progress'; then
      wget -q --show-progress "$dl_url" -O "$dl_out"
    else
      wget "$dl_url" -O "$dl_out"
    fi
  else
    die "missing curl or wget"
  fi
}

file_size_bytes() {
  if [ ! -f "$1" ]; then
    printf '0\n'
    return 0
  fi
  wc -c <"$1" | tr -d ' '
}

print_banner() {
  cat >&2 <<'BANNER'

  ____
 |  _ \  __ _   ___ __  __
 | | | |/ _` | / _ \\ \/ /
 | |_| | (_| ||  __/ >  <
 |____/ \__,_| \___|/_/\_\

BANNER
}

# Matches the step lines `ade setup` prints for steps 3-5, so the whole install
# reads as one list even though it spans two processes.
print_step() {
  printf '  %s %-20s %s\n' "$1" "$2" "$3" >&2
}

sha256_file() {
  file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{ print tolower($1) }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{ print tolower($1) }'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 -r "$file" | awk '{ print tolower($1) }'
  else
    die "missing sha256sum, shasum, or openssl"
  fi
}

checksum_for_asset() {
  asset="$1"
  # No {64} interval in the regex: mawk 1.3.4 20200120, the default awk on
  # Debian 12, does not support it, so no line matched and every install failed.
  awk -v asset="$asset" '
    length($1) == 64 && $1 ~ /^[0-9A-Fa-f]+$/ {
      name = $2
      sub(/^\*/, "", name)
      count = split(name, parts, "/")
      if (parts[count] == asset) {
        print tolower($1)
        found = 1
        exit
      }
    }
    END { if (!found) exit 1 }
  ' "$tmp_dir/SHA256SUMS"
}

verify_asset_checksum() {
  asset="$1"
  file="$2"
  expected="$(checksum_for_asset "$asset")" || die "checksum file is missing $asset"
  actual="$(sha256_file "$file")"
  if [ "$actual" != "$expected" ]; then
    die "checksum mismatch for $asset"
  fi
}

try_install_service() {
  service_log="$tmp_dir/install-service.log"
  # Capture $? from the command itself: after a closing `fi` it would report the
  # compound statement's status (always 0) and the warning would lie.
  status=0
  # `brain start`, NOT `serve --install-service`. The latter registers the
  # service at whatever ADE_DEFAULT_ROLE happens to be, and on a fresh install
  # that is unset, so the machine brain came up as role `agent`. `ade connect`
  # runs at `cto`, and an `agent` brain can never serve a `cto` caller -- so
  # sign-in failed on every clean install, on macOS exactly as on Windows.
  # `brain start` pins `cto` internally, matching what the desktop app spawns
  # and what it refuses to attach to anything else.
  "$dest_dir/ade" brain start >"$service_log" 2>&1 || status="$?"
  if [ "$status" -eq 0 ]; then
    return 0
  fi

  printf 'ade install: warning: runtime service install failed with exit status %s; DAEX was installed but the login service was not registered.\n' "$status" >&2
  if [ -s "$service_log" ]; then
    while IFS= read -r line; do
      printf 'ade install: service: %s\n' "$line" >&2
    done < "$service_log"
  fi
  return 0
}

asset_url() {
  name="$1"
  if [ "$version" = "latest" ]; then
    printf 'https://github.com/%s/releases/latest/download/%s\n' "$repo" "$name"
  else
    printf 'https://github.com/%s/releases/download/%s/%s\n' "$repo" "$version" "$name"
  fi
}

# The desktop app's SHA-512 verification moved into `ade setup`; SHA256SUMS
# above still covers the standalone runtime assets this script downloads.

# Prompts must come from the terminal: under `curl | sh` the script's own stdin
# is the download pipe, so reading it would consume the script or see EOF.
tty_is_usable() {
  # Must actually open /dev/tty, not just test its permission bits: a process
  # with no controlling terminal (CI, a detached installer) still sees a
  # world-readable /dev/tty node, but every open of it fails with ENXIO. A
  # permission test would report a usable terminal and the prompts would hang
  # or read EOF.
  ( exec 3</dev/tty ) >/dev/null 2>&1 || return 1
  ( exec 3>/dev/tty ) >/dev/null 2>&1 || return 1
  return 0
}

# ask <question> <default:y|n>; 0 = yes, 1 = no.
ask() {
  ask_question="$1"
  ask_default="$2"
  if [ "$ask_default" = "y" ]; then
    ask_hint="[Y/n]"
  else
    ask_hint="[y/N]"
  fi
  printf '%s %s ' "$ask_question" "$ask_hint" >/dev/tty
  ask_reply=""
  IFS= read -r ask_reply </dev/tty || ask_reply=""
  case "$ask_reply" in
    [Yy] | [Yy][Ee][Ss]) return 0 ;;
    [Nn] | [Nn][Oo]) return 1 ;;
    *) [ "$ask_default" = "y" ] ;;
  esac
}

# --- ade path setup (start) -------------------------------------------------
# Everything between these markers is self-contained: it reads `dest_dir`,
# `ade_home`, `interactive` and `ADE_INSTALL_NO_PATH`, and it is extracted
# verbatim by the installer's PATH tests. Keep it free of install-specific
# state so it stays testable in isolation.

path_marker_begin='# >>> ade >>>'
path_marker_end='# <<< ade <<<'
# Set to 1 only when this run appended the block to a profile file, which is
# what makes the *current* shell stale.
path_profile_updated=0
# Filled in by detect_profile.
path_shell=""
path_profile=""

env_file_path() {
  printf '%s\n' "$ade_home/env"
}

# The literal line written into the profile. Kept `$HOME`-relative so it stays
# readable, and so it survives a home directory mounted at a different path.
# `$HOME` can legitimately be unset here (ADE_HOME set, no home directory: some
# CI images, docker RUN, systemd units), so it is read defensively -- an
# unbound expansion would abort the whole installer under `set -u`.
env_file_ref() {
  env_ref_file="$(env_file_path)"
  env_ref_home="${HOME:-}"
  if [ -n "$env_ref_home" ]; then
    case "$env_ref_file" in
      "$env_ref_home"/*)
        printf '. "$HOME/%s"\n' "${env_ref_file#"$env_ref_home"/}"
        return 0
        ;;
    esac
  fi
  printf '. "%s"\n' "$env_ref_file"
}

# rustup/bun/uv shape: a tiny POSIX-sh file that prepends the install dir to
# PATH, guarded so sourcing it twice (or in an already-configured shell) is a
# no-op rather than a growing PATH.
# Returns non-zero instead of letting `set -e` kill the run: by the time this
# is called the runtime is already installed, so a stale root-owned $ADE_HOME/env
# must cost the user a PATH hint, not the sign-in and agent-CLI steps below.
write_env_file() {
  env_file="$(env_file_path)"
  mkdir -p "$(dirname "$env_file")" 2>/dev/null || return 1
  cat >"$env_file" <<EOF || return 1
#!/bin/sh
# Added by the ADE installer. Safe to source more than once.
case ":\${PATH}:" in
  *":$dest_dir:"*) ;;
  *) export PATH="$dest_dir:\$PATH" ;;
esac
EOF
  chmod 644 "$env_file" 2>/dev/null || true
  return 0
}

# Prefer $SHELL (the login shell, which is what the user's next terminal will
# start), and only fall back to sniffing dotfiles when it is absent or exotic.
detect_profile() {
  path_shell=""
  path_profile=""
  path_home="${HOME:-}"
  if [ -n "${SHELL:-}" ]; then
    path_shell="$(basename "$SHELL")"
  fi
  # No home directory means no profile to sniff for or write to. Leave
  # path_profile empty and let the caller fall back to printing the hint.
  if [ -z "$path_home" ]; then
    return 0
  fi
  case "$path_shell" in
    zsh | bash | fish) ;;
    *)
      if [ -f "$HOME/.zshrc" ] || [ -f "$HOME/.zprofile" ]; then
        path_shell="zsh"
      elif [ -f "$HOME/.bashrc" ] || [ -f "$HOME/.bash_profile" ]; then
        path_shell="bash"
      fi
      ;;
  esac

  case "$path_shell" in
    zsh)
      # Every interactive zsh reads .zshrc, while .zprofile is login-shell only.
      # Writing to .zprofile would leave PATH missing in the non-login shells
      # editors and multiplexers spawn, so always target .zshrc and create it
      # when it is absent.
      path_profile="$HOME/.zshrc"
      ;;
    bash)
      # macOS Terminal starts login shells, which read .bash_profile and never
      # .bashrc; Linux terminals are the other way round.
      if [ "$(uname -s)" = "Darwin" ]; then
        path_profile="$HOME/.bash_profile"
      else
        path_profile="$HOME/.bashrc"
      fi
      ;;
    *)
      # fish and anything unrecognized: we do not know the syntax or the file,
      # so we print instructions instead of guessing at someone's config.
      path_profile=""
      ;;
  esac
}

profile_has_block() {
  [ -f "$1" ] || return 1
  grep -Fq "$path_marker_begin" "$1"
}

append_profile_block() {
  append_target="$1"
  mkdir -p "$(dirname "$append_target")" 2>/dev/null || return 1
  # One printf, so the whole block lands in a single append -- three separate
  # writes let a concurrently running installer interleave into the middle of
  # ours and produce a nested, unreadable pair of blocks. The leading newline
  # also terminates a profile whose last line has no newline of its own.
  printf '\n%s\n%s\n%s\n' \
    "$path_marker_begin" "$(env_file_ref)" "$path_marker_end" \
    >>"$append_target" || return 1
  return 0
}

print_path_hint() {
  if [ "$path_shell" = "fish" ]; then
    printf 'To use `daex` (or `ade`) in your own terminal, run:\n  fish_add_path "%s"\n' "$dest_dir"
  else
    printf 'To use `daex` (or `ade`) in your own terminal, add this line to your shell profile:\n  %s\n' "$(env_file_ref)"
  fi
}

# Writes the env file always; edits a profile file only with consent, on a tty,
# and only once (re-running the installer is the update path).
setup_path() {
  # Without the env file there is nothing for a profile line to source, so a
  # failed write ends PATH setup here rather than pointing a dotfile at a file
  # that does not exist.
  if ! write_env_file; then
    printf 'ade install: could not write %s; skipping PATH setup.\n' "$(env_file_path)" >&2
    printf 'To use `daex` (or `ade`) in your own terminal, add %s to your PATH.\n' "$dest_dir"
    return 0
  fi
  detect_profile

  case ":$PATH:" in
    *":$dest_dir:"*) path_on_path=1 ;;
    *) path_on_path=0 ;;
  esac

  # Already managed by a previous install: the block sources the env file we
  # just rewrote, so there is nothing to do and nothing to ask.
  if [ -n "$path_profile" ] && profile_has_block "$path_profile"; then
    return 0
  fi

  if [ "${ADE_INSTALL_NO_PATH:-}" = "1" ]; then
    [ "$path_on_path" -eq 1 ] || print_path_hint
    return 0
  fi

  # The directory is already on PATH by some other arrangement the user owns.
  # Adding our own block would be redundant noise in their profile.
  if [ "$path_on_path" -eq 1 ]; then
    return 0
  fi

  if [ -z "$path_profile" ] || [ "$path_shell" = "fish" ]; then
    print_path_hint
    return 0
  fi

  # No terminal (CI, automation): never touch dotfiles unasked.
  if [ "$interactive" -ne 1 ]; then
    print_path_hint
    return 0
  fi

  printf '\n'
  if ! ask "Add daex to your PATH by updating $path_profile?" y; then
    print_path_hint
    return 0
  fi

  if append_profile_block "$path_profile"; then
    path_profile_updated=1
    printf 'Updated %s\n' "$path_profile"
  else
    printf 'ade install: could not update %s.\n' "$path_profile" >&2
    print_path_hint
  fi
  return 0
}
# --- ade path setup (end) ---------------------------------------------------

choose_install_dir() {
  if [ -n "$install_dir" ]; then
    printf '%s\n' "$install_dir"
    return
  fi

  printf '%s\n' "$ade_home/bin"
}

need uname
need tar
need chmod
need awk
target="$(detect_target)"
# `cpu` used to be re-derived here for the desktop-app upsell's manifest match.
# That moved into `ade setup`, which reads the architecture from its own
# process, so nothing in this script needs it any more.
dest_dir="$(choose_install_dir)"
runtime_dir="$ade_home/runtime/$target"
tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/ade-install.XXXXXX")"
trap 'rm -rf "$tmp_dir"' EXIT HUP INT TERM

mkdir -p "$dest_dir" "$runtime_dir" "$ade_home/bin"

install_started_at="$(date +%s)"
print_banner
printf '  Installing DAEX to %s\n\n' "$ade_home" >&2

# The checksums first: they name the assets this release published. Releases
# publish the runtime as daex-<target>; one published before the DAEX names has
# only ade-<target> (a --version install of an older release).
# DAEX-OLD-RELEASES: keep the ade-* branch while --version installs of releases
# from before the rename are supported; not a window-end deletion.
if ! download "$(asset_url "SHA256SUMS")" "$tmp_dir/SHA256SUMS"; then
  [ "$version" = "latest" ] && die "could not download the DAEX runtime."
  die "could not download DAEX $version. Check that it is a published release: https://github.com/$repo/releases"
fi
binary_name="daex-$target"
if ! checksum_for_asset "$binary_name" >/dev/null 2>&1 \
  && checksum_for_asset "ade-$target" >/dev/null 2>&1; then
  binary_name="ade-$target"
fi
archive_name="$binary_name.native.tar.gz"
if ! download_with_progress "$(asset_url "$binary_name")" "$tmp_dir/ade" "DAEX runtime"; then
  [ "$version" = "latest" ] && die "could not download the DAEX runtime."
  die "could not download DAEX $version. Check that it is a published release: https://github.com/$repo/releases"
fi
download_with_progress "$(asset_url "$archive_name")" "$tmp_dir/native.tar.gz" \
  "Native dependencies"
verify_asset_checksum "$binary_name" "$tmp_dir/ade"
verify_asset_checksum "$archive_name" "$tmp_dir/native.tar.gz"
downloaded_bytes="$((
  $(file_size_bytes "$tmp_dir/ade") + $(file_size_bytes "$tmp_dir/native.tar.gz")
))"

staged_binary="$tmp_dir/ade"
# The staged runtime, the runtime backup, the staged binary copy and the binary
# backup all live next to what they replace, under the ADE home -- never in
# $TMPDIR. Two reasons, and both have bitten this script:
#   - promoting and restoring have to be same-directory renames, which are
#     atomic. A `mv` out of $TMPDIR is a copy across filesystems, and a
#     half-copied `ade` or runtime is the broken install this block exists to
#     prevent;
#   - a /tmp mounted `noexec` (common on hardened Linux hosts and in
#     containers) makes the preflight fail on every install. The binary is not
#     the only thing that has to be executable: it `dlopen`s the .node modules
#     NODE_PATH points at, and those come out of the runtime archive. Staging
#     the runtime under the ADE home is what makes the preflight test the same
#     files the promoted install will load.
staged_runtime_dir="$runtime_dir.new"
staged_node_modules="$staged_runtime_dir/node_modules"
backup_runtime_dir="$runtime_dir.previous"
pending_binary="$dest_dir/ade.new"
backup_binary="$dest_dir/ade.bak"
promoted_runtime=0
promoted_binary=0
have_backup_binary=0
# Kept out of $tmp_dir so it survives the EXIT trap: the failure message points
# a stuck user at it, and a log deleted on the way out points at nothing.
install_log="$ade_home/install-failure.log"

# Scratch state only: the download, the staged runtime, and the staged binary
# copy. The two backups go too, but only once neither is still the machine's
# only copy of what it replaced -- an abort (Ctrl-C, SIGTERM) part-way through
# the promotion would otherwise leave the machine with no runtime at all, or
# with a restore that silently failed and its backup deleted anyway.
cleanup_install_scratch() {
  rm -rf "$tmp_dir"
  rm -f "$pending_binary"
  rm -rf "$staged_runtime_dir"
  # The binary first, because whether the old binary goes back decides whether
  # the old runtime has to go back with it. This script *copies* the old `ade`
  # aside, so $dest_dir/ade is never absent; the window that matters is the one
  # between the new binary being renamed into place and its `--version` check
  # passing. Abort in there (the obvious Ctrl-C when a bad build hangs) and what
  # is installed is an unverified binary, so the backup goes back over it. Only
  # after the check passes is the backup just disk. (install-runtime.ps1 uses
  # Move-Item, so there the backup really is the only copy for a moment --
  # hence its own restore-if-missing branch.)
  restored_old_binary=0
  if [ "$promoted_binary" -eq 0 ] && [ -e "$backup_binary" ]; then
    if mv "$backup_binary" "$dest_dir/ade" 2>/dev/null; then
      restored_old_binary=1
    fi
  fi
  # Deleting the backup once it is no longer needed keeps an abandoned
  # `ade.bak` from sitting in the install dir forever -- but a restore that
  # failed leaves it as the last copy of the working binary, so it stays.
  if [ "$promoted_binary" -eq 1 ] || [ "$restored_old_binary" -eq 1 ]; then
    rm -f "$backup_binary"
  fi

  # The runtime backup has two ways of still being needed. Before the runtime
  # is promoted it is the machine's only runtime, so it goes back if the
  # directory it came from is empty. After the runtime is promoted but before
  # the new binary passes its check, the old binary is what the restore above
  # just put back -- and an old binary paired with the new native sidecar is
  # the broken install this whole block exists to prevent, so the old runtime
  # goes back with it.
  restore_old_runtime=0
  if [ "$promoted_runtime" -eq 0 ]; then
    if [ -e "$backup_runtime_dir" ] && [ ! -e "$runtime_dir" ]; then
      restore_old_runtime=1
    fi
  elif [ "$restored_old_binary" -eq 1 ] && [ -e "$backup_runtime_dir" ]; then
    restore_old_runtime=1
    rm -rf "$runtime_dir" 2>/dev/null || true
  fi
  runtime_restore_failed=0
  if [ "$restore_old_runtime" -eq 1 ]; then
    mv "$backup_runtime_dir" "$runtime_dir" 2>/dev/null || runtime_restore_failed=1
  fi
  # A restore that failed is not the only way the backup can still be the
  # machine's only runtime. `restore_previous_install` removes $runtime_dir
  # before its own best-effort `mv`, so if that `mv` failed there is nothing at
  # $runtime_dir at all -- and none of the flags above record it, because the
  # runtime was promoted and the old binary was put back by that function
  # rather than by this one. Believe the disk: the backup only goes when a
  # runtime is actually installed.
  if [ "$runtime_restore_failed" -eq 0 ] && [ -e "$runtime_dir" ]; then
    rm -rf "$backup_runtime_dir"
  fi
}

# The EXIT trap alone is not enough: a handler for HUP/INT/TERM that does not
# exit returns to the interrupted command, so a Ctrl-C mid-download deleted the
# scratch state and then carried on against paths that no longer existed. Each
# signal cleans up once (the EXIT trap is cleared first) and aborts with that
# signal's conventional status.
trap 'cleanup_install_scratch' EXIT
trap 'trap - EXIT; cleanup_install_scratch; exit 129' HUP
trap 'trap - EXIT; cleanup_install_scratch; exit 130' INT
trap 'trap - EXIT; cleanup_install_scratch; exit 143' TERM

# The runtime sidecar env has to be in place before *any* `--version` check:
# the binary loads its native modules through it, so a preflight run without it
# tests something the real ade never does. Called once for the staged runtime
# and again for the promoted one.
previous_node_path="${NODE_PATH:-}"
set_runtime_env() {
  ADE_RUNTIME_ROOT="$1"
  ADE_RUNTIME_NODE_MODULES="$1/node_modules"
  NODE_PATH="$1/node_modules${previous_node_path:+:$previous_node_path}"
  export ADE_RUNTIME_ROOT ADE_RUNTIME_NODE_MODULES NODE_PATH
}

# Runs `ade --version` and keeps whatever it printed, so a failure has evidence
# instead of just an exit status. Returns the binary's status.
version_check() {
  version_check_binary="$1"
  version_check_stage="$2"
  if : >"$install_log" 2>/dev/null; then
    printf 'ade install: %s check of %s\n' "$version_check_stage" "$version_check_binary" \
      >>"$install_log" 2>/dev/null || true
    "$version_check_binary" --version >>"$install_log" 2>&1
  else
    "$version_check_binary" --version >/dev/null 2>&1
  fi
}

# Puts the machine back on the install it had. Best effort by design: every
# branch here runs while something has already gone wrong, and a failed restore
# must still let the caller print the real reason rather than abort on `set -e`.
restore_previous_install() {
  if [ "$have_backup_binary" -eq 1 ] && [ -e "$backup_binary" ]; then
    mv "$backup_binary" "$dest_dir/ade" 2>/dev/null || true
  else
    # Nothing to restore means this was a first install; leaving the binary that
    # just failed its own version check is worse than leaving none.
    rm -f "$dest_dir/ade" 2>/dev/null || true
  fi
  if [ "$promoted_runtime" -eq 1 ] && [ -e "$backup_runtime_dir" ]; then
    rm -rf "$runtime_dir" 2>/dev/null || true
    mv "$backup_runtime_dir" "$runtime_dir" 2>/dev/null || true
  fi
}

# "staged" until the new binary is promoted, "installed" afterwards. The two
# stages leave the machine in different states, and a message that describes
# the wrong one sends a user looking for damage that is not there.
install_stage="staged"

die_runtime_unusable() {
  if [ "$install_stage" = "staged" ]; then
    if [ -e "$dest_dir/ade" ]; then
      printf 'ade install: your existing DAEX at %s was not touched.\n' "$dest_dir/ade" >&2
    else
      printf 'ade install: nothing was left installed at %s.\n' "$dest_dir/ade" >&2
    fi
  elif [ "$have_backup_binary" -eq 1 ]; then
    printf 'ade install: the DAEX you already had was put back, so nothing is broken.\n' >&2
  elif [ -e "$dest_dir/ade" ]; then
    # The rollback is best effort, so the disk is the only thing worth
    # believing here: if it could not remove the binary that just failed, the
    # broken one is still what runs, and saying "nothing was left installed"
    # sends the user looking in the wrong place.
    printf 'ade install: the DAEX at %s is the one that just failed to start.\n' "$dest_dir/ade" >&2
  else
    printf 'ade install: nothing was left installed at %s.\n' "$dest_dir/ade" >&2
  fi
  if [ -s "$install_log" ]; then
    printf 'ade install: what it printed is in %s\n' "$install_log" >&2
  fi
  printf 'ade install: next: run the installer again; if it fails the same way, open an issue at https://github.com/%s/issues with that log.\n' \
    "$repo" >&2
  die "$1"
}

chmod 755 "$staged_binary"

rm -rf "$staged_runtime_dir" "$backup_runtime_dir"
mkdir -p "$staged_runtime_dir"
tar -xzf "$tmp_dir/native.tar.gz" -C "$staged_runtime_dir"
[ -d "$staged_node_modules" ] || die "native dependency archive is missing node_modules"

# The preflight copy lands in $dest_dir, not $TMPDIR -- see the noexec note
# above. $dest_dir/ade.new is the scratch name the promotion below renames
# from, and the EXIT trap already removes it, so this costs nothing but the
# copy.
rm -f "$pending_binary"
cp "$staged_binary" "$pending_binary"
chmod 755 "$pending_binary"

# Preflight before anything is promoted: the new binary against the staged
# runtime, both under the ADE home so neither is executed or `dlopen`ed out of
# $TMPDIR. A download that cannot even print its version never replaces
# $dest_dir/ade, so the previous install is still there and still working.
set_runtime_env "$staged_runtime_dir"
if ! version_check "$pending_binary" "staged"; then
  rm -f "$pending_binary"
  die_runtime_unusable "the DAEX runtime that was just downloaded could not start"
fi

if [ -e "$runtime_dir" ]; then
  mv "$runtime_dir" "$backup_runtime_dir"
fi

if mv "$staged_runtime_dir" "$runtime_dir"; then
  promoted_runtime=1
else
  if [ -e "$backup_runtime_dir" ]; then
    rm -rf "$runtime_dir"
    mv "$backup_runtime_dir" "$runtime_dir"
  fi
  die "failed to install DAEX native runtime dependencies"
fi

# Promote the binary last, and only by rename -- of the very copy the preflight
# above just ran, so a truncated write can never be the thing at $dest_dir/ade.
rm -f "$backup_binary"
if [ -e "$dest_dir/ade" ]; then
  if cp "$dest_dir/ade" "$backup_binary"; then
    chmod 755 "$backup_binary" 2>/dev/null || true
    have_backup_binary=1
  else
    rm -f "$pending_binary"
    die "could not back up the existing DAEX runtime at $dest_dir/ade"
  fi
fi
mv "$pending_binary" "$dest_dir/ade"

set_runtime_env "$runtime_dir"
install_stage="installed"

if ! version_check "$dest_dir/ade" "installed"; then
  restore_previous_install
  die_runtime_unusable "the newly installed DAEX runtime could not start"
fi
# The new binary has now proved it runs, so the cleanup handlers must stop
# treating $dest_dir/ade as unverified and rolling the backup back over it.
promoted_binary=1

# Past the point of no return: the install is good, so the rollback copies are
# just disk. ~150 MB of it, which is why they are not kept around. The log goes
# with them: a file called install-failure.log left behind by a successful
# install is a false alarm waiting to be found.
rm -f "$backup_binary"
rm -rf "$backup_runtime_dir"
rm -f "$install_log"

# `daex` is the command's name and `ade` its permanent alias. The binary
# stays `ade`: released `ade brain update`s replace it by that name. `daex`
# is a relative link to it, so every later update of `ade` is also `daex`'s.
# A `daex` that is not a link to some `ade` (someone else's file or link) is
# left alone. Best effort: `ade` already works.
daex_is_ours=0
if [ -L "$dest_dir/daex" ]; then
  case "$(readlink "$dest_dir/daex" 2>/dev/null)" in
    "" | ade | */ade) daex_is_ours=1 ;;
  esac
elif [ ! -e "$dest_dir/daex" ]; then
  daex_is_ours=1
fi
if [ "$daex_is_ours" = 1 ]; then
  rm -f "$dest_dir/daex" 2>/dev/null || true
  if ln -s ade "$dest_dir/daex" 2>/dev/null; then
    # A release from before the DAEX names reads the link's name as a command
    # ("Unknown command '.../daex'"). Keep the link only when the binary
    # answers under it with a version line.
    # DAEX-OLD-RELEASES: drop this check once --version installs of releases
    # older than 1.2.138 no longer matter.
    daex_version="$("$dest_dir/daex" --version 2>/dev/null || true)"
    case "$daex_version" in
      "ade "[0-9]* | "daex "[0-9]*) ;;
      *)
        rm -f "$dest_dir/daex" 2>/dev/null || true
        # The version goes in the line: a 1.2.138+ install without `daex` is a
        # regression, and a bug report must show it.
        printf 'ade install: %s does not answer to `daex` yet; use `ade` (the `daex` command comes with the next release).\n' \
          "$("$dest_dir/ade" --version 2>/dev/null | head -n 1)" >&2
        ;;
    esac
  else
    printf 'ade install: could not create %s; use %s instead.\n' "$dest_dir/daex" "$dest_dir/ade" >&2
  fi
else
  printf 'ade install: left the existing %s alone (it is not ours); use %s instead.\n' "$dest_dir/daex" "$dest_dir/ade" >&2
fi

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  try_install_service
elif [ "$(uname -s)" = "Darwin" ]; then
  try_install_service
fi

if [ -L "$dest_dir/daex" ] && [ "$(readlink "$dest_dir/daex" 2>/dev/null)" = "ade" ]; then
  print_step "+" "DAEX runtime" "$dest_dir/daex -> ade"
else
  print_step "+" "DAEX runtime" "$dest_dir/ade"
fi
print_step "+" "Native dependencies" "$runtime_dir"
# The recovery commands in the closing summary are printed by `ade setup`, which
# resolves its own invocation, so this script no longer needs to work out
# whether `ade` is on PATH yet.

# Under `curl | sh` the script's stdin is the download pipe, so every prompt --
# and every command that prompts -- must be wired to /dev/tty instead. With no
# tty (CI, automation) the interactive steps are skipped and printed as
# follow-up commands.
interactive=0
if [ "${ADE_INSTALL_NO_PROMPT:-}" != "1" ] && tty_is_usable; then
  interactive=1
fi

# PATH first: `ade setup` should run with a sane environment, and the user
# should be asked about their shell profile before they are asked about
# accounts and a 1 GB desktop download.
setup_path

# Everything past this point -- agent CLIs, account, desktop app, end-to-end
# verification and the closing summary -- is `ade setup`. That is the same
# implementation the Windows installer hands off to, written once in TypeScript
# and unit-tested, so the two platforms cannot drift the way they had (this
# script had a desktop download progress bar; the PowerShell one did not).
#
# stdin is wired to /dev/tty because under `curl | sh` this script's own stdin
# is the download pipe: prompts reading it would consume the script or see EOF.
# stdout/stderr stay inherited so the step lines and summary reach the terminal.
# Built with positional parameters rather than a space-joined string: an
# ADE_INSTALL_DIR containing a space would otherwise word-split into two broken
# arguments, and `--runtime-path` is exactly the flag that carries such a path.
set -- setup --continue --runtime-path "$dest_dir/ade" --native-path "$runtime_dir"
if runtime_version="$("$dest_dir/ade" --version 2>/dev/null)"; then
  runtime_version="$(printf '%s' "$runtime_version" | tr -d '\r\n')"
  if [ -n "$runtime_version" ]; then
    set -- "$@" --runtime-version "$runtime_version"
  fi
fi
set -- "$@" --elapsed-ms "$(( ($(date +%s) - install_started_at) * 1000 ))"
set -- "$@" --downloaded-bytes "${downloaded_bytes:-0}"
# No terminal (CI, automation) means no prompts: `ade setup` falls through to
# printing the follow-up commands instead of blocking on an unreadable stdin.
[ "$interactive" -eq 1 ] || set -- "$@" --no-prompt

# `|| true`, and a flat `exit 0` at the end of the script rather than ade setup's
# own status: reaching here means the runtime is installed and the brain is
# registered, which is the whole of what this script promises.
# The steps `ade setup` owns past that are enhancement, and several are
# documented non-fatal (the brain re-fetches the agent CLIs on every
# `ade serve`), so propagating its exit code failed whole Dockerfiles and CI
# provisioning runs over a flaky fetch. The summary tells the human what is left,
# and `ade setup` still exits non-zero when a person runs it directly.
if [ "$interactive" -eq 1 ]; then
  "$dest_dir/ade" "$@" </dev/tty || true
else
  "$dest_dir/ade" "$@" || true
fi

# Only this script knows whether it edited a shell profile, so the "new
# terminal" note belongs here rather than in the shared summary.
if [ "$path_profile_updated" -eq 1 ]; then
  printf '\n  daex (and ade) are on your PATH in new terminals. To use them in this one, run:\n    %s\n' \
    "$(env_file_ref)"
fi

exit 0
