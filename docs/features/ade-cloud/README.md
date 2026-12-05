# DAEX Cloud

DAEX Cloud lets a person use DAEX fully with no computer of their own.

- Every signed-in account has one machine named DAEX Cloud, in every machine
  list and "Run on" menu on web, iPhone and desktop.
- Each cloud lane has its own computer (Linux on Agent 37, or a Mac on NoMac)
  running the DAEX brain, signed in to the account with nothing to type. To the
  rest of DAEX it is an ordinary remote machine
  ([remote runtime](../remote-runtime/README.md)).
  Clients never show these computers one by one.
- A computer sleeps when its work stops. Asleep is not offline. **Reading never
  wakes it** (the account server keeps copies); **doing** (send, run, Git)
  wakes it.

This is account data under the account-server rules: the server decides limits,
credits and refusals; account calls take no pin; lane work goes to the lane's
computer by its pin. Server routes, caps and errors are in
[`apps/account-directory/README.md`](../../../apps/account-directory/README.md).
To act as any plan or flip server switches, use the
[account test tool](account-test-tool.md).

## Source file map

Desktop main (`apps/desktop/src/main/services/adeCloud/`):

- `cloudAccess.ts` (the one place that picks the provider),
  `cloudServerProvider.ts`, `cloudProvider.ts` (the `CloudProvider` contract),
  `cloudVaultItems.ts` — reaching DAEX's server.
- `registerCloudIpc.ts`, `adeCloudReadIpc.ts` — desktop IPC (no pin).
- `cloudMachines.ts`, `cloudMachineCreator.ts`, `cloudApprovalWindow.ts`,
  `cloudPendingCreates.ts`, `cloudMachineCopy.ts`, `cloudReconnect.ts`,
  `cloudInstanceOps.ts` — the machine list, create/join, copy, reconnect.
- `cloudSleep.ts`, `cloudSleepWatch.ts`, `cloudBrainAccess.ts` — sleep, wake for
  use, agent limits.
- `cloudLaneLaunchService.ts`, `cloudLaneLaunchRecords.ts`,
  `cloudLaneLaunchSteps.ts`, `cloudLaneComputerStages.ts`,
  `cloudLaunchFileCopies.ts`, `registerCloudLaneLaunchIpc.ts` — a new lane on its
  own computer.
- `cloudLaneAccount.ts` (shared with the brain), `cloudLaneLife.ts`,
  `registerCloudLaneLifeIpc.ts`, `cloudLaneVerbs.ts` — delete, free, keep, size
  change, move, the CLI's lane views.
- `cloudAgentActions.ts`, `cloudBrainMaker.ts`, `cloudDesktopActions.ts`,
  `cloudTierRequestActions.ts`, `cloudActionArgs.ts` — CLI and agent verbs,
  approval cards. A card goes to the project that holds the asking chat
  (`setCloudCardChatLocator` in `adeActions/registry.ts`, set by the brain from
  `crossScopeChats`), so a `--project-root` call for another project still asks
  in that chat.
- `cloudSignInStore.ts`, `cloudSignInActions.ts`, `cloudClaudeSignIn.ts`,
  `claudePassStore.ts`, `claudePassVerify.ts`, `cloudSignInEndWarning.ts` —
  DAEX Cloud keys, Claude passes; `services/providerLogins/` carries sign-ins to
  every computer.
- `cloudComputerRules.ts`, `cloudComputerLaneHold.ts` — rules on a cloud
  computer.
- `cloudDiskUsage.ts`, `cloudDiskGrowHost.ts`, `cloudLaneNameSync.ts`,
  `cloudLaneAnalytics.ts`, `cloudLaneBackupIpc.ts`.

Brain (`apps/ade-cli/src/services/`):

- `power/cloudKeepAwake.ts` (busy rules, idle, sleep requests),
  `cloudComputerReports.ts`, `cloudPrepareStop.ts`, `cloudDiskGrow.ts`,
  `cloudSetupUpsize.ts`, `cloudMemoryGuard.ts`, `cloudRemoteWorkHold.ts`,
  `cloudIgnoredFiles.ts`.
