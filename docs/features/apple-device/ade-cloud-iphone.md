# DAEX Cloud iPhone

An iOS Simulator that runs in the cloud for the DAEX account, not on one of the
person's machines. Two providers run it behind one shape, NoMac (nomac.app) and
Revyl (revyl.ai): same commands, screen text, steps and pane, with a few
abilities that differ (see **Providers**). Any machine (Windows, Linux, Mac, a
DAEX Cloud computer) drives it with the same `daex apple` commands it uses on a
Mac's simulator. The desktop tools pane shows it in 3D or flat, DAEX Web as a
flat live view, and the DAEX iPhone app from a chat's Tools menu.

It is an account-wide feature: the account server holds the provider keys,
access, credits and limits; clients only show the answer.

## Source file map

| Path | Role |
|---|---|
| `apps/account-directory/src/cloud/phones.ts` | Server routes `/cloud/phone*`, credits and the money guard. |
| `apps/account-directory/src/cloud/phoneProvider.ts`, `phoneNomac.ts`, `phoneRevyl.ts` | One record per provider; the only places that hold provider keys. |
| `apps/account-directory/src/cloud/phoneRevylWorkspace.ts`, `phoneRevylBuild.ts` | Revyl's per-account workspaces; Revyl builds (the claim, the image, the build step, path caches). |
| `apps/account-directory/src/cloud/phoneRoute.ts` | Provider order (`routeOf`), failover (`startOnRoute`), build-gap routing. |
| `apps/account-directory/src/cloud/phoneViewerPage.ts`, `phoneBeta.ts` | Revyl's viewer page; the beta list and its owner route. |
| `apps/account-directory/src/cloud/credits.ts` | Credit rate (`PHONE_CREDIT_MILLI_PER_MINUTE`) and charging. |
| `apps/account-directory/src/cloud/contract.ts`, `apps/desktop/src/shared/cloudPhone.ts` | Shared shapes, `CLOUD_PHONE_PROVIDER_ABILITIES`, idle and max-time constants. |
| `apps/desktop/src/main/services/adeCloud/cloudPhoneService.ts`, `cloudPhonePack.ts` | The brain's `cloud_phone` action domain (holds one phone token in memory); what a build uploads. |
| `apps/desktop/src/main/services/adeCloud/cloudPhoneDriver.ts`, `cloudPhoneNomacDriver.ts`, `cloudPhoneRevylDriver.ts`, `cloudPhoneScreenText.ts` | One driver per provider; the screen as text. |
| `apps/desktop/src/main/services/adeCloud/cloudPhoneRun.ts`, `cloudPhoneViewHost.ts` | Run bookkeeping and chat notices; the offscreen window that paints the provider's page for the desktop pane. |
| `apps/ade-cli/src/cliCloudIphone.ts`, `cliDevices.ts` | `daex apple` verbs as `cloud_phone` actions; the `ios@cloud` device row. |
| `apps/desktop/src/renderer/components/apple/CloudIphonePanel.tsx`, `useCloudPhoneFrames.ts`, `apps/desktop/src/renderer/state/cloudPhoneLive.ts` | The tools pane, its frames, and the live state the pane and top bar share. |
| `apps/ios/ADE/Services/SyncService+CloudPhone.swift`, `apps/ios/ADE/Views/Cloud/CloudPhoneSheet.swift` | The iPhone app's sheet. |

## Gotchas / fragile areas

- **Provider keys are Worker secrets.** `NOMAC_API_KEY` and
  `REVYL_PARTNER_API_KEY` never reach a brain, CLI or renderer.
- **One phone per account.** Every chat that picked `ios@cloud` drives the same
  phone. Every command but `status`, `build` and `build-log` starts a phone
  (reads too), idle minutes count, and a phone stops after 5 idle minutes (`CLOUD_PHONE_IDLE_SECONDS`) or 2 hours
  (`CLOUD_PHONE_MAX_MINUTES`). Batch work.
- **Not on a DAEX Cloud Mac.** That Mac runs its own simulator, so on it
  `daex devices use ios@cloud` and `daex apple --machine cloud` refuse
  (`CLOUD_MAC_RUNS_ITS_OWN_SIMULATOR`), `daex devices` lists no `ios@cloud`,
  and a saved `ios@cloud` is set aside with a note. The Work tools pane sets it
  aside too (`chosenMachineFor`). A cloud chat's `use ios@<name>` also refuses
  another DAEX Cloud computer; the person's own machines stay allowed.
- **`keepAlive` never starts a phone.** A brain without the token sends
  `attach`, which answers 409 `phone_not_running`.
