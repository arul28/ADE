# Release reference (long form)

The full release playbook: incident history, Cloudflare account checks, and
recovery detail. `SKILL.md` is the short conductor; read the section here that
it points to when a step goes off the happy path.




Use this skill when the user wants to release DAEX, automate releases from a
cron/agent, decide whether a release is needed, publish a desktop release, ship
a TestFlight build, or reconcile the hosted Cloudflare surfaces.

DAEX ships **three independent tiers**, and a release conductor owns all three:

- **desktop** — GitHub Actions release workflow, macOS, Windows and Linux assets
- **iOS** — local ASC archive/export/upload to TestFlight
- **Cloudflare web tier** — the `ade-web-client` Pages project and five Workers,
  plus the account-side state they depend on (D1 databases and their applied
  migrations, R2 buckets and their lifecycle rules, Durable Object migration
  tags, cron triggers, vars, secrets). Phase 5.5 owns this. Neither the desktop
  workflow nor TestFlight touches it, and most of its failure modes are invisible
  to every test in the repository because they live in account state, not code.

This is a **GitHub desktop + local ASC iOS release flow**. Desktop releases must
use the repository GitHub Actions release workflow for **every** platform: macOS
updater assets are produced reproducibly as per-arch ZIP/DMG artifacts on a macOS
runner, the signed Windows installer on a Windows runner, and the Linux AppImage
and `.deb` on x64 and arm64 Linux runners. None is built from the release host,
whatever that host is — the platforms are peers here, not a primary and a
follow-up.

The release host runs checks, creates release docs/tags, and monitors and
recovers the workflow. The only host-dependent phase is iOS: building and
uploading TestFlight releases through ASC requires a macOS host. On a Windows
host, run the desktop release normally and stop before the mobile phase, stating
that iOS needs a macOS host — do not report a desktop-only release as complete
when iOS was also in scope.

A **preflight** is a cheap check that runs before expensive build/upload work.
Use preflights to catch release blockers while fixes can still be committed
without burning a notarization, TestFlight upload, or build number.

## Hard Rules

- **No-op is valid.** If no relevant product code changed, do not create a
  release just to bump numbers.
- **Desktop and iOS are independent.** Release desktop without iOS when only
  desktop changed; release iOS without desktop when only iOS changed.
- **Desktop version bumps the patch segment only** unless the user explicitly
  asks otherwise: `v1.2.14 -> v1.2.15`.
- **iOS marketing version does not change** unless the user explicitly asks.
  Only bump the TestFlight build number by one, using App Store Connect as the
  source of truth.
- **Do not omit App Clip in normal releases.** The v1.1.10 build 16 omission was
  an emergency unblock. Normal mobile releases must include the app, widgets,
  and App Clip after signing is fixed.
- **Desktop release uses GitHub Actions only.** Do not build, sign, notarize, or
  upload desktop release assets from the release host unless the user explicitly asks
  for a one-off manual recovery.
- **No universal updater ZIPs.** `latest-mac.yml` must reference per-arch
  `arm64` and `x64` ZIPs. Never publish a `latest-mac.yml` that points to
  `DAEX-*-universal.zip`; v1.2.16 proved that giant universal updater ZIPs can
  crash Squirrel.Mac during in-app update.
- **Do not publish broken updater metadata.** Before making a desktop release
  public/latest, verify `latest-mac.yml` references assets that exist and that
  the expected arm64/x64 DMGs and ZIPs are present. When Windows is enabled,
  apply the same rule to `latest.yml` and the Windows installer.
- **Do not publish a half-platform release.** The Windows gate and the Windows
  assets must agree. If `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED` is `1` the draft
  must carry Windows assets; if it is not `1` the draft must carry none. Either
  mismatch means the workflow did not do what you think it did, so keep the
  release draft/private and investigate before publishing.
- **Do not discover obvious release blockers after upload.** Preflight iOS App
  Clip packaging metadata before starting the expensive mobile phase.
- **Do not wait forever.** If GitHub notarization or TestFlight processing
  exceeds its normal window by a lot, preserve state, retry only the failed
  phase when possible, or stop with a clear recovery command.
- **Do not serialize independent tiers.** Desktop GitHub Actions, iOS
  TestFlight, and Cloudflare are independent once the shared docs/`ci-pass`
  gate is behind you. Numbered phases are a catalog, not a queue. Follow
  **Parallel schedule** below whenever more than one is in scope.

## Parallel schedule

This overrides the Phase 4 → 5 → 5.5 order when more than one tier is in
scope. Exclusive `gh run watch` is forbidden while another leg can make
progress — poll the run and keep working.

Stay serial only for:

1. Docs merge → desktop `v*` tag. When the release commit changes only
   release notes (`CHANGELOG.md`, `changelog/*.mdx`, `docs.json`), tag at once:
   `verify` accepts the parent's green `ci-pass`. Any other change in that
   commit still needs its own green `ci-pass` first.
2. Draft asset verification → `--draft=false`. npm versions are immutable.
3. iOS IPA inspect / `altool --validate-app` → upload → `asc builds wait` →
   group attach.
4. A Windows release host cannot archive iOS. Keep desktop and Cloudflare
   in flight and say iOS needs a macOS host. Do not call the release done.

### Right after the docs commit lands

- Cloudflare: `deploy-web.yml` is already running for that SHA. Start
  Phase 5.5 verification. Do not wait for a desktop tag.
- iOS: `asc doctor` and the App Clip preflight. Do not archive yet — a red
  `ci-pass` would burn a build number.

### After the desktop tag (or immediately if desktop is out of scope)

Start every in-scope leg:

- Desktop: poll `release.yml` until the draft exists. If iOS or Cloudflare
  is also in scope, do **not** sit in `gh run watch`.
- iOS (macOS host): archive, export, inspect, validate, upload against
  `RELEASE_SHA`. TestFlight does not need the GitHub draft.
- Cloudflare: finish any remaining reconcile or manual deploy.

### Join before undraft

If desktop is in scope, the draft must be verified before it goes public.
iOS may still be in `asc builds wait`. Cloudflare may still be verifying.
That is expected — do not stall undraft on them.

### After undraft

Poll `publish-runtime-packages.yml` and `update-brew-tap.yml` together and
join both. Keep polling iOS processing and Cloudflare if those legs are not
done. Desktop is not done until `npm view @daex-dev/runtime version` equals
the tag.

### Join before `phase=done`

Every in-scope leg is green. A green GitHub release with a missing npm
package, a missing TestFlight build, or a drifted Worker is not a finished
release.

## Machine Notes

Detect the release host rather than assuming it (`uname -s` / `process.platform`)
— this lane runs on Windows or on an Apple Silicon Mac. Either way, desktop
release artifacts for both platforms are produced remotely by GitHub Actions;
treat local desktop packaging scripts as diagnostic/recovery tools only. Host
type affects exactly two things: shell syntax for the commands below, and
whether the iOS/TestFlight phase can run at all (macOS only).

Desktop updater correctness requires, on macOS:

- `latest-mac.yml`
- one arm64 ZIP and one x64 ZIP referenced by that file
- one arm64 DMG and one x64 DMG
- no universal ZIP in the updater feed

and, when `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED` is `1`, additionally on Windows:

- `latest.yml`
- one `DAEX-<VERSION>-win-x64.exe` installer referenced by that file
- the matching `DAEX-<VERSION>-win-x64.exe.blockmap`

Windows builds fresh on the tag alongside macOS. There is one repository
variable, `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED`; it decides whether the release
carries Windows at all. Read it before verifying assets, because it determines
which of the two asset matrices below is correct.

## State and Locking

Create a state file before mutating release state:

```bash
mkdir -p .ade/release
```

Use a path like:

```text
.ade/release/release-YYYYMMDD-HHMMSS.json
```

Track:

```json
{
  "desktop": { "needed": false, "version": null, "tag": null, "lastTag": null, "platforms": null },
  "ios": { "needed": false, "marketingVersion": null, "buildNumber": null, "lastTag": null },
  "cloudflare": {
    "needed": false,
    "driftPreflight": "pending|pass|blocked",
    "surfaces": {
      "ade-web-client": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "note": null },
      "ade-account-directory-production": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "migrationsApplied": null, "note": null },
      "ade-github-webhook-relay": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "migrationsApplied": null, "note": null },
      "ade-tunnel-relay": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "note": null },
      "ade-push-relay": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "migrationsApplied": null, "note": null },
      "ade-password-key-service": { "changed": false, "action": "skip|ci|manual", "status": "pending|deployed|verified|blocked", "note": null }
    },
    "accountState": {
      "r2": {
        "ade-diagnostics": { "exists": null, "lifecycle30d": null, "devUrlDisabled": null, "customDomains": null },
        "ade-diagnostics-production": { "exists": null, "lifecycle30d": null, "devUrlDisabled": null, "customDomains": null }
      },
      "d1": {
        "ade-account-directory-production": { "exists": null, "idMatchesConfig": null, "migrationsPending": null },
        "ade-github-relay": { "exists": null, "idMatchesConfig": null, "migrationsPending": null },
        "ade-push-relay": { "exists": null, "idMatchesConfig": null, "migrationsPending": null, "triggersPresent": null }
      },
      "config": {
        "ade-account-directory-production": { "secretsBound": null, "varsSet": null, "unverified": [] },
        "ade-push-relay": { "secretsBound": null, "varsSet": null, "unverified": [] }
      },
      "cronTriggers": { "ade-account-directory-production": null, "ade-push-relay": null, "ade-github-webhook-relay": null },
      "durableObjectMigrations": { "ade-github-webhook-relay": null, "ade-tunnel-relay": null },
      "productEnablement": { "r2": null }
    },
    "rollbacks": []
  },
  "phase": "detect|docs|desktop|ios|cloudflare|verify|done|blocked",
  "notes": []
}
```

For cron mode, also use a lock file under `.ade/release/` so two releases do not
overlap. If the lock is held by a live process, exit cleanly.

## Phase 0: Preflight

Keep this phase read-only except for the `.ade/release` state/lock files. Do
not edit release docs, bump versions, create tags, or upload artifacts until the
relevant preflights pass.