- `cloudChats/` — `cloudRestSave.ts`, `cloudChatUploader.ts`, `cloudProofSave.ts`,
  `cloudLaneBackup.ts`, `cloudChatMessageQueue.ts`, `cloudChatRestore.ts`
  (details in [remote runtime › On a DAEX Cloud computer](../remote-runtime/README.md#on-a-daex-cloud-computer)).
- `account/cloudBootLaunch.ts`, `cloudLaunchSignInWait.ts`,
  `cloudLaunchMessages.ts`, `cloudActivityReporter.ts`,
  `cloudHeadlessApproval.ts`.
- `github/cloudGitIdentity.ts`; `apps/ade-cli/src/cliCloudStatus.ts`,
  `cliCloudLanes.ts`.

Server (`apps/account-directory/src/cloud/`): `routes.ts`, `store.ts`,
`plans.ts`, `credits.ts`, `phones.ts`, `billing.ts`, `cron.ts`, `provider.ts`
(the only code that knows Agent 37's API), `contract.ts`, `chats.ts`,
`chatMessages.ts`, `sessionCopies.ts`, `gitSummaries.ts`, `mentionSnapshots.ts`,
`forkCapsules.ts`, `prProof.ts`,
`projectOverview.ts`, `seal.ts`, `launches.ts`, `launchMessages.ts`,
`launchFiles.ts`, `moves.ts`, `laneBackups.ts`, `computerDeleteAfter.ts`, `idleCleanup.ts`,
`planCleanup.ts`, `updates.ts`, `computerStatus.ts`, `automations.ts`,
`eventWakes.ts`, `limits.ts`, `integrations.ts`, `ctoCopy.ts`, `referrals.ts`,
`freePlan.ts`, `safety.ts`, `blocks.ts`, `costReport.ts`, `gravity.ts`,
`adPrice.ts`, `adProof.ts`, `gravityAd.ts` and the `sponsored*.ts` files.

Shared: `apps/desktop/src/shared/adeCloud.ts`, `adeCloud/` (binding, chat queue,
account calls), `cloudApiClient.ts` (typed fetch client), `cloudTiers.ts`,
`cloudLaneLaunch.ts`, `cloudSignIns.ts`, `cloudDiskGrowRules.ts`,
`cloudTierRequest.ts`.

UI: `renderer/components/settings/cloudDashboard/*`,
`renderer/components/cloudLane/*` (`CloudLaneHeaderButton.tsx`,
`CloudLaneComputerPanel.tsx`, `cloudLaneStatus.ts`, `CloudLaneSavedWork.tsx`),
`renderer/components/remoteTargets/cloudBrand.tsx`,
`renderer/state/adeCloudLaneIndex.ts` (`isAdeCloudComputer`),
`renderer/state/laneMachineRouting.ts` (`personMachineCount`, `connectedPersonRemoteCount`); iOS `Views/Cloud/`.

Image: `infra/ade-cloud/` (see its README).

## Gotchas / fragile areas

- **Every provider call goes through `CloudProvider`.** A lint rule
  (`apps/desktop/eslint.config.mjs`) stops main-process code other than
  `cloudAccess.ts` from importing the server provider.
- User-facing text says DAEX Cloud, not its providers. The privacy policy
  (`apps/web/src/app/pages/PrivacyPage.tsx`) names each one: change it when a
  provider changes.
- **Account calls take no pin; lane work does** (plans, credits, the computer
  list, sleep, create and saved copies are `window.ade.cloud`, the `cloud`
  action domain, `/cloud/*`).
- **Reading never wakes a computer.** A resting lane has an account-answered pin
  (`isAccountAnsweredPin`, `shared/adeCloud/binding.ts`). A new read that wakes a
  computer is a bug.
- **The server decides**: clients show `{ code, message }`
  (`CLOUD_REFUSAL_CODES`) and never count.
- **What spends credits or deletes asks the person first**
  (`cloudAgentActions.ts`). An agent never makes a computer alone; a new action
  that adds one sets `makesComputer` on its card.
- **Old default names are mapped, never migrated** (`displayLegacyDefaultName`
  in `shared/legacyDefaultNames.ts`; `isCloudMachineDefaultName` accepts both
  `DAEX Cloud computer` and the old `ADE Cloud computer` forms).
- **A lane computer has one lane**; lane lists leave out its main checkout
  (`crossMachineLanes.ts`).
- **DAEX Cloud is one machine in every machine list, filter, picker and count.**
  Desktop and web fold every cloud computer into one DAEX Cloud entry through
  `isAdeCloudComputer` (`renderer/state/adeCloudLaneIndex.ts`),
  `personMachineCount`, and `connectedPersonRemoteCount` (`laneMachineRouting.ts`),
  and iOS folds them in `WorkRemoteMachineRows.swift`, `LanesTabView.swift`, and
  `DuoLanesSplit.swift`, while each cloud lane still routes to its own computer
  by its pin. `daex machines list` keeps one row per cloud computer for agents
  and prints a note (`cloudComputersListNote`) that people see them as one
  "DAEX Cloud".

## The provider seam

`CloudProvider` covers list, get, create, delete, sleep, start, stop, update,
resize, backup, auto-sleep, ports, fork, metadata, usage, exec, and the
account's access, plan and billing calls. Failures are `CloudProviderError`
with the server's sentence; shapes are in `apps/account-directory/src/cloud/contract.ts`.

Agent 37 (`api.agent37.com`, secret `AGENT37_API_KEY`). Read its docs before
changing anything that depends on instance behavior
(https://www.agent37.com/docs/llms.txt: lifecycle, auto-sleep, logs, webhooks).
Facts DAEX leans on: only traffic to the instance (or an exec) counts as
activity, so the brain pings its wake URL while work runs (5-minute provider
timer as backstop); a sleep usually keeps memory but not always; an `update`
recreates the container (home folder stays).

### The DAEX Cloud Mac (behind a switch)

A Mac (NoMac's, secret `NOMAC_API_KEY`) is a second kind of cloud computer:
a `cloud_computers` row with `provider = 'nomac'`, `os = 'mac'`, `type =
'mac'`, id `mac` + 32 hex (Agent 37's are 10 characters). Every caller holds
one router, `createComputerProvider` (`computerProvider.ts`; the Mac in `macProvider.ts`, its drives in `macDrives.ts`): a Mac's id goes to
NoMac, everything else to Agent 37. Contract shapes: `CloudMacOffer`,
`CloudMacState`, `CLOUD_MAC_UNSUPPORTED` in `contract.ts`.

- **Switch.** `mac_computers` (`off`/`testers`/`all`, ceiling `MAC_COMPUTERS`,
  testers through `cloud-owner.mjs mac`; [account test tool](account-test-tool.md)).
  At `off`, or for an account it doesn't reach, no answer names the Mac: no
  catalog `mac`, no Mac in a list (a GET answers 404), `os: "mac"` refused
  like an unknown size, a Mac lane without a computer reads as `default`, and
  a hidden Mac doesn't count toward the computer limit or as awake. Going
  back stops a running Mac at the next tick (within a minute; billed by the
  minute until NoMac shuts it down) and keeps its drive under the idle
  cleanup clock; no hidden Mac starts again. The person still sees the lane
  and its chats, with a plain stopped computer (`hiddenMacInstance`): a wake,
  start or send answers `CLOUD_COMPUTER_UNAVAILABLE_SENTENCE`. When the
  switch reaches the account again, the lane is a Mac again and its next
  start continues from its drive.
- **Launch.** Only through the server launcher (`os: "mac"`): the bare machine
  launch and `POST /cloud/instances` refuse a Mac (`mac_unsupported`).
- **Lifecycle.** A start asks NoMac for the label `adem:<id>` with its drive
  (`reuse`, `require_drive`, the template drive `mac_template_drive_<channel>`
  for a first start). A full NoMac queue holds the start (`mac_state =
  'queued'`, an hour at most, retried by the tick). A ready Mac is booted once
  per session by a NoMac job running `~/drive/.daex/boot.sh` with the join
  code worked out again from the launch; three failed boots stop the Mac and
  fail its launch with what to do. A client's read answers with the Mac's last state
  and writes none: only the tick and the webhook move a Mac to running and
  start its charge. Whoever polls, one client read of a Mac in 10 s asks
  NoMac (`mac_read_at`), for 1.5 s at most (NoMac takes seconds at the moment
  a Mac turns ready); it starts a boot that is due after its answer
  (`waitUntil`, 20 s), and the tick or the webhook finishes it. The tick also extends a session near
  its time limit, and stops NoMac sessions no row holds. Webhooks (`mac.*`,
  `drive.*`) re-read the Mac rather than trust the delivery. A channel with
  no template drive uses stable's; with none at all, no Mac is made or
  started (NoMac copies a template only into a new drive).
- **Test Worker.** A test Worker (`MAC_DIRECTORY_URL`, label prefix
  `ademdev:`) gives its Mac's boot its own address and Clerk together with
  `ADE_ALLOW_DEVELOPMENT_CLERK=1` (`testWorkerAccountEnv`); without the
  override a release build ignores the address and joins production.
  Production sends none of them, so its Macs use the built-in production
  server.
- **Money.** 500 thousandths a minute (`MAC_MILLI_PER_MINUTE`,
  `multiplier_milli = 30000`), by the whole minute (`stretchChargeEnd`); only
  `running` meters. Under Pricing v3 a Mac is a computer for the ad price:
  400 a minute with ads at the default 20% (`computerRatesMilli`), moved by
  the same `rateMoveStatements`; a move inside a minute charges the whole
  minutes so far at the old price and the minute begun at the new one. The
  catalog's `mac.adCreditMilliPerMinute` is sent only under Pricing v3, and
  `/public/pricing` says `mac: true` only while `mac_computers` is `all` in
  force (`macMode`). The drive is the
  Mac's (no plan disk). A kept drive unused for 25 days gets a short upkeep
  session (DAEX pays). The owner report carries Mac minutes, drive saves and
  upkeep.
- **Delete while the drive saves.** NoMac refuses a label's delete while a
  session of the label shuts down (`label_in_use`) or the drive saves
  (`label_busy`, `drive_saving`), and a 5xx, 429 or timeout is a wait too
  (`macLabelDeleteError`). Any delete that meets a wait (the person's, an
  agent's, a launch's cancel, failed or timed-out launch, a Retry) marks the
  stopped Mac (`mac_delete_after_save_at`) and answers as deleted; the marked
  Mac holds no place on the account, is left out of the person's instance list
  and account read (reported with `deletedInstanceIds`), cannot start, gets no
  upkeep, and the launch sweep (`deleteOwedComputers`) deletes it and its
  drive once NoMac lets it go. A person's delete that keeps no lane runs its
  after-steps (backups, saved @ menus: `afterComputerDeleted`) there, once,
  never before the Mac is gone. Any other refusal is reported and answers
  `mac_delete_failed` ("DAEX Cloud couldn't delete the Mac. DAEX has been
  told. Try again later."), with nothing marked or deleted.
- **A stopped Mac's work check.** The delete's work check never starts a Mac:
  one that rested with every lane saved answers from its backups, and any
  other says it can't be checked without a start
  (`cloudRestingWorkState`), so the delete warns and offers Delete anyway,
  with no push. A session DAEX stopped itself (`mac_stopped_session_id`,
  written with the stop) never reads as a failed start, whenever NoMac
  reports its end.
- **Updates and the screen.** Each session's start brings a Mac's DAEX to
  its channel's newest build before the brain starts (forward only, bounded,
  `ADE_MIN_VERSION` as the floor), and grants the brain Screen Recording and
  Accessibility, so `daex screen` drives the Mac's own screen (including real
  pointer input and `daex screen hover` without a user approval card, while
  still respecting viewer takeovers). A stop keeps `~/drive` (repositories,
  chats, build caches); Simulator devices on `/` do not survive a stop, and
  `cloudMacDriveCare` cleans both Xcode's DerivedData and DAEX's per-worktree
  `ios-simulator/DerivedData` under `~/drive/src/`. A brain of a
  later release brings an older drive's scripts to its own. Details:
  `infra/ade-cloud-mac/README.md`.
- **Commands and `--machine` calls.** A Mac takes minutes to start, longer
  than a command waits, so `POST .../exec` never starts one (`macExecRefusal`):
  a Mac that isn't running answers `409 try_again` ("…so nothing was run")
  with nothing started or billed. A client that needs to run something
  (Push all, a lane's Keep for later) starts it and waits up to 6 minutes for
  `running` first (`waitForStartedMac`); a failed read or a state from before
  that start reads again, and only a failed start ends the wait early; when
  no read answers in all that time, it says the Mac's state couldn't be read,
  not that it is still starting. The
  app's wait for the whole run derives from the same parts
  (`CLOUD_WOKEN_PUSH_WORK_MS`). A `daex … --machine` call waits the
  same 6 minutes for a Mac to come online (a Linux computer: 60 s), prints its
  progress, and on timeout says DAEX started it and nothing was run there; the
  CLI waits the start request and that wait on top of the command's own budget
  (`machineCallOuterBudgetMs`, from `CLOUD_WAKE_START_MS`). Only a command that does work starts a
  computer, and then its lookups may too (the lane a `chat create` starts in:
  `commandStartsComputer`); a read on one at rest answers that it is asleep,
  and `--no-wake` never starts one. That start sends
  `cause: "machine_call"`, so the power log names the call, not the person's
  Start. In the app, a write a window made (a person's act) or a person's
  message starts it as `user`; a write DAEX or an agent made through the
  app's connection sends `machine_call` too. Every surface that waits for a
  woken computer reads its kind's wait from `wokenMachineConnectWaitMs`
  (the phone: `cloudWakeWait`). A write whose answer was lost before a wake
  keeps that unknown outcome if the reconnect times out; only a wait before
  anything was sent says nothing ran.
- **Not on a Mac.** Resize, disk grow, copy, move, update, backups, public
  ports, signed URLs, auto-sleep settings: `409 mac_unsupported` with the
  sentence in `CLOUD_MAC_UNSUPPORTED_SENTENCES`.
- **Its screen, from outside the VM.** `POST /cloud/instances/:id/mac-view`
  (`viewMac`, `CloudMacViewRequest` / `CloudMacViewLink`) answers NoMac's own
  viewer page for a running Mac, ready to embed (`embed=1`), watch only unless
  `control: true`, and signed for the account (`#visitor=<jwt>`) when
  `NOMAC_EMBED_SECRET` is set, so a copied link opens nothing. It never starts
  a Mac: one that is starting, stopped or not a Mac answers `409
  mac_not_running` / `not_a_mac` with `CLOUD_MAC_VIEW_*_SENTENCE`. It is an
  account call (no pin, no wake): the desktop asks through
  `window.ade.cloud.macView` (main's `cloudMachines.macView`), the web client
  through the `macView` account call (`accountCalls.ts`), the phone through
  `CloudServerClient.macView`. A 404 (an older server) reads as no link, and
  the Mac Desktop pane keeps its own video ([Mac Desktop](../mac-desktop/README.md#the-pane)).
- **Waiting for the drive's last save.** A start NoMac holds because the
  drive still saves (`drive_saving`, `label_busy`) is queued with
  `MAC_DRIVE_SAVING_MARK`; the Mac's state says
  `CLOUD_MAC_DRIVE_SAVING_SENTENCE` ("Finishing saving your Mac's drive…",
  with the minutes left when NoMac gave them) and carries `driveSaving:
  { secondsLeft }`.
- **What each computer used.** `GET /cloud/instances` carries each
  computer's spend this period (`usedMilli` in the server's units, `usedCredits`
  as the reading app shows credits; `cloudMachineOfInstance` keeps both). The
  chat header's cloud menu (`cloudLaneStatus.ts`) lists it under Details as
  "Used this period: …", and for a Mac whose drive holds more than 10 GB and
  isn't filling, the quiet slow-start hint (`cloudMacDriveSlowWakeHint`) sits
  under the drive line there too.
- **Clients.** With no catalog `mac`, no client shows a Mac. Desktop and web
  word it in `shared/cloudMac.ts`; the phone in `CloudMacWords` and
  `CloudMacPhase` (`CloudPhoneFormat.swift`). Each client hides what the
  instance's `unsupported` lists, and shows the catalog's provider refusal
  (`providers`) before a start. A person picks Linux or Mac for a new lane;
  the saved `cloudDefaultOs` (synced account setting) applies only to a
  person's own picks on desktop and web. Agents, DAEX MCP, automations and
  `daex` without `--os mac` start Linux, and an agent's Mac start needs the
  person's yes, unless the person said yes to "May they start a Mac?"
  (`CloudAgentLimits.allowMacStart`, below). A kept Mac lane continues on a Mac. Settings' Mac pieces are
  their own components (`CloudMacRowNote`, `CloudMacExplainer`,
  `CloudMacSizeCard`, `CloudMacRateRow`), each fact in one of them.
- **Known limit.** The phone doesn't read the synced `cloudDefaultOs`: its
  pick starts on Linux each time, until that setting reaches iOS.

## Access

`getCloudProvider` returns DAEX Cloud for a signed-in account (the bearer is the
account token; no client holds a provider key). `/cloud/access` answers
`{ enabled: true }` or, for a blocked account, `{ enabled: false, readOnly:
true, reason }`; read at most every 10 minutes. A dev build reaches a local
server with `ADE_ACCOUNT_DIRECTORY_URL`.

## Surfaces

- **Settings › DAEX Cloud** (`CloudDashboard.tsx`): credits and computers against
  the plan, disk, 80/95% and out-of-credits banners, computers due for deletion,
  every lane (city or list) with What uses the disk / Change size / Keep the lane
  and free its computer / Delete, plans and billing (Stripe portal), sizes,
  invites, sign-ins, agent limits, Free up space, saved lane work. Disk and
  "work not on GitHub" come from each computer's idle report, so the dashboard
  wakes nothing.
- **Web**: the same page; with no computer online it reads `GET /cloud/account`
  and `GET /cloud/instances` with the browser's token
  (`webclient/adapter/cloud.ts`). Billing goes straight to the server.
- **New lane on DAEX Cloud**: a chat launch with a `cloud` target makes one
  computer for one lane, then hands the launch to that computer's brain. See
  [Chat › DAEX Cloud lanes](../chat/README.md#daex-cloud-lanes).
- **The composer**: one DAEX Cloud row in "Run on"; a size button (default
  `cloudDefaultTier`, Small). A size pick there, or in the new lane dialog,
  saves `cloudDefaultTier`, as the Linux | Mac pick saves `cloudDefaultOs`; a
  Linear batch and a deleted computer's banner keep their own pick. Send turns
  off when the account is out of credits,
  at its computer limit, or the disk is full.
- **A cloud lane's chat, CLI session or shell**: one cloud button in the
  header (`CloudLaneHeaderButton.tsx`) showing asleep/waking/awake, with the
  status menu, Wake, Keep, Change size, Sleep and Delete lane. It is account
  level, so it works from any machine. A CLI or shell header mounts it through
  `SessionCloudLaneButton`, scoped to the Work row's pin so Wake connects the
  session's machine. The phone's chat header and terminal screen show
  `CloudLaneHeaderStateButton` and its status sheet
  (`CloudLaneStatusSheet.swift`, wording in `CloudLaneStatusModel.swift`).
- **CLI**: `daex cloud` (`daex help cloud`), `daex chat create --machine cloud`.
- **Phone**: the `cloud.read` / `cloud.write` sync commands.
- `BringYourOwnCloudCard.tsx` is layout only behind
  `BRING_YOUR_OWN_CLOUD_ENABLED`; nothing uses it.

## DAEX Cloud with no computer of your own

### What a person reads with no computer awake

| What | Server module |
|---|---|
| Saved chats (and their cited proof pictures) | `chats.ts` |
| CLI and shell copies (shells keep 5,000 lines) | `sessionCopies.ts` |
| Git summaries at rest | `gitSummaries.ts` |
| The `@` menu at rest (rows and file names, migration `0071`) | `mentionSnapshots.ts` |
| Lane backups (work not on GitHub) | `laneBackups.ts` |
| Project overview | `projectOverview.ts` |
| Account lane index (mentions only) | `accountLanes/routes.ts` |
| Model favorites | `accountModelFavorites/routes.ts` |
| CTO account copy | `ctoCopy.ts` |
| Automations homed on DAEX Cloud | `automations.ts` |
| Linear and Jira with the account's sign-in | `integrations.ts` |
| Limits, secret names, plan, credits | `limits.ts`, `accountSecrets.ts` |
| Files and history | none: clients read GitHub at the lane's branch |

- Each copy is sealed with the account's key (`seal.ts`); only the account's
  computers write, every read checks the owner.
- A chat is marked for its copy when its first turn starts, so one whose first
  turn still waits on the person has a copy too.
- The computer writes copies before it rests (`cloudRestSave.ts`: idle step,
  `daex cloud prepare-stop`, `daex cloud save-for-rest`), redacted, skipping
  unchanged ones. Provider history in capsules is redacted string by string so
  the provider still resumes (opaque fields such as thinking signatures stay).
  Moves between the person's own computers are not redacted.
- **Proof in a saved chat** (`cloudProofSave.ts`): cited pictures go as WebP
  (≤2,000 px), videos as one still; at most 40 a save. Stored beside the chat
  (`/cloud/chats/:machine/:chat/proof/:artifact`), pictures only, ≤3 MB, 60 per
  chat. A picture quoted from another chat is read from that chat's copy
  (same account and project). Clients show it instead of "asleep" without waking; a video offers
  **Wake to play**.
- **Settle with no computer** (`POST /cloud/chats/:machine/settle`): a resting
  or deleted computer's saved chats settle or unsettle on the server
  (`cloud_chat_copies.settled_at`, migration `0104`), so desktop, web and the
  phone file them under Settled without dialing or waking anything. The server
  answers the ids it changed; a client files only those. When the computer
  wakes, it applies those settles to its own sessions at boot and sends a local
  settle with its next saved row, so the choice is not lost or overwritten. A
  saved copy older than the settle column is treated as untouched on that first
  boot, so a local choice made before the update is never cleared.

### Send to an asleep or deleted computer (the message queue)

1. The client sends `POST /cloud/chats/:machineKey/:chatId/messages` with
   `messageId` = its `clientSendId` (a CLI session id works too; shells take no
   messages).
2. The server runs the wake checks first (a refusal stores nothing), stores the
   sealed message, answers at once, wakes the computer and runs
   `daex cloud messages drain` there. A repeated id changes nothing.
3. The computer claims each message with one conditional update and sends it
   with `clientSendId = messageId`. Each message goes once.

- `settings` (model, preset, effort, fast) picked while resting travel sealed
  with the message and are applied with `updateSession` before the send.
  `settings.controls` carries the agent's controls (access level, approval
  policy, sandbox, interaction mode, Cursor values), so a model or access pick
  never wakes the computer on its own. The client sets
  `controlsRequired` when the picks change the chat's access level
  (`picksChangeAccessLevel`). A model switch alone keeps the level, and so
  does a pick of the same level. Such a message runs only where the controls
  were applied:
  - **Send:** the server refuses with `409 update_needed`, before any wake
    check, when the computer's last boot report lacks `chat_controls`. The
    client then wakes it and sends directly. With no boot report yet, or a
    message held for a move, the drain decides.
  - **Drain:** a computer that reads without `chat_controls` in
    `x-ade-computer-features` (an image rolled back) never lists or claims the
    message. It fails with a sentence.
  - **Computer gone:** a continue launch needs a computer on the new image that
    reported `chat_controls`. It also refuses one while a launch runs (its
    later messages carry no settings). Both answer `409 controls_need_computer`.
  - **Apply:** the computer fails the message when `updateSession` refuses
    the controls (`applyPickedChatSettings`).
  - **Older server:** the answer has no `controlsKept: true`, so the client
    takes the message back (`tookBackForDroppedControls`) and sends directly.
- Deploy order: the account server first, then images. An older server or
  image only makes these sends go direct.
- `DELETE` takes a queued message back (409 `message_taken` once claimed). An
  unsent message fails after 24 h.
- Messages with files or thread comments are not queued; the client wakes the
  computer and sends directly.
- **During a move** (`moves.ts`) the server holds the lane's messages
  (`wake.state: "moving"`) and hands them to the new computer at `register`; a
  message the old computer had claimed ends failed ("check the chat"), never
  sent twice. The old computer, marked with `$ADE_HOME/cloud/moving.json`,
  refuses turn starts from other devices with `computer_moving`
  (`REMOTE_TURN_STARTS` in `cloudMoveMark.ts`), and clients then queue. After a
  move, sends to the old address reach the new computer (`moveMessageRouteOf`,
  up to 4 moves deep). A failed or cancelled move gives messages back.
- Clients draw held messages as the person's own bubbles
  (`cloudQueuedMessageEnvelope`, `CloudQueuedMessages.tsx`) until the transcript
  shows the same `clientSendId`; only failures and sign-in waits say so.

### Continue a chat whose computer is gone (fork-continue)

A send to a chat whose computer was deleted starts a server launch with
`continueChat { machineKey, chatId, kind }` on the same lane and branch; the chat
continues in the same row. Claude, Codex and OpenCode chats and Claude Code and
Codex CLIs restore a native capsule (`forkCapsules.ts`); other providers replay
the saved transcript. The new computer moves the saved copy to its machine key
(`POST /cloud/chats/:m/:c/move`, `/cloud/sessions/:m/:s/move`). One continue
launch per lane and chat (`cloud_launches_continue`); a second send joins it.
Brain side: [cross-machine session handoff](../sync-and-multi-device/cross-machine-session-handoff.md#continue-on-a-new-daex-cloud-computer).

### A new chat with nothing signed in

A new chat bound for DAEX Cloud takes its free default from the account, never
from a computer (one may not exist yet, and a read never wakes one). The rule
is `cloudChatFreeDefaultModelId` in `apps/desktop/src/shared/freeModels.ts`
(iOS: `workCloudFreeDefaultModelId`).

- **Nothing signed in** means no sign-in that reaches DAEX Cloud (carried, with
  its DAEX Cloud switch on), no saved DAEX Cloud key and no Claude pass. One
  rule, `cloudNothingSignedIn` over `CloudSignInFacts` (iOS:
  `workCloudNothingSignedIn` over `WorkCloudSignInFacts`), with one adapter per
  source. The desktop reads the facts from the account read its DAEX Cloud
  sign-in check already makes (`cloudSignInFactsOfAccount`), while the draft
  is bound for DAEX Cloud, on any model, and again on each sign-in change
  event; the answer is dropped when the draft stops being bound there or the
  account changes. ADE Web reads `GET /cloud/sign-ins` once for each fresh
  DAEX Cloud draft and account (`cloudSignInFactsOfSignIns`, the read
  `useAdeCloudDraft.ts` makes for Antigravity), kept for that draft only. The
  phone reads the same route with the model list, again each time the new
  chat screen opens, and takes the answer of its keys screen's read, save or
  removal. That route's `carriedOn` (from the account setting
  `providerLogins.cloud`) says which carried sign-ins reach DAEX Cloud; a
  server without it reads every carried sign-in as on. Not known (a read
  missing or failed, DAEX Cloud sign-ins switched off) keeps today's default.
- **The model** is the first DAEX Free Model DAEX Cloud lists while the account
  state's `freeModels` are available, not locked, not paused and not answered
  `declined` (a yes, or no answer yet); otherwise OpenCode Zen's free model
  (`zenFreeDefaultModelId`: the manifest's `defaults.free`, else Big Pickle;
  the phone has no manifest list and prefers Big Pickle).
- **The yes is asked at the first message.** When a person sends the first
  message of a new DAEX Cloud chat on a DAEX Free Model, the account state
  lists them as available and not locked, and `freeModels.consent` is not
  `granted`, Send opens the existing consent sheet once (desktop and web:
  `confirmCloudFreeModelSend` in `useFreeModelsDraft`, called from
  `AgentChatPane`'s cloud send; iPhone: `workCloudFreeModelsAsk` from
  `submitOnCloud`). Otherwise the send goes on as it is. A yes is saved, then the
  message goes. A no is saved, the draft moves to the Zen model the rule
  picks, and the same message goes on it with no second press (no Zen model
  listed: nothing is sent). Closing the sheet sends nothing and keeps the
  composer as it was; a save that fails keeps the sheet open with its error.
  A second press while the sheet is open does nothing, and a model the
  picker already asked for (a yes) is not asked again.
- A model picked by hand, a restored draft, CLI mode, a parallel set and a
  subagent keep their model. The pick is not remembered as a launch default.
- Only the composer does this. A launch from an automation, an outside agent
  or the CLI runs the model it names, and never sees the sheet; neither do a
  queued message or a saved chat that is continued.

### Refusals and what is not built

Every wake, start, send and create refusal is `{ code, message }` from
`CLOUD_REFUSAL_CODES`. A browser can never read the vault. Not built: web push,
and moving a lane or chat onto DAEX Cloud.

## Plans, credits and sizes

The server's `plans.ts` holds the rules and `GET /cloud/account` sends them in
`catalog` (`cloudCatalogOf` fills gaps from an older server). A credit is a
Medium-hour; the person sees credits.

| Plan | Price | Credits a month | Computers | Extra credits | Outside agents (DAEX MCP) |
|---|---|---|---|---|---|
| Free | $0 | 50 | 2 | none: work stops | no |
| Plus | $5 | 100 | 3 | 4¢ | yes |
| Pro | $20 | 600 | 10 | 4¢ | yes |
| Max | $50 | 2,000 | 20 | 4¢ | yes |

- **Sizes** (`catalog.sizes`): Small (2 vCPU / 4 GB, uses no credits, disk ≤12
  GB), Medium (4/8, 1×, 20 GB), Large (4/8 full, 2.5×, 50 GB), X-Large (4/16
  full, 4×, 100 GB). The DAEX Cloud iPhone draws one credit a minute,
  charged by the second (`credits.ts`, `phones.ts`); the Mac stays by the whole minute. Pricing v3 changes the shown scale and these
  rates: [the ad price](#the-ad-price-pricing-v3-behind-a-switch).
- **Disk is per computer** up to its size's `diskMaxGb` (`disk_limit`,
  `tier_limit`); no extra disk is sold.
- **Computer limit** counts every computer, asleep or not; at the limit, 403
  `computer_limit` with `CloudComputerLimitDetail` (least recently used lanes,
  the next plan). The count is inside `reserveComputer`'s conditional insert.
- **Out of credits**: only sizes that use credits are refused (402
  `out_of_hours`) or stopped; Small keeps working. An account refused the free
  plan runs nothing.
- **Outside agents on Free**: a DAEX MCP start answers 403
  `outside_agent_free_plan`.
- **Awake cap** (hidden): about 25 awake computers (`AWAKE_COMPUTER_CAP`); a wake
  waits 12 s for room, then 429 `too_many_awake`.
- **Changing plans**: up applies now; down applies at period end and is never
  refused (over the cheaper plan's computers, the answer carries `cleanup`).
  Both via `POST /cloud/billing/checkout`. Extra credits are one Stripe metered
  price per plan, added when the person first turns them on.
- **DAEX Cloud iPhone** access is behind `CLOUD_PHONE_ACCESS` (`beta`: only added
  testers, including emails that sign up later).
- `past_due` follows Free's rules for credits and outside agents but keeps its
  computers and limit.
- A deleted computer leaves the machine list and is signed out of DAEX
  (`forgetMachineStatements`): its revocation is written with
  `reason = 'cloud_deleted'` and `sign_out = 1`, any forget marker goes, and
  the sign-in grants the server keeps for its key are queued for the minute
  cron to end at Clerk. A brain still running on a copy of its drive is told
  `signOut: true` and signs itself out. All of it is skipped while another
  live computer shares the key.
- A live DAEX Cloud computer has no **Remove from account** or **Forget** in
  any machine list (both answer `409 cloud_computer`, "This is a DAEX Cloud
  computer. Delete it to remove it from your account."); **Delete computer**
  is the way off the account. A client never needs Remove after a delete:
  the server already did it.

### A cheaper plan's limits

`planCleanup.ts`. DAEX never removes a computer on its own and there is no grace
period. A downgrade that leaves too many computers opens
`CloudPlanLimitsDialog.tsx`: clean up yourself, or let DAEX free the chosen
computers (with "Save each lane's work first", on by default; checked before
Stripe is asked). Outside DAEX (a portal cancel) nothing is deleted: the account
gets `over_plan_limits` on new computers, one email and a dashboard notice.
Freeing keeps the lane and chats (reason `plan_limit`).

### Idle cleanup

`idleCleanup.ts`, minute cron. Free: warning at 2 days idle, delete at 3. Paid:
warning at 7, delete at 10. Never sooner than the stored `idle_deletes_at` plus
the last email's gap; never for an account out of credits, or a computer awake,
moving, updating or with a booked wake. Use, credits back, a booked wake or
**Keep it** (`POST /cloud/instances/:id/keep`, no wake) restart the clock. A
computer is deleted only while it rests with every lane saved
(`saveBeforeDelete`, needs `backup_rest_at`); otherwise it is held with a reason
and re-read with a doubling wait. The lane stays (reason `idle_cleanup`) and the
next message makes a new computer. The warning lists ignored files that would be
lost (`cloudIgnoredFiles.ts`).

A held computer's notice, lane band, cloud menu, Computer tab and email share
one word builder, `idleHeldWords` (`contract.ts`): what happened, the one
action that ends the hold, and "Why?". The server tags each entry with
`held.kind` (`idleHeldKindOf`, read from the stored reason with the product
name ignored, so a reason stored as "ADE …" still matches; no column). The
account read sends the reason with each sentence DAEX writes in today's words
(`idleHeldReasonNow`); a lane name, a path or an unknown sentence stays as
stored. **Delete
anyway** (desktop and web, never the email) is one confirm, then
`DELETE /cloud/instances/:id` with `keepLane`: only the computer goes, the lane
and its chats stay, and nothing is checked, saved, pushed or woken. A held
computer with no lane gets a plain delete that keeps its saved chats (the
server refuses `keepLane` there with `no_lane`).

### Lane backups at rest

Server `laneBackups.ts`, computer `cloudLaneBackup.ts`. Before every rest, each
lane's work GitHub lacks (unpushed commits plus a snapshot of uncommitted work in
a private index) is saved as a `git bundle` (exact restore) and a binary patch
(download). Nothing is pushed. "What GitHub has" is read with `git ls-remote`
(`readGithubBase`), not local `origin/*`.

- After each save, `POST /cloud/backups/report` names every lane; it is `current`
  only when every lane is clean or saved. The sleep request names the report,
  then `backup_rest_at` is set; any start clears it.
- Every cleanup uses `saveBeforeDelete`. Non-idle cleanups first run
  `prepare-stop --for-delete`, which freezes new turns and terminals
  (`cloudDeleteFreeze.ts`) so nothing is written after the save.
- **Restore**: a lane launch applies the newest backup (`applyHandoffGitBundle`)
  unless the lane has its own diverging work.
- **Get this lane's work** (`CloudLaneSavedWork.tsx`): download the patch, or on
  desktop open it as a new `ade-saved/...` branch.
- **What people are told**: backups are always on, with no switch. The **Saved
  lane work** card in Settings › DAEX Cloud (desktop and web) always shows,
  with or without saved work, and says what is saved, that ignored files are
  not, where it is kept and that DAEX's servers can open it, the caps, how long
  it stays, and to push to GitHub. The words are `CLOUD_BACKUP_ABOUT_SENTENCES`
  (`contract.ts`), which the website's `/security` page also uses; change them
  with the code they describe.
- Sealed with the account key (encryption at rest, not end to end). Git LFS and
  submodule changes can't travel (that lane fails its backup and the computer is
  kept). Caps: 50 MB a lane, 1 GB an account.

### Disk grows

A disk only grows (`resize` with `disk`): by itself near full while idle
(`cloudDiskGrow.ts`), from the Android pane (a first emulator needs ~7.2 GB;
`androidDiskGuard.ts`), or by an agent (`daex cloud resize --free <GB>`,
`cloud.grow_disk`, fit by `cloudDiskGrowFit`). Inside the size's maximum it needs
no card; past it the server refuses (`tier_limit`). Disks grow in 4 GB steps
from a 4 GB start, so a maximum off that ladder (Large's 50 GB) tops out at the
last whole step (48): a `--disk` at or under the maximum stops there and says
why, while a `--free` that needs more than it is refused. The grow restarts the
computer at idle; chats continue after it (cause `disk_grow`). Chat cards come
from `shared/cloudDiskGrowCard.ts`.

### Sponsored cards and the Index (Free, behind a switch)

Free is ad-supported through Gravity. The account server decides everything and
holds the partner key (`GRAVITY_API_KEY`): switches `gravity_ads` (`off`,
`testers`, `all`) and `gravity_live`, the plan, the country
(`GRAVITY_COUNTRIES`), the account's consent (`cloud_sponsored_consent`, one per
account) and that the chat runs on the account's own live DAEX Cloud computer.
A chat on the person's own machine gets a reply's card only as a DAEX Free
Models chat or, under Pricing v3, one that holds the account's cloud iPhone;
with ads on and the notice shown, it may also show a routed card for a lane it
made on DAEX Cloud (below), and that card's request, made only once a card
is owed, sends Gravity that chat's last message and reply.

- Formats (`gravity_format`: `below_reply`, `above_prompt`, `inline`, or `split`
  for an A/B test); placements `ade-<surface>-<format>`; at most one card per
  turn, claimed on the server before asking Gravity.
- **When it is asked** (`gravity.ts` `handleAd`): desktop and web ask when the
  turn's message appears (`phase: "send"`, under the turn's id as its first
  message carries it; a message sent during the turn shares it), in parallel
  with the model, while the window and the chat's pane are visible, wherever
  the chat is scrolled and whatever card holds the window's one place. The
  server asks Gravity then and keeps the answer; the client draws nothing of
  it, so a card it got draws only through the reply's end's ask, while that
  place is on screen and free, and sends its view link only once seen. At
  the reply's end the client asks once more under the same id, as older
  apps do, with the turn's text: every rule is checked again, that ask
  counts the ad price proof and delivers the notice,
  and it reads the kept answer. An ask with no text is answered no card and
  is no proof and no notice. When the send's request got no card (it had
  only the message), the reply's end asks Gravity once more, for its own
  placement, with the request and the reply, under one claim so several
  screens make one request, and never a third. The reply's end takes that
  claim itself when it lost the first claim to the send's ask, or found a
  first claim gone stale. After the send's answered no card, that second
  request is no new card event (no Free Models meter reset); one that takes
  over a stale first claim stands in for the turn's card request (its one
  event, a reset in a Free Models chat). Neither is a new proof, and both
  have their own daily count
  (`ad_retry` 60, `fm_ad_retry` 200 in Free Models chats: half the first
  requests', so the first requests' limits are as before and both together
  stay under one and a half times them); with that count used up, or
  Gravity down, the send's no card is the turn's. A card once kept is never
  replaced, and shows once, on whichever surface's reply's-end ask reaches it
  first (`markTurnShown`, one statement on the row's `shown_by`): the
  desktop sent, the person reads the reply on the iPhone, and the iPhone shows
  the desktop's card (in the same format only, without Gravity's design, which
  was drawn for the desktop's renderer; its tracked links count for the
  desktop's placement). The desktop then gets no card for that reply, and the
  other way round. No request, proof or meter reset comes of it: the reading
  ask was already a card request that read the kept answer. A row kept before
  `shown_by` (null), and a timed or routed card, show on their own placement
  only. A request still out when the
  reply's end asks is waited for, once per ask and from its start: every ask
  is answered within 8 s (the apps wait 10 s), and makes a request of its own
  only with 6.5 s still left (4 s for Gravity's answer, 1.5 s for the icon, a
  second for the writes). Still out, it answers `unavailable`, which the apps
  ask again on at the next look. A request whose claim was taken over (it
  outlived the 15 s after which a claim counts as dead) never saves its late
  answer and returns the turn's. Only the reply's end's answer draws. A turn
  whose first message carries no id (Codex's first message of a turn, before
  the app server names it) is asked for only at its end. A failed or stopped
  turn asks nothing at its end: its send's request, if one went, is never
  shown and proves nothing (a Free Models `no_cards` refusal still asks, and
  reads the kept answer). The iPhone app and older desktop builds ask only at
  the reply's end, as before, with three differences: two screens asking at
  once now wait for the one request's answer, a request still out answers
  `unavailable` instead of no card, and a claim left by a request that died
  may be taken once more.
- **Timed and routed cards** (`sponsoredCards.ts`, each behind its own setting:
  `gravity_timed_cards`, `gravity_routed_cards`, `off`/`testers`/`all`, default
  `off`, both held under the deploy switch `GRAVITY_CARDS`, where unset is
  `off`). With both off every answer and every row is as before them: the
  account read leaves `sponsoredCards` out (and reads no tester row for it),
  both phases answer `off`, a turn id starting `timed:` or `routed:` is
  answered as any other, `/seen` writes what it wrote before, the reply's
  ask, its proof and the ask at the send are unchanged, and the owner's report
  counts the old kinds as before. The few answers that changed for every
  setting are fixes: a turn id under a row prefix (below), and the refusal
  sentence for a lane a chat's agent starts. Only an app that sends the
  Pricing v3 header, on an account Pricing v3 reaches, gets either: elsewhere
  a timed ask answers `off`, writes nothing, and the account read names no
  timed rule.
  - Timed (`phase: "timed"`): while a turn runs, one card docked above the
    prompt box, for that turn only. The ask names the running turn's id, and
    the server takes it only when that turn's own request is on record for
    this account and chat: the ask sent with the turn's message (`phase:
    "send"`, its turn row or its `ask:<turn>` mark), made in the last 12 hours
    (`TIMED_TURN_MS`), with no reply's-end proof of the turn yet, all read in
    the slot's claim itself. Otherwise `no_turn`, which the app asks again a
    minute later, 3 times at most in a turn. So one ask at the send opens its
    turn for timed cards for 12 hours, at most one per spacing; a send ask the
    day's limit refused opens it too. The turn id at the send is the app's
    word. The card backs only the targets that turn's request named (its
    computer, or the cloud iPhone it held), never one the timed ask adds; a
    chat that request named none for gets `not_cloud`, except a DAEX Free
    Models chat on the person's own machine, whose card only starts its meter
    over. Spacing, all by the server's clock and claimed in one statement:
    the owner setting `gravity_timed_minutes` (default 15) since the chat's
    last card request or counted proof (a message sent in the turn starts
    them again; marker rows never do) and since the turn's own `ask:<turn>`
    mark (so the first timed card waits its spacing from the send), at most
    one timed card per computer (or per the account's phone) every
    `gravity_timed_minutes` whatever chat asks, and the account's gap. Then
    the day's timed requests (the owner setting `gravity_card_daily`, default
    60, kind `card_request`); a refusal says when it works again
    (`retryInMs`: the spacing's end, or the next UTC midnight for `limit`,
    which keeps no slot, so the ask at midnight is never refused for it).
    Only a request that goes writes what it buys, each write tried twice: the
    proof for the named targets first, kind `reply`, under the slot's key,
    with the same window and 4-hour backing as a reply's proof, and only then
    a DAEX Free Models chat's meter start over (`fmr:timed:<ms>`, once per
    slot). A proof whose tries left no row gives the slot back, starts no
    meter over and answers `unavailable` with `proved: false`: the app asks
    again in a minute, and the reserved request that never went backs
    nothing. One whose row went in before its tries failed (or can't be read)
    keeps the slot and its request goes, so no proof stands without its
    request; the proof is written once more. The slot's key is the
    request's own, so a try that finds its row finishes the cut try's
    settle in the window that request names (a DAEX Free Models chat's
    own), before any meter start over, and never counts it twice. The
    app waits for its own ask at the turn's send to be answered before its
    first timed ask, and counts the minutes from the turn's own
    start, not from when the window opened. A turn no ask at its send was made for (the window
    hidden then, the iPhone app, an older app, an agent's own continuation)
    gets no timed card: an honest limit.
  - Routed (`phase: "routed"`): a chat whose agent started a lane on DAEX Cloud
    shows a card for that lane's computer. The link is the launch the server
    kept (`cloud_launches`, kept 7 days): `madeBy` with `agent: "chat"` naming
    the parent chat (the app's word: the server can't check which chat asked),
    a `session_id` (the lane's own chat, reported by the lane's launch), and a
    copy of that chat saved by the lane's own computer as a person's chat
    (also the app's word: the lane's computer reports it). The
    parent's own computer, a lane whose chat is the parent, and a computer
    holding a copy of the parent are never its lane. A launch an automation or
    DAEX MCP asked for is never a chat's. The lane must be awake, at two
    prices, with no full-price work, its own chat not on a screen (`/seen`),
    and its ad time ended or ending within the gap; the server picks at most
    one, the soonest to end. The app asks first with no text: the server
    answers `none_owed` (with when to ask again), `too_soon` or `limit` when
    the account's gap, the day's routed requests or (live ads only) the day's
    live ceiling would refuse a card now, or else `needs_text` naming the
    lane, and only then does the app send the parent chat's text (never the
    lane's). Then the account's gap (the owner setting
    `gravity_card_gap_minutes`, default 5 minutes after a card, 1
    minute after a request that showed none) and its own day's count (the
    owner setting `gravity_routed_daily`, default 96, kind `routed_request`;
    a `limit` keeps no slot). A request that goes writes the lane's proof
    first, before the partner is asked, tried twice, only while the lane's
    computer is still the account's, not deleted and awake (read in the
    insert), whatever the partner then answers (a card, no card, a failure):
    `proved` says it counted. A proof whose tries left no row, or whose row
    stands, is handled as a timed card's. That proof buys
    one window for that one lane and nothing more: it backs no message, clears
    no opening (`lastCardSql`, `backedSql`, `openingTimesSql` and
    `accountOpeningTimesSql` leave routed rows out, matched case-exact), and
    starts no meter over. It fails closed on where the parent runs: a
    computer the client names must be the account's own, not deleted, and have
    saved the parent's copy; a parent named on no computer must have no copy
    on any. Only the chats in the account read's `routed.parentChats` (those
    that made a lane on a computer the account still has, at most 20) ask,
    only while the window is visible, with ads on and the notice shown. A chat
    on the person's own machine watches only that list, not the account, until
    it is named there: it reads the account once when it mounts before any
    read in the window, and, only while the account names routed cards, once
    as each of its turns ends (at most one such read a minute). A parent on a
    new cloud computer that answers `not_cloud` is asked again each minute
    while its first turn runs and 2 minutes after it. A card owed 5 minutes
    takes the place even from the chat's own card on screen less than 2
    minutes.
  - Both: at most one timed or routed card per account every
    `gravity_card_gap_minutes` (an owner setting, default 5), across chats and
    devices; a person's recent input in the window (`gravity_active_minutes`,
    an owner setting, default 5) gates only the timed and routed asks, never
    the reply's ask, its proof or the ask at the send (the app's word, like
    the card's place on screen). The desktop listens for that input only
    while the account read names a timed or routed rule. Row prefixes are the
    server's: a turn id starting with one it writes (`ref:`, `ask:`, `rel:`,
    `fmr:`, `msg:`, `new:`, `cov:`) in any letter case gets `no_fill` on every
    ask path whatever the settings (before, `ask:…` at a reply's end was
    taken, a defect), and `/sent` stores every message under its own prefix.
    Keys `timed:<ms>` and `routed:<ms>` are refused the same way while either
    switch is on, and the server's queries match them case-exact.
    One card at a time per window: a routed card may take the place of the
    chat's own reply or timed card once that was on screen 2 minutes. Their
    fills and hides count as `card_fill` and `card_hide` in the owner's report,
    never in a reply's columns. A launch made by a chat's agent has no first
    message of a person behind it: it gets no first-message proof, and on Free
    at 0 credits it is refused with a sentence that says so. The iPhone app
    asks for neither yet.
- Gravity's own renderer is used when the client names one (`web1`, `psp1`); DAEX
  keeps placement, hide and link rules.
- **Index pick** (`daex cloud recommend --need "…"`): an agent on a DAEX Cloud
  computer asks for a service; refused for people, DAEX MCP, automations and
  subagents, and while nobody has the computer's chat open.
- Daily limits per account (120 ads, 400 in DAEX Free Models chats, 20
  searches, the second requests' own 60 / 200, timed cards' own
  `gravity_card_daily` (60) and routed cards' own `gravity_routed_daily`
  (96)), and an optional ceiling on live requests a day
  for every account together (`GRAVITY_DAILY_LIMIT`, ads and the Index; unset
  is none; test ads never count against it); all sponsored calls share a rate
  bucket (`sponsored`, 30 a minute per account), which only stops a loop.
  Viewer rows pruned after a day. iOS asks App Tracking Transparency once
  before the first card.
- **Small on Free** (before Pricing v3) needs cards: without a recent US look and a yes, Small costs
  half a credit an hour (`sponsoredSmall.ts`, `SMALL_NO_CARDS_RATE_MILLI`). A
  look is a turn's first ad request in the account's own DAEX Cloud chat
  (`noteCardRequest`, any answer, a no-fill too); an open chat or terminal
  (`/seen`), the US notice and a yes in Settings never count. A tripwire
  alerts the owner when looks come from DAEX Cloud's own network.
- Consent rules by law (`sponsoredConsent.ts`) are written once in
  [account-test-tool.md](account-test-tool.md#where-cards-start-on).

### The ad price (Pricing v3, behind a switch)

`adPrice.ts` (the price), `adProof.ts` (a message's proof), migrations
`0073_ad_price`, `0074_ad_price_outside`, `0075_phone_ad_minutes` and
`0077_first_proof_on_reservation`. Under Pricing v3 every plan can turn ads on, and
a computer or the DAEX Cloud iPhone used with ads costs less. All of it is behind
the setting `pricing_v3` (`off`, `testers`, `all`; held under the deploy var
`PRICING_V3`, unset is a hard off). At `off` no answer and no number changes.
`ad_discount_pct` (default 20) and `ad_window_minutes` (default 60) are owner
settings (`scripts/cloud-owner.mjs set ...`). The shared contract is the
"Pricing v3" section of `contract.ts`.

- **Rates** (`plans.ts`, `pricingV3Rates`): milli-credits stay as stored; the
  catalog adds `creditScale` 10 (one shown credit is 100 milli),
  `sizes[].adMultiplierMilli`, `phone` and `freeSmallMilli` (Free's Small full rate, for the Free plan card on any plan). Each ad rate is the full rate less
  the discount, rounded down to a whole shown credit (`adRateMilli`); shapes
  not in the size list round down too (`v3FullRateMilli`). The iPhone is 500
  milli a minute. Small on Free is 500 milli an hour full and free with ads
  while `gravity_ads` reaches the account; Small on a paid plan is free. At a
  discount of 0 both rates are equal and apps show one price.
- **Where ads are**: on to start in the US outside California; asked first in
  California, Canada, the UK and Australia; nowhere else. No ad before the
  account saw the notice (`notice_seen_at`, sent as `noticeSeen` on
  `PUT /cloud/sponsored/consent`; one answer on every device). On Free a yes
  given before Pricing v3 counts as the notice seen (`adsOnOf`): the account
  read, the price, a message's or a first message's proof and a reply's ad all
  follow it, on every app. `noticeSeen` stays false until the person answers,
  so the apps still show the notice once; a paid plan's yes waits for the
  notice. Where ads start on, ads are on from the first minute, before the
  notice is answered, on every plan (`adsOnHere`): only a no on record (even
  one run out) keeps them off. The account read's `ads.on`, a message's or a
  first message's proof and the price follow it. The first reply's ad request
  delivers the notice: it counts as its proof and gets no ad (`notice`), with
  nothing sent to Gravity and no card request kept, and the server marks the
  notice delivered (`ad_notice_shown_at`, migration `0084_ad_notice_shown`;
  the read's `noticeDue` turns false). From the next reply ads show, as after
  a yes, with no hashed email; the agent Index and `/seen` still wait for a
  real yes. Before the notice is delivered, proofs count for 24 hours from the
  account's first counted one (`ad_first_proof_at`, `UNANSWERED_PROOF_MS`),
  so an app that never asks for an ad can't keep the price with ads; past
  that, `ads.on` is false and the price full until a reply delivers it. A
  reply on the account's cloud computer, or in a chat on the person's own
  computer that holds the cloud iPhone, delivers it (a DAEX Free Models
  chat's ad request does not). "Turn off ads" is the full price at once. Each request is judged where it comes from: from California
  or another ask-first place, or with Global Privacy Control, no proof counts
  without a yes and the notice seen, while a window opened elsewhere runs to
  its end, as for a notice's yes. Only an app that sends `X-ADE-Pricing: 3`
  gets this; an older app keeps `adsOnOf`. The credits emails and a
  launch's stop sentence have no request: "ads on" for them is a yes with the
  notice seen, or a delivered notice with no no since. An `out_of_hours`
  refusal to a header app is worded for its request's place, both ways, and where there are no ads it names only the paid ways (`wayOutHere`).
  Answers have
  their own rate bucket (`sponsored_consent`, 20 an hour per account), since
  each one moves the account's prices.
- **What makes a minute cost the ad price** (`decidePrice`, in this order):
  ads off (and no live DAEX Free Models proof) is full; full-price work is
  full; otherwise a proof inside the window is the ad price, and no proof is
  full (`not_in_use`, or `unverified` after a request that did not count).
- **Proofs** come from an app a person uses, never from the cloud computer: a
  finished reply's ad request (`POST /cloud/sponsored/ad` at the reply's end
  with the turn's text, counted when no ad fills too, once the ask is a card
  request; the ask sent with the message, `phase: "send"`, is never one: it
  leaves a mark, `ask:<turn>`, that backs its computer's messages and moves no
  window, for a brand-new chat no computer saved yet too (the account's own
  computer it names); an ask that reads the turn's kept answer leaves no mark.
  Desktop and web send it under the id the turn's reply ends with: the one
  its first message carries, or for Codex, whose message carries none, the
  one its app server names when it starts the turn, `sentTurn`; every chat
  provider sends it on every turn; a CLI session sends none and holds the
  full price) and a sent message (`POST /cloud/sponsored/sent`). Each restarts
  that computer's (or iPhone's, through `phoneId`) window. One (account, chat,
  turn or message) counts once on any number of devices (`cloud_ad_proofs`), and
  only for the caller's own computer. A DAEX Free Models chat's ad request
  names its chat's computer and held iPhone like any chat's (desktop and web
  `SponsoredReplySlot`, phone `WorkSponsoredCards`); on the person's own
  computer both are null. Apps send `/sent` only while the account
  state has `pricing`; a caller Pricing v3 does not reach gets a cheap 404.
  A chat holds the iPhone when the brain that drives it names that chat
  (`cloud_phone.getStatus.chatSessionId`: the chat that started it, or the
  chat of its latest call). Desktop and web read that from a phone read alone,
  never from an account read that may predate the phone, and the chat reads
  the phone once at each turn end (only for an account with the phone, also
  on the tab's own machine), so the message sent right after a start names
  it.
  `/sent` has its own rate bucket (`sponsored_sent`, 60 a minute).
- **A person's start is use** (`POST /cloud/sponsored/started`,
  `handleStarted` in `adProof.ts`): an app sends it just before a person's
  own Start, Wake or Try again on one of the account's cloud computers, so
  the computer has the price with ads from its first billed minute, not from
  its first message. Body `{ instanceId, startId }` (a fresh id per press).
  The server decides all of it: the same gate as `/sent` (ads on, a country
  with ads, Global Privacy Control, the account's own cloud networks count
  nothing and are noted), the account's own computer, and a computer that has
  been awake past a short grace answers `awake` (a start of a running computer
  proves nothing). It counts by the message rule above (`countAdProof`, chat
  `start:<instanceId>`, message `start.<startId>`: backed, covered or opening
  a window, the same room and day caps) and opens the full window. A `/sent`
  can never name a `start.` id. Own rate bucket (`sponsored_started`). It
  reads Pricing v3 fresh and answers 404 where Pricing v3 does not reach. The
  owner's day count shows it as `start:<product>`. Only explicit buttons send
  it: desktop and web through a trusted-renderer IPC (`ade.cloud.sponsoredStarted`,
  `noteCloudPersonStart`: the chat's Wake and Try again, the lane header's
  Wake now and Start the Mac, a machine card's or row's Wake and Start, a
  resting lane's Wake to run, a proof's Wake, a tool's Start or Wake, the
  CTO's Wake), the iPhone from the same buttons (`cloudNotePersonStart`).
  Each waits at most 1.5 s for the answer and never blocks or fails the
  start. Never sent: a list or chat open that wakes, a tool that wakes on
  open, Wake and move, the CLI's `daex cloud wake`, an agent, an automation,
  an outside agent, a webhook. It is not a runtime action, so no agent shell
  or MCP client reaches it. An older app sends none, and its start keeps the
  full price until the first message. A Mac queued longer than the window
  starts at the full price until its first message.
- **Bounds on a message's proof** (`adProof.ts`, `adPrice.ts`
  `countAdProof`; a proof is the app's word, since the server never sees a
  cloud chat's messages). `/ad` needs a saved copy on that computer and the
  turn's text; its turn id is the app's word too, but each reply's proof has
  a card request behind it: it is written only once the ask reached Gravity's
  request for its turn, read the kept answer of a request that went, or was
  refused by the account's day of requests (120, 400 in DAEX Free Models
  chats), and such refusals count only a day's requests' worth
  (`DAILY_LIMITED`). An ask that asks nothing (no text, or no time left after
  waiting for another request) proves nothing. A card request for a computer
  (or the account's iPhone) is a reply's proof there or the mark of the ask
  sent with a turn's message there. A message's proof (`/sent`, a message
  that wakes a computer, and a new computer's first message) is judged on each
  computer and iPhone it names, in this order:
  - **backed**: that computer (or the iPhone, all its sessions as one) had a
    card request of its own in the last 4 hours (`CARD_BACKS_MS`). It counts,
    with no room needed, as a saved chat's message (`msg:`, the whole window,
    no cap for a chat no computer saved yet): steering a long turn, a brand-new
    chat's first turn, a person who saw a reply lately.
  - **covered**: a proof that covers (a reply's, or a message's that was
    backed or opened a window) was counted there in the last 15 minutes
    (`MESSAGE_COVER_MS`). A stop and a resend: it counts, its window starts
    again, and it costs nothing. Its own row (`cov:<message>`) never covers a
    later message, so a window runs at most 15 minutes plus the window past
    the last proof that covers. A chat no computer saved yet stays under its
    cap (below) here too.
  - **opening a window**: anything else. It counts only while that computer
    (or the iPhone) has opened fewer than 3 since its own newest card request
    (`OPEN_MESSAGES_AHEAD`) and the account fewer than 6 across every target
    (`OPEN_MESSAGES_A_DAY`: computers, deleted ones, iPhone sessions, and
    creates whose first message isn't counted yet), looking back a day
    (`OPEN_MESSAGES_MS`). The 6 are a fixed number: more computers bring no
    more. A card request clears only its own target's openings, never
    another's, and nothing holds past a day. A message row opened a window
    exactly when it was written more than 4 hours after its target's newest
    card request, so no column says so. A create checks the account's day of
    proof rows and its room in its reservation's own write
    (`firstMessageRoom`) and otherwise starts at the full price.
  One statement decides every target's rule and writes the message's rows
  (one row when its targets agree), so a message counts once and moves the
  owner's day count once. A message refused only for want of room is kept a
  short while (`ref:`, no proof), in one statement that reads the same rules:
  the app sends the turn's card ask with it, and when that ask's mark lands a
  moment later the message counts after all (`noteSendCardRequest`, only on
  the computer or iPhone the mark names). A mark that lands between the
  message's refusal and its keep finds nothing to repair, so the message is
  tried once more after the keep: in either order the message counts.
  A `/sent` for a chat with no saved copy on that computer (a first message,
  or a chat the server has never seen), covered or opening a window, holds
  the price with ads for 10 minutes, not the window, and counts at most 6
  times a UTC day per computer (12 per iPhone session); a saved chat, or any
  backed message, gets the whole window. A
  DAEX Free Models chat's message counts only for the computer that saved it
  (or the iPhone it holds), by the same rule. Every proof row, of every kind
  (a DAEX Free Models proof on the person's own machine too), counts at most
  2,500 times a UTC day per account (`PROOFS_A_DAY`), a loop stop far past a
  busy day. Every bound is read in the proof's insert itself, so two requests
  at once never both pass the last room, and a message counts once under any
  chat and any of its turn ids. Past a bound the answer is
  `{counted: false, reason: "not_cloud"}` (the contract has no other word),
  and the price is synced first, so the price shown is the one charged: apps
  send `/sent` and ignore the answer, and a surface that ever shows a reason
  must not read `not_cloud` as "this chat doesn't use DAEX Cloud". The day
  starts over at 00:00 UTC.
- **A message that wakes a computer at 0 credits**: the computer wakes at the
  price it has now (`wakeRateMilli`): a paid plan's Small at 0, a Small on Free
  with a live proof at 0. A person's message that wakes it is that message's
  proof first, so a Small on Free with ads on (country with ads, and the notice
  seen, a yes from before Pricing v3, or no answer yet where ads start on)
  wakes at 0 credits at the price with ads, while it counts by the rule above
  (backed by a card request on that computer in the last 4 hours, covered, or
  opening a window while there is room): through the chat queue
  (`POST /cloud/chats/.../messages`, a person's send), or
  `POST /cloud/instances/:id/start` with `adProof: { chatId, messageId }`. A
  new lane's first message is its new computer's proof the same way, counted
  at the create, before its hours check and for the price from the first
  minute, with the whole window: a person's server launch (its first message,
  under the launch id), a person's message to a resting chat whose computer is
  gone (the queue's launch, under the chat's id; not a resting CLI's, which is
  full-price work), or the app's `POST /cloud/instances` with `adProof`.
  One message id counts once on any chat id, so the app's later `/sent` of it
  is a repeat, and of two creates naming one message only one gets the ad
  price (its reservation's write decides; the other is checked and made at
  the full price). The create's reservation already holds the ad rates and the
  message (`cloud_computers.ad_first_proof`), so a create that died after the
  provider made the computer (a request cut off at the app's timeout) keeps
  that price: the message counts once, at the create, at a replay of it (with
  its other last steps: a block, an outside agent's work), or in the next
  minute tick, whichever comes first, and only ever the message the create
  checked. A proof's row goes in first, alone, and only the request that wrote
  it moves the windows and the owner's day count after it, so two identical
  requests in one millisecond count once; each row keeps its own window start
  (`cloud_ad_proofs.target_at`), and a repeat (a replay, the tick, or the
  app's retry of a cut `/sent`) sets a window a request cut between the two
  (or a row from an older Worker) never wrote back to that start, never
  later. Such a cut loses the owner's day count of that one proof. Until the message counts, the price
  sync holds it as the read does. A Retry of a failed launch deletes its computer, and with it that
  message's proof row and its day count (`releaseFirstProof`; a computer kept
  for its use falls back to its other rows, each at its own window start, so a
  chat no computer saved keeps its 10 minutes), so the Retry's
  new computer gets the price with ads from its first minute (a Free Small at
  0 credits starts), the message still counts once, and one live computer
  holds it at a time. A computer that ran at the price with ads keeps the
  window its first message opened in the account's count: its row becomes a
  released one (`rel:<computer>:<message>`, no window), so that Retry or
  cancel uses one more of the account's 6; only a computer that never ran at
  that price gives the room back. On desktop, a wake for a message sent from the app's own window
  (a send, or a new chat's first message) carries that message as its proof
  (`personMessageOf`, `remoteConnectionService.ts`), and the app's early
  refusal (`cloudLaneStartBlock`) lets a person's chat launch on a size free
  with ads through at 0 credits, never a CLI's. The phone's early refusal
  (`cloudOutOfCreditsRefusal`, `CloudAdPrice.swift`) does the same for a new
  chat, a wake by a message, the queue's new computer and the Hub composer:
  at 0 credits it lets a Small (or a size the server picks) through on a paid
  plan, and on Free with ads on, and refuses a Mac or a bigger size it knows;
  its composer shows the desktop's sentence. Its Wake button carries a
  person's start (`/started`), so at 0 credits it wakes a paid plan's Small
  and, on Free with ads on, a Small at the price with ads; the server
  refuses with its own sentence when the press doesn't count. On desktop and
  web the Wake and Start buttons have no credit check of their own (the
  server answers), and a tool pane's gate offers its Wake at 0 credits for a
  size free with ads (`freeWithAdsNow`), while its wake on opening the tool
  stays blocked.
  An automation's or agent's launch has no such proof. Known
  limit: a new lane in a DAEX Free Models chat with ads off gets none (its
  proof is the first reply's ad request), so at 0 credits such a new lane is
  refused. A
  wake for an outside agent stays refused at 0 credits; a CLI session or an
  automation started later puts it at the full price, and the zero stop
  stops it. The credits emails (`hoursWarnings.ts`) say so on Free with ads
  on: "Small computers keep working in chats with ads: send a message to
  start one." (`freeSmallWayOut`); a paid plan's read that Small doesn't use
  credits. The `out_of_hours` refusal on Free adds the same sentence with ads
  on, and "With ads on, Small computers keep working." where ads are offered
  but off (the country of the account's ads answer); nothing where there are
  no ads. A Small's wake or create whose message was refused only for want of
  room says that instead (open one of its chats and look at the newest reply,
  then send again, or try later) and carries `adProof: "no_room"`
  (`CloudOutOfHoursDetail`); the apps show the server's sentence. The ask
  sent with that message can't back the wake: the apps send it once the
  computer has the turn, after the wake.
- **Requests that do not count**: a proof from the network of one of the
  account's own cloud computers (its `net_asn`, or one it joined from in the
  last 30 days) is not counted, Gravity is not asked, the owner gets an alert
  and the price reads `unverified`. A proof from DAEX Cloud's network that is
  none of the account's computers (a VPN or an office proxy there) counts; the
  owner gets an alert (`ad_cloud_network`). No ban.
- **Full-price work** (`fullPriceWork` on the brain's activity report, sent on
  change with no new poll; `noteActivityReport`; only the newest report by
  `reportedAt` counts, and work is kept only while Pricing v3 reaches the
  account; a report naming work goes again every 10 minutes with nothing
  changed, so work already running when Pricing v3 turns on is priced within
  that time):
  - `cli_session`: an agent CLI session is alive on the computer: any of the 13
    providers launched by DAEX, or one started by hand in a shell and found by
    its process name (`AGENT_CLI_PROCESS_NAMES`: claude, codex, cursor-agent,
    agent, droid, opencode, muse). Chat CLIs (`*-chat` rows) count as their chat.
  - `automation`: an automation's chat has work in hand.
  - `outside_agent`: an outside agent (DAEX MCP) sent a message through the
    account queue, or made the computer (a create or copy with outside-agent
    metadata). It holds until the brain's first report with no agent running
    and no full-price work after the first report with an agent running that
    follows the message (the turn it began), whatever the order of other
    reports; a report written before the message (its `reportedAt`, arriving
    late) neither begins nor ends that turn. With no turn seen at all, 30
    minutes. The brain's busy flag
    doesn't decide it: a waiting provider sign-in or a lane launch keeps the
    computer awake but doesn't hold the full price. The computer's sleep
    clears it.
  - Not detected (a decision: that process list also decides what keeps a
    computer awake): Pi, Qwen, Kimi, Grok, Copilot, Devin and Antigravity
    started by hand in a plain shell, and a hand-started CLI that runs under
    Node (its foreground process reads `node`, not its name). They send no
    proof, so the computer goes to the full price when its window ends, unless
    a chat's proofs keep it open.
  - Not detected: an outside agent on a live link straight to the brain. It
    sends no proof, so the computer goes to the full price when its window
    ends.
  - **Not full-price work (the rule):** a normal chat's scheduled wake-up
    (`schedule_wakeup`, `cron` on a work chat). With no app open it sends no
    proof and falls to the full price when the window ends; with an app open a
    person can see the ad. "Scheduled run" in the plan means an automation's
    schedule, which is `automation`.
- **Billing**: the price lives on `cloud_computers.multiplier_milli`; a change
  ends the stretch at its edge and starts a new one (`rateMoveStatements`).
  A move off the ad price goes back to the end of the window when the window
  ended (no use, ads off after a free-model chat's window, the switch turned
  off, a tick missed); work and ads turned off move at once. A tick's move is
  void when a newer proof landed since it read (`rateMoveStatements`). The minute tick
  (`syncAdPricesInTick`) and every write that can move a price (consent, a
  proof, a report) run the same decision. `ad_full_milli` holds the full rate
  while a computer is at the ad price, so the settle records the discount
  (`cloud_computer_days.ad_discount_milli`, `ad_ms`). The iPhone keeps its rate
  per row (`cloud_phones.rate_milli`; one started before Pricing v3 keeps 1,000
  a minute with no ad price until it ends, and its stop time follows its own
  rate) and subtracts `ad_saved_milli`: every minute begun at the ad price,
  settled before the phone's final charge, stopped at `off`. A minute is
  taken off once however often the price moves inside it (`ad_paid_until`,
  which only grows), and a phone's charge is never below its minutes at the
  lowest ad rate any was taken off at (`ad_rate_milli`). Under
  Pricing v3 this replaces the 7-day Small rule.
- **What apps read**: `CloudAccountState.pricing` (only with the request header
  `X-ADE-Pricing: 3`): the ads state for this request's country, and each
  computer's and the iPhone's price now, with the reason and `adUntil`. A
  request without the header is an older build: on Free it keeps today's
  `sponsored` answer and 7-day look, on a paid plan it gets neither. That path
  goes away once the client minimum passes the first build that sends the
  header. Every client builds it in one place (`shared/cloudClientHeaders.ts`):
  `cloudApiClient`, the desktop's server provider, the web client's account
  and billing calls, a brain's timed wake and the DAEX Free Models relay. The
  web shows `sponsored` and `pricing` from its own account read, never a
  connected computer's (that computer's country).
- **The iPhone app** (`apps/ios/ADE/Views/Cloud/CloudAdPrice.swift`): reads
  `pricing` only from its own account read (a machine's copy of the account
  was read from that machine's country). It sends `/sent` only for a message a
  person typed (a chat's composer, or a new chat's opening message), for that
  chat's own computer, and names the cloud iPhone a chat
  holds as `phoneId` on `/sent` and `/ad`. It asks before starting an agent
  CLI on a cloud computer while ads are on (open as a chat, or start the CLI at
  the full price). The Ads switch and the ads notice send `noticeSeen` with
  the answer. It shows no extra-credits price (App Store rules).
- **Owner**: `scripts/cloud-owner.mjs ad-price [--days N]` (ad income against
  the discount, by product), also in the daily sponsored report.
- **Website**: `GET /public/pricing` (no auth, CORS `*`, no-store) says whether
  Pricing v3 is on, the visitor's ad terms, and what a Small costs on Free for
  that visitor (`freeSmallMilli`, by the bill's own rule: 0 while the ad switch
  doesn't reach everyone). The site reads it once per page load and shows
  today's prices when it fails (`apps/web/README.md`, "Cloud prices").

### DAEX Free Models (any plan, behind a switch)

Gravity's hosted models (`apps/account-directory/src/cloud/freeModels.ts`;
consent and country rules in `freeModelsConsent.ts`; migration `0071`), paid
for by the ads in the chats that use them. Any plan, any machine
(the person's own computer, their other machines, DAEX Cloud), chat only,
through OpenCode's provider `ade-free` (`opencode/ade-free/<alias>`,
`apps/desktop/src/shared/adeFreeModels.ts`). The account server holds
Gravity's inference key (`GRAVITY_INFERENCE_KEY`, a Worker secret) and is
the only caller of `inference.trygravity.ai`.

- **Switch:** the instant `gravity_inference` setting (`off` | `testers` |
  `all`, starts `off`), held under the deploy variable `GRAVITY_INFERENCE`
  (unset or `off`: a hard off), and off without both `GRAVITY_INFERENCE_KEY`
  and `GRAVITY_API_KEY`. `all` reaches non-testers only while real ads are on
  (`gravity_live` under `GRAVITY_LIVE=1`): no free inference behind test ads.
  Off, the account state leaves `freeModels` out and every route answers
  `free_models_off`.
- **Routes** (`CLOUD_PATHS.freeModels*`, the account's own sign-in):
  `PUT /cloud/free-models/consent` (`granted` | `declined`, per account, with
  the hashed email and the terms version the app's sheet showed, sent as
  `termsVersion`: `CLOUD_FREE_MODELS_TERMS_VERSION` is 2 since the sheet
  says other model providers, reached through OpenRouter, get what these
  chats send the model too (never the IP address or the email hash). A yes
  is stored with the stated version, held to the newest (an app may show
  newer terms than the server knows); none (an app released before
  version 2, which showed version 1: `LEGACY_SHEET_TERMS_VERSION`), zero,
  a negative or not a whole number is 1. A newer yes
  replaces an older one, and an older one never lowers a newer one. A yes to
  version 1 (`FREE_MODELS_OLDEST_ANSWER_VERSION`) still runs these models on
  Gravity and reads as `granted`; an older version reads as no answer. Only a
  yes at or above `FREE_MODELS_OTHER_PROVIDERS_VERSION` (2) lets a call go
  to the paid fallback; a no clears the viewer rows; Global Privacy Control
  from the US turns a yes not given from such a browser into a no);
  `POST /cloud/free-models/seen` (`chatId`, `device`: someone has that chat
  open, kept with Cloudflare's `cf-connecting-ip`, user agent, device and
  country, only while the yes holds); OpenAI-compatible
  `GET /cloud/free-models/v1/models` and `POST /cloud/free-models/v1/chat/completions`
  with the chat in `X-ADE-Chat-Id`.
- **Each call** is checked in order: the switch, the GitHub lock, the yes, the chat id, a
  viewer record no older than 10 minutes (or a call in the last 5 minutes
  with a record no older than an hour: a turn that runs on; a person's DAEX
  Cloud launch on one of these models leaves a stand-in record,
  `launch:<launchId>`, that the first unreported chat of the account takes
  over once within 10 minutes; an automation's or agent's launch leaves
  none), the viewer's
  country (`GRAVITY_INFERENCE_COUNTRIES`, default `US,CA`), the hashed email
  (an iPhone viewer without tracking allowed has none), then 50 a minute per
  account, 550 a minute for every account together (both answered 429
  `free_models_limit` with `retry-after`, the seconds to the next minute, which
  OpenCode waits out; the desktop's retry row shows the server's sentence and
  the wait) and 2,900 a UTC day per account (`fm_request`, a 403), the no-ads
  meter (below), and Gravity's 8 MiB. The alias becomes Gravity's
  model id, `n` and audio go, the output limit is held to 1-65,536, and the
  server adds `session_id` (the chat's ad session, the same hash the ads
  send), `email_hash`, `user_ip` (the viewer's address, never the chat
  machine's) and `stream_options.include_usage`. The stream passes through;
  its usage chunk is added to `cloud_free_model_chats`.
- **Locked by the GitHub rule** (`freePlanGithub.ts` `freeModelsHoldOf`, the
  same rule as the Free plan's credits): a Free account (a `past_due` paid one
  too) with no card on file (`free_card_unlocked_at`, or a subscription
  before) is locked while its `free_github_hold` is set: `no_github`,
  `too_new`, `used` (the GitHub account gave its free plan to another DAEX
  account) or `checking` (GitHub's age read pending; it clears on its own,
  with the settle's backoff). A paid plan is never locked. A card saved with
  no charge (`POST /cloud/billing/free-unlock`, now also for `no_github` and
  `used`; never for `checking`) unlocks them at once; for `no_github` and
  `used` it leaves the free credits held (a card unlocks those only for a
  too-new GitHub account), and the card's fingerprint still unlocks one
  account. The proxy reads the stored hold (no GitHub call per model call)
  and refuses `free_models_locked` (403); the hold is settled at the account
  read, at each `/cloud/free-models/seen` and at the consent, so an account
  that never reads its state is held before its first call. The account
  state's `freeModels.locked` (`CloudFreeModelsLock`: `reason`,
  `oldEnoughAt`, `githubLogin`, `canUnlockWithCard`, `sentence`) says so;
  `modelIds` stay listed and clients show them locked. The yes can be given
  while locked: the order is the client's (card first, then the sheet).
- **No ads, no free tokens** (`freeModelsMeter.ts`, migration `0072`
  `cloud_free_model_meters`, one row per account, never per chat): model
  calls and input tokens since the account's last card request in a chat
  these models served, with the turn's text, really made for the person: it
  went to Gravity (whatever Gravity answers, or if Gravity fails: the
  partner's failure is never the person's), or the day's limit alone refused
  it. Once per turn: the turn's first request, or one that took over a first
  claim that died; never a second request after an answered no card, an ask
  the rules refuse (the yes, the switch, a chat these models didn't serve),
  or an ask with no text. A turn the day's limit refused keeps that answer, so
  its repeats start nothing again, and only a day's requests' worth of such
  refusals start it over (`fm_ad_limited`); past that a refused ask starts
  nothing and keeps no turn. A turn whose request failed keeps no card (the
  send's no card, which the reply's end may ask about once more), so asking
  it again starts nothing over. A turn starts the meter over at most once,
  whichever of its card requests gets there first (`fmr:<turn>`, no proof,
  whatever Pricing v3 says): its first request, a second one after the send's
  no card, or the reply's end reading the kept answer of a request that went
  before the chat was one of these. A request that goes starts it over before
  Gravity is asked. A takeover of a dead first claim that the day's limits
  refused keeps no answer, so a later read starts nothing. A current desktop or web app asks
  when the turn's message is sent, so the meter starts over at the turn's
  start, the iPhone at the reply's end. While the account is slowed or
  paused, any chat these models served counts as one, however long ago within
  the week a served chat is kept, so
  the ask sent with a paused chat's next message lifts the pause even when it
  lands before that message's refused model call. So is a chat they never
  served that a person's app reported open with them in the last day
  (`cloud_free_model_viewers`, written by `/cloud/free-models/seen` under
  their yes, before a new chat's first message): a brand-new chat's first
  message on a paused account recovers. At
  200 calls or 16M input tokens the account is `slowed`: 2 calls a minute
  across every one of these chats (`free_models_slowed` bucket), the rest
  answered 429 `free_models_no_cards` with `retry-after` (the next minute),
  which OpenCode waits out, so the turn goes on slowly. A message sent during
  the turn shares its id and asks for no new ad, so a slowed turn stays slow
  until it ends; the next turn's message brings back full speed (the notice
  says so). At 400 calls or 32M it
  is `paused`: 403 `free_models_no_cards` until the next card request, or a day with no call going through (`METER_QUIET_RESET_MS`: a paused chat can
  age out of the day its ads count in, so a pause never holds for good).
  The lines allow two of the longest replies (100-200 OpenCode steps each,
  50-100K input tokens a step) with no ad between them; a person in the app
  asks for an ad with every turn. The account state's `freeModels.throttle`
  says `slowed` or `paused`. The daily report counts accounts slowed and
  paused (`fm_slowed`, `fm_paused`, once a stretch).
- **Paid fallback** (`freeModelsFallback.ts`, migration `0090`): a call
  that passed every rule above and that Gravity's capacity then refused
  (Gravity's retry-safe `provider_rate_limited`, or the 550 a minute for every
  account) goes to OpenRouter's OpenAI-compatible API instead, under the same
  alias and with the same ads; never for the account's own minute or day, an
  account the meter slowed or paused, an account whose yes is to terms older
  than `FREE_MODELS_OTHER_PROVIDERS_VERSION` (read from the consent row the
  call already loads; such a call stays on Gravity and nothing is reserved),
  or a call any rule refused. A call it answered counts in the meter and the
  account's counts as any call, once (a call Gravity counted before its busy
  answer is not counted again); a call it refused or never answered counts
  nowhere. Switch: the instant
  `free_models_fallback` setting (`off` | `on` | `only`, starts `off`), held
  under the deploy variable `FREE_MODELS_FALLBACK`, and off without the
  Worker secret `OPENROUTER_FREE_MODELS_KEY`. At `only`, a call that passed
  every rule, for an alias the fallback serves, goes to the fallback first
  and Gravity is not asked; with no room, the key refused, or an alias it
  doesn't serve, the call goes to Gravity under every account's minute as at
  `on`. From `only` back to `on`, each chat follows the stretch rule below
  (no other state). Tried first (at `only`, or a chat inside its stretch),
  any refusal there sends the call on to Gravity under every account's
  minute. Tried after Gravity's capacity refused the call, only a refusal of
  the request itself (400, 413, 422) is the person's answer
  (`context_length_exceeded`, too large, or a wrong request with DAEX's words,
  never OpenRouter's); any other refusal leaves the capacity refusal's
  answer. An answer passes through as it comes (a stream untouched, as
  Gravity's). It serves `deepseek-v4.1-flash` only
  (`FALLBACK_MODELS`, one OpenRouter model per alias); a `glm-5.3-flash` call
  Gravity's capacity refuses gets the answer it gets without the fallback
  (Gravity's 429 `provider_rate_limited`, which OpenCode retries, nothing reserved). Routed by price (`FALLBACK_ROUTING`, `:floor`), with
  `provider.data_collection: "deny"` (no host that keeps or trains on
  prompts) and a price ceiling per million tokens (`provider.max_price`).
  Only the listed request fields pass (no account identity, no Gravity
  field); the output limit is the alias's and always sent; text only; at most
  1 MiB sent. Money, per UTC day in integer micros (`cloud_free_model_spend`):
  every account together (`free_models_fallback_daily_usd`, default $20) and
  one account (`free_models_fallback_account_daily_usd`, default $5). One
  statement reserves the call's worst case (its bytes as sent as input tokens
  and the output limit it carries, at the ceiling) against both and fails
  when either has no room; when the call ends it becomes the cost OpenRouter reported
  (`usage.cost`), or with none the tokens at the ceiling, or for a stream
  stopped with no usage the bytes sent and the bytes of text streamed back
  (content, reasoning, tool calls) at the ceiling. A call OpenRouter
  refused, or a stream that broke before its answer began, gives it all
  back; a plain call whose answer was lost (the connection broke, or its
  body couldn't be read) keeps it all, since its work may have been done,
  and a lost body answers `free_models_unavailable`. An answered call that
  the server could not count keeps it all too. A stream asks for its
  usage (`stream_options.include_usage`). No
  room, the switch off, or OpenRouter busy or down: the call gets the answer
  it gets without the fallback (Gravity's 429 `provider_rate_limited`, or,
  with every account's minute used, 429 `free_models_limit` with
  `retry-after`). A chat the fallback served stays on it for at
  most 10 minutes from the start of its present stretch, while there is room
  (one upstream keeps the prompt cache); then its next call tries Gravity
  first, and only a new refusal of Gravity's capacity starts a new stretch. A
  refused key or no credit reaches Sentry
  (`cloud.free_models.fallback_refused`), emails the owner once a day, and
  skips the fallback for 15 minutes; that call, like the ones after it, gets
  the answer it gets without the fallback. The owner is
  emailed when every account's day passes half its limit (after a call
  settles) and when a reservation failed for every account's room (the
  day's limit has no room for the next call), once each per day and limit,
  never in the call's time. The fallback's usage never rides on a
  card (only Gravity's calls' does).
- **The relay** (`apps/desktop/src/main/services/freeModels/freeModelsRelay.ts`,
  one per process, desktop main and the brain): OpenCode's `ade-free` provider
  talks to `127.0.0.1` with a per-chat key; the relay adds a fresh account
  token and `X-ADE-Chat-Id` and streams the answer back. It sends a request
  again in two cases only: once with a refreshed token after the server's
  401, and once, after 1 s, when the request never connected (lookup, TCP or TLS
  failed or took over 30 s: nothing left the machine, so nothing was
  counted). A failure after connecting is final. A socket silent for 10
  minutes is dead. The request's `timeout` option replaces Node's keep-alive
  agent's 5 s socket timeout before the name lookup; set later, a lost lookup
  answer (resolvers wait 5 s) ended the turn. Failures answer 403
  `free_models_unreachable` and log `free_models_relay.upstream_failed` with
  the `stage` (`connect` or `answer`), `code` and `elapsedMs`.
- **Errors** are OpenAI-shaped (`{error: {message, type, code}}`,
  `CloudFreeModelsErrorCode`). Only Gravity's retry-safe
  `provider_rate_limited`, a slowed account's 429 and the two minute limits'
  429s are 429s; every other
  refusal is a 4xx OpenCode doesn't retry (Gravity failing is 424). A context too long is OpenAI's
  `context_length_exceeded`, which OpenCode compacts on. A refused key or a
  suspended account reaches Sentry (`cloud.free_models.gravity_refused`)
  and reads as unavailable; Gravity's words pass only for a request it found
  wrong.
- **Ads:** a chat the proxy served in the last day gets ads on any plan
  and machine (`POST /cloud/sponsored/ad` with `instanceId: null`), under the
  DAEX Free Models yes and countries instead of the Free plan's, with their
  own day (`fm_ad`, 400 per account). The last call's usage rides on the
  ad request (Gravity's `usage`). Inference doesn't stop when the ads'
  day is used: a turn's ask that the day's limit refused starts the meter
  over like a request that went, a day's requests' worth of times.
- **Not for unattended work:** a DAEX Cloud automation can't be saved with
  one of these models, and a run of an older rule fails with the reason.
- **Only a chat of its own:** where a card can show, these models run; where
  it can't, they don't. A chat that reports to a parent chat (`subagent`
  with a parent, `chatReportsToParent` in `shared/adeFreeModels.ts`) shows no
  card, so no client sends its look (`/cloud/free-models/seen`) and its brain
  refuses its turns, a switch to one of these models, and making such a chat
  report; the model pickers list them greyed with the reason, and "Report
  back" on a chat that runs one is greyed with "Not with a free model"
  (desktop, web and iPhone). A new chat on
  one is refused, on the model the chat would store, when it would report or
  an agent starts it under itself (`--no-parent` makes a chat of its own). A
  chat that stopped reports to its parent (`peer`) is its own: it runs them
  with cards, and its parent's message is refused with its own sentence, so
  it never becomes a helper again. A chat of its own keeps its look while the
  person reads one of its subagents' transcripts. The apps and the chat's
  brain hold this rule.
- **Network:** a card request in one of these chats from the network of the
  account's own DAEX Cloud computers (`cloudNetworkOf` `own`) gets no card,
  sends nothing to Gravity and starts no meter over, whatever Pricing v3
  says; the owner hears of it once a week per account. Under Pricing v3 that
  is the ad price's note (`ad_cloud_request`); with it off, a DAEX Free
  Models note and abuse row of its own (`free_models_cloud_request`), which
  says nothing of a price.
- **Clean-up and report:** viewer rows go after a day, served chats after a
  week, the fallback's day rows after 35 days (minutes 23 and 53). The daily
  report has a line: requests, accounts, tokens, ads asked and filled in
  these chats, accounts slowed and paused for no ads, and refusals by
  reason; and one for the fallback: dollars, calls, accounts, the five
  accounts that spent the most, and the UTC month's spend so far.

- **Catalog:** `GET /cloud/models` lists them in OpenCode's group with
  `free: {source: "ade-free", badge: "ad-supported"}`, beside OpenCode Zen's
  free tier (`source: "opencode-zen"`) from the newest models.dev snapshot.
  Free rows go only to a client that asks with `?freeModels=1` (desktop,
  web and phone do; an app released before them gets the list it always
  had), and the DAEX Free Models rows only while their switch reaches the
  account. Clients still show DAEX Free Models only with `freeModels` in the
  account state.

### Ads invariants

Read these before you change `gravity.ts`, `gravityAd.ts`, `adPrice.ts`,
`adProof.ts`, `sponsoredConsent.ts`, `sponsoredTurns.ts`,
`sponsoredSmall.ts`, `sponsoredReport.ts` or `freeModelsMeter.ts`. A
request from an app is the app's word; these rules hold whatever an app
sends.

1. **A proof needs a card request behind it.** A reply's proof is written
   only once its ask (with the turn's text) reached Gravity's request for its
   turn, read the kept answer of a request that went, or was refused by the
   account's day of requests, a day's requests' worth of such refusals. An ask
   that asks nothing proves nothing, checked before any kept answer is read.
   A kept answer never makes new backing: read at the send it marks and
   repairs nothing; read at the reply's end its proof backs from the turn's
   own request time and only the targets that request named, its window from
   now.
2. **A card request backs only its own target.** A reply's proof on a
   computer (or the iPhone), or the mark of the ask sent with a turn's
   message there, lets every person's message there count for 4 hours, a
   brand-new chat's too. It never backs or clears another computer.
3. **With no card request, a fixed few windows.** A message neither backed
   nor covered (a proof that covers there in the last 15 minutes; a covered
   message's own row never covers the next) opens a window only while its
   target opened fewer than 3 since its own card request and the account
   fewer than 6 across every target, deleted computers and pending creates
   included, looking back a day. More computers bring no more. A wake's
   message and a create's first message follow the same rule.
4. **No refund of a window that was used.** Releasing a first message
   (a Retry, a cancel) gives its room back only for a computer that never ran
   at the price with ads.
5. **A Free Models meter reset needs a card request really made.** Gravity
   was asked (whatever it answered, or it failed), or the day's limit alone
   refused a valid ask, a day's requests' worth of times. Once per turn,
   whichever of its requests or kept-answer reads gets there first
   (`fmr:<turn>`, written in one transaction with the start over, so a failed
   write leaves neither), and once per timed slot (`fmr:timed:<ms>`), whatever
   Pricing v3 says; never for an ask the rules
   refuse, one with no text, one from the network of the account's own cloud
   computers, or a takeover the limits refused.
6. **Every count has a daily bound on the server, per account.** First
   requests, second requests, limit refusals, Index searches and proof rows of
   every kind each stop at a per-account UTC-day limit, checked in the same
   write that counts. A proof row counts in the UTC day it is dated (a kept
   answer read after midnight: its request's day). No proof, reset or request
   is free of one.
7. **Every compare-then-write is one statement.** A message's rules on all
   its targets, its rooms, the day's proofs and "no row of the same message
   yet" are read in the insert itself, and so are a refused message's keep
   and its repair; a takeover of a turn matches only the state it read. Two
   requests at once never both pass the last room.
8. **One turn, at most two requests and one card.** The second request goes
   only after the first answered no card (or its claim died), under one
   claim; a kept card is never replaced. It shows once: the first surface
   whose reply's-end ask marks it shown (one statement) is the only one that
   draws it.
9. **A count moves only with its own row.** A proof's rows go in first, in
   one statement; only the request that wrote them moves the windows and day
   counts, once per message, and each only while that row is still there, so
   a repeat or two asks in one millisecond never count twice. A repeat sets
   back only the ad window, never the Free Models one. A message counts once
   under any chat and any of its turn ids. Rows that are no proof (`ref:`,
   `ask:`, `rel:`, `fmr:`, `notMarkerSql`) never count as a person's act for
   idle sleep or a free's wake rule.
10. **A refused proof syncs the price, and its refusal tells the truth.** The
    price shown is the price charged: a computer never runs at the ad rate
    after a proof that didn't count. A wake or create refused for want of
    room says so (`adProof: "no_room"`), names the pool that has none (the
    computer's 3 or the account's 6) and when room comes back (`roomAt`); a
    refusal for the day's proof rows says no message helps until the next UTC
    day; a free plan hold or no free plan keeps its own words.
11. **Timed and routed cards are card requests of their own, and buy no
    more than one.** Each is one request under the server's key, behind
    `GRAVITY_CARDS` and its setting (and Pricing v3 on the account), the
    account's gap and its own day's count, reserved before any proof, mark or
    meter start over; a `limit` keeps no slot. A timed card goes only in a
    turn whose own request at its send the server kept (12 hours, before its
    reply's-end proof, read in the claim), backs only the targets that
    request named, at most one per chat and one per computer or phone every
    `gravity_timed_minutes` and never sooner than that after the turn's send;
    it buys what a reply's-end request buys, its proof written before any
    meter start over. One send ask opens its turn for 12 hours, up to one
    timed card per spacing, and a send ask the limit refused opens it too. A
    routed card backs only a lane the server found from its own launch
    record, never the parent's computer, while that computer is still the
    account's, not deleted and awake (read in the insert); its proof is
    written before the partner is asked, and it buys one window for that
    lane, no backing and no cleared opening. Their proofs are kind `reply`, so
    idle sleep and a free's wake rule (`kind = 'sent'`) never read them as a
    person's act. A turn id under a prefix the server writes never names a
    turn, in any letter case. Anything the account's token can send (the turn
    id at the send, a chat's `madeBy`, a lane's chat saved by its own
    computer, a presence report, a chat id) is the app's word: the bound is
    what one request buys and the day's requests.

What the server bounds, and what only the app bounds:

| The server bounds (whatever the app sends) | Only the app bounds (trusted, not checked) |
| --- | --- |
| Requests per account per day, first and second, and the optional live ceiling (`GRAVITY_DAILY_LIMIT`) | That the card place was on screen in a visible window |
| Limit refusals that count as card requests: a day's requests' worth | That a person typed the message a `/sent` names |
| One proof per (account, chat, turn) or (account, message), only for the caller's own computer or phone | That the turn's text is the real request and reply |
| Proof rows per account per day, of every kind | Asking once per turn, at the send and at the reply's end |
| A card request backs its own computer or phone for 4 hours, never another | That a reply was finished, not stopped |
| With no card request: 3 window-opening messages per target and 6 per account a day | |
| A covered message extends a window only from a proof that covers | |
| A first message's room comes back only when its computer never ran at the ad price | |
| The Free Models meter: reset only on a card request really made, once per turn and once per timed slot | |
| A kept answer backs only from its turn's own request, and only the targets that request named | |
| Proofs from the account's own cloud computers' networks never count; a DAEX Free Models card request from there never goes and starts no meter over, with Pricing v3 on or off | |
| The DAEX Free Models fallback's money: per account and every account together a UTC day (`free_models_fallback_account_daily_usd`, default $5; `free_models_fallback_daily_usd`, default $20), the call's worst case reserved against both in one statement before it goes | Which chat a model call is for (`X-ADE-Chat-Id`), which decides how long a chat stays on the fallback |
| Rate buckets on every sponsored path | |
| Timed cards: only in a turn with a send request on record (12 hours, before its reply's end; one send ask, or one the limit refused, opens it for up to one card per spacing), only for the targets it named; one per chat and one per computer or phone every `gravity_timed_minutes` (setting, default 15), the first counted from the turn's send; the account's gap; `gravity_card_daily` a UTC day (setting, default 60) | That the person used the window lately (`gravity_active_minutes`, a presence report) |
| Routed cards: only for a lane in the server's launch record, never the parent's computer, the lane's computer still the account's, not deleted and awake at the proof's write, which comes before the partner is asked; one window, no backing, no cleared opening; the gap (`gravity_card_gap_minutes`, setting, default 5; 1 minute after no card); `gravity_routed_daily` a UTC day (setting, default 96) | Which chat made the lane (`madeBy.chatSessionId`), that the lane's own chat was saved by the lane's own computer, and that the parent chat sent is the one on screen |
| Server keys and row prefixes refused in any letter case, matched case-exact in SQL | That the turn id the send ask names is the turn's real id |

What a script that never makes a card request gets at most a day: 6 windows
for the account, each the window plus the cover, and 3 of them on one
computer. With card requests it is bounded by the day's requests and the
limit refusals that count: each backs one computer for 4 hours from when it
was made, and reading its kept answer again later backs nothing more (one
reply proof per turn, its window from that read). With `/sent` after it, one
request can hold its target about 5 hours (the 4 hours it backs, then a
window and a covered message), then the target's own 3 openings. One counted
request holds one target about 5 hours at most, never more by any client
choice. The day's request counts, per account and UTC day: 120 first requests
(400 in DAEX Free Models chats, their own count), second requests up to half
of that (60, or 200), limit refusals that count as requests up to a day's
first requests' worth (120, or 400), and with the card switches on, timed
requests (`gravity_card_daily`, a setting, default 60; each needs a send
request of its own turn behind it, itself one of the day's first requests),
at most one per computer every `gravity_timed_minutes` (default 15), and
routed requests (`gravity_routed_daily`, a setting, default 96), each one
lane's window and at most one covered message, no more. So the bound stays
"the day's requests", each buying the stated amount; no setting or client
choice raises what one request buys.

The honest cases that can be refused, each with its designed answer in a
later change: an app with no send ask (the iPhone today) on a computer with no
card request in the last 4 hours keeps the price with ads through 3
window-opening messages (about 1 h 40 min of steering every 20 minutes) and
then waits for the reply's end; and more than 6 computers or wakes in a day,
or a 4th wake of one computer, with no reply looked at on them. At 0 credits
on Free those wakes and creates are refused, with a sentence that says which
pool is used and when it frees. With the card switches on, these are still
refused or get less: a turn with no ask at its send (the window hidden then,
the iPhone app, an older app, an agent's own continuation) or past 12 hours
gets no timed card; a lane whose own chat its computer hasn't saved yet (its
first turn) gets no routed card until it has; a coordinator whose lanes need
more than 96 routed requests in a UTC day; lanes started within the same few
minutes wait for the account's gap in turn; a lane launched more than 7 days
ago (its launch record expired) gets no routed card; a lane a chat's agent
starts has no first-message proof, and on Free at 0 credits is refused (start
it yourself); and a person who uses only chats on their own machine never
sees the ads notice there, so gets no routed card until they see it in a
cloud chat.

In `/quality`, name the partner request and the server-side daily bound
behind each new proof or meter reset.

## Referrals and the free plan

All server-enforced (`referrals.ts`, `freePlan.ts`, `freePlanGithub.ts`).

- **Earned credits** (`cloud_earned_hours`, append-only, never expiring) are used
  after the plan's credits and before extra ones.
- **One free plan per computer**: desktops and brains send `x-ade-computer` (a
  hash of the OS machine id; the server keeps only an HMAC). A create, move,
  copy or wake on free rules claims it; an account seen on another account's
  claimed computer gets 0 free credits (`free_refused_at`).
- **One free plan per GitHub account**: free credits need a connected GitHub
  account at least 30 days old (`free_github_hold` otherwise); a too-new account
  can unlock with a saved card (`POST /cloud/billing/free-unlock`). A held
  account's `out_of_hours` refusal carries the hold (`freeGithub`,
  `CloudOutOfHoursDetail`), so clients show it, not "out of credits". The same
  rule locks DAEX Free Models; for them a saved card also unlocks `no_github`
  and `used` (`freeModelsLockOf`).
- **Referrals**: one code per account (`https://ade-app.dev/invite/<CODE>`,
  `daex://invite/<CODE>`); 20 credits to both when the friend's first chat runs
  on DAEX Cloud; cap 10; refused when the two shared a computer. Redeeming is
  user-only.
- Abuse lines in the owner's daily report (`abuseSignals.ts`).

## Safety

Block list, card rule, kill switch (`CLOUD_CREATES_PAUSED`), hourly limits and
owner alerts are in
[`apps/account-directory/README.md`](../../../apps/account-directory/README.md#ade-cloud-safety).
A blocked account (`POST /cloud/owner/block`) is read-only: GET routes in
`CLOUD_BLOCKED_READ_ROUTES` work, everything else is `403 account_blocked`.

## Stored data

### Sign-ins in the account vault

- Kind `integration`, scope `all`: `cloud-budget` (agent limits),
  `cloud-key-<provider>` (saved DAEX Cloud keys). Kind `provider_login`:
  `<provider>/<origin>.<slot>` and Claude passes `claude-pass/<12 hex>`. The
  setting `providerLogins.cloud` says which sign-in DAEX Cloud uses per provider.
- A computer keeps marks only (`<ade home>/provider-logins/`), never a token in
  its env; its brain pulls sign-ins from the vault (`providerLoginApplyPass.ts`).
  The create route drops client env except `ADE_MIN_VERSION`.
- **Which computers have an account** (`providerLoginWhere.ts`, its actions in
  `providerLoginWhereActions.ts`): each sign-in names its computers
  (`WhereScope`), and the push relay sends its value only to those. Off on one
  computer removes that computer's copy, after the account has the newest one,
  and frees the renewal for another computer. It never runs the logout of a
  copied provider; only "Sign out everywhere" ends a login. A login that is
  never copied (Copilot's own, Muse's, one in the OS keyring) signs out on its
  own computer (`ai/providerOwnSignOut.ts`). "Switch account" moves a working
  login aside and puts it back when the new sign-in does not finish
  (`agentCliLoginSetAside.ts`); capture does not read that as a sign-out.
  Claude, Copilot and Muse sign in once on each computer: the list queues one
  sign-in per checked computer (`signInQueue.tsx`). A sign-in from before this choice
  stays where it was (`WHERE_AS_BEFORE_KEY`). Extra Codex accounts are copied
  by `providerLoginCodexAccounts.ts`. Deploy migration 0016, then the push
  relay, then the apps.
- **The gate** (`providerLoginGate.ts`): on a cloud computer a turn or CLI start
  first waits (≤30 s) for the account's sign-ins to be applied; on a person's own
  computer it waits only when a copied login is about to end and this one can renew it.
- Sign-ins also come down to the person's own computers that have none for that
  provider, never replacing a local one; Claude's never come down. Copilot has no copy
  of its own: on DAEX Cloud it uses the account's GitHub login
  (`integration/github-cli`), which Settings › Integrations manages.
- **OpenCode** (`providerLoginCarry.ts`, `openCodeCarryWriter.ts`): only the
  opencode.ai credential travels, written through OpenCode's own API as an
  access-only copy; the computer that signed in renews ahead of expiry (it
  makes OpenCode renew by loading an empty folder; checked on 2.0.29 and 2.4.2).
- A card per account picks the freshest usable copy (`cloudPlacePicks`).
- **Where each sign-in is** (read-only): a provider's page has one Accounts
  list, each account once with the computers it is on (a click shows how it got
  there). A computer's name opens the provider on that computer. A computer's
  Machines page has four "On
  this computer" tiles (AI sign-ins, logins, secrets, MCP servers). Each online
  computer is asked once on open and on Refresh, by its pin
  (`providerLogins.status`, Claude's and Codex's `providerInstances.list`,
  `passwords.status`/`list`); what DAEX Cloud has comes from the account's answer
  and never wakes a cloud computer; an offline computer shows only what the
  account kept from it, called that (`settings/providers/computers/`).

### Git on a cloud computer

- `cloudGitPreflight` (`cloudGitCredential.ts`) requires a usable GitHub sign-in
  (`integration/github`, `integration/github-cli`, or the account GitHub App)
  for a private repository before the computer is made; the composer reads the
  same check.
- Clones pass auth through Git's config environment (no token in `.git/config`).
  On a cloud computer only, `daex git credential` (`gitCredentialHelper.ts`) is
  recorded in each clone's local config and in the computer's global Git config
  (never over a person's own helper, and stale local helper paths from a moved
  computer are repaired at boot), so plain `git push` / `git fetch` work in
  cloned lanes, scout workspaces, manual clones, and provider environments that
  strip session env vars. `daex git credential` resolves the account's GitHub
  App token (gated on `contents: write` for the repo owner), `gh` login copy,
  and saved PAT, and explains the exact missing setup on stderr when none can
  push. Cloud computers also hydrate account GitHub credentials from the vault
  at boot and sign-in even with no project open (such as a scout's computer).
- Commits use the account's GitHub noreply identity, else `NEUTRAL_GIT_IDENTITY`
  (`cloudGitIdentity.ts`), never over a person's value.
- **Sign-ins on DAEX Cloud** (`CloudSignIns.tsx`, `WebAccountCloudCards.tsx`,
  `CloudSignInsCard.swift`) includes a **GitHub** row showing the account's real
  GitHub sign-in state (DAEX for GitHub App, shared `gh` CLI login, or saved PAT)
  and links to **Settings › Integrations › GitHub**
  (`ade://settings/integrations.github`), which opens directly on desktop, web,
  and iPhone. The AI-provider sharing switch does not turn off GitHub.
- **Per-computer GitHub sharing opt-out** (`githubGhAccountSync.ts`,
  `githubPatAccountSync.ts`, `github.setAccountCredentialOnComputer`): shared
  account `gh` CLI sign-ins and saved PATs are on by default for every computer
  without replacing a computer's own local `gh` login or locally pasted token
  (the account-wide DAEX GitHub App never counts as a local connection). Any
  non-cloud computer can opt out of adopting the account's `gh` login or PAT in
  **Settings › Integrations › GitHub** (desktop, web, and iPhone); that choice
  persists across restarts, updates, and new sign-ins on other computers, while
  DAEX Cloud computers always use the account's GitHub sign-in. Removing a `gh`
  login or PAT from the account still stops every computer that adopted it,
  DAEX Cloud computers included.
- **GitHub App repository-permission diagnostics** (`directClient.ts`,
  `GitHubDirectClient.swift`, `GitHubAppRepoDiagnostics.tsx`,
  `SettingsIntegrationsPage.swift`): when the DAEX GitHub App is connected,
  opening **Settings › Integrations › GitHub** checks the person's DAEX project
  repositories across all computers and DAEX Cloud (reusing ETag and 5-minute
  caches, with no background poll) for all five GitHub-detectable blockers
  (App not installed on owner/org, repo excluded from a selected-repositories
  installation including public repos, read-only/missing write permissions,
  pending organization approval, and suspended installations). Each problem
  repository shows the plain-word cause, a direct GitHub fix link, and whether
  another sign-in (`gh` or PAT) may still cover it. Nothing renders when every
  repository is fine; a failed or rate-limited check always shows an honest
  retryable error.
- Hosted PR proof fallback (`POST /cloud/pr-proof`) covers both CLI proof
  commands (`daex prs create`, `daex prs body`, `daex proof publish`, including
  ownerless shells, stripped shells like Pi, and `gh < 2.99.0`) and brain-side
  PR body repair (`prShellBodyRepair.ts`) when only the DAEX GitHub App is
  connected.

### Metadata, request ids and launch records

- Machine metadata keys are `ade_*` (`ade_machine_key`, `ade_request_id`,
  `ade_made_by_chat`, `ade_disk_full`, `ade_disk_full_reason`, and the lane
  keys `ade_lane_id`, `ade_lane_name`, `ade_project_origin` in
  `cloudLaneLaunch.ts`), plus `created_by: ade`. A copy drops `ade_ready*`.
- A create or copy that repeats a request id of this account gets the
  computer that request made (200), before any check. A reservation with no
  computer yet answers 409 `create_in_progress`; one older than 15 minutes is
  released. The reserve insert allows one live row per account and request id.
- The server writes `ade_env` (its `CLOUD_ENVIRONMENT`: `production` or
  `development`) on every create, copy and metadata write, over any value a
  client sent. The matches by request tag (the minute tick, a repeated create,
  the computer list) adopt only a computer of their own server, and an
  untagged one counts as production's. So two servers can share one provider
  key: each reads the other's computers in the list but never takes them. Only
  production sends the owner the provider wallet's alerts, and the awake-limit
  alert counts its own server's computers.
- `GET /cloud/instances` keeps Agent 37's list 5 seconds in the Cache API
  (`instanceListCache.ts`), keyed by the server's environment: production
  and development answer on one workers.dev subdomain and must never read
  each other's list. The account's Macs come from the computer rows the
  list read already (no read of every account's Macs per poll), and a
  provider answer with no `data` is a failed read (502, reported), never an
  empty list.
- One list that leaves a computer out proves nothing. A client calls it
  gone only when the computer's own read (`GET /cloud/instances/<id>`)
  answers not found or deleted: the desktop keeps it listed, its key known
  and its connections saved until then (`cloudMachines.ts` `held`, the lane
  follower too), and so do ADE Web's account-only list and a brain's list.
  A saved chat's `computer: {state: "exists"}` outweighs a list that lacks
  it (`cloudSavedChatsSync.ts`), so a stopped computer's next message never
  goes to a new one.
- A server launch (`POST /cloud/launches`) whose create answer was lost (the
  client went away, the provider timed out) stays `making` while the provider
  makes the computer. Whichever adoption takes that computer (the minute tick,
  the list, a repeated start) links the launch to it in the same batch
  (`lostStartLinkStatement` in `store.ts`): the launch is `joining`, and the
  computer joins and runs the first message with no client. A start cancelled
  meanwhile is linked too, and the cron deletes that computer unless it
  checked in or its join code was used. A start that made nothing (no computer
  and no reservation of its request, 20 minutes after it) is failed, so its
  card offers Retry. The web app follows a start whose answer was lost (no
  answer or a 5xx) by its id, and shows the error with Retry only when the
  server has no such launch (404).
- The desktop keeps one record per lane launch in
  `<userData>/cloud-lane-launches/<launchId>.json` until its cleanup is done;
  a brain keeps its own in `<machine .ade folder>/cloud-lane-launches/`.

## From the CLI and agents

### The status read

`cloud.status` (`daex cloud status`) answers from one computer list and one
account read, wakes nothing and never throws for "no DAEX Cloud": `canStartLane`,
plan, credits, disk, computers, lanes (with `deletesAt`), sizes and
`defaultSize`, agent limits, `lanesComputerDeleted`. `list`, `hours` and
`limits` are narrow views. DAEX MCP read access, the phone and a projectless
brain can read it.

### A new lane

- `daex chat create --machine cloud [--size small|medium|large|xlarge] --prompt
  "…"` makes one computer for one new lane and starts the chat there; no `--size`
  uses `CLOUD_DEFAULT_TIER_SETTING_KEY`, else Small.
- `daex chat launch --machine cloud` (from the pushed branch; `--on
  uncommitted|local`, `--lane`, `--project`, `--clone` refused; a Linear issue
  must be whole JSON).
- `daex lanes create --machine cloud --name <n>` makes the lane alone.
- A CLI session on a new cloud lane starts only from the app (the brain parks the
  launch at `awaiting-client`).
- New lanes get the AI name like local ones; renames sync to `ade_lane_name` and
  the computer name (`cloudLaneNameSync.ts`).

**Who may start one.**

- **Scouts and the CTO** (`createLane`, `spawnChat` with `machine: "cloud"`,
  `runMachineAction`, or `daex cloud` / `daex apple` in their shell) go through
  the same cloud approval gate as any other agent (saved always-allow rules,
  limits, or a single approval card in their chat — never skipping approval and
  never asking twice via `confirmDestructive`).
- **Automations** with `execution.cloud` run each run as a launch under the agent
  limits.
- **Asking first**: `lane_launch`, `wake` (when the computer is asleep/stopped),
  and `cloud_phone` (once per session start) ask with the same `approve()` as
  `cloud.create`: a card in an attended chat, the agent limits (daily count,
  largest size, credits) in a full-auto chat or automation. When a full-auto
  chat (or scout) hits a limit or has unattended spending off, DAEX shows the
  approval card in that chat; when nobody is watching (an automation run, a
  DAEX MCP app, or a chatless caller), DAEX declines cleanly with no card. On a
  cloud approval card (Linux lane, Mac lane, wake, or DAEX Cloud iPhone), the
  one-time start stays the default action beside `Not now`, with the three
  always-allow choices tucked behind one compact menu control: this agent (a
  scout on every machine, or this chat; child chats do not inherit), any agent
  in this project (by git repository, on all machines), or all agents in DAEX.
  Only a person's own click on the card can save an always-allow (agents,
  automations, DAEX MCP apps and CLI callers can never grant or widen one).
  Saved rules live on the account in `CloudAgentLimits.alwaysAllow` (`GET/PUT
  /cloud/limits`), keep Linux, Mac, and Cloud iPhone separate (both Mac and
  Cloud iPhone use 5 credits a minute, 4 with ads, and both ask even in
  full-auto chats unless explicitly allowed), never apply to outside DAEX MCP
  apps, and still enforce credits, the daily count, largest size (Linux) and
  plan limits (when a limit blocks an always-allowed start in a chat, DAEX asks
  on a card instead of silently failing). The DAEX Cloud iPhone asks once when
  starting a new session and never per tap, screenshot, or follow-up action
  while that session is running. Every cloud approval card links directly to
  Settings › DAEX Cloud › What agents may do (`#cloud-agent-limits` on
  desktop/web, `CloudLimitsScreen` on iPhone), where every saved rule can be
  viewed and removed. Older apps that don't know `adeCloudLaneApproval` still
  render the one-time start and Decline via standard question options.
- **"May they start a Mac?"** (`CloudAgentLimits.allowMacStart`, default
  false in every preset): with "make or change computers" also on, a
  full-auto chat or an automation may start a DAEX Cloud Mac with no card,
  within the daily count; otherwise a Mac start shows the card unless a saved
  Mac always-allow rule covers the caller. Turning `allowMacStart` on is
  loosening the limits, so it needs the person. Desktop and web Settings show it
  under Largest size (`CloudAgentLimitsCard`), the phone in `CloudLimitsScreen`,
  the CLI as `daex cloud limits --allow-mac-start on|off`. `PUT /cloud/limits`
  keeps both `allowMacStart` and `alwaysAllow` through a save of any other
  field, and the `saveLimits` account call passes them on.
- **A computer with no lane** (`create`, `copy`, `move`) carries `makesComputer`:
  always a card in the agent's chat, refused when nobody can answer
  (`CLOUD_AGENT_NO_COMPUTER_MESSAGE`).
- **A chatless terminal** is refused (it cannot prove a person;
  `mayUseUserOnlyActions`).
- **DAEX MCP** with write access is an unattended agent; resize, delete, move,
  cancel and loosening limits always need the person; read-only connections can
  read the account (`remoteMcpCommandPolicy.ts`, `isCloudAccountRead`).
- **The card**: one question, an impact line, one line per yes; no "No" option
  (Decline says no); no answer in 5 minutes is no; a card closed by a stopped turn
  tells the agent nothing was done (`queueAgentNote`).

**How it runs.** The brain runs it through the server launcher
(`cloudLaneLaunchService.ts`); the CLI polls `cloud.lane_launch_status` every
2 s. The launch id is printed first; the same `--launch-id` answers or retries
that launch. `daex chat launch-status|launch-cancel <id> --machine cloud`. A
computer a brain makes itself joins with a device sign-in whose link goes to the
chat and as a push to the person's phones.

### A new lane with no computer of your own (the server launcher)

Every new cloud lane starts through the server (`launches.ts`); the web, phone
and cloud automations send it with no computer. Routes:
[`apps/account-directory/README.md`](../../../apps/account-directory/README.md#launches-from-the-web-and-the-phone).

- **Files** first: `PUT /cloud/launches/:id/files/:fileId` (≤10, 25 MB each; 300
  drafts / 2 GB per account, else 429 `uploads_full`).
- **Start**: `POST /cloud/launches`; the launch id is the create's request id, so
  it never makes two computers. Kinds `chat` or `lane` (a CLI goes as `lane` with
  `cli`). `lane.color` is the first palette color no listed lane uses.
  `project: { accountProjectId }` lets a caller with no computer start one.
  The app's own launch args ride as `launch` (`cloudLaunchAppArgs`,
  `shared/cloudLaneLaunch.ts`; the phone builds the same): each provider's own
  mode, Copilot's tiers, plan mode, a preset, the issues. Over
  `CLOUD_LAUNCH_MAX_ARGS_BYTES` they get lighter in one order: the display
  text, then the issues' longest texts cut (never under 256 characters, ending
  `[Cut to fit the size limit.]`), then the attachments. Settings that are over
  on their own refuse the start before a computer is made
  (`CLOUD_LAUNCH_TOO_BIG_MESSAGE`).
- **Git credential** is checked from the vault or the GitHub App before the
  computer is made (`git_credential_missing`, `github_app_not_installed`).
- **Join**: the computer's env carries `ADE_LAUNCH_ID` and a one-time
  `ADE_LAUNCH_JOIN` code (HMAC under `CLOUD_LAUNCH_JOIN_KEY`, valid 30 minutes);
  `cloudBootLaunch.ts` calls `POST /cloud/launches/:id/join` and completes the
  returned Clerk ticket with no browser (`approveSignInLinkDirectly`), headless
  Chromium as fallback, else `needs_approval` with one Approve tap. The join
  first notes the address it came from, so Clerk's new-device email is not sent
  for the computer's own sign-in (`apps/account-directory/src/newDeviceEmail.ts`:
  the account server sends that email itself).
- **Run**: the computer reads the facts, clones with its own Git sign-in,
  prefetches the agent's tool, and runs `chat.startLaunch` with the same ids,
  posting stage changes (`PUT .../stages`). Its args are the app's own `launch`
  with the facts on top (`launchPayloadOf`), checked by `chatLaunchArgs.ts`,
  which keeps a provider's own mode or tier only when it is a listed value. A provider that needs a sign-in there
  reports `waiting_for_sign_in` (30 minutes on the computer, 45 on the server).
- **The sign-in step's free way out**: on each read the server adds
  `signIn.freeModel`, the model **Start with … instead** moves the chat to, and
  the clients show its `label` as sent. It is the first DAEX Free Model while
  they reach the account, else OpenCode Zen's free model; none for a launch
  that continues a saved chat, a chat already on a free model, or when the
  account can't be read. `POST /cloud/launches/:id/free-model` asks the same
  gate: DAEX Free Models when they can take the chat (409
  `free_models_consent` while there is no answer yet: the client asks, then
  calls again), Zen's model when they can't or the account said no to them.
  The first message, its files and its id
  stay, the computer stays, `chat.switchedFrom` keeps the first choice (a Retry
  that sends it again keeps the move), it runs once per launch, and an outside
  agent (`origin: "mcp"`) is refused. The computer starts the chat on the new
  model on its next read (`cloudLaunchSignInWait.ts`, any free model). Zen is
  offered and taken only for a client that sends `?zenFreeModel=1`
  (`CLOUD_LAUNCH_ZEN_QUERY`) on its launch calls; any other client gets the
  DAEX Free Model or nothing, also after a no (the move then answers
  `free_models_consent`), and `free_models_unavailable` from the move when
  they can't take the chat.
- **A failed launch's computer**: a launch that never joined or never finished
  its sign-in loses its computer at the next tick, and a Retry deletes the old
  computer before it makes a new one. The exception is a computer the person
  used before the chat started (`launchComputerUse.ts`): a terminal or work
  named by its brain (`/use`, the activity report), another chat's copy or ad
  proof on it, an outside agent's message, or an automation run. The server
  keeps such a computer, and a Retry makes the new one beside it, within the
  computer limit. The launch record's `computerInUse` says so (on the active
  list too). A cancel keeps such a computer as well: the launch ends, and the
  answer names the kept computer (`keptComputerId`) and says so in its error.
  It deletes the computer only with `?deleteComputer=1`, which a client sends
  after the person saw that warning and said yes: the desktop launch card and
  the web card, `daex chat launch-cancel --machine cloud --delete-computer`
  (the person only), and `daex cloud jobs cancel`, whose approval shows it.
  Every other cancel sends none, and the desktop's own delete after a server
  cancel skips a kept computer. A brain that restarts during a sign-in wait
  reports "joined" before its new wait: that is the same wait (its step and
  its end stay, nothing is charged); only the sign-in stage done, or
  "running", "done" or "failed", ends it. A failed launch with a kept computer reads its
  error with "Your computer is still there with your work." added (the sign-in
  timeout: "…Start the chat again to get a new sign-in page."), worded on the
  server's record, so every screen says the same. The stored error stays as
  it was for the sweeps. A launch the server says is cancelled, from any
  screen, ends as a cancel on the desktop too, never a failure with a Retry.
- Messages sent before the chat exists queue on the server (`launchMessages.ts`).
- Continue launches: see
  [Continue a chat whose computer is gone](#continue-a-chat-whose-computer-is-gone-fork-continue).

### Automations whose home is DAEX Cloud

The server keeps the rule (`cloud_automations`, `automations.ts`) and watches its
trigger: schedules in the rule's IANA zone, webhooks forwarded by the relay and
signed per hook. Each run is a server launch under the agent limits; one at a
time per rule; a storm pauses the rule. When the chat ends, the cron saves chats
and backups and deletes the computer, keeping the lane. A run that cannot start
fails before anything is made and the person hears by push (and at most one
email a day per rule). See [automations](../automations/README.md).

### A scout's computer

A [scout](../bots/README.md) whose home is DAEX Cloud has its own Small
computer, on every plan including Free (Free pays for unattended time from its
credits by the normal price rules). `POST /cloud/launches` with
`kind: "bot"`, `bot: { botId }` makes it: no repository, lane or chat. One
live computer per scout (409 `bot_has_computer`, `botComputers.ts`); it counts
toward the plan's computer limit like any other. A CTO home computer made
before scouts is read as that project's CTO scout from its metadata.

- **Reading never wakes it.** Screens read a resting scout from the account:
  `GET /cloud/bots/:id/copy` (its memory and story, vault kind `cto_copy`,
  key `bot.<id>`) and the saved chat. A DAEX Cloud scout is never drawn
  asleep or offline.
- **Doing wakes it.** A send, an ask or a run wakes it; a plain-text send to a
  resting scout is queued (`BotQueuedSend`) like any queued message.
- **A scout's ask is never a person's act.** A queued message with
  `origin: "bot"` makes no proof, opens no ad window and resets no meter.
  Daily bounds per account: `bot_queue_asks` 2,000, `event_filter_checks`
  20,000, `bot_reads` 60 a minute.
- **Event wakes** carry the scout's filters, checked on the server first
  ([Event filters before a wake](../automations/README.md#event-filters-before-a-wake)).
  A cloud scout takes no signed webhooks.

Other account routes: `POST /cloud/instances/:id/sign-ins` (remote provider
sign-in, `CLOUD_REMOTE_SIGN_IN`), `POST /cloud/projects/computers/delete` (a
project's computers, `saveBeforeDelete`). The typed client is
`apps/desktop/src/shared/cloudApiClient.ts`; `/cloud/*` answers a browser only on
`WEB_CLIENT_ORIGIN`.

### The life of a lane's computer

Account-level calls (`cloudLaneLife.ts`, `cloudLaneAccount.ts`), by computer id,
never a pin.

- **Work check** (`daex cloud push-work --check --json`, `work-state`): lanes with
  uncommitted changes or commits no remote has (after one `git fetch --all
  --prune`). A failed read is `failed`, never `clean`; `github_refused` /
  `github_unreachable` say what GitHub did. A resting computer that saved its
  lanes is checked from its backups with no wake.
- **Secrets stop a push** (`cloudPushSecretCheck.ts`). Before push-work commits,
  it reads what it would send: the lane's changes (staged into a copy of the
  index) and every commit no remote has, then the commit again after its hooks.
  An added line holding one of the project's DAEX secrets (8+ characters, plain
  or base64/base64url/URL-encoded), a token with a known shape (GitHub, AWS, a
  private key, Stripe, Slack, Anthropic, OpenAI, Google, npm), or an added key
  file (`.env`, `.env.local` but not `.env.example`, `id_rsa`, `.netrc`, a
  `.p12`) stops the lane: nothing is pushed or committed. The lane reads
  `failed` with `reason: "secret_found"` and up to 5 `secretFiles`; a free
  keeps the computer, as a refusal. A read that can't finish (30 s, 64 MB) keeps
  the work too. Split, encrypted or binary secrets and shapeless passwords are
  not caught.
- **Delete lane / delete computer**: deleting a computer (`DELETE /cloud/instances/:id`,
  `cloud.delete`, and `cloud.lane_delete`, after a work check when deleting a lane)
  removes the computer along with its saved chats, CLI/shell copies, fork capsules,
  queued messages, and Git summaries (for a DAEX Cloud Mac whose drive delete waits
  on NoMac, those saved copies are removed immediately while backups and `@` menus
  leave at the sweep). Only `keepLane` (freeing the computer while keeping the lane)
  or explicit `keepChats: true` ("Keep its chats"; refused from an agent in
  `cloud.lane_delete`) keeps the saved chats readable.
- **A deleted computer looks like a sleeping one**
  (`cloudLanesWithoutComputer.tsx`): when its lane or chats were kept, the lane
  stays a normal row with a "Computer deleted" mark (machine id
  `ade-cloud-deleted`, which nothing routes to); right-clicking its Work lane
  header opens a menu with **Open in Lanes** and **Delete lane**, and the next
  message makes a new computer (optional size chip) and continues the chat.
  Lane links to a kept lane open its kept page (desktop: Settings › DAEX Cloud
  with the row selected).
- **Move this lane to** one of the person's computers (`components/laneMove/`,
  iOS `LaneMoveSheet`): awake → a batch move, then the computer is deleted after
  the source proves nothing changed (`chat.crossMachineBatchSourceChanged`);
  asleep with every lane saved → no wake: the destination deletes the computer
  with `keepLane: { onlyIfSaved: true }` and restores from the backup and saved
  copies (`keptLaneRestore.ts`); not saved → **Wake and move**; deleted → the
  kept-lane restore. Actions `cloud.kept_lane_move_preview` / `kept_lane_move` /
  `kept_lane_move_status` go to the destination's pin. DAEX Cloud is never a
  destination.
- **Delete after a check of the saved copy**: when the work check of a
  resting computer read its backups (`checkedBy: "backups"`, with the
  instance's `backups.restedAt`), the lane delete on desktop and web (the
  dialog and `cloud.lane_delete`) sends that stamp back as `onlyIfRestedAt`.
  The phone's Delete lane sheet reads the computer once as it opens (no
  wake): its warning shows that read's work, Delete waits for the read, and
  it sends that read's stamp the same way.
  The server deletes only while the computer still rests from that same
  rest, in the claim's one write (`claimSavedDelete`); a start since, from
  any device, refuses it with `409 work_changed` or `computer_awake`, nothing
  is deleted, and the person checks again (a notice, not a failure).
- **Keep the lane on a fresh computer**: push first, then the server deletes the
  computer with `keepLane` (`cloud_lanes_without_computer`).
- **A message to a chat whose computer is gone** (`chatMessages.ts`
  `sendThroughLaunch`) makes the lane's last size again for an app that sends
  `X-ADE-Pricing: 3`: Small, Medium, Large, X-Large or a Mac, from its
  `cloud_lanes_without_computer` row or its former computer's row. The lane
  list and the project overview's `withoutComputer` carry it as `sizeId`, so
  the size chip shows it before the send. A size the app names wins (on
  Linux, also for a Mac lane). One that can't start now (credits, the
  computer limit) is refused as a new start of it is, and the message is not
  kept: no other size is made. A Mac lane the Mac switch no longer reaches
  reads and starts as the plain lane it shows (Medium). The setup-memory rule
  still moves a Small up. An older app keeps Small, or bigger if the project
  needs it, and a Mac lane its Mac.
- **Size change**: a resize in place when the kind stays, else a move; it starts
  when the agent is idle or now (`prepare-stop`). While it runs, the lane's chat
  sends through the account queue (files and comments wait in the box), shows one
  slim job bar above the prompt (`CloudLaneChatStatus`), and Cancel works until
  the copy starts.
- **An agent asks**: `daex cloud resize --request --size large --reason "…"`
  (`cloud.tier_request`) posts a card; the person answers above the prompt box;
  answers go to the chat's own machine by its pin (`cloud.tier_request_answer`,
  user-only), and the outcome is told to the agent (`tellRequestingChat`,
  `createTierRequestTelling`). An unwatched agent cannot resize.

### Lanes, chats and saved work from the CLI

`cloudLaneVerbs.ts`: `daex cloud lanes` (every lane once, on a computer or
`computer_deleted`; `--stale`), `chats`, `sessions`, `backups`, `jobs`,
`project`. Reads wake nothing and work from any folder. Writes (`lane_delete`,
`lane_free`, `saved_chat_delete`, `session_delete`, `backup_forget`,
`job_cancel`, `lane_start`) ask with a card; `lane_keep` needs none. A name two
lanes share is refused with their ids.

## Guidance for agents

One text: `apps/desktop/resources/agent-skills/daex-cloud/SKILL.md`, loaded as the
`daex-cloud` skill and served by DAEX MCP as the `daex-cloud` prompt, shown only
to accounts with access (`setAdeCloudSkillVisible`). It holds no rates; agents
read them from the status.

## The machine template

`infra/ade-cloud/` builds the image. It sets `ADE_HOST_INSTANCE_ID=cloud:<host>`
and `ADE_CLOUD_INSTANCE_ID` (the only variables DAEX reads to know it is on a
cloud computer). Each release builds, tests on a real computer and promotes the
channel's image only on a pass (`.github/workflows/cloud-template.yml`,
`infra/ade-cloud/promote-template.mjs`). `/home/node` is the billed disk; pinned
agents are baked into `/opt/ade-tools`; others download into
`/var/cache/ade/tools` (≈7 GB budget). See
[agent tools cache](../onboarding-and-settings/agent-tools-cache.md#cache-layout-on-disk).

## Updates

Cloud computers update themselves (image and DAEX) only when idle
(`updates.ts`): before sleeping, the keep-awake loop asks
`GET /cloud/instances/:id/update-check`. Only a tested image
(`auto_update_<channel>`); a computer follows the track of the app that made it.
While one of the person's own computers is on Beta (`machines.update_track`, its
heartbeat), every cloud computer is made on Beta, whatever started it, and a
Stable one moves to Beta at its next idle check (`accountOnBeta`,
`followAccountTrack`); it never moves back.
Each brain start posts `POST /cloud/instances/:id/booted`; no report in 15
minutes rolls back once to `previous_template`. Automatic updates use a free
window, not the person's credits. Clients show "Updates itself when idle",
"Updating…" or "Update failed" with Retry.

### The status menu

The header menu (`CloudLaneComputerPanel.tsx`) reads one account call when it
opens (`window.ade.cloud.computerStatus` → `GET /cloud/instances/:id/status`,
`computerStatus.ts`), never on a timer, never waking. It combines the provider's
signed status webhook (`POST /cloud/agent37/webhook`, `AGENT37_WEBHOOK_SECRET`,
registered with `scripts/register-agent37-webhook.mjs`), the brain's activity
report (`POST /cloud/instances/:id/activity`, `cloudActivityReporter.ts`), the
provider's health and the newest disk measure.

## Rules on a cloud computer

`cloudComputerRules.ts` (`isAdeCloudComputer`):

- **One lane per cloud computer** across projects (archived lanes count, the
  primary never does), checked wherever a lane row is created
  (`cloudComputerLaneHold.ts`, `CloudComputerLaneLimitError`). See
  [Lanes](../lanes/README.md#one-lane-per-ade-cloud-computer).
- **Codex runs with full access** (approval `never`, `danger-full-access`),
  except plan mode, side chats, agent-started and recovery chats and host
  policies. An agent never lifts a chat past its own level.
- Every agent's prompt carries one line about the computer's memory, growing
  its disk (`--free`, no card) and asking for more memory (`--request`)
  (`describeAdeCloudComputer`). On a full computer (`/dev/kvm` present) it adds
  that a Windows VM can test a Windows build, to offer and start only after the
  person says yes (`daex-cloud` skill, `references/windows-vm.md`).
- **Where an agent may write.** On a Linux cloud computer the worktree rule
  every prompt carries (`laneWriteScopeSentence`: the system prompt, the lane
  directive and the Claude background prompt) widens: repository changes stay
  in the worktree, and the home folder and Docker are the lane's too, asking
  the person before anything heavy. Without it agents refused a Windows VM, or
  put its disk inside the repository, where lane backups carry it. A cloud Mac
  keeps the normal rule (only `~/drive` survives a stop).

## Sleep and busy rules

### Busy and idle

One list, `decideCloudBusy` (`cloudKeepAwake.ts`); unknown is busy.

- **Busy**: a running turn or command, a working agent CLI, setup, a launch, a
  clone, a move or copy, holds in `$ADE_HOME/cloud/holds/*.json`, someone
  watching a tool (`noteWatching`, from the desktop, the web or the phone), remote work still running
  after 10 s (`cloudRemoteWorkHold.ts`), and a live terminal a chat watches
  (`daex terminal watch`, reason `terminal_watch`), at its prompt or silent,
  for the watch's own lifetime (2 hours by default, 24 at most). A disk grow
  or update waits for a watched terminal as for a running command.
- **Idle**: a shell or agent CLI at its prompt, a chat waiting on approval, and
  anything silent for 60 minutes. On a Mac, whose stop ends the session and a
  live approval card with it, a chat waiting on the person holds the Mac up
  for 15 minutes from the start of the wait (`waiting_on_person`,
  `CLOUD_MAC_WAITING_ON_PERSON_GRACE_MS`), then it stops as usual. A Linux
  sleep usually keeps the card in memory: the saved row reads Needs you (status
  `waiting`), the saved copy shows the card, and the answer wakes the computer.
  An agent that works on past its open card (`daex secrets request` in the
  background) is busy, not waiting (`worksPastOpenCard`).
- **Closing a card** hides it at once and shows the chat at work while the
  computer wakes; a failed answer brings it back (`closingPendingInputs.ts`).
- **A card whose session died with its computer** (a Mac that stopped, a crash, a
  sleep that lost its memory) has nothing waiting on it. Any answer, a no
  included, continues the chat with a message that says it. A typed key or secret
  is not saved and never in that message: the agent asks again. Any provider, any
  computer (`settleUnclaimedPendingInput`).
- **A chat an agent starts on a new cloud lane** has nobody to answer its
  prompts, so an Auto or full-auto chat's one runs at that level too unless the
  command names a mode (`withCallerAccess`).
- **Typing** in a cloud chat sends `chat.warmupModel` (`sdkOnly`) at most every
  30 s (`CLOUD_TYPING_PING_MS`); it keeps an awake computer awake (within 20
  minutes of real work, `CLOUD_TYPING_KEEPS_AWAKE_MS`) but never wakes one.
  `cloudRemoteUseKind` is the one rule for what counts as use.
- Three minutes after the last work the brain calls
  `POST /cloud/instances/:id/idle` (with its backup report id); the provider's
  5-minute timer is the backstop. DAEX's own background writes
  (`isBackgroundAdeWrite`) never wake or keep awake.
- The server answers that ask `409 computer_busy` while a person just started
  something for the computer (`idleSleep.ts`): a launch for it under way, a
  chat message queued for it, or a wake or use in the last minute. Only rows
  from the last 10 minutes count, each refusal is an `idle_refused_busy` power
  log row with its cause, and the third ask in a row sleeps it anyway, however
  far apart the asks come. Only a power change or a person's act (a start or
  wake, a message, a queued message) starts the count again; a launch's own
  stage reports never do. The brain reads the refusal as a wake and asks again
  after its whole idle wait.
  A message queued while the provider puts the computer to sleep meets its
  freeze, so the server wakes it again once that sleep is done
  (`idle_sleep_rewoken` power log row with the message id, then a `wake`):
  once a message, and only for one that came in the minute before the ask or
  during it. A Mac's rewake is a new session that waits for the stop's drive
  save; its brain drains the queue at its start.
  The person's Sleep, the server's own sleeps and stops, and a delete never
  wait.
- **The idle sleep's freeze** (`cloudKeepAwake.ts`, `cloudDeleteFreeze.ts`).
  After the rest save (which can take minutes and stops on use) the brain
  freezes, looks for work once more, closes its relay link
  (`pauseForSleep`), then asks. A remote call or sync command notes its use
  before its door runs: use before the freeze cancels the sleep, and use
  during the look ends the freeze at once, so that work goes ahead. From the
  ask on, work is refused before its handler with `computer_sleeping`, and
  refused work is not use (no idle clock, no use report, no ping): the paired
  channel's writes, write tools and every personal-chat write
  (`isPersonalChatWrite`), sync's machine work (`isSyncMachineWork`, also on
  the brain-level socket), terminal input (a failed `terminal_input_ack`:
  `computer_sleeping`, or `computer_deleting` under a delete's freeze), queue
  drains (held). The freeze ends when the server refuses or the ask fails (at
  once), at the wake, and with the brain (memory only). A wake is a late
  look (the 2 s watch ran over 4 s late by the monotonic clock: the Linux
  provider pauses the VM with both clocks counting, measured 33.964 s wall =
  33.964 s monotonic over a 34 s sleep) or the wall clock running ahead of the
  monotonic one by over 2 s, each confirmed by the server's read after 10 s
  awake since its yes: a stalled event loop or a step of the wall clock alone
  (a time correction) reads `sleeping` and the freeze holds. A desktop's
  write that can't reach a computer the provider still reads running (its
  relay is paused for the freeze) waits up to 5 minutes for a refusal to bring
  the link back or for the sleep, which the same wake for use as a sleeping
  computer's starts (`waitOutCloudFreeze`); it goes out once after. A send the
  queue wakes a computer for ends that machine's asleep backoff
  (`noteCloudWakeRequested`), and its bubble stays, as sent, until the live
  chat shows it (at most 10 minutes). Past the limit awake after the server's yes (Linux 90 s, a Mac's
  stop 5 minutes) the brain reads the instance every 30 s and lifts only when
  it reads running (a Mac: `status` and `mac.state` both `running`, which
  only this session can be: NoMac holds the next start until this VM is
  gone); stopping, stopped or a failed read keeps it shut
  (`cloud.idle_sleep_did_not_happen` when it lifts). Each end opens the relay
  link and counts as a wake (queued messages drain). Clients: a refused chat
  send goes to the account queue with the same `clientSendId`; a refused
  launch shows "Waking …" on its card, waits up to 5 minutes for the wake (a
  Linux wake takes seconds; a Mac's stop and new start longer) and sends the
  same launch id again; its Cancel stops the wait; out of time it fails with
  a sentence and keeps Retry;
  `--machine` prints the sentence.
- **The person's Sleep** runs `prepare-stop --timeout 20 --for-sleep` (stop turns,
  save chats and backups, freeze new work), then sleeps.