- **Older brains** (before 1.2.131) have no `cloud_phone` domain. Clients say to
  update DAEX on that machine (`isCloudPhoneMissingAnswer`), never that the
  account lacks the phone.
- **Provider names never reach users.** Every answer passes through
  `withoutPhoneProviderNames`; differences are reported as abilities.
- **Xcode 27.0 and 27.1 ship the same Swift (6.4)**, so `#if compiler(>=6.4)`
  cannot fence iOS 27.1 APIs from a build on the 27.0 image. The DAEX iOS app also
  gates them on `!ADE_IOS_SDK_27_0`.
- **Every provider, both surfaces.** Agents reach the phone only through
  `daex apple`, so all 13 agent providers (chat and CLI) drive it the same way.
  There is no provider-specific phone code.

## Access

The Worker var `CLOUD_PHONE_ACCESS` decides who has it, with no app release:

- `beta` (default): only accounts on `cloud_phone_beta` (one row per `user_id`).
  Others read `access: "soon"`, and start/view calls answer 403
  `phone_not_on_account`. Removing an account from the list stops its phone.
- `all`: every account reads `access: "on"`; plan rules still apply.
- `off`, or `NOMAC_API_KEY` unset: `access: "off"`, calls answer 503, and the
  ten-minute check stops running phones. `DELETE /cloud/phone` always works.
- `CLOUD_PHONES_PAUSED=1` refuses new phones (503 `phone_paused`).

In DAEX, the iPhone tool's "Runs on" row shows the "DAEX Cloud" chip only with
access (else "DAEX Cloud soon"). Picking it equals `daex devices use ios@cloud`.

Manage the beta list with `scripts/cloud-owner.mjs phone <account> on|off`
([account-test-tool.md](../ade-cloud/account-test-tool.md)), or the owner route
`POST /cloud/owner/phone-beta` with `Authorization: Bearer <CLOUD_OWNER_TOKEN>`
and `{ email? | userId?, enabled? }` (`{}` lists the list). It is matched before
the account sign-in.

## Credits and the money guard

The phone draws from the account's one credit balance at its rate a minute
(`PHONE_CREDIT_MILLI_PER_MINUTE`, or the Pricing v3 rate fixed on its row at
its start, `rate_milli`), charged by the second on both providers: a phone
that was ready for 41 seconds costs 41/60 of a minute, never a whole one.
A provider that reports billed seconds is charged those; NoMac reports whole
minutes (its public pricing bills per minute), so a NoMac phone counts its own
time from ready to its end, never more than NoMac reported. A NoMac phone
that never got ready costs nothing. Plan credits go first, then earned ones, then extra
credits when that switch is on. Out of credits with extra off, a start answers
402 `phone_credits_out`. A phone start runs the free-plan checks itself.

- Every phone is a `cloud_phones` row: billed seconds and cost, live or ended,
  free rules or not, counted in the period it started in. NoMac's signed webhook
  (`POST /cloud/nomac/webhook`, `NOMAC_WEBHOOK_SECRET`) settles rows and
  recovers a phone whose start answer was lost (by its `ade:<userId>` label).
  The ten-minute check re-reads every live phone.