1. Sync repository state:

   ```bash
   git fetch origin --tags --prune
   git status --short
   git rev-parse --abbrev-ref HEAD
   ```

2. Release from `main`. If not on `main`, switch only after confirming the
   worktree is clean.

3. Do not proceed with uncommitted changes unless they are the release docs
   changes created by this skill.

4. Verify tools:

   ```bash
   gh auth status
   ```

   Do not block a desktop-only release on ASC auth. Run `asc doctor` after scope
   detection if iOS is in scope.

5. Verify the desktop GitHub release workflow exists:

   ```bash
   test -f .github/workflows/release.yml
   test -f .github/workflows/release-core.yml
   test -f .github/workflows/release-publish.yml
   gh workflow view release.yml --repo arul28/DAEX
   ```

6. For desktop releases, verify the workflow path is the intended one before
   tagging:

   - `.github/workflows/release-core.yml` builds `dist:mac:arm64:signed`.
   - `.github/workflows/release-core.yml` builds `dist:mac:x64:signed`.
   - `.github/workflows/release-core.yml` builds `dist:win:signed` in
     `build-win-release`.
   - The publish job merges per-arch manifests into one `latest-mac.yml`.
   - The publish job attaches the Windows installer, its `.blockmap`, and
     `latest.yml` when the Windows gate is on.

   If the workflow has been changed to publish universal updater ZIPs, stop and
   fix the workflow before releasing.

7. For desktop releases, resolve the expected platform matrix before tagging.
   This decides what the draft must contain in Phase 4:

   ```bash
   gh variable get ADE_WINDOWS_PUBLIC_RELEASE_ENABLED --repo arul28/DAEX 2>/dev/null || echo "unset"
   ```

   - `1` means the release must carry macOS **and** Windows assets. Record
     `platforms=mac,win`.
   - Anything else, including unset, means macOS only. Record `platforms=mac`.

   Windows signing is fail-closed: if the gate is `1` and the signing secrets
   are missing, the `verify` job stops the run in about a minute. Do not
   "fix" that by clearing the gate mid-release; fix the secrets or stop.

8. For iOS releases, preflight App Clip packaging metadata before archiving:

   ```bash
   xcodebuild -showBuildSettings \
     -project apps/ios/ADE.xcodeproj \
     -scheme ADE \
     -configuration Release \
     -json > .ade/tmp/ios-release-build-settings.json
   ```

   Confirm from the JSON/build settings:

   - `ADE`, `ADEWidgets`, and `ADEClip` targets are present in the `ADE` scheme (Xcode names stay ADE).
   - `ADEClip` Release `IPHONEOS_DEPLOYMENT_TARGET` matches the parent app
     baseline when Apple requires it. Current known-good value is `26.0`.
   - `ADEClip` has `ASSETCATALOG_COMPILER_APPICON_NAME=AppIcon`.
   - `ADEClip/Info.plist` includes valid App Clip store metadata, supported
     interface orientations, and device family values accepted by App Store
     validation.
   - `apps/ios/ExportOptions.auto.plist` exists; prefer it for local ASC-backed
     archive/export.

   If any of these fail, fix and commit before archiving. Do not upload an IPA
   produced from uncommitted project-signing or App Clip metadata changes.

## Phase 1: Detect Release Scope

Do this separately for desktop and iOS.

### Desktop scope

Find the latest public stable desktop release tag (beta tags sort above their
stable version, so filter them out):

```bash
DESKTOP_LAST_TAG=$(git tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1)
git diff --name-only "$DESKTOP_LAST_TAG..origin/main"
```

Desktop release is needed if any changed file matches:

- `apps/desktop/**`
- `apps/ade-cli/**`
- desktop/runtime release scripts under `apps/desktop/scripts/**`
- `.github/workflows/release*.yml`, `.github/workflows/update-brew-tap.yml`, `.github/workflows/publish-runtime-packages.yml`
- shared package files that desktop imports
- root package/build files that affect desktop packaging

Do **not** count these as product changes by themselves:

- `changelog/**`
- `docs/**`
- `sdk/**` (Mintlify SDK tab — handled under SDK / public docs scope)
- `docs.json`
- `CHANGELOG.md`
- pure website/docs assets

### iOS scope

iOS needs its own shipped marker. Prefer tags of this shape:

```text
ios-v<marketing-version>-build<build-number>
```

Find the latest one:

```bash
IOS_LAST_TAG=$(git tag --list 'ios-v*-build*' --sort=-creatordate | head -n 1)
```

If no iOS shipped tag exists, do not guess in cron mode. Ask once to bootstrap
from the latest known TestFlight build and create the first tag at the current
release commit after the next successful upload.

iOS release is needed if any changed file since `IOS_LAST_TAG` matches:

- `apps/ios/**`
- Swift/iOS-specific shared files
- iOS signing/export configuration

Do not use desktop tags to decide iOS scope once iOS shipped tags exist.

### SDK / public docs scope

This does **not** trigger a desktop GitHub release by itself. npm publish is
`publish-sdk-packages.yml` on merge to `main` (OIDC), not this conductor.

SDK Mintlify pages (`sdk/*.mdx`) and the two npm READMEs need an update if
since `$DESKTOP_LAST_TAG` (when desktop is in scope) — or, when checking an
SDK-only window, since the last commit that already shipped those docs — any
of:

- `packages/sdk/**`
- `packages/chat-ui/**`
- `apps/desktop/src/shared/callerMcpServers.ts` (honesty table)
- `apps/ade-cli` embedded profile / `parentDeathWatchdog`
- `sdk/*.mdx` already in the diff (verify they still match the code)

Print `SDK docs: <yes|no>` with that decision. User-visible contract changes
(install, threads, MCP residuals, chat-ui props, `doctor()` fields) are `yes`.
Internal-only test or comment churn is `no`.

### Scope outcomes

Print one concise decision:

```text
Scope: desktop=<yes|no> ios=<yes|no> sdk-docs=<yes|no>
Desktop since: <DESKTOP_LAST_TAG>
iOS since: <IOS_LAST_TAG or bootstrap-needed>
```

If desktop and iOS are both `no`:

- If `sdk-docs` is `yes`, **do not tag a desktop release**. Land or require the
  Mintlify/README updates on the SDK PR (or a docs-only follow-up). This
  conductor does not `npm publish`.
- If `sdk-docs` is also `no`, write state `phase=done` and stop.

## Phase 2: Resolve Versions

### Desktop

If desktop is in scope:

1. Parse latest tag `vMAJOR.MINOR.PATCH`.
2. Increment only `PATCH`.
3. New tag is `vMAJOR.MINOR.PATCH+1`.
4. Verify the tag and GitHub Release do not already exist.

Example:

```text
v1.2.14 -> v1.2.15
```

### iOS

If iOS is in scope:

1. Read the current marketing version from the Xcode project or latest ASC
   pre-release version. Do not change it.
2. Ask ASC for the next build number:

   ```bash
   asc builds next-build-number --app 6762759870 --version "$MARKETING_VERSION" --platform IOS
   ```

3. Use that build number. Do not hand-increment from local files if ASC says a
   different number is next.

## Phase 3: Release Notes and Docs

Only create public **desktop changelog** entries when desktop is in scope. A
mobile-only TestFlight build does not need a public desktop changelog unless
the user asks.

For desktop releases, update all release-doc surfaces:

- `changelog/v<VERSION>.mdx`
- `changelog/<YYYY-MM>.mdx` — the release month's archive page (create it if
  this is the month's first release; add a row with the version, date, and the
  one-line summary)
- `changelog/index.mdx` (the "Latest release" card)
- root `CHANGELOG.md`

`docs.json` lists changelog **months**, not individual versions. Do not add a
version there; every version page stays addressable at `/changelog/v<VERSION>`
without being in the nav. With `seo.indexing: "all"` every version page is
in the docs sitemap too.

New notes name the product DAEX (pages from before 2026-11-28 keep "ADE" as
history; do not copy it forward), link `github.com/arul28/DAEX`, and use no em
or en dashes.

### Docs drift gate

Release notes are not product docs. After the changelog entry, run the
source-to-page map for everything that shipped since the previous tag:

```bash
node scripts/docs-areas.mjs --changed --base v<previous-release>
```

It prints each affected area and its public pages. For every area, either
update the pages or record in the release commit message why the release has no
user-visible docs impact. This is the maintenance contract that keeps feature
pages from drifting; a changelog entry does not satisfy it.

`docs-areas.json` is the map. When a new feature area appears, add an entry
(sources + pages) in the same PR that adds the feature. `node
scripts/validate-docs.mjs` fails on a public page with no owner, an area
pointing at a missing page, or a source glob that matches no files.

**Additionally, when `sdk-docs` is `yes`** (whether or not desktop is in
scope):

- Update the Mintlify **SDK** tab: `sdk/overview.mdx`, `sdk/install.mdx`,
  `sdk/quickstart.mdx`, `sdk/threads.mdx`, `sdk/mcp.mdx`, `sdk/chat-ui.mdx`,
  `sdk/runtime.mdx`, `sdk/reference.mdx`, and the `docs.json` SDK tab /
  footer links if pages were added or renamed.
- Regenerate the API pages from the declarations: `node
  scripts/generate-sdk-reference.mjs`. `node scripts/validate-docs.mjs`
  fails when `sdk/api.mdx` or `sdk/types.mdx` is stale. Never hand-edit those
  two pages.
- Keep the MCP honesty table aligned across `sdk/mcp.mdx`,
  `packages/sdk/README.md`, and `docs/features/sdk/README.md`. Strict MCP is
  **enforced only on Claude**; never market it as uniform. `mcpCapability`
  (`strictRequested` first, then `level === "enforced"`) is the honesty
  mechanism.
- Both npm READMEs (`packages/sdk/README.md`, `packages/chat-ui/README.md`)
  must link to `https://ade-app.dev/docs/sdk/overview` as the full docs.
  README edits publish on the **next** `@ade-dev/sdk` / `@ade-dev/chat-ui`
  version bump (`publish-sdk-packages.yml`). Do not `npm publish` from this
  skill.
