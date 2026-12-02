# DAEX Cloud Mac drive template

A DAEX Cloud Mac is a NoMac Mac (macOS 26, Xcode 27, the iOS 27 Simulator,
6 cores, 8 GB) started for one lane, with that lane's own drive at `~/drive`.
NoMac deletes everything outside `~/drive` when the Mac stops, the login
keychain and every sign-in included, so DAEX lives on the drive. A lane's
first drive is a copy of its channel's **template drive**, built here.

The account server starts and stops the Mac (`apps/account-directory/src/cloud/macProvider.ts`).
This folder is what runs on it.

## On the drive

| Path | What |
| --- | --- |
| `~/drive/.daex/env.sh` | Where DAEX's files are; sourced by the boot, the supervisor and every command the server runs (`MAC_EXEC_PRELUDE`). Picks the newer of the template's DAEX and the one `ade brain update` installed. |
| `~/drive/.daex/boot.sh` | The boot job. The server runs it once per session with the brain's env (`bootMac`). It links the agents' dotfiles to the drive, then starts `supervise.sh` as the NoMac service `daex` and returns within seconds. |
| `~/drive/.daex/supervise.sh` | The brain's supervisor (the Mac counterpart of `infra/ade-cloud/template/ade-entrypoint.sh`): it unlocks the login keychain, runs `update.sh` once, runs the screen grant before each brain start, and keeps `ade --role cto serve` running with backoff. |
| `~/drive/.daex/update.sh` | The update at each start: the running build's channel feed (the Beta feed, or the newest stable release; plain release downloads, no GitHub API and no token) names the newest build, and `ade brain update` installs the newer of it and `ADE_MIN_VERSION` (the server's floor) when that is newer than the drive's build; it never moves back. Bounded: 120 s to download, then 60 s from the moment the release is staged, and never stopped once it swaps files in. |
| `~/drive/.daex/screen.sh` | The screen grant: Screen Recording, Accessibility and event posting for each DAEX binary on the drive, so `daex screen` works with nobody there to click Allow. Details below. |
| `~/drive/.daex/bin/` | `timeout` (and `gtimeout`, a link): a small Perl script with GNU `timeout`'s options, exit codes and process-group signals, since macOS has none. Last on the PATH. |
| `~/drive/.daex/ade/` | The template's DAEX release (binary and runtime). |
| `~/drive/.daex/tools/` | The agents that release pins, baked (`ADE_TOOLS_BAKED_ROOTS`). |
| `~/drive/.daex/home/` | The dotfiles agents keep in `$HOME` (`.claude`, `.codex`, `.config/gh`, `.ssh`, …), linked from `$HOME` at each boot. |
| `~/drive/.ade/` | The brain's home: its identity, databases and sign-ins, and the DAEX `ade brain update` installs. `ADE_HOME` is `~/.ade`, a link to it: DAEX runs machine sync (check-ins with the account, the machine connection) only in the machine's default home. Never in the template. |
| `~/drive/src/<repo>` | The lane's repositories, as NoMac advises, so builds stay incremental. `~/Projects` (where a launch clones) links to it. |
| `~/drive/.cache/` | Package and build caches (DerivedData, SwiftPM, CocoaPods, npm…), where NoMac already puts them. |

Two NoMac facts shape the scripts:

- **A command ends together with everything it started.** The boot job can't
  start the brain as a child process. It starts the brain under `nomac-service`.
- **A service is not restarted when it exits.** So `supervise.sh` is the loop.
  NoMac's idle clock counts commands, SSH and the desktop, never a service.
  While the brain is busy, it reports use to the server every 5 minutes
  (`POST /cloud/instances/:id/use`). The server then runs an empty command
  (`touchMac`), so NoMac never stops a Mac in the middle of a long build. The
  brain's own idle wait (5 minutes, from the boot report) stops it.

The loop marks the brain `ADE_BRAIN_SUPERVISOR=entrypoint`. A restart, such as
`ade brain update`, stops the brain and waits for the loop to start the new
one. It never installs launchd's service beside it
(`apps/ade-cli/src/serviceManager/entrypointSupervisor.ts`).

## The screen