- `prepare-stop` marks chats whose turn it interrupted, so their saved row reads
  Stopped, not Done.
- Capsules and copies are replaced atomically and each owns its storage key
  (`storageSweeps.ts`).

### A resting computer in the clients

- **Asleep is not offline** (`machineIsCloudResting`), but its rows stay
  `online: false` for every guard.
- **Finding it asleep**: when a call times out, the desktop asks once
  (`asleepForUse`, `remoteCloudAsleepChecks.ts`); if asleep the link closes
  quietly and lists show saved chats. Only machines known as cloud computers are
  asked (`knowsBox`).
- **Saved rows give way to live rows** once the computer answers
  (`reconcileAgentChatSavedCopies` in `shared/chatHistoryMerge.ts`).
- **Waking**: a send wakes it (15–30 s); the pane shows "Waking the computer…";
  `user_message.sentAt` keeps when Enter was pressed. Tool panels wake on a
  click (`CloudToolGate`). Every wake for use logs `remote.cloud_woken_for_use`.
- **While resting**, saved rows carry the chat's settings and lane color; thread
  comments and pasted files stay on the
  device (`heldChatAttachments.ts`) until a send carries them.
- **The @ menu reads the same asleep as awake.** The rest save asks each project
  for its mention rows but machines (`listMentionSnapshotRows`) and each lane's
  file and folder names (`listQuickOpenPaths`, ignored files left out), builds
  one copy (`shared/cloudMentionSnapshot.ts`: ≤900 KB, ≤500 rows a kind) and
  uploads it (`PUT /cloud/mentions/:machine`) when it changed and every read
  worked. Clients rank it with the computer's own rankers
  (`rankChatMentionMenu`, `rankQuickOpenPaths`); machines come live from the
  account. Desktop and DAEX Web read it through the account call
  `mentionSnapshot` (`cloudMentionSnapshotCache.ts`), the phone through
  `CloudAtRestStore.mentionSnapshot` with Swift rankers. A client downloads it
  once per sleep (re-asks at most every 30 s; the first read waits ≤800 ms).
  With no copy yet, the menu shows the saved chats, lanes and open PRs from the
  Work slice (`chatMentionClientRows.ts`; the phone has no PRs or files). A
  deleted computer's chat lists no files.