- Register new Mintlify pages in `docs.json` before validating.

Then run:

```bash
node scripts/validate-docs.mjs
```

Commit and land the docs/release metadata on `main` before tagging. The desktop
release tag must point at the final `main` commit that includes the
changelog. An SDK-docs-only commit does not get a `v*` tag.

## Sentry in the release (all tiers)

Every release build uploads what Sentry needs for readable stack traces, and
none of it can fail or block a release:

- **Desktop** (`release-core.yml`): the two "Build signed" steps set
  `ADE_BUILD_SOURCEMAPS=1`; the electron-builder `beforePack` hook
  (`apps/desktop/scripts/sentry-before-pack.cjs`) injects debug ids; maps are
  excluded from the package (`!dist/**/*.map`); an upload step after packaging
  sends them to `ade-desktop` and `ade-brain` as release `ade@<tag without v>`
  with dist `win-x64` / `mac-arm64` / `mac-x64`
  (`scripts/sentry/sentry-release.mjs`). `release-publish.yml` records the
  release's commits from the checkout's git history, and
  `publish-runtime-packages.yml` finalizes the Sentry release on publish.
- **Web client and Workers** (`deploy-web.yml`): release
  `ade@<git describe>`, maps uploaded to `ade-web` / `ade-workers`, and the
  web client's maps deleted before the Pages deploy.
- **iOS** (`ios-testflight.sh`, `ios-testflight-ci.sh` and the TestFlight workflows, all through
  `scripts/release-tools/upload-ios-dsyms.sh`): dSYMs uploaded to `ade-ios`
  after the archive. Run by hand, the token comes from `SENTRY_AUTH_TOKEN` or
  the DAEX project secret of that name.

All of it needs the `SENTRY_AUTH_TOKEN` repository secret (a Sentry
organization token, set 2026-10-13). Without it each step logs one "skipping"
line. After a release, confirm in the workflow logs that the upload steps ran
and did not warn, then `sentry release view ade@<version>`; a warning there is
a follow-up, never a reason to stop or re-run the release. Standalone runtime
binaries (`build:static`) are not symbolicated.

## Phase 4: Desktop GitHub Workflow Release

Do this only if desktop scope is `yes`. If iOS or Cloudflare is also in
scope, start those legs as soon as the tag exists — see **Parallel
schedule**. This phase is the desktop leg, not a barrier in front of the
others.

The desktop happy path is GitHub Actions. Do not run local desktop release
commands such as `release:mac:local`, `dist:mac:universal:signed`,
`dist:mac:perarch:signed`, or manual `gh release upload` from the release host.

### Create the release tag

**The tag must point at a commit with green CI, its own or borrowed.**
`release-core.yml`'s `verify` job looks up `ci-pass` for the tagged SHA. When
that check is missing, still running, or cancelled, and the commit changes only
`CHANGELOG.md`, `changelog/*.mdx` and `docs.json`, it walks to the parent (up to
five such commits) and accepts the first green `ci-pass` it finds. So the
release-docs commit does **not** wait for its own CI: run
`node scripts/validate-docs.mjs` locally before pushing it, then tag right away.

`verify` still fails when the tagged commit's `ci-pass` is red, or when a commit
that changes anything else has no green `ci-pass` yet. In that case wait:

**Pin the release to the notes commit.** Right after the release-docs commit
lands on `main`, record its SHA once and use that SHA for the tag, the CI
checks, and the iOS tag: `RELEASE_SHA=<the notes commit's SHA>`. Never
re-read `origin/main` for it. PRs may keep merging while a release runs; do
not freeze `main`, and do not chase them. A commit that lands after the notes
commit is not in this release. It ships in the next one, because the next
scope diff starts at this tag. Do not add it to the notes, do not wait for its
CI, and do not cancel or move the tag because of it.

```bash
# RELEASE_SHA was recorded when the notes commit landed; do not re-read origin/main.
gh api "repos/arul28/DAEX/commits/$RELEASE_SHA/check-runs" \
  --jq '.check_runs[] | select(.name=="ci-pass") | {status,conclusion,html_url}'
```

**When the CI you need is red or stuck, get to green the fastest way.** Speed
matters here; each step below came from a release that waited on CI.

- **A flaky job failed** (a timeout in a job the release commits did not touch):
  rerun only that job once the run finishes
  (`gh run rerun "$RUN_ID" --failed`). GitHub refuses the rerun while any job
  in the run is still going, so in parallel start a fresh CI run on `main`'s
  head, but only while that head is still `RELEASE_SHA`:
  `gh workflow run ci.yml --repo arul28/DAEX --ref main`. If other PRs have
  merged since, a run on `main` tests their code, not this release's. A green `ci-pass` on
  either commit lets the tag through; tag on whichever lands first.