- **Charging:** billed seconds go into `used_milli` in the same write as the
  row (`phoneCreditStatements`), at the rate a second, a part thousandth up
  (`phoneBilledSeconds`, `phoneChargeMilli` and their SQL twins in
  `credits.ts`, one formula for the charge, the balance's unsettled time and
  the period's turn). `credited_milli`
  makes repeats add nothing and never goes down. A phone charged before
  2026-11-29 was rounded up to whole minutes; it keeps that charge, and one
  running across the change only pays what its seconds add past it. A running
  phone's unbilled time counts in the balance (`unsettledPhoneMilli`). The
  cloud Mac stays charged by the whole minute (`stretchChargeEnd`).
- **What a person reads comes from the same seconds.** Every phone minutes
  count the server answers comes from the charged seconds (`phoneSeconds`, a
  running phone's so far), never a count of its own:
  - the fields apps already decode as integers stay whole numbers:
    `minutes.used` and `recent[].minutes` are those seconds down to the
    minute, at least 1 for any time (`wholePhoneMinutes`); `minutes.included`
    is used plus left; `minutes.left` is the whole minutes the credits allow
    at the phone's rate. The iPhone app decodes `minutes` as `Int`
    (`SyncService+CloudPhone.swift`) for its "minutes left" line, so a
    decimal there would drop the line;
  - the exact value goes in the fields new since the charge went by the
    second: `minutes.usedSeconds`, `recent[].seconds`, and `chatUse`
    (`seconds`, and `minutes` with one decimal, down to the tenth and at
    least 0.1: `shownPhoneMinutes`, 87 s reads 1.4, never more than charged).
  The CLI prints minutes from `seconds` the same way (`daex apple status`,
  `stop`); the desktop and web show credits left; the iPhone app shows
  `minutes.left` and the phones' credits (`phone.creditsUsedMilli`). An
  older server rounded each phone up to whole minutes.
- **A chat's phones** (`cloud_phone_chats`, migration 0086): a brain sends
  `POST /cloud/phone/chat { phoneId, chatId }` the first time a chat's call
  drives a phone, and again with the chat's next call until the server took
  it. One write holds the link to the caller's own phone of its current
  period (another account's id, or an older phone, links nothing), to at most
  `CLOUD_PHONE_CHATS_PER_PHONE` (50) chats a phone, and a repeat (a retry, a
  second brain) adds nothing. The route has its own write bucket
  (`phone_chat`, 60 a minute; 429 past it). `GET /cloud/phone?chat=<id>`
  answers `chatUse`: every phone of the period that chat drove, not only
  those `recent` lists, so it is the same on every machine and after a brain
  restarts. The period's turn removes the links of the phones before it
  (`startFreshPeriod`), and deletion removes them all (`accountDeletion.ts`).
  A brain reads its own count from `recent` while the server holds none of
  the chat's phones (a link on its way, or a server from before).
- **Period change:** a phone from the old period stops; its time is charged to
  the period that ends (`startFreshPeriod`).
- **The guard:** every NoMac phone starts with a spend cap and time limit equal
  to what the account may still use. When that shrinks (extra off, a computer
  using credits, new period, access removed, account blocked),
  `enforcePhoneAllowance` stops the phone or sets `stop_at`; the minute tick
  stops it then (`stopPhonesDue`). DAEX never pays a provider for a minute
  nobody pays for.
- **Free-use cap:** a free-plan start is refused (503, unexplained) once the
  month's free use reaches the owner's cap.
- **Agents:** people and attended chats use it freely within credits. Unattended
  agents (full-auto chat, automation, DAEX MCP app) only when the agent limits
  allow spending (`unattendedSpend`); plan-mode chats never. The RPC server
  stamps the caller on `CLOUD_PHONE_SPEND_ACTIONS`; `cloudPhoneAgentGuard` in
  `registry.ts` checks it.
- **What agents read:** `daex cloud status` carries `credits`, `iphone` (access,
  credits used, reset day) and `plans`. Off a Mac, the `daex-apple` skill shows
  only while the account has the iPhone (`refreshIphoneSkill` in
  `cloudAccess.ts`, cached 10 minutes).
- **Warnings and owner:** credit emails at 80%, 95% and out. Phone cost counts in
  the owner's monthly estimate and alerts. Blocking an account stops its phone.
  Analytics event: `ade_cloud_phone` (`started`, `ended`, `refused`, and
  `built` for a Revyl build, with its runner minutes).

## Providers

- **Order** (`routeOf`): NoMac first; Revyl only on a paid plan, as fallback when
  NoMac definitely refuses, and only when `CLOUD_PHONE_REVYL=on`.
- **Routing by need** (`routeForNeeds`, owner 2026-12-03; brings back #2451's
  idea): a start whose `needs` (or `device`) only some providers do goes to
  those, NoMac first when it can. A paid plan reaches Revyl for a Revyl-only
  need while its per-period Revyl limit (`revylLimitMicros`, the plan's price)
  lasts; past it the answer is 503 `phone_busy` with no limit named. Free is
  refused with 402 `phone_needs_paid`: what a paid plan's iPhone does, what to
  try instead (a Mac's simulator, a preview, launch arguments; `INSTEAD`), and
  that Free's iPhone does the rest. Needs no one phone does together answer 409
  `phone_lacks` and say to split them. A tester's pick never moves (409 when
  it can't). A running phone is never swapped for a need: 409 `phone_lacks`
  says to stop it and run the command again (on Free, the paid-plan answer
  instead). The brain asks with the command's need (`withPhone`), so
  `control orientation`, `perf`, `shake` or a `pinch` step on no running phone
  starts one that can. `GET /cloud/phone` with no phone running adds
  `onRequest` (what a start that needs it gets on this plan) and `paidOnly`. A free plan's
  refused start answers 503 `phone_busy`. A lost answer (5xx, timeout) is never
  retried elsewhere. Only providers this client can drive count (the brain names
  them in `providers` on `POST /cloud/phone`).
- **A tester's pick.** A beta account may pick `auto`, `nomac` or `revyl` for all
  its phones (beta-build toggle or `daex cloud phone-provider`; stored on the
  beta row, `POST /cloud/phone/provider`). A pick is the only provider tried
  (503 when it cannot start, 409 `phone_needs_update` when the client cannot
  drive it). Each phone row keeps its `provider`, so a running phone is never
  switched.
- **Abilities, not names** (`CLOUD_PHONE_PROVIDER_ABILITIES`): NoMac has `tests`,
  `uninstall`, `storekit`, `locale`, `timezone`, `statusBar`, `launchEnv`; Revyl
  has `perf` (`daex apple perf`), `shake`, `orientation`, `launchEnv`,
  `uninstall` (`uninstall_app`) and `pinch` (multi-touch; NoMac has none).
- **Models** (`CLOUD_PHONE_DEVICES`, `CLOUD_PHONE_PROVIDER_DEVICES`): `iphone`,
  `iphone-pro-max`, `iphone-duo`, `ipad`, on both. The Duo is NoMac's
  `iphone-duo` (iOS 27.2) and Revyl's "iPhone Duo" on iOS 27.1. It boots
  closed on its 466x678 outer screen; open, the inner screen is 951x669.
  `daex apple fold closed|book|open` is `control fold`: NoMac's `device_use`
  `{ fold }` (all three, its screen line names the posture), Revyl's
  `set_fold_state` `folded|unfolded` (no `book`: refused with a sentence;
  never retried, it answers once the device confirmed). Status and
  `daex apple posture` say the fold this brain last made (`CloudPhoneHeld.fold`).
- **Revyl in landscape** (seen 2026-12-03): its screenshot is the panel's
  portrait frame with the page sideways, so the driver turns it upright
  (`uprightScreenshot`, a quarter counterclockwise). Its `health` size is the
  panel's portrait size and a tree's root can be stale or swapped, so the
  driver keeps landscape as its own state (a rotation it made XOR a Duo folded
  open). The home screen's and system alerts' trees come in the panel's space
  and are turned when their frames overflow the screen but fit it on its side
  (`screenOf`; a rotated iPhone lies counterclockwise, an open Duo clockwise);
  an app's own tree comes in the screen's points. A rotated iPhone takes
  touches in the panel's space (`toPanel`, `swipeOnPanel`); an open Duo in the
  screen's. Safari answers an empty tree for as long as it is landscape: the
  screen text says so and points at the upright screenshot.
- **Revyl mismatches fixed**: keys go as Revyl's CLI sends them (`ENTER` and
  `BACKSPACE` bare, every other key by name: `Escape`, `ArrowLeft`, chords as
  `key` + `modifiers`); iOS text size takes content size codes only (a number
  is refused with the codes); a recording ends by itself after 3 minutes or
  about 160 MiB, and `record start` says so. Launch
  arguments and env values (`relaunch -- …`, `--env`, which repeats) are for
  that launch only. Each token after `--` is one argument on both phones: NoMac
  reads its launch text as shell words, so the NoMac driver quotes a token that
  needs it (`launchWord`); Revyl takes them as a list. Env values are
  `KEY=VALUE` pairs (`envValues`, shared: split by spaces, commas or lines
  before each `KEY=`, so a value may hold `=`, quotes and, on Revyl, spaces;
  `KEY=` is an empty value). NoMac takes env values only with a build (its
  later launches keep them), and no value with a space (its docs set no count
  limit any more): the driver refuses one before anything goes up and names the launch arguments to use instead. Revyl takes them as `launch_env_vars` (a
  `launch_env` field is ignored without an error) and also passes each one as
  a `-KEY value` launch argument, so `UserDefaults` reads it too. A brain that sends no
  `launchValues` on its start never lands on a phone that would refuse them:
  it is told to update DAEX. `GET /cloud/phone`
  returns `abilities`; the brain's status adds `lacks`. A missing ability answers
  "This cloud iPhone can't X." (409 `phone_lacks`) with how to get one that can.
- **Shared code.** The server owns credits, `stop_at`, the ticks, the allowance,
  the beta list and deletion. `cloudPhoneService.ts` owns start and wait,
  argument checks, packing, proof filing and chat notices, and retries once on
  a fresh phone after `CloudPhoneGoneError`. A driver owns only how one provider
  is driven.
- **NoMac.** The brain holds a per-phone token (`nmp_…`, 2 hours, cannot start,
  list or stop phones, never logged) and calls NoMac's tools directly.
- **Revyl.** Each account gets its own Revyl workspace (`ade-<userId>`, a
  synthetic `revyl+<hash>@ade-app.dev` address, never the person's email). No
  per-phone token: the brain calls `POST /cloud/phone/call {action, body?,
  query?}` with its account sign-in (`proxy.<name>` allowlist, `build.install`
  into the live phone, and the account's builds,
  `build.upload_url|start|status|logs`, which need no phone). The driver turns the
  accessibility tree into the same screen text as NoMac and acts with plain
  taps (never Revyl's AI-priced targeting). Builds run on Revyl's runners
  before any phone starts (**Builds before the phone**), on the image
  `REVYL_BUILD_IMAGE` in `phoneRevylBuild.ts` (`ios-macos-26-xcode-27.2`; the
  Worker var `CLOUD_PHONE_REVYL_IMAGE` moves it without a release, and
  `--xcode 27.1` picks one of `REVYL_XCODE_IMAGES`). A failed build reads its
  build step's log (1,000-line pages back from the tail, at most 8) and shows
  its first `file:line: error:` lines, with the build id for
  `daex apple build-log`. The recording id is kept on the
  row (`recording_ref`) so any brain can stop it. Revyl has no time limit of its
  own: `stop_at` is set at start and the minute tick stops it.
- **Build tools a provider lacks** (`CLOUD_PHONE_BUILD_NEEDS`, today `metal`).
  NoMac's hosts lack Apple's Metal Toolchain. A brain whose build failed for it
  reports `missing { phoneId, need }` on its next start; the server records it
  per provider (`recordBuildGap`, `cloud_phone_build_gaps`) for a day
  (`CLOUD_PHONE_BUILD_GAP_MS`), only for the reporter's own recent phone. A start
  naming `builds: ["metal"]` then skips that provider (`routeForBuilds`) and
  swaps a live phone. A free plan is told before any minute is spent (402
  `phone_needs_paid`); with no provider left, 409 `phone_build_unavailable`. The
  brain names `metal` for a project with a `.metal` file or a past Metal build
  (`metalProjects`, in memory). Revyl's build step (`buildCommand` in
  `phoneRevyl.ts`) downloads the toolchain and retries when needed. `test` is
  never moved (Revyl has no tests).
- **Builds before the phone.** A Revyl build belongs to the account, not to a
  phone: a `cloud_phone_builds` row (migration 0074), one running build per
  account, claimed in one write as `unknown` just before Revyl is asked. A
  refused start deletes the claim; one with no job holds 30 minutes; one Revyl
  took holds until `build.status` says it ended, and lapses after two hours.
  A build counts at most `REVYL_BUILD_MAX_SECONDS` (900 s). With no Revyl phone
  up, `build.upload_url` and `build.start` are held to a new phone's checks
  (`buildRefusal` in `phones.ts`: pause, credits, free-use cap, the route) and
  run only where the route's first stop is Revyl; elsewhere 409
  `phone_builds_on_phone` and the brain builds on the phone. So a free plan
  never reaches Revyl's runners this way. A build costs no credits; its runner
  time counts in the paid plan's Revyl limit (`revylSpentMicros`). The brain
  (`buildBeforePhone` in `cloudPhoneService.ts`) builds first for `launch`,
  `install` and `build`, starts the phone only for a build that worked, and
  stops a phone that start made (by its id, `DELETE /cloud/phone?phoneId=`)
  when the build or its follow-up failed. Plan-mode chats are still refused
  (`cloudPhonePlanGuard` in `registry.ts`). A server that names no
  `toolchains` makes the brain build on the phone. Each project keeps its last
  good build in memory (12 hours, 50 projects, keyed by the source's paths,
  sizes and change times), so a `launch` of the same source installs it
  without building. NoMac always builds with the phone up. The brain decides
  before it packs (`mayBuildBeforePhone`), as the server routes: the route's
  first stop, or for a Metal project the first stop not found without the
  Metal Toolchain (`toolchains[].lacks`). The busy fallback later in the route
  never takes a build the first stop can do, so on an auto route that starts
  with NoMac `daex apple build` refuses at once (exit 1) with nothing packed.
- **Path caches.** Each Revyl build caches its Swift packages
  (`spm-<cache_key>`) and `Pods` beside a `Podfile.lock` (`pods-<cache_key>`),
  saved only after a build that worked and only when a lockfile changed.
  Measured on the DAEX iOS app (Xcode 27.2, 2026-11-28): a no-change rebuild
  takes 91 s against 152 s with no cache.
- **Revyl's pane** is DAEX's own viewer page,
  `<server>/cloud/phone/viewer#whep=…&ws=…`: Revyl's WebRTC video with a clear
  canvas for touches; input goes over Revyl's socket, keys batched every 25 ms.
  The links stay after `#` so no server log sees them.

## Architecture

```
tools pane (CloudIphonePanel)   CLI (daex apple …)   any provider's agent
              \                         |                   /
     cloud_phone action domain on the machine's brain (cloudPhoneService)
                                  |
          account server /cloud/phone* (phones.ts, phoneRoute.ts)  <- provider keys
                                  |
                          NoMac or Revyl
```

- **Brain.** `cloud_phone` actions: `getStatus`, `start`, `stop`, `look`, `act`,
  `screenshot`, `launch`, `installApp`, `control`, `logs`, `record`, `runTests`,
  `perf`; `build` and `buildLog` (no phone, no credits, so agents use them
  without the spending guard); and `view` and `keepAlive` for the pane. `getStatus` carries
  `lastActivityAt` (this brain's last call) for the idle countdown. When an agent
  chat's call starts a phone, that chat gets one notice, and another when the
  phone is found ended (`cloudPhoneRun.ts`).
- **CLI.** `cliCloudIphone.ts` maps each `daex apple` verb to one `cloud_phone`
  action on this machine's brain.
- **Desktop pane.** `cloudPhoneViewHost.ts` paints the provider's control page
  in an offscreen window and streams the cropped canvas as JPEG; input goes
  through that page's debugger (`Input.dispatch*`), because `sendInputEvent`
  lands off target on a scaled display. Frames are sent only on change plus one
  keyframe a second, and a still page paints at 4 fps. Measured on Windows (the
  perf baseline points here): idle 17.5% of a core before that change, 8.5%
  after, 2.3% with the pane closed.
- **DAEX Web** has no main process, so its pane is an iframe of the provider's
  view (no rail, no 3D). Desktop reaches `cloud_phone` by its runtime pin; web
  through `cloudPhone.*` sync commands on the chat's machine.
- **Running strip and top bar** share `renderer/state/cloudPhoneLive.ts`: model,
  time on, credits left, idle countdown (Keep on in the last 90 s). The pane
  reads every 30 s while running; the top bar on focus, every 30 s while
  running, every 2 minutes otherwise, never while hidden. The countdown is the
  earliest stop, since another machine may use the phone.
- **Keeping a cloud computer awake.** A person's taps go straight to the
  provider, so the brain sees no use while someone works the phone. The
  computer's keep-awake check (once a minute) asks
  `cloudPhoneService.keepsComputerAwake`: with no live run it answers no and
  reads nothing; with one it reads the phone at most once a minute. Starting
  or ready adds the busy reason `cloud_phone` (the account server counts it as
  a person's use, not agent work: `NOT_AGENT_WORK`); ended or gone settles the
  run, so no read follows; a phone it can't read counts only until
  `CLOUD_PHONE_MAX_MINUTES` after it was ready. The phone's idle stop then
  ends it, and the computer sleeps 3 minutes later.
- **Stop when the computer can't answer.** When the pane's read on the chat's
  machine fails, it reads the account's phone from the account server
  (`GET /cloud/phone`, no pin: `cloud.phoneAccountState`). A live phone then
  shows "still on and uses credits, but its computer isn't answering" with
  Stop. A phone known stranded stops through
  `DELETE /cloud/phone?phoneId=` (`cloud.phoneAccountStop`) at once (a call to
  the machine would wake a sleeping computer); otherwise Stop tries the chat's
  machine first, then that route. The id makes the server stop only that
  phone. The tools pane offers the cloud iPhone from the same account read when
  the chat's machine can't answer (`useToolMachines`), and a pick of it that
  machine can't keep still shows the pane (`useWorkToolCatalogState`). Desktop
  goes through main-process IPC, web through its account client.
- **iPhone app.** Tools › DAEX Cloud iPhone opens a sheet over `cloudPhone.*`
  on the chat's machine, with a sandboxed web view of the player (only the
  provider's origin loads). No Record. It asks for a control link; NoMac's
  page opens in watch mode and a tap on the phone takes control, and those taps
  count as use. The sheet says "Stops after 5 minutes with no taps or agent
  use." while the phone runs and under Start phone (no countdown or Keep on, unlike
  the desktop pane). A phone that ends while the sheet shows it leaves a line
  in the off state: its end reason when the status names one, else "The phone
  stopped." Reads go through the chat's machine. When it can't answer (asleep,
  offline, or too old to show the phone), the sheet reads `GET /cloud/phone` on
  the account server; while that names a live phone (or, when that read fails
  too, while the last read did) it shows "The DAEX Cloud iPhone is still on and
  uses credits, but its computer isn't answering." with Stop, the desktop and
  web panes' words. Stop then goes to `DELETE /cloud/phone?phoneId=` (only that
  phone), as does a Stop the machine fails. A live, billing phone is never on
  screen without Stop. The account is read every 15 s only while the sheet is
  open, the computer doesn't answer and a phone is live; once the phone ended
  it stops, and with no live phone it looks once (on open, or on Try again).

## CLI

```bash
daex devices use ios@cloud          # this chat's iPhone (refused without access)
daex devices                        # lists ios@cloud with the credits left
daex apple launch --machine cloud   # one command on the phone
```

- `start [--device iphone|iphone-pro-max|iphone-duo|ipad]` (a Mac simulator's
  flags, `--device-type`, `--runtime`, `--udid`, `--simulator`, `--create`, are
  refused by name with the models, never dropped), `fold closed|book|open`,
  `posture`, `stop`, `status` (lists
  abilities, this period's phones under `recent`, each route stop's Xcode and
  whether it builds before the phone under `builds:`, and for a chat what its
  phones used, `chatUse`; `stop` prints that line too). For a tester (on the
  beta list) each phone under `recent` names its provider (`CloudPhoneUse.provider`,
  sent to no one else).
- `daex cloud phone-provider` with no pick reads a tester's choice from the
  account (`phone.providerChoice`) and, for `auto`, the usual order (NoMac, and
  on paid plans Revyl when NoMac is busy; the server decides each start);
  with a pick it changes it (the account's, for every phone: an agent never does).
- `snapshot`, `tap-element --label/--id [--hold-ms]`, `tap x y`,
  `long-press x y`, `type "text" [--submit]`, `key return|escape|delete|tab|space|up|down|left|right|home|end|pageup|pagedown`
  (with `--cmd`/`--shift`/`--alt`/`--ctrl` a chord, where the phone does
  chords), `pinch <scale> --label|x y` (a phone with `pinch`), `snapshot --full`
  (NoMac saves the whole tree as a file link; Revyl lists elements off the
  screen too), `uninstall --bundle-id`,
  `swipe`/`scroll`, `button home`, `wait-for-element` (up to 30 s).
- `screenshot [--out]` files a PNG to proof (`--no-proof` skips; `--out` must be
  inside the project or temp folder). `record start|stop` answers an MP4 link
  valid 7 days.
- `launch [--path sub] [--scheme] [--configuration] [--xcode] [--env] [--clean]` packs this
  checkout and builds it there. With no `--path`, the project is found where a
  Mac's launch looks (`discoverXcodeProjectPaths`, `cloudPhoneBuildFolder`); two
  or more candidates, or none, is refused before upload. Launch arguments after
  `--` are refused on a build: build, then `relaunch --bundle-id B -- …` (one
  token each; `--env KEY=VALUE` adds env values).
- `build [--path] [--scheme] [--configuration] [--xcode] [--clean]` compiles
  with no phone where builds run before it; `build-log <build id> [--out]
  [--grep]` saves a build's whole log.
- `appearance dark|light` and `content-size <size>` are the Mac's verbs for
  `control appearance` and `control text_size`. Revyl takes short size codes
  (`xs` … `xxxl`, `ax-m` … `ax-xxxl`); the Mac's names
  (`accessibility-extra-large`) map onto them.
- `install --app <Simulator .app> [--no-launch]` uploads an app built elsewhere
  (Expo/EAS with `"simulator": true`, Flutter `--simulator`).
- `open-url`, `logs [--grep] [--since] [--wait-for] [--crashes]`,
  `test [--scheme] [--only]`.
- `act "<step>" …` sends steps in the screen's words: `tap "Label"`, `tap #id`,
  `fill #id text`, `scroll down`, `hold "X" 2`, `wait "Text" 10`, `gone "Text"`.
- `control <action> [value] [--app]`: launch, terminate, uninstall, open_url,
  grant, revoke, reset_permissions, location, push, storekit, appearance,
  locale, timezone, text_size, status_bar.

iPad windows, leases and simulator management are refused with one
sentence. The screen reads as one element per line, `kind "label" #id state @x,y`
in points.

## Security

- Provider keys exist only as Worker secrets.
- **View link.** `POST /cloud/phone/view` answers a 2-hour link. With
  `NOMAC_EMBED_SECRET` (`nme_…`) every link is also signed for the account
  (HS256, 10 minutes). The desktop view accepts only the provider's view URL,
  uses an in-memory partition, denies navigation and window opens, and never
  logs the URL.
- **What never goes up.** `launch` and `test` pack
  `git ls-files -co --exclude-standard` minus build output, dependency folders
  (`Pods/`, `node_modules/`, `DerivedData/`, `build/`, `.build/`, `.swiftpm/`,
  `.ade/`, …) and key files: `.env*` (except `.example`, `.sample`,
  `.template`), `*.p8`, `*.p12`, `*.pfx`, `*.pem`, `*.key`, provisioning
  profiles, keystores, SSH keys and `.netrc`.
- **What goes up is what a Mac's checkout has.** On macOS and Linux the
  system's tar reads the files by name, in one pass. A Windows checkout
  shows less than a Mac's, so there the archive is made from an mtree list
  (`packWithMtree`, System32's bsdtar by absolute path,
  `resolveTrustedWindowsTool`; Git's GNU tar reads `C:\…` as a remote host):
  - **line endings:** a text file git stores with LF but this checkout has
    with CRLF (`core.autocrlf=true`, or `text=auto` with a CRLF `core.eol`),
    whole or mixed, goes up with LF, as `git add` would store it; a file kept
    with CRLF (`eol=crlf`, or stored so) and a binary go up byte for byte
    (`checkedOutWithCrlf`, from `git ls-files --eol`);
  - **the executable bit** from git's index (bsdtar alone records every file
    `-rw-rw-rw-`, and a committed script then fails with "Permission
    denied"), and **symlinks** as symlinks (git checks them out as text files
    when `core.symlinks=false`);
  - **any file name:** Windows' bsdtar opens files by the ANSI code page, so a
    non-ASCII path goes up from a copy with a plain name, and the archive
    keeps names as UTF-8 bytes (pax `hdrcharset=BINARY`).
  Tar runs in an empty temp folder and reads the project through a junction,
  removed on its own before the folder. macOS or Linux with CRLF text (rare)
  appends LF copies to a plain tar, gzipped in Node. `install --app` on
  Windows sends each Mach-O binary and `#!` script of the bundle executable.

## Limits

- Three models: iPhone 17 Pro (default), iPhone 17 Pro Max, iPad Pro 11-inch
  (M5), iOS 27, US hosts. iOS only.
- Upload at most 2 GB packed. NoMac keeps the account's workspace 48 hours after
  last use; a stop removes the phone's apps but keeps the project and build
  cache.
- NoMac allows 20 phones at once across all accounts; past that a start queues
  and gives up after 6 minutes ("No cloud iPhone was free…").
- Builds are Xcode projects only (Swift/ObjC, SwiftPM, CocoaPods from
  `Podfile.lock`, XcodeGen). Other stacks upload a Simulator build with
  `install --app`.
- Typical speed: most commands 0.5–4 s, a new phone 8–13 s, first launch on a
  new phone 11–21 s, a cached build of a large app about 90 s.
- Some Revyl routes DAEX calls are named only as families in Revyl's error
  reference (`/apps/remote*` for builds, `POST /apps/`, `GET /apps/builds/{id}`,
  `/execution/device-proxy/…`, the device-session and streaming routes), so a
  change there can break the phone without notice. Only the partner API
  (`/partner/*`) is fully documented; moving the rest waits on Revyl (asked
  2026-11-28).

## Operating it

Secrets (`wrangler secret put …`, again with `--env production`):
`NOMAC_API_KEY` (required; unset means status `off` and 503 elsewhere),
`NOMAC_EMBED_SECRET` (optional), `NOMAC_WEBHOOK_SECRET`,
`REVYL_PARTNER_API_KEY` (with `CLOUD_PHONE_REVYL=on`), `CLOUD_OWNER_TOKEN`.

Phone tables come from migrations `0047_cloud_phone_beta`,
`0048_cloud_phone_usage`, `0057_cloud_phone_provider`,
`0060_cloud_phone_choice_reset`, `0070_cloud_phone_build_gaps` and
`0074_cloud_phone_builds`. Apply them
before the Worker that reads them (the production deploy script does):

```bash
npx wrangler d1 migrations apply DB --remote --env production
```

**Deleting an account.** Clerk's `user.deleted` runs `deleteAccountPhone`: it
stops the account's phones, asks the provider to forget what it kept for the
label, and removes the beta row. Billing records stay under the label (an id,
never an email). `accountErasure.ts` repeats it.