- **Still wakes before a send**: a permission/mode change, saving or scheduling a
  draft, dismissing a question card, a screenshot added from a tool.
- **Per-account client state** (`state/accountScopedStorage.ts`): cached lane
  index, kept lanes and access state are dropped on sign-out or account change.
- **Saved chats** carry `computer: exists | deleted` (with reason) or `null` (a
  copy that moved to the person's own machine; listed nowhere).

### Disk and memory

- **Disk guard** follows the computer's own disk
  (`diskPressureThresholdsForSize`): turns stop at 5% free, heavy jobs at 10%,
  warning at 15%. The disk grows 4 GB at 85% while idle (one grow at a time).
- **A Mac's drive** is a fixed 20 GB and never grows. Its refusal says how to
  make room (caches and build output a build makes again; a shell on the lane
  still works). The agent's prompt names the drive, `df -h ~/drive` and what is
  safe to delete, in chats and in CLI sessions (`cloudMacCliGuidance`). A Mac
  lane's partial clone gets no background history fill: it would download the
  history the partial clone saved. While it runs, its brain adds the drive's
  use (a statfs of `~/drive`) to its activity report, sent again only when the
  use moves a whole percent of the drive, with the NoMac session its boot job
  named (`ADE_CLOUD_MAC_SESSION`). The server keeps it only when that is the
  Mac's session now (migration 0091), so a past run's late report keeps
  nothing, and a drive with no session keeps nothing. It returns it only for
  that run: as the status
  read's `disk` and the list's `mac.drive.live`; a stopped Mac or a new run
  before its first report shows the saved number. The lane menu (desktop, web,
  iPhone) and `daex cloud status` show "Drive 17 of 20 GB used"; from 80% used
  it is a warning with one line on what happens next (download caches go at
  15% free, the Xcode build data at 10%; new agent work pauses at 5% free).
- **A Mac's drive care** (`cloudMacDriveCare.ts`), stage A: on the
  keep-awake's minute check (no timer of its own), below 15% free and at most
  once an hour (10 minutes after a run that left a cache because its tool ran:
  Xcode's app stays open about 70 s after each build; also across restarts:
  the last report), the brain
  removes download caches in a fixed order (what is usually biggest and
  quickest first; nothing is measured before) until 20% is free: Xcode build
  data of an earlier Mac session (only while Xcode's DerivedData link is
  there), and project folders of a gone project or unused for 3 days (not
  Xcode's shared caches beside them), then Xcode index data, then the npm,
  Yarn, CocoaPods, SwiftPM, Carthage, Homebrew, pip, Cargo, Gradle and Bun
  caches, then `pnpm store prune` (never a plain delete: `node_modules` may be
  hard links) and `git maintenance` (loose objects, incremental repack; no
  prune). Each cache is found where its tool keeps it; only a real path inside
  `~/drive/.cache` (or the pnpm store at the drive's root), on the drive's
  device, with no repository at it or above it, goes, so a cache that links
  anywhere else (a repository, `src`, DAEX's data, a person's folder) stays.
  The process list and the path are read again right before each folder
  moves, and a tool's caches wait while one of its programs runs (the program
  or its interpreter's script, never a word in a command line); a tool that
  starts between that read and the move can still lose a folder it just
  opened. A setup in progress skips the run. A folder is renamed into
  `~/drive/.daex-drive-care-trash` (never followed when it is a link) and then
  removed off the event loop; a folder a link may point at is made again,
  empty. The report is `<adeHome>/cloud/mac-drive-care.json` (written when a
  run starts, then with what each cache freed, or `skipped` with the program's
  name) and the log event `cloud.mac_drive_care`. On a Mac, Xcode's DerivedData
  and the npm cache are on the drive (NoMac links them there), and pnpm keeps a
  store at the drive's root for projects on it; the Yarn, pip and Homebrew
  caches and the simulators default to the system disk, which a stop erases
  and which is not the 20 GB, so they are skipped.
  Stage B: when the drive still has under 10% free after all of stage A, the
  same run removes this session's DerivedData but each project's package
  checkouts (`SourcePackages`) and plist: its build products, logs and index,
  and the module caches beside the projects (the next build is a full one),
  with the same checks (Xcode's programs not running, path rules). The
  report's `stage` is then `B`. When the build data went (or left for the
  trash, when the trash's delete failed), each chat on the Mac used in the
  last 2 hours (at most 5 per project, and not one with no use since its last
  notice; warnings keep their own record) gets a notice with the freed space and what
  went (`cloudMacDriveCareNotice`) and a note its agent reads on its next
  turn. Any other run tells no chat. Agent CLI sessions in a
  terminal get no notice.
  Before anything goes, the agents of those chats hear the drive fill: one
  note ahead of the next turn as the free share falls under 20%, 12% and 7%
  (what goes at the next step), never again for a step until the share is 2
  points back above it. A step no chat got is tried again 10 minutes later.
  The steps live in memory: a restart may repeat the deepest one, once.
- **Setup that fills the disk**: `ENOSPC` with a real shortfall grows the disk (at
  most four times per launch) and resumes setup after the restart; the disk a
  repository needed is remembered 90 days (`cloud_repo_disks`).
- **Memory** (no swap; out of memory restarts the computer): setup runs beside a
  guard that stops it below a tenth of memory (`laneSetupMemoryGuard.ts`); a
  machine-wide guard (`cloudMemoryGuard.ts`) kills the biggest process below a
  twentieth, never the brain, and tells the chat named by that process's
  `ADE_CHAT_SESSION_ID` (`reportCloudMemoryKill`; agent CLIs in terminals get no
  notice).
- **A launch that needs more memory** on the default size moves Small → Medium
  once (`cloudSetupUpsize.ts`, `launchAutoSizeCheck`); remembered 90 days
  (`cloud_repo_sizes`). A picked size is never moved.
- The image adds build tools, a `bwrap` wrapper for Codex's sandbox under gVisor,
  the GitHub CLI with DAEX's `gh` shim, and a login-shell PATH fix
  (`infra/ade-cloud/README.md`).

## Timed wakes and event wakes

- **Timed wakes**: the computer sends its next timer (`PUT /cloud/wake`, a row
  in `cloud_wakes`; `DELETE` when none is left). A Linux computer sends its
  wake URL and the cron wakes it 2 minutes early; a Mac sends no `url` and the
  cron starts a new Mac session 4 minutes early (`CLOUD_MAC_WAKE_LEAD_MS`).
  Each is a `timed_wake` power row (`woke`, `awake`, `gave_up_capped`,
  `gave_up_unreachable`). The next timer is the soonest of every project's and
  the personal chats' scheduled work, scheduled sends (drafts), automation
  crons, chat waits' deadlines, chat notify webhooks' retries and PR watches'
  deadlines (Ship's review-bot grace, the no-CI warning, a merge notice to
  retry) (`readMachineNextScheduledWakeAt`). A timer due within 5 minutes (6 on a
  Mac, so it never stops just to start again) keeps it awake. A timer more
  than 10 minutes past due is stuck, and it does not keep the computer awake
  (`CLOUD_OVERDUE_TIMER_IGNORE_MS`). A scheduled send held because its chat
  moved to another machine, or one more than 10 minutes past due, is not part
  of the next timer (`nextWakeableDraftFireAt`). Both still go when the
  computer is awake. Woken
  (`onWoke`), the computer re-arms all of them from the wall clock
  (`rearmMachineTimersAfterWake`: overdue sends go at once) and reads every
  watched PR (`prWatchService.evaluate({ force: true })`), because timers
  count a monotonic clock that stops while it is frozen. The brain opens every
  project at start (`cloud.project_open_at_start`) so timers survive restarts.
- **PR wakes**: at each rest the computer hands the server every live PR
  watch (`daex prs watch`, `daex prs ship`; `PUT /cloud/instances/:id/pr-wakes`,
  one row per PR, at most 20, with the head, last change and whether CI still
  runs). The server polls them with ETags (`prWakes.ts`) and wakes the
  computer on news. The whole list goes at every rest, and `[]` once when
  none are left. If the computer cannot read a project's watches, it sends
  nothing, and the server keeps its last list. `serverWatched: false` (no
  GitHub App sign-in), an older server, a failed send or a failed read leaves
  the computer to wake itself (`cloudRestWake.ts`). On Linux, the sleep goes
  with a timed wake 3 minutes after the rest while CI runs, and 10 minutes
  after it otherwise. On a Mac, the wake is always 30 minutes after the rest,
  because each wake starts a new Mac session. A watch with a repository the
  server would refuse is left out of the list; a head that is no commit id
  goes as none.
- **Event wakes**: the computer lists topics (`PUT
  /cloud/instances/:id/event-wakes`: a Linear organization it is connected to, a
  Linear agent account, the account's webhooks); the relay reports events
  (`POST /cloud/internal/event-wake`) and the server wakes listeners at most once
  in 5 minutes.
- **A subagent's report**: a child whose parent chat is on a sleeping cloud
  computer (Linux or Mac) starts that computer and delivers the report once it
  is up (`deliverWake`, `agentMachineBridge.ts`). An offline machine that is
  no cloud computer, or a start the account refuses, leaves the report in the
  outbox to try again. The outbox delivers to each machine in order, and to
  different machines at the same time: a Mac that takes minutes to start
  delays only the reports for that Mac (`crossScopeChats.ts`). `daex chat send` and `daex chat message` to a chat on a
  sleeping cloud computer wake it the same way; a read does not.

Both are use: they bill credits and restart the idle-cleanup clock.