- **The run is queued behind other CI:** cancel runs the release does not need,
  such as open PRs' CI and the release-notes commit's own push run (the tag
  borrows its parent's result). Restart the PR runs after the tag. A cancelled
  run reports `ci-pass` as **failure**, not cancelled; `verify` still walks past
  it to the parent, because on a notes-only commit only CI's `docs` job counts:
  it blocks when that job failed, was skipped or has no check run, and a
  cancelled `docs` job walks on.
- **Do not wait on the notes commit's own CI.** Once the parent's `ci-pass` is
  green, tag. Waiting a second full CI round on a notes-only commit is what
  turned a 30-minute release into an hour.
- **Never cancel the run the tag depends on.** Know which commit's `ci-pass`
  the tag will borrow (the last non-notes ancestor of `RELEASE_SHA`) and leave
  that run alone. v1.2.107 lost 14 minutes by cancelling it a minute before it
  went green.
- **Tag only after reading green.** Run the `ci-pass` check above and see
  `success` before `git tag`. Never chain the tag onto a wait that timed out.
- **A job fails on a real error:** stop and fix it; never tag past it.

After release docs are committed on `main`:

```bash
git fetch origin --tags --prune
git status --short
: "${RELEASE_SHA:?set RELEASE_SHA to the release-notes commit, not origin/main}"
git merge-base --is-ancestor "$RELEASE_SHA" origin/main
git rev-parse --verify "v<VERSION>" >/dev/null && {
  echo "Tag v<VERSION> already exists"
  exit 1
}
git tag -a "v<VERSION>" "$RELEASE_SHA" -m "DAEX v<VERSION>"
git push origin "v<VERSION>"
```

If you tagged early and `verify` failed, the tag is still correct and nothing
was published — do **not** delete or move it. Wait for `ci-pass` to go green on
the same SHA (or its release-notes-only parent), then rerun only the failed job:

```bash
gh run rerun "$RUN_ID" --repo arul28/DAEX --failed
```

The pushed tag triggers `.github/workflows/release.yml`, which calls
`.github/workflows/release-core.yml` and creates a draft GitHub Release.

### Find and poll the workflow run

Find the run for the pushed tag/SHA:

```bash
gh run list --repo arul28/DAEX --workflow release.yml --event push \
  --json databaseId,headBranch,headSha,status,conclusion,createdAt,url \
  --limit 20
```

Choose the run whose `headBranch` is `v<VERSION>` or whose `headSha` matches
`RELEASE_SHA`.

If this is a desktop-only release, `gh run watch` is fine:

```bash
gh run view "$RUN_ID" --repo arul28/DAEX --json status,conclusion,url,jobs
gh run watch "$RUN_ID" --repo arul28/DAEX --interval 60
```

If iOS or Cloudflare is also in scope, poll instead and keep those legs
moving. `gh run watch` blocks the conductor for the whole notarization
window.

```bash
gh run view "$RUN_ID" --repo arul28/DAEX --json status,conclusion,url,jobs
# Poll on a timer between iOS/Cloudflare steps; do not exclusive-watch.
```

Expected shape:

- runtime/resource jobs run first
- `arm64 mac release` and `x64 mac release` build, sign and notarize the app
  independently, both on Apple Silicon; `smoke-mac-x64` then runs the x64
  validator on an Intel runner, and the macOS result counts only when it passes.
  DMGs are not notarized separately; the stapled app inside them is.
- `build-win-release` builds/signs/validates Windows independently, in parallel
  with the mac jobs, when `platforms` includes `win`. With the gate off it is
  skipped, and a skipped Windows job does not block the mac release.
- `publish-release` (in `release-publish.yml`, called by `release.yml` after
  `run-release` succeeds) merges the per-arch updater manifests and creates the
  draft
- `update-brew-tap` and `Publish ADE runtime packages` both run after the
  GitHub release is made public (`release.published`), not when the draft is
  created. After undraft, poll both runs together and join both. Do not
  finish the npm wait before starting the brew wait, or the reverse.

If `platforms=mac,win` and `build-win-release` did not run, stop. The gate and
the run disagree, and publishing would ship a macOS-only release under a
version that is supposed to carry Windows.

### Retry policy

Do not start duplicate full release workflows.

If a job fails or is cancelled:

```bash
gh run rerun "$RUN_ID" --repo arul28/DAEX --failed
```

If one mac notarization step sits far beyond recent normal history, treat it as
stuck instead of waiting forever. Recent normal mac notarize/staple time has
been about 6-8 minutes; use 12-15 minutes as the practical cutoff unless GitHub
logs show useful progress. Cancel only the stuck run, then rerun failed jobs:

```bash
gh run cancel "$RUN_ID" --repo arul28/DAEX
gh run rerun "$RUN_ID" --repo arul28/DAEX --failed
```

If GitHub cannot recover after one narrow rerun, stop and report the failing job
URL/log excerpt. Do not switch to local desktop publishing unless the user
explicitly authorizes a manual recovery.

### Draft release verification

When the workflow succeeds, the release should still be draft/private. Verify
the draft before publishing:

```bash
gh release view "v<VERSION>" --repo arul28/DAEX --json tagName,isDraft,url,assets
rm -rf ".ade/tmp/release-v<VERSION>-verify"
mkdir -p ".ade/tmp/release-v<VERSION>-verify"
gh release download "v<VERSION>" --repo arul28/DAEX \
  --pattern latest-mac.yml \
  --dir ".ade/tmp/release-v<VERSION>-verify" \
  --clobber
cat ".ade/tmp/release-v<VERSION>-verify/latest-mac.yml"
```

When `platforms` includes `win`, also pull the Windows updater feed:

```bash
gh release download "v<VERSION>" --repo arul28/DAEX \
  --pattern latest.yml \
  --dir ".ade/tmp/release-v<VERSION>-verify" \
  --clobber
cat ".ade/tmp/release-v<VERSION>-verify/latest.yml"
```

Required assets, always:

- `DAEX-<VERSION>-arm64.dmg`
- `DAEX-<VERSION>-arm64.zip`
- `DAEX-<VERSION>-x64.dmg`
- `DAEX-<VERSION>-x64.zip`
- `latest-mac.yml`
- `install.sh`
- `SHA256SUMS`
- `daex-darwin-arm64`, `daex-darwin-x64`, `daex-linux-arm64`, `daex-linux-x64`, and
  the matching `.native.tar.gz` for each
- the same four under their old names (`ade-darwin-arm64` …, with their
  `.native.tar.gz`), same bytes, for released brains and install scripts
  (DAEX-WINDOW: drop when release-publish.yml stops publishing them)

Required additionally when `platforms` includes `win`:

- `DAEX-<VERSION>-win-x64.exe`
- `DAEX-<VERSION>-win-x64.exe.blockmap`
- `latest.yml`
- `install.ps1`
- `daex-win32-x64.exe`
- `daex-win32-x64.native.tar.gz`
- `ade-win32-x64.exe` and `ade-win32-x64.native.tar.gz` (DAEX-WINDOW, as above)

Gate/asset agreement is a hard check, in both directions:

```bash
WINDOWS_GATE="$(gh variable get ADE_WINDOWS_PUBLIC_RELEASE_ENABLED --repo arul28/DAEX 2>/dev/null || echo unset)"
WINDOWS_ASSETS="$(gh release view "v<VERSION>" --repo arul28/DAEX --json assets \
  --jq '[.assets[].name | select(test("win-x64|win32-x64|^latest\\.yml$|^install\\.ps1$"))] | length')"
echo "gate=$WINDOWS_GATE windows_assets=$WINDOWS_ASSETS"
```

- `gate=1` and `windows_assets=0` means the Windows build silently did not
  contribute. Stop; keep the release draft/private.
- `gate` not `1` and `windows_assets` greater than `0` means Windows assets
  reached a release that was not supposed to carry them. Stop; keep the release
  draft/private.

Also verify:

- `latest-mac.yml` references the uploaded arm64 and x64 ZIPs.
- `latest-mac.yml` does not reference `universal`.
- no updater ZIP is suspiciously huge; a ZIP over about 900 MB needs human
  review because Squirrel.Mac can crash while handling oversized updater ZIPs.
- every `latest-mac.yml` referenced ZIP exists in the release assets.
- when Windows is in scope, `latest.yml` references the uploaded
  `DAEX-<VERSION>-win-x64.exe`, and that installer and its `.blockmap` both
  exist in the release assets.
- `SHA256SUMS` lists every published standalone runtime asset, including the
  `daex-win32-x64` and `ade-win32-x64` entries when Windows is in scope, and lists nothing that is
  not published.

### Publish public/latest

Only after verification passes:

```bash
gh release edit "v<VERSION>" --repo arul28/DAEX --draft=false --latest
gh api repos/arul28/DAEX/releases/latest \
  --jq '{tag_name,draft,prerelease,html_url,asset_count:(.assets|length)}'
```

Undrafting publishes the GitHub release. That event starts
`publish-runtime-packages.yml` and `update-brew-tap.yml`. Poll both. npm
versions are immutable, which is why this waits for `--draft=false` instead of
the tag push. Desktop is not done until the npm job succeeds and
`npm view @daex-dev/runtime version` equals this tag.

Do not exclusive-watch either run if iOS processing or Cloudflare is still
in flight. Keep the run IDs and poll them between those legs. `gh run watch`
belongs only to a desktop-only release, or to the join after the other legs
have finished.

```bash
set -euo pipefail
# The release event can take a few seconds to enqueue the runs.
find_run() {
  local workflow="$1"
  gh run list --repo arul28/DAEX --workflow "$workflow" --event release \
    --json databaseId,headBranch,status,conclusion,url \
    --jq "[.[] | select(.headBranch==\"v<VERSION>\")][0].databaseId"
}
run_id_ready() {
  [ -n "${1:-}" ] && [ "$1" != "null" ]
}
BREW_EXPECTED=0
if [ "$(gh secret list --repo arul28/DAEX --json name --jq 'any(.[]; .name == "HOMEBREW_TAP_DEPLOY_KEY")')" = "true" ]; then
  BREW_EXPECTED=1
fi
for _ in 1 2 3 4 5 6; do
  NPM_RUN_ID=$(find_run publish-runtime-packages.yml)
  BREW_RUN_ID=$(find_run update-brew-tap.yml)
  if run_id_ready "$NPM_RUN_ID"; then
    if [ "$BREW_EXPECTED" != "1" ] || run_id_ready "$BREW_RUN_ID"; then
      break
    fi
  fi
  sleep 10
done
if ! run_id_ready "${NPM_RUN_ID:-}"; then
  echo "Publish ADE runtime packages did not start for v<VERSION>"
  exit 1
fi
if [ "$BREW_EXPECTED" = "1" ] && ! run_id_ready "${BREW_RUN_ID:-}"; then
  echo "update-brew-tap did not start for v<VERSION>"
  exit 1
fi
```

While iOS or Cloudflare is still in flight, poll — do not `wait` yet:

```bash
gh run view "$NPM_RUN_ID" --repo arul28/DAEX --json status,conclusion,url
if [ -n "${BREW_RUN_ID:-}" ] && [ "$BREW_RUN_ID" != "null" ]; then
  gh run view "$BREW_RUN_ID" --repo arul28/DAEX --json status,conclusion,url
fi
```

Desktop-only, or joining after the other legs finished. Watch both in
parallel so neither wait starts only after the other has already completed:

```bash
gh run watch "$NPM_RUN_ID" --repo arul28/DAEX --interval 30 --exit-status &
NPM_WATCH=$!
if [ -n "${BREW_RUN_ID:-}" ] && [ "$BREW_RUN_ID" != "null" ]; then
  gh run watch "$BREW_RUN_ID" --repo arul28/DAEX --interval 30 --exit-status &
  BREW_WATCH=$!
fi
wait "$NPM_WATCH"
[ -n "${BREW_WATCH:-}" ] && wait "$BREW_WATCH"
gh run view "$NPM_RUN_ID" --repo arul28/DAEX --json conclusion,url --exit-status
if [ -n "${BREW_RUN_ID:-}" ] && [ "$BREW_RUN_ID" != "null" ]; then
  gh run view "$BREW_RUN_ID" --repo arul28/DAEX --json conclusion,url --exit-status
fi
RUNTIME_VERSION=$(npm view @daex-dev/runtime version)
DARWIN_VERSION=$(npm view @daex-dev/runtime-darwin-arm64 version)
if [ "$RUNTIME_VERSION" != "<VERSION>" ] || [ "$DARWIN_VERSION" != "<VERSION>" ]; then
  echo "expected @daex-dev/runtime@<VERSION> and @daex-dev/runtime-darwin-arm64@<VERSION>, got $RUNTIME_VERSION / $DARWIN_VERSION"
  exit 1
fi
```

If the npm run fails because Trusted Publisher / `RUNTIME_TRUSTED_PUBLISHING` is
not configured, that is a release blocker, not a skip. The first stable release
with the DAEX names is the exception that needs the owner: the six
`@daex-dev/runtime*` packages do not exist yet, so the run fails with "has never
been published". Stop and hand the owner `packages/MIGRATING-TO-DAEX-DEV.md`,
"Runtime packages" (first publish, trusted publisher, then deprecate
`@ade-dev/runtime*`); desktop is done once that re-run succeeds. `workflow_dispatch` on
the same workflow (tag + confirm `publish`) is recovery only.

A missing brew run is not a skip when `HOMEBREW_TAP_DEPLOY_KEY` is configured;
treat a failed tap bump as a desktop-leg failure.

## Phase 5: iOS TestFlight Build and Distribution

Do this only if iOS scope is `yes`. Start it after the docs commit and
tag (or immediately on an iOS-only release). Do **not** wait for the
desktop draft, undraft, npm publish, or brew tap — see **Parallel schedule**.

Beta builds do not come through here. `ios-testflight.yml` builds each beta
that changed iOS on a GitHub Mac and gives it to Internal Testers only
(docs/plans/beta-track.md, "iOS TestFlight from CI"). This phase is the
stable path, which serves every group.

Preflight:

```bash
asc doctor
asc testflight groups list --app 6762759870 --paginate
```

Normal build rule:

- Use current `MARKETING_VERSION`.
- Use ASC next build number.
- Include app, widgets, and App Clip.
- Do not omit App Clip unless the user explicitly accepts an emergency build.

Recommended explicit sequence:

```bash
OUT=.ade/tmp/ios-testflight-$MARKETING_VERSION-build$BUILD_NUMBER
mkdir -p "$OUT"

ASC_KEY_PATH=$(jq -r '.profiles.ade.keyPath // .keyPath // .privateKeyPath // .private_key_path // empty' ~/.asc/config.json)
ASC_KEY_ID=$(jq -r '.profiles.ade.keyId // .keyId // .key_id // empty' ~/.asc/config.json)
ASC_ISSUER_ID=$(jq -r '.profiles.ade.issuerId // .profiles.ade.issuer_id // .issuerId // .issuer_id // empty' ~/.asc/config.json)

asc xcode archive \
  --project apps/ios/ADE.xcodeproj --scheme ADE \
  --configuration Release --clean \
  --archive-path "$OUT/ADE.xcarchive" --overwrite --output json \
  --xcodebuild-flag=-destination --xcodebuild-flag=generic/platform=iOS \
  --xcodebuild-flag=-allowProvisioningUpdates \
  --xcodebuild-flag=-authenticationKeyPath --xcodebuild-flag="$ASC_KEY_PATH" \
  --xcodebuild-flag=-authenticationKeyID --xcodebuild-flag="$ASC_KEY_ID" \
  --xcodebuild-flag=-authenticationKeyIssuerID --xcodebuild-flag="$ASC_ISSUER_ID" \
  --xcodebuild-flag=CURRENT_PROJECT_VERSION=$BUILD_NUMBER \
  --xcodebuild-flag=MARKETING_VERSION=$MARKETING_VERSION

asc xcode export \
  --archive-path "$OUT/ADE.xcarchive" \
  --export-options apps/ios/ExportOptions.auto.plist \
  --ipa-path "$OUT/ADE.ipa" --overwrite --output json \
  --xcodebuild-flag=-allowProvisioningUpdates \
  --xcodebuild-flag=-authenticationKeyPath --xcodebuild-flag="$ASC_KEY_PATH" \
  --xcodebuild-flag=-authenticationKeyID --xcodebuild-flag="$ASC_KEY_ID" \
  --xcodebuild-flag=-authenticationKeyIssuerID --xcodebuild-flag="$ASC_ISSUER_ID"
```

Before upload, unpack and inspect the exported IPA. This is mandatory for App
Clip releases:

```bash
TMP_IPA_CHECK="$OUT/ipa-check"
rm -rf "$TMP_IPA_CHECK"
mkdir -p "$TMP_IPA_CHECK"
ditto -x -k "$OUT/ADE.ipa" "$TMP_IPA_CHECK"
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$TMP_IPA_CHECK/Payload/ADE.app/Info.plist"
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$TMP_IPA_CHECK/Payload/ADE.app/Info.plist"
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$TMP_IPA_CHECK/Payload/ADE.app/Info.plist"
find "$TMP_IPA_CHECK/Payload/ADE.app" -maxdepth 3 -name 'ADEClip.app' -print
find "$TMP_IPA_CHECK/Payload/ADE.app" -maxdepth 3 -name 'ADEWidgets.appex' -print
```

Before continuing, inspect `ADEClip.app/Info.plist` too. Continue only if the
main app, widgets, and App Clip all use the intended marketing version/build
number and the App Clip bundle has the expected icon/deployment metadata.

Use Apple package validation before upload so metadata errors surface before
the final upload step. altool looks for `AuthKey_<id>.p8` only in fixed folders,
so point it at the key's folder, and stop if validation fails:

```bash
API_PRIVATE_KEYS_DIR="$(dirname "$ASC_KEY_PATH")" xcrun altool --validate-app --type ios --file "$OUT/ADE.ipa" \
  --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"
```

Upload only after validation passes:

```bash
asc builds upload --app 6762759870 --ipa "$OUT/ADE.ipa"

asc builds wait \
  --app 6762759870 \
  --build-number "$BUILD_NUMBER" \
  --version "$MARKETING_VERSION" \
  --platform IOS \
  --timeout 40m
```

When desktop is also in scope, do not park the whole conductor on this wait
if the IPA is already uploaded. Poll `asc builds list` until
`processingState=VALID` while undraft, npm, and brew proceed. `asc builds wait`
is the iOS-only happy path.

If automatic export fails due signing, use the repo's signing gotchas in
`AGENTS.md` and the `asc-*` skills. Fix signing/profiles; do not silently remove
targets.

After processing:

```bash
BUILD_ID=$(asc builds list --app 6762759870 --version "$MARKETING_VERSION" --platform IOS --limit 10 \
  | jq -r --arg b "$BUILD_NUMBER" '.data[]|select(.attributes.version==$b)|.id' | head -n1)

asc builds update --build-id "$BUILD_ID" --uses-non-exempt-encryption=false
```

Attach all non-empty beta groups:

```bash
asc testflight groups list --app 6762759870 --paginate
asc builds add-groups --build-id "$BUILD_ID" --group "<group-id>" --submit --confirm
```

Use `--submit --confirm` for external groups. Internal groups may also be added
explicitly if they do not automatically receive the build. An internal group
set to receive every build answers `Cannot add internal group to a build`;
that is expected, and the group-links check below confirms it has the build.

Verify every group:

```bash
asc builds info --build-id "$BUILD_ID"
asc builds build-beta-detail view --build-id "$BUILD_ID"
for gid in <all-group-ids>; do
  asc testflight groups links view --group-id "$gid" --type betaTesters
  asc testflight groups links view --group-id "$gid" --type builds
done
```

Success requires:

- build `processingState=VALID`
- `usesNonExemptEncryption=false`
- `internalBuildState` is `READY_FOR_BETA_TESTING` or `IN_BETA_TESTING`
- external groups are `IN_BETA_TESTING` or otherwise clearly submitted/approved
- each target group has at least one tester
- each target group contains the new build

After successful distribution, tag the shipped iOS build:

```bash
git tag -a "ios-v${MARKETING_VERSION}-build${BUILD_NUMBER}" "$RELEASE_SHA" \
  -m "iOS ${MARKETING_VERSION} build ${BUILD_NUMBER}"
git push origin "ios-v${MARKETING_VERSION}-build${BUILD_NUMBER}"
```

## Phase 5.5: Cloudflare Surfaces (Pages + Workers + account state)

The GitHub desktop workflow and TestFlight do NOT touch the hosted web tier.
Every release reconciles it, or production silently drifts (this bit v1.2.28 and
v1.2.29: a rewritten web client and two changed Workers sat undeployed while the
desktop shipped).

Start this phase as soon as the docs PR (or any in-scope `main` push) lands.
`deploy-web.yml` runs on that push. Do not wait for the desktop tag, the
draft, npm, or TestFlight — see **Parallel schedule**.

**A Cloudflare surface has two halves, and only one of them is in git.** The code
half is `wrangler.jsonc` plus `src/`. The account half — whether the R2 bucket
exists, whether it has a lifecycle rule, whether a D1 migration was actually
applied, whether a secret is bound — lives in the Cloudflare account and in no
repository file. No test in this repo can fail on it. Phase 5.5 exists to check
the account half.

### Hard rules for this phase

- **Package-owned deploy entry points are mandatory.** `npm run deploy` /
  `npm run deploy:production` for each app. They own the D1 migrations, the
  binding/secret preflights, and the post-deploy auth smokes. `npx wrangler deploy`
  is a bypass, not a workaround. If an entry point stops on a preflight, a missing
  migration, or a missing smoke credential, repair that blocker and rerun the entry
  point. An entry point that is two halves (`deploy:production:prepare` then
  `deploy:production:upload`, `deploy:prepare` then `deploy:upload`) may run as
  those halves, as `deploy-web.yml` does, so the upload takes
  `--var SENTRY_RELEASE:…`; check the halves still make up the whole script.
- **Reconcile bindings against the account BEFORE deploying.** A binding that
  names a resource which does not exist in the account is a deploy-time failure
  no code test catches.
- **`/health` green is not verification.** Know what each endpoint actually
  proves. `ade-account-directory` (the `/health` branch in
  `apps/account-directory/src/directory.ts`) and `ade-github-webhook-relay`
  (`apps/webhook-relay/src/relay.ts`) return a bare `{"ok":true}` from a handler
  that runs before any binding, migration, or secret is touched — those prove reachability and nothing else.
  `ade-tunnel-relay` reports its protocol version and deployed Worker version tag;
  `ade-push-relay` (`apps/push-relay/src/relay.ts`) reports whether APNs and
  each Clerk issuer are configured — substantive, but still blind to D1 migration
  state. **No `/health` in this repo checks migrations.** Green `/health` with
  500s on every authenticated route is a state this repo has actually shipped.
- **A failed Cloudflare surface is a release blocker.** Record it in the release
  state file with `status: "blocked"` and a note. Never silently skip a surface
  and report the release as complete.
- **Deploy from the release commit on `main`, never from a lane.**

### Step 1: Scope

`.github/workflows/deploy-web.yml` already deploys these surfaces on push to
`main`, path-filtered per surface. **The normal case is therefore verification,
not deployment**: find the `Deploy Web Surfaces` run for the release SHA and
confirm each in-scope job succeeded. Deploy by hand only when that run failed,
was skipped, or the release commit predates it.

**The Cloudflare baseline is not the desktop tag.** This tier ships on merge, on
its own cadence; a desktop tag says nothing about what is live on Cloudflare. If
a web change landed before the last desktop tag and its `deploy-web.yml` job
failed or never ran, a `LAST_TAG..origin/main` diff reports that surface
unchanged forever. Derive each surface's baseline from what actually deployed —
the newest run whose **job for that surface** concluded `success`. Job names are
`webclient`, `account-directory`, `webhook-relay`, `tunnel-relay`,
`password-key-service`, `push-relay`;
a skipped job is not a success and does not appear in `jobs` at all.

```bash
runs="$(gh run list --repo arul28/DAEX --workflow deploy-web.yml --branch main \
  --json databaseId --limit 20 --jq '.[].databaseId')"
for surface in webclient account-directory webhook-relay tunnel-relay password-key-service push-relay; do
  base=""
  for id in $runs; do
    sha="$(gh run view "$id" --repo arul28/DAEX --json headSha,jobs \
      --jq "if any(.jobs[]; .name==\"$surface\" and .conclusion==\"success\") then .headSha else empty end")"
    if [ -n "$sha" ]; then base="$sha"; break; fi
  done
  echo "$surface baseline=${base:-UNKNOWN}"
done
```

Run the loop through `bash -c '…'` when the conductor's shell is zsh.

`UNKNOWN` means nothing in the last 20 runs proves that surface is current.
Treat it as **changed** and reconcile it fully; never treat an unknown baseline
as "unchanged". Run this in `bash` — `zsh` does not word-split `$runs`.

Then diff each surface against its own baseline (`$base` from above), using
`deploy-web.yml`'s paths-filter verbatim:

```bash
git log <base>..origin/main --oneline -- apps/account-directory   # account-directory
git log <base>..origin/main --oneline -- apps/webhook-relay       # webhook-relay
git log <base>..origin/main --oneline -- apps/tunnel-relay        # tunnel-relay
git log <base>..origin/main --oneline -- apps/push-relay          # push-relay
git log <base>..origin/main --oneline -- apps/password-key-service  # password-key-service
git log <base>..origin/main --oneline -- \
  apps/desktop/src/renderer apps/desktop/src/shared apps/desktop/vite.webclient.config.ts  # webclient
```

The desktop-tag diff (`git log $LAST_TAG..origin/main -- apps/...`) is a
secondary signal only — useful for the release note, never for the deploy
decision.

Now confirm the run for the release commit itself. Resolve `RUN_ID` from the
release SHA and fail loudly when there is no match — no matching run means CI
never deployed this commit, which is a manual-deploy case, not a pass:

```bash
RELEASE_SHA="$(git rev-parse origin/main)"
RUN_ID="$(gh run list --repo arul28/DAEX --workflow deploy-web.yml \
  --json databaseId,headSha --limit 50 \
  --jq "[.[] | select(.headSha == \"$RELEASE_SHA\")] | .[0].databaseId // empty")"
[ -n "$RUN_ID" ] || echo "no deploy-web.yml run for $RELEASE_SHA — deploy by hand"
[ -n "$RUN_ID" ] && gh run view "$RUN_ID" --repo arul28/DAEX --json status,conclusion,jobs
```

A `workflow_dispatch` run deploys **every** surface — use it as the manual full
reconcile when the automatic run is untrustworthy:

```bash
gh workflow run deploy-web.yml --repo arul28/DAEX
```

Any surface whose baseline came back `UNKNOWN` goes through that dispatch.

Record each surface's baseline SHA, `changed`, and `action` (`skip` / `ci` /
`manual`) in the state file before doing anything else.