The agent drives the Mac's own screen with `daex screen`, as on a person's Mac:
the runtime's driver (`<runtime>/native/ade-desktop-driver`, in the darwin
runtime archive) gives the lane a private virtual display. macOS asks a person
to allow Screen Recording and Accessibility; a cloud Mac has nobody to ask, and
each session starts a new macOS. So `screen.sh` writes the grants into the
system's privacy database before each brain start. macOS holds the brain
responsible for the driver it starts, so the grant is for the brain binaries
(the template's and the updated one), by real path and tied to the file's own
code signature. macOS also shows an alert at a binary's first capture, and
again each month, asking to let it "bypass the system private window picker"
(replayd's approvals file in the user's Library). Nobody can answer it on a
cloud Mac, so `screen.sh` writes the same answer the provider image writes for
its own shells, for DAEX's binaries only, before the session's first capture.

It relies on the provider image: System Integrity Protection off and `sudo`
with no password. It fails closed and quiet: when System Integrity Protection
is on, the database has another layout, or a binary is not signed by DAEX's
own Developer ID team (an Apple binary such as a shell, another developer's
file, or an unsigned one), it writes nothing for it, logs one line in
`brain-entrypoint.log`, and `daex screen` reports that permission is required.
It writes only its own three rows, and running it again rewrites the same
rows. A session counts as granted only when every binary got its grant and the
privacy daemon restarted; otherwise the next brain start tries again.

## Script updates

A drive keeps the scripts of the template it was copied from. The darwin
runtime archive carries the scripts of its release (`<runtime>/cloud-mac`), and
a brain that starts on a cloud Mac brings the drive's scripts to its own build's
(`apps/ade-cli/src/services/power/cloudMacDriveScripts.ts`): each script is
parsed by bash first, each replace is a rename, and a drive whose scripts a
newer DAEX wrote (`~/drive/.daex/.scripts-version`) is left alone. It then runs
the screen grant once, so a drive whose old supervisor had no grant gets its
screen in the same session.

## Build a template

```sh
# One Mac, about 10 minutes; it is stopped on every exit path and the script waits for the drive's save.
daex secrets exec --env nomac_key -- sh -c 'NOMAC_API_KEY="$nomac_key" node infra/ade-cloud-mac/build-template.mjs --drive adem:template:stable --version 1.2.150'
# Point the channel at it (the server checks that NoMac has the drive):
daex secrets exec --env CLOUD_OWNER_TOKEN -- node scripts/cloud-owner.mjs mac-template stable --drive adem:template:stable --min-version 1.2.150
```

- **Naming.** The drive is named `<prefix>template:<channel>`, where the
  prefix is the environment's `MAC_LABEL_PREFIX`: production `adem:`, the
  test Worker `ademdev:`. The server refuses any other name for its
  environment.
- **What a rebuild changes.** A rebuild changes only what new Macs copy;
  lanes made earlier keep their own drive.
- **Upkeep.** A template drive unused for 25 days gets a 2-minute session in
  the daily upkeep (NoMac deletes a drive after 30 days without one). A
  missing template sends the owner an alert.
- **Min version.** Each start brings the drive to its channel's newest build
  (`update.sh`). `--min-version` is the floor when the feed can't be read.
- **After a release.** Rebuild the channel's template from the new release, so
  a new lane's first start has no update to wait for, and its scripts are the
  release's.

## What the drive never holds

- **No identity.** No `ADE_HOME`: a copy starts signed out, as its own
  machine. The server gives each Mac `ADE_HOST_INSTANCE_ID=cloud:<mac id>`.
  The brain's machine key lives in that lane's `ADE_HOME`, on its own drive.
  The hardware anchor (IOPlatformUUID) changes with every session; that only
  refreshes the anchor column.
- **No secrets.** NoMac gives the account's secrets and Apple signing to
  every Mac the account starts **without** a label, never to a labelled Mac
  ("a user's Mac gets … none of the account's secrets, signing or drives").
  Every lane's Mac is labelled. The account keeps no secrets and no Apple
  connection anyway (checked on 2026-11-28: `GET /api/v1/secrets` and
  `GET /api/v1/apple` are empty). Keep it that way: the template build and
  the template upkeep start unlabelled Macs.
- **No join code.** A launch's one-time join code goes to the supervisor in
  `~/.daex-boot`, outside the drive, and the supervisor deletes the file once
  it has read it.

## Keychain and code signing on a stopped and restarted Mac

Each session gets a new login keychain, unlocked by `supervise.sh` with that
session's password (`$NOMAC_MAC_PASSWORD`, which NoMac also uses to answer the
macOS password dialogs). It is deleted at stop.

What works on every start, with nothing to set up:

- Simulator builds, runs and tests (`xcodebuild … -destination 'platform=iOS Simulator,…'`, `daex apple` on the local simulator).
- macOS builds that sign to run locally.
- Swift packages.
- Everything kept on the drive: repositories, DerivedData, package caches.

What doesn't work:

- **Signing for a device, the App Store or notarization.** It needs the
  person's certificate and profile in the keychain, and the keychain is new
  at each start. The person can't connect their Apple account through DAEX's
  NoMac account: NoMac gives Apple signing only to that account's unlabelled
  Macs.
- **Keychain sign-ins** (a tool that keeps its token in the keychain). They
  last one session. Agents' file-based sign-ins on the drive survive.

A person who needs device signing builds on their own Mac. DAEX tells them
so (`describeAdeCloudComputer` in the brain's prompt).