### Step 2: Inventory — what each surface actually declares

This table is derived from the committed wrangler configs. Re-read them if a
release changes one; do not trust this table over the file.

| Surface | Config | Bindings and account resources | Deploy entry point |
|---|---|---|---|
| `ade-web-client` (Pages) | none in repo; built by `apps/desktop/vite.webclient.config.ts` | custom domain `app.ade-app.dev`, Pages URL `ade-web-client.pages.dev` | `npx wrangler@4.105.0 pages deploy apps/desktop/dist/web-client --project-name ade-web-client` |
| `ade-account-directory` / `ade-account-directory-production` | `apps/account-directory/wrangler.jsonc` | D1 `DB` → `ade-account-directory` (`215bebd4-6601-4705-ab6e-e6f2d1397156`) / `ade-account-directory-production` (`38ebe0bb-ac4d-4b39-b73e-bab2f0092971`), `migrations_dir: migrations`; R2 `DIAGNOSTICS` → `ade-diagnostics` / `ade-diagnostics-production`; vars `ONLINE_WINDOW_MS`, `WEB_CLIENT_ORIGIN`, `PUSH_RELAY_URL`, `DIAGNOSTICS_DAILY_GLOBAL_LIMIT`, `USAGE_RESEARCH_DAILY_GLOBAL_LIMIT`, `USAGE_RESEARCH_RETENTION_DAYS`, `USAGE_RESEARCH_STORAGE_CEILING_MB`; secrets `DIRECTORY_AUTH_SECRET`, `CLERK_JWKS_URL`, `CLERK_ISSUER`, `CLERK_OAUTH_CLIENT_ID`; cron `* * * * *`; observability on | `npm run deploy:production` |
| `ade-github-webhook-relay` | `apps/webhook-relay/wrangler.jsonc` | D1 `DB` → `ade-github-relay` (`65e81b4d-2894-444f-9546-390815533b3b`), `migrations_dir: migrations`; Durable Object `REPO_EVENTS` → `RepoEventsDurableObject`, migration tag `v1` (`new_sqlite_classes`); secret `GITHUB_BETA_DISPATCH_TOKEN` (Beta timer); cron `17,47 * * * *` | `npm run deploy` |
| `ade-tunnel-relay` | `apps/tunnel-relay/wrangler.jsonc` | Durable Object `TUNNEL` → `TunnelDurableObject`, migration tag `v1` (`new_sqlite_classes`); `version_metadata` binding `CF_VERSION_METADATA`; no D1, no R2, no vars, no secrets; observability on | `npm run deploy` |
| `ade-password-key-service` | `apps/password-key-service/wrangler.jsonc` | no D1, no R2, no Durable Objects, no vars; secrets `PASSWORD_KEK_MASTER`, `KEY_SERVICE_AUTH_SECRET` (answers 503 `unconfigured` without them); `workers_dev: false` (no public URL; only the push relay calls it); observability on | `npm run deploy` |
| `ade-push-relay` | `apps/push-relay/wrangler.jsonc` | D1 `DB` → `ade-push-relay` (`1fab2e8a-b269-4618-9402-7a49f9651f26`), `migrations_dir: migrations` plus `schema/attention_triggers.sql` applied by `d1:triggers:remote`; vars `DAILY_REQUEST_BUDGET`, `IP_RATE_LIMIT_PER_MIN`, `CLAIM_RATE_LIMIT_PER_MIN`, `WEB_CLIENT_ORIGIN`; secrets `DIRECTORY_AUTH_SECRET`, `CLERK_JWKS_URL`, `CLERK_ISSUER`, `CLERK_OAUTH_CLIENT_ID`, `CLERK_SECONDARY_JWKS_URL`, `CLERK_SECONDARY_ISSUER`, `CLERK_SECONDARY_OAUTH_CLIENT_ID`, `VAULT_ENCRYPTION_KEY` (all checked by `apps/push-relay/scripts/verify-deployment-auth.mjs`) plus `KEY_SERVICE_AUTH_SECRET` (same value as the key service's; unset, Passwords answers 503); service binding `PASSWORD_KEY_SERVICE` → `ade-password-key-service`; cron `17 * * * *`; observability on | `npm run deploy` locally, `npm run deploy:ci` in CI (mints Clerk smoke tokens) |

Two environment facts that are easy to get wrong:

- **Only `ade-account-directory` has a second wrangler environment.** The release
  ships the `production` environment (`--env production`). `ade-account-directory`
  without `--env` is the development Worker and is not a release surface.
- **Wrangler environments do not inherit `vars` or `secrets`.** Every var is
  restated under `env.production` in `apps/account-directory/wrangler.jsonc` for
  exactly this reason, and every secret must be `put` a second time with
  `--env production`. An omission here does not error — it silently falls back to
  the code default.

**Surfaces this repo does not use today.** No wrangler config in `apps/` declares
KV namespaces, Queues, service bindings, Hyperdrive, Vectorize, Analytics Engine,
`routes`, or `custom_domain`. Do not run checks for them and do not invent
resource names. If a wrangler config ever declares one, this checklist applies to
it unchanged: reconcile the declared name against the account listing before
deploying, and verify it post-deploy.

### Step 3: Drift preflight — declared bindings vs the account

Run this **before** any deploy. The five Workers are one npm workspace (the
root `package.json` lists them under `workspaces`, with one root
`package-lock.json`), so one `npm ci` at the repo root installs every Worker and
pins wrangler. Without that install, `npx wrangler` has nothing local to resolve
and silently fetches whatever is newest on npm. Install first, then keep every
invocation inside a Worker directory:

```bash
npm ci                                                  # repo root: all five Workers
(cd apps/account-directory && npx wrangler --version)   # expect 4.112.0
(cd apps/account-directory && npx wrangler whoami)      # CLOUDFLARE_ACCOUNT_ID → right account
```

Pinned versions: `4.112.0` exactly in `apps/account-directory`,
`apps/password-key-service` and `apps/tunnel-relay`, `^4.53.0` (locked to
4.112.0) in the other two, so every Worker runs the one hoisted wrangler.
Account-level reads (R2, D1, `whoami`) are account-scoped, not app-scoped; run
them from `apps/account-directory` so the exact pin is the one talking to the
account.
Every subcommand below is verified against wrangler 4.105.0.

R2 — buckets must exist before the deploy that first binds them:

```bash
(cd apps/account-directory && npx wrangler r2 bucket list)
(cd apps/account-directory && npx wrangler r2 bucket info ade-diagnostics --json)
(cd apps/account-directory && npx wrangler r2 bucket info ade-diagnostics-production --json)
```

D1 — databases must exist, and IDs must match the config:

```bash
(cd apps/account-directory && npx wrangler d1 list --json)
(cd apps/account-directory && npx wrangler d1 info ade-account-directory-production --json)
(cd apps/account-directory && npx wrangler d1 info ade-github-relay --json)
(cd apps/account-directory && npx wrangler d1 info ade-push-relay --json)
```

Secrets — names only; wrangler never prints values, so this is safe to run and
safe to paste:

```bash
(cd apps/account-directory && npx wrangler secret list --env production --format json)
(cd apps/push-relay && npx wrangler secret list --format json)
```

Current deployed state, so you know what you are replacing and what to roll back to:

```bash
(cd apps/account-directory && npx wrangler deployments list --env production)
(cd apps/account-directory && npx wrangler versions list --env production)
```

Not-used surfaces, only if a config ever declares one:
`npx wrangler kv namespace list`, `npx wrangler queues list`.

**Any declared binding whose resource is missing from the account listing is a
release blocker.** Create the resource, or ship the Worker with the binding
removed if the code degrades gracefully — but never deploy a config that binds a
resource which does not exist.

> This bit us on 2026-08-19. `apps/account-directory` gained an `r2_buckets`
> binding for diagnostics report storage, but R2 was not enabled on the
> Cloudflare account, so creating either bucket failed with
> `Please enable R2 through the Cloudflare Dashboard [code: 10042]` — an
> account-level product enablement, not a token scope; the same token listed
> Workers, read D1, and deployed Pages. A Worker bound to a bucket that cannot
> exist **fails to start**, so deploying the config as written would have taken
> down machine registration, pairing, and heartbeat for every user in order to
> deliver a route nobody could reach. The recovery was to ship the Worker with
> `r2_buckets` commented out (#1126) — the code types the binding optional and
> answers `503` on `/diagnostics/upload` without it — then enable the
> subscription, create both buckets, and revert (#1127). Every test in the repo
> passed the whole time. Only a bindings-vs-account diff catches this.

### Step 4: Un-codeable account state

These settings exist only in the Cloudflare account. A freshly created resource
does not have them, and nothing in the repo will tell you they are missing.
Verify each one explicitly; do not assume.

**R2 bucket lifecycle rules.** Nothing in the Worker ever deletes a diagnostics
report (`apps/account-directory/src/diagnostics.ts`). The 30-day expiry is the
third term of the cost ceiling — 400 uploads/day × 512 KB × 30 days ≈ 6 GB,
inside R2's 10 GB free tier — and it is the one term the repository cannot
enforce in code.

```bash
(cd apps/account-directory && npx wrangler r2 bucket lifecycle list ade-diagnostics)
(cd apps/account-directory && npx wrangler r2 bucket lifecycle list ade-diagnostics-production)
```

Both buckets must show a rule expiring the `reports/` prefix after 30 days. The
rules in the account were created as `expire-reports-30d` (#1127); the README
worked example at `apps/account-directory/README.md` uses the name
`expire-reports`. Match on the effect — prefix `reports/`, 30-day expiry — not on
the name. If a rule is missing:

```bash
(cd apps/account-directory && npx wrangler r2 bucket lifecycle add ade-diagnostics \
  expire-reports-30d reports/ --expire-days 30)
(cd apps/account-directory && npx wrangler r2 bucket lifecycle add ade-diagnostics-production \
  expire-reports-30d reports/ --expire-days 30)
```

Lengthening the window moves the ceiling with it — 90 days is roughly 18 GB and
off the free tier. Changing it is a deliberate act with arithmetic attached.

> This bit us on 2026-08-19. The diagnostics buckets were created without
> lifecycle rules, because bucket creation and lifecycle configuration are two
> separate account operations and only the first one is mentioned by the binding.
> With clients auto-sending reports on failure and nothing in the Worker deleting
> them, the bucket grows forever and every report a user ever sent stays readable
> indefinitely. The rules were added out of band and the restore landed as #1127.

**R2 public access posture.** The diagnostics buckets hold user-submitted
failure reports and must stay private — no `r2.dev` public dev URL, no public
custom domain. `r2 bucket info` does **not** report this; two separate commands
do, and both must answer negatively for both buckets:

```bash
(cd apps/account-directory && npx wrangler r2 bucket dev-url get ade-diagnostics)
(cd apps/account-directory && npx wrangler r2 bucket domain list ade-diagnostics)
(cd apps/account-directory && npx wrangler r2 bucket dev-url get ade-diagnostics-production)
(cd apps/account-directory && npx wrangler r2 bucket domain list ade-diagnostics-production)
```

Both buckets, all four commands. The development bucket takes real reports from
anyone running a development build, so "it is only dev" is not a reason to skip
it. Expect `Public access via the r2.dev URL is disabled.` and
`There are no custom domains connected to this bucket.` Anything else means
user-submitted failure reports are world-readable, and that is a release
blocker, not a note.

**Subscription enablement.** R2 was the case that bit us, but the class is
general: a product that is not enabled on the account makes every resource of
that type uncreatable, and the error is an account error, not a permissions
error. If a resource cannot be created and the token works for everything else,
check product enablement in the dashboard before debugging the token.

**Cron triggers.** `ade-account-directory` declares `* * * * *`,
`ade-push-relay` declares `17 * * * *`, and `ade-github-webhook-relay` declares
`17,47 * * * *` (the Beta timer; it also needs the secret
`GITHUB_BETA_DISPATCH_TOKEN`, see `apps/webhook-relay/README.md`). These deploy with the Worker; confirm the
deploy output lists them, since a Worker whose scheduled handler silently stopped
running looks perfectly healthy on every request path. For the Beta timer, also
confirm the secret is bound, because without it the cron runs and does nothing:

```bash
(cd apps/webhook-relay && npx wrangler secret list --format json | jq -e 'any(.[]; .name == "GITHUB_BETA_DISPATCH_TOKEN")')
```

### Step 5: Deploy

Only when the CI run did not cover a surface. Install locked dependencies first;
run from the release commit on `main`.

```bash
# Hosted web client (Cloudflare Pages project ade-web-client)
# Pinned: run before the root `npm ci` (or on a checkout without it), an
# unpinned npx here resolves to whatever npm publishes that day.
(cd apps/desktop && npm ci && npm run build:webclient)
npx wrangler@4.105.0 pages deploy apps/desktop/dist/web-client \
  --project-name ade-web-client --branch main \
  --commit-hash "$(git rev-parse origin/main)" --commit-dirty=false

# Workers: one install at the repo root covers all of them.
# Each Worker sends to Sentry only when deployed with SENTRY_RELEASE
# (`workerSentryEnabled` in src/sentryScrub.ts), so pass the release the way
# deploy-web.yml computes it, or production errors go unreported.
npm ci
version="$(git describe --tags --match 'v[0-9]*' 2>/dev/null | sed 's/^v//')"
[ -n "$version" ] || version="$(node -p "require('./apps/desktop/package.json').version")"
SENTRY_RELEASE="ade@$version"
(cd apps/account-directory && npm run deploy:production:prepare && npm run deploy:production:upload -- --var "SENTRY_RELEASE:$SENTRY_RELEASE")
(cd apps/webhook-relay && npm run deploy:prepare && npm run deploy:upload -- --var "SENTRY_RELEASE:$SENTRY_RELEASE")
(cd apps/tunnel-relay && npm run deploy -- --tag "$(git rev-parse origin/main)" --message "release $(git rev-parse --short origin/main)" --var "SENTRY_RELEASE:$SENTRY_RELEASE")
(cd apps/push-relay && SENTRY_RELEASE="$SENTRY_RELEASE" npm run deploy)
(cd apps/password-key-service && npm run deploy)
```

A hand deploy uploads no source maps, so Sentry stacks from it stay minified
until the next CI deploy.

`deploy-web.yml` still runs the Pages step as floating `npx wrangler@4`
(its `pages deploy` step), so CI and a hand deploy can be on
different 4.x minors. Known and accepted for Pages, which uploads static assets;
if a Pages deploy ever behaves differently by hand than in CI, check that first.

What each entry point actually guards, so you know what you lose by bypassing it:

- `apps/account-directory` `deploy:production` = `deploy:production:prepare`
  (`verify-deployment-config.mjs production`, which asserts `DIRECTORY_AUTH_SECRET`
  is bound and `PUSH_RELAY_URL` is set **for that environment**, then
  `d1:migrate:production`) → `deploy:production:upload` (`wrangler deploy --env
  production`). CI runs the two parts as two steps and retries only the upload.
  **Known coverage gap:** that preflight checks one of the four secrets and one
  of the four vars. `CLERK_JWKS_URL`, `CLERK_ISSUER`, `CLERK_OAUTH_CLIENT_ID`,
  `ONLINE_WINDOW_MS`, `WEB_CLIENT_ORIGIN`, and
  `DIAGNOSTICS_DAILY_GLOBAL_LIMIT` are unchecked by any script and unchecked by
  `/health`, which answers `{"ok":true}` before touching config. Confirm them
  by hand from Step 3's `secret list` and the deployed `env.production` vars,
  and list anything you could not confirm in `accountState.config[...].unverified`
  rather than reporting the surface verified.
- `apps/push-relay` `deploy` = `validate:migrations` → `verify:auth-preflight`
  (the eight required secrets) → `d1:migrate:remote` (migrations **and**
  `attention_triggers.sql`) → `wrangler deploy` → `verify:auth-health` →
  `verify:auth-account` (a real authenticated snapshot fetch per Clerk issuer).
- `apps/webhook-relay` `deploy` = `d1:migrate:remote` → `wrangler deploy`.
- `apps/password-key-service` `deploy` is a bare `wrangler deploy` with no D1
  and no public URL; verify it through the push relay's Passwords calls.
- `apps/tunnel-relay` `deploy` is a bare `wrangler deploy` — it has no D1, no
  secrets, and nothing to preflight. Still invoke it through `npm run deploy` so
  the `--tag` version metadata that `/health` reports is carried through.

The `--tag` on tunnel-relay is load-bearing: `CF_VERSION_METADATA` is what makes
`/health` able to prove *which* code is live rather than merely that something is.

**A deploy job that stopped on a preflight because something else was not live
yet** (on 2026-10-13 the account directory refused to deploy because the
website's new `/device` page was not out yet, so phone sign-in sat undeployed)
is rerun once that dependency is live: check the preflight's own condition by
hand, then `gh run rerun <deploy-web run> --failed`. That reruns the same
guarded entry point on the same code. Do not wait for the next push to `main`
to deploy it; check every in-scope surface's last `deploy-web.yml` result, not
only the run for the release commit.

### Step 6: Post-deploy verification

Green `/health` is the floor, not the check. Verify per surface:

**`ade-web-client`** — the live bundle hash must equal the one you just built:

```bash
built="$(basename apps/desktop/dist/web-client/assets/index-*.js)"
live="$(curl -fsS https://app.ade-app.dev | grep -oE 'index-[A-Za-z0-9_-]+\.js' | head -1)"
echo "built=$built live=$live"
npx wrangler pages deployment list --project-name ade-web-client --environment production
```

Pages propagation is not instant; poll for a couple of minutes before calling it
a failure, the way `deploy-web.yml` does.

**`ade-account-directory-production`** — migrations, then the diagnostics route:

```bash
curl -fsS https://ade-account-directory-production.arulsharma1028.workers.dev/health
(cd apps/account-directory && npx wrangler d1 migrations list DB --env production --remote)
```

`migrations list` prints **unapplied** migrations. Post-deploy it must report
none pending; `0009_diagnostics_upload_budget.sql` in particular is what enforces
the fleet-wide daily upload ceiling, so a green Worker with `0009` unapplied is a
Worker whose cost ceiling does not exist.

Then confirm the R2 binding is actually live. An empty unauthenticated POST
distinguishes the two states without sending or printing any credential:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://ade-account-directory-production.arulsharma1028.workers.dev/diagnostics/upload
```

`400` (missing report) means the `DIAGNOSTICS` bucket is bound and reachable.
`503` means it is not — the exact degradation #1126 shipped deliberately, and a
silent regression if you did not intend it. Also confirm
`DIAGNOSTICS_DAILY_GLOBAL_LIMIT` is present in the deployed `env.production`
vars; unset falls back to the code default rather than erroring, so its absence
is invisible at runtime.

**`ade-push-relay`** — the guarded deploy already ran `verify:auth-health` and
`verify:auth-account`, which fetch `/health` and assert
`accountAuthConfigured` / `primaryAccountAuthConfigured` /
`secondaryAccountAuthConfigured` are all true, then perform a real authenticated
`GET /attention/account/snapshot?since=0` per Clerk issuer. If you deployed by
any other route, run them explicitly:

```bash
(cd apps/push-relay && npm run verify:auth-bindings && npm run verify:auth-health && npm run verify:auth-account)
(cd apps/push-relay && npx wrangler d1 migrations list ade-push-relay --remote)
```

`migrations list` only reports unapplied files in `migrations/`. It is blind to
`schema/attention_triggers.sql`, which `d1:migrate:remote` applies as a sidecar
and which nothing else verifies. Ask the database directly — read-only, safe to
run any time:

```bash
(cd apps/push-relay && npx wrangler d1 execute ade-push-relay --remote --json \
  --command "SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name")
```

Both `attention_device_ownership_reject_stale` and
`attention_devices_enforce_user_limit` must come back. They are the per-user
device cap and the stale-ownership rejection; missing, the Worker looks healthy
and enforces neither. Put the returned names in the push-relay report line.

`verify:auth-account` needs the Clerk smoke credentials in the environment. If
they are absent, say so in the release report — an unverified authenticated path
is not a verified one.

**`ade-tunnel-relay`** — `/health` here is genuinely substantive; assert the
protocol version and that `workerVersion.tag` equals the release SHA:

```bash
curl -fsS https://ade-tunnel-relay.arulsharma1028.workers.dev/health
```

Expect `ok: true`, `service: "ade-tunnel-relay"`, `protocolVersion: 2`, and
`workerVersion.tag` matching `git rev-parse origin/main`.

**`ade-github-webhook-relay`** — `/health` returns a bare `{"ok":true}` and
proves nothing beyond reachability. Verify the D1 and Durable Object halves
directly:

```bash
curl -fsS https://ade-github-webhook-relay.arulsharma1028.workers.dev/health
(cd apps/webhook-relay && npx wrangler d1 migrations list ade-github-relay --remote)
```

**Durable Objects, both DO Workers.** `REPO_EVENTS`/`RepoEventsDurableObject` and
`TUNNEL`/`TunnelDurableObject` are each declared under migration tag `v1` with
`new_sqlite_classes`. Wrangler applies DO migrations at deploy time — read the
deploy output for migration errors rather than assuming success. A renamed or
deleted DO class needs a **new** migration tag in the config; changing the class
name under the existing `v1` tag is how you lose a Durable Object's stored state.

> This bit us on 2026-08-06. A direct Wrangler deployment published new
> account-directory code while production D1 migrations `0004` and `0005` were
> still pending and `DIRECTORY_AUTH_SECRET` was not bound. Authenticated machine
> list/register requests returned HTTP 500 across every device while `/health`
> stayed green. The recovery was to restore the shared secret, apply the pending
> migrations, and rerun the guarded production deploy. The same shape recurred on
> 2026-08-19 with the diagnostics work: `0009` and `DIAGNOSTICS_DAILY_GLOBAL_LIMIT`
> are what enforce the fleet-wide spend ceiling, so code deployed ahead of either
> one is code whose cost ceiling silently does not exist.

### Step 7: Rollback and blockers

A Worker deploy that verifies badly is rolled back to the previous version; it
does not sit broken while you debug. Rollback is an **attempt**, not a
guarantee — Cloudflare refuses it when the target version binds a resource that
no longer exists, or when a Durable Object class lifecycle changed between the
two versions. Try it, and if it is refused, fix forward.

```bash
(cd apps/account-directory && npx wrangler versions list --env production)
(cd apps/account-directory && npx wrangler rollback <version-id> --env production --message "release <VERSION> verification failed")
```

`wrangler rollback` with no `version-id` targets the previous deployment. Two
things it does **not** do:

- It does not revert D1 migrations. A migration is forward-only; rolling code
  back leaves the schema ahead. Confirm the previous code tolerates the new
  schema before rolling back, and if it does not, fix forward instead.
- It does not revert Durable Object migrations or R2 objects.

**Fix forward when rollback is unavailable.** If the previous version cannot
tolerate the new schema, if the rollback is refused, or if the DO class changed:
revert the offending commit on `main`, let `deploy-web.yml` redeploy, and verify
with Step 6 — same guarded entry points, same checks. Do not hand-patch
production with raw `wrangler deploy` to escape a failed rollback, and do not
hand-write a "down" migration for D1; migrations here are forward-only. Record
the fix-forward commit in `cloudflare.rollbacks` the same way you would a
version id.

Pages has **no rollback subcommand** — `wrangler pages deployment` is
list/create/tail/delete only (verified on 4.105.0). Listing tells you which
deployment to go back to; it does not restore it:

```bash
npx wrangler@4.105.0 pages deployment list --project-name ade-web-client --environment production
```

Record the target deployment id, then restore it from the Cloudflare dashboard
(Pages → `ade-web-client` → Deployments → *Rollback to this deployment*), or
rebuild the previous good commit and `pages deploy` it. Either way the id goes
in the report — "rolled back Pages" without one is not a record of anything.

Record every rollback in the state file's `cloudflare.rollbacks`.

**Blocker discipline.** If a surface cannot be deployed or cannot be verified,
set `status: "blocked"` with a note naming the surface, the failing check, and
the recovery command. Do not publish a release report that omits it, and do not
downgrade a blocked surface to "skipped". A guarded-deploy failure is a release
blocker, never a reason to fall back to raw Wrangler.

Credentials: `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` from DAEX secrets.
Never echo their values; `wrangler whoami` and `wrangler secret list` are the
safe ways to prove they are right.

## Phase 6: Recovery Rules

Desktop:

- If a GitHub notarization job stalls, do not restart everything. Cancel the
  stuck run only when it has exceeded the cutoff, then use
  `gh run rerun --failed`.
- If the runtime npm publish job fails after the GitHub release is public,
  rerun `publish-runtime-packages.yml` with the same tag and confirm `publish`.
  Skip-if-exists means packages that already landed are left alone. Do not
  unpublish. Do not invent a new version.
- If `latest-mac.yml` references a missing asset, keep the release draft/private
  until fixed.
- If `latest-mac.yml` references a universal ZIP, keep the release draft/private
  and fix the GitHub workflow. Do not publish the release.
- If `latest.yml` is missing, or references an installer that is not in the
  release assets, keep the release draft/private. Windows in-app update reads
  that file; a broken feed strands installed Windows users.
- If the Windows build fails, the draft is not created at all while the gate is
  on, by design. Fix the failure and rerun; do not clear
  `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED` to force a macOS-only draft under a
  version that was announced as carrying Windows.
- If the Windows gate and the published Windows assets disagree in either
  direction, keep the release draft/private and reconcile before publishing.

iOS:

- If archive succeeds but upload fails, reuse the IPA.
- If upload succeeds but processing waits, use `asc builds wait`.
- If distribution fails, reuse the same `BUILD_ID`; do not upload another build
  unless the binary itself is wrong.
- If App Clip signing fails, fix Developer Portal/App Store Connect capability
  and profiles. Do not repeat the v1.1.10 build 16 emergency omission unless
  explicitly directed.

## Final Report

Report:

- desktop scope decision and tag
- the resolved desktop platform matrix (`mac` or `mac,win`) and the
  `ADE_WINDOWS_PUBLIC_RELEASE_ENABLED` value it came from
- GitHub Release URL and asset count
- whether `latest-mac.yml` references only present assets
- when Windows is in scope, whether `latest.yml` references only present assets
  and whether the gate and the published Windows assets agreed
- iOS marketing/build number
- TestFlight build ID
- group membership verification
- Cloudflare, one line per surface (`ade-web-client`,
  `ade-account-directory-production`, `ade-github-webhook-relay`,
  `ade-tunnel-relay`, `ade-push-relay`, `ade-password-key-service`), each stating:
  - the decision — changed or not, and deployed by CI, deployed manually, or
    skipped — plus the deployment baseline SHA it was decided against, or
    `UNKNOWN` if none was resolvable
  - the verification outcome — what was actually checked, not just that `/health`
    was green: live bundle hash for Pages, `d1 migrations list` showing nothing
    pending for each D1-backed Worker, both `sqlite_master` triggers present for
    push-relay, `/diagnostics/upload` returning `400` for the account directory's
    R2 binding, `workerVersion.tag` matching the release SHA for tunnel-relay,
    and the auth smokes for push-relay
- Cloudflare account state, from `cloudflare.accountState`, per resource and
  environment — not one aggregate sentence:
  - each diagnostics bucket: exists, 30-day `reports/` lifecycle rule, r2.dev
    dev URL disabled, zero custom domains
  - each D1 database: exists, id matches the config, nothing pending
  - cron triggers listed in the deploy output for `ade-account-directory-production`
    (`* * * * *`) and `ade-push-relay` (`17 * * * *`)
  - Durable Object migrations: what the deploy output said for
    `ade-github-webhook-relay` and `ade-tunnel-relay`
  - per environment, which secrets and vars were confirmed bound — and name
    every one that was **not** confirmed rather than implying coverage the
    preflights do not have
- any Cloudflare rollback performed, with the version id
- any blocked surface, its failing check, and the recovery command
- any skipped surface and why
- whether the repo is clean

Keep the report short, but include exact version/build numbers.
