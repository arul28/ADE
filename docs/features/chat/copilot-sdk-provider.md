# GitHub Copilot SDK provider

Copilot chats run on the official `@microsoft/copilot-sdk` (the 2.x line that
replaced the deprecated `@github/copilot-sdk`), driving the Copilot runtime
that SDK ships (pinned and downloaded by DAEX). It is an SDK provider
like Droid and Cursor, not an ACP provider: DAEX never starts `copilot --acp`.
The provider id is `copilot`. Terminals run the separate pinned `copilot-cli`.
A new terminal passes its first prompt as `-i <prompt>` on every platform
(`shared/cliLaunch.ts`); Copilot holds it until its MCP servers connect. Text
DAEX types later starts with End, not Ctrl+E (`writeAgentCliInput`): in 1.0.117
Ctrl+E in an empty composer before the first message opens the "Where should
this session run?" picker, which swallows what follows.

Read before changing the Copilot branch of `agentChatService.ts`,
`services/chat/copilotSdk*`, or Copilot permission/model mappings in the
renderer or iOS.

## Source file map

| Path | Role |
|---|---|
| `apps/desktop/src/main/services/chat/copilotSdkWorker.ts` | Forked worker (`copilotSdkWorker.cjs`): one `CopilotClient` and its SDK sessions. |
| `apps/desktop/src/main/services/chat/copilotSdkPool.ts` | Worker lifecycle, keyed by CLI path, config home and env fingerprint; ref-counted. |
| `apps/desktop/src/main/services/chat/copilotSdkProtocol.ts` | App ↔ worker messages. |
| `apps/desktop/src/main/services/chat/copilotSdkEventMapper.ts` | SDK events → DAEX chat events. |
| `apps/desktop/src/main/services/chat/copilotSdkPermissions.ts` | "Allow for this session" rules (`copilotSessionApproval`, `copilotSessionApprovalLabel`). |
| `apps/desktop/src/main/services/chat/copilotSlashCommands.ts` | Copilot's slash commands: menu rows, DAEX-owned commands, command answers. |
| `apps/desktop/src/main/services/chat/copilotSentry.ts` | Which failures become Sentry issues vs Logs. |
| `apps/desktop/src/main/services/chat/copilotModelsDiscovery.ts` | Model rows, Auto-only fallback, saved catalog, the account's Auto tiers on the Auto row. |
| `apps/desktop/src/shared/copilotAutoTier.ts` | Fusion tiers and Intelligence: normalizing old values, the account's options, plan refusals. |
| `apps/desktop/src/shared/copilotShellAuth.ts`, `renderer/components/chat/CopilotShellAuthCard.tsx` | Shell password prompts: types, action names, the person-only card. |
| `apps/desktop/src/main/services/chat/sdkWorkerProcess.ts` | Hidden worker commands for the SEA runtime (`__ade-copilot-sdk-worker`, also Cursor, Droid, Pi). |
| `apps/desktop/src/main/services/ai/acpExecutables.ts` | `resolveCopilotSdkRuntime` (chat runtime) and `resolveCopilotExecutable` (terminal `copilot-cli`). |
| `apps/desktop/src/main/services/ai/copilotSdkLoader.ts` | Loads the SDK inside the worker only. |
| `apps/desktop/src/main/services/ai/providerConnectionStatus.ts` (`buildCopilotConnection`) | Settings/availability status from the SDK's live sign-in check. |
| `apps/desktop/src/main/services/ai/providerTaskRunner.ts` | One-shot tasks (titles, summaries) on a utility session. |
| `apps/desktop/src/main/services/usage/extraProviderQuota.ts`, `providerQuotaParsers.ts` | Premium-request quota. |
| `apps/desktop/src/main/services/chat/agentChatService.ts` (Copilot branch) | Open, send, steer, queue, interrupt, resume, close, permissions, goals, MCP, rewind, fork. |

## Gotchas

- **Old chats resume by id.** `copilotSdkSessionId`, or an older chat's
  `acpSessionId`, is the SDK session id. If Copilot lost the session, DAEX opens
  a new one and says so; earlier messages stay visible but Copilot cannot see
  them.
- **Background tasks never start user MCP servers** (below); they fail closed.
- **The CTO's MCP header must be a plain record** (`leaseHeaderRecord`); an
  array made Copilot drop the whole config and the turn silently.
- **Every turn must consume the staged context**
  (`consumePendingTurnContextPrefix`), or a CTO on Copilot runs with no memory.
- **No fall-forward.** The runtime is version-paired with the SDK. An org policy
  floor above the pin (`managed_client_update_required`) fails with "Your
  organization's GitHub Copilot policy requires Copilot X or newer…"; only a DAEX
  update fixes it. Log: `agent_chat.copilot_client_update_required`.
- **A token variable beats `copilot login`.** A classic `ghp_` token in
  `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN` is rejected; Settings
  names the variable.

## Runtime and pins

- The SDK is also a dependency of `apps/ade-cli` (same version): the
  standalone runtime's build installs only that package, and the CLI bundle
  inlines the SDK from there. Bump both together; `verify-built-cli.mjs`
  fails a build whose bundles name a package `apps/ade-cli` does not install.
- `@microsoft/copilot-sdk` 2.0.7 (`apps/desktop/package.json`) ships runtime
  1.0.120 (SDK protocol 4) in `@microsoft/copilot-sdk-<platform>`. DAEX pins
  it as tool `copilot` (from `package-lock.json`) and downloads it to
  `~/.ade/tools`; the installer does not carry it.
- The worker starts it as a child process with
  `RuntimeConnection.forSpawnedStdio` (`--headless --no-auto-update
  --log-level error --stdio`) and client `mode: "coding-agent"`. SDK 2's own
  default is to load the runtime into the worker process; DAEX never does,
  since it runs its own pinned runtime with its own env and home.
- The terminal pin `copilot-cli` (`apps/ade-cli/scripts/pins/copilot-cli.json`)
  is 1.0.120 too, so a chat and a terminal run the same Copilot. The runtime
  must stay the version its SDK names (the SDK's `package.json`
  `copilotCliVersion`); move `copilot-cli` to that version with a chat bump.
  Both share `~/.copilot`, so a session one wrote can be continued in the
  other; that is the pairing to check after a bump.
- A chat bump is `npm install @microsoft/copilot-sdk@<v>` in `apps/desktop` and
  in `apps/ade-cli`, then `npm run tools:manifest` in `apps/ade-cli`; a terminal
  bump is `npm run tools:pin -- copilot-cli <v>`.
- SDK 2 groups session options (`inference`, `permissions`, `interaction`,
  `mcp`, `events`, `tools`, `state`, `filesystem`, `instructions`, `skills`,
  `github`); the worker's `sessionConfig` is the one place that builds them.
  Upstream's migration guide is `docs/v2-breaking-changes.md` in
  `microsoft/copilot-sdk`.
- Download happens at launch / `daex serve` when the machine shows signs of
  Copilot (CLI, token env, `~/.copilot`, `gh auth`), else on first status hit or
  first chat/task. See
  [agent-tools-cache.md](../onboarding-and-settings/agent-tools-cache.md#which-tools-a-machine-fetches).
- `resolveCopilotSdkRuntime` order: `COPILOT_EXECUTABLE` /
  `GITHUB_COPILOT_EXECUTABLE`, pinned download, SDK platform package in
  `node_modules` (source checkout), previous pin, else missing. A candidate needs
  its `runtime.node`. The machine's own `copilot` is never used.
- Self-update is off (`--no-auto-update`, `COPILOT_AUTO_UPDATE=false`).
- Unpinned hosts (Windows on Arm) read "not available on this machine".

## How it runs

- **One worker per chat** (the chat id is in its env). Account reads (models,
  sign-in, quota, utility tasks) share one worker per environment. Workers are
  disposed after a short grace once unheld.
- **Crash recovery.** A dead worker marks the turn interrupted and cancels open
  questions and approvals; the next message starts a worker and resumes the
  session by id.
- **Remote machines.** The worker runs on the lane's machine; actions on a
  Copilot chat take the chat's pin.

## Auth and plan

- The runtime uses the machine's login in CLI order: `COPILOT_GITHUB_TOKEN`,
  `GH_TOKEN`, `GITHUB_TOKEN`, stored `copilot login`, then `gh auth`.
- Sign-in runs the pinned CLI's `copilot login --device-code` in a private PTY
  (`agentCliLoginRunner.ts`) and shows GitHub's code. Only the exit after
  approval counts (Copilot rewrites `config.json` when login starts).
  `config.json` is JSONC (`parseCopilotLoggedInUsers`).
- Status is `client.getAuthStatus()` on every refresh (no session, no MCP). The
  disk check is a fallback only when the probe fails.
- **Auto-only plans** get an empty model list; DAEX offers `github-copilot/auto`
  ("Auto").

## Models

- `client.listModels()` in the worker, saved to
  `copilot-model-catalog-cache.json` in the DAEX data folder, TTL 6 h
  (`COPILOT_MODELS_TTL_MS`). No saved list → Auto only.
- Rows keep id (`github-copilot/<model>`), window, output limit, vision,
  reasoning efforts, context tiers, billing multiplier. Disabled-policy rows are
  hidden.
- Window = prompt budget per tier from `billing.tokenPrices` (long tier from
  `longContext`), else `capabilities.limits`.
- Effort comes only from the model's `supportedReasoningEfforts`. Since SDK
  1.0.34 these are the model's own strings (low through max, and `none` or
  `minimal` where a model lists them), and the worker passes on whatever level
  the chat holds; the chat only holds a level its model lists. The terminal
  passes the same level as `--reasoning-effort` (Claude's `ultracode` becomes
  `xhigh`). Model, effort and context tier change live via
  `session.setModel(...)`; no restart.
- **Served-model notice.** When the reply's model differs from the picked one,
  one notice per served model ("Copilot used <served>, not <picked>…"), or the
  switch reason from `session.model_change.cause`. Never for Auto.
- **Context tier** (`copilotContextTier`: `default` | `long_context`) is kept
  only on rows listing `long_context`. The chip toggles it.
- **Auto profile: Copilot Fusion** (`copilotAutoTier`: `standard`, `high`,
  `max` or `intelligence`; `shared/copilotAutoTier.ts`) replaces the effort
  picker on Auto. Auto and Fusion are two engines in one picker slot: Auto
  (`balance`, Fusion Standard) picks one model per message; Fusion High and
  Max (`hydrafusion`, `hydrafusion-max`, `auto.tiers[].type: "fusion"`) can
  run several models in passes (Single, Cascade, Critique). Copilot's pickers
  show "Copilot Fusion" in Auto's place when the account is offered a Fusion
  tier, and "Auto" otherwise; DAEX names the Auto row the same way
  (`copilotSdkModelDescriptors`). Intelligence is an Auto "Optimize for"
  preference, offered only when the account lists it. Fusion Fast is never
  user-pickable (`pickerVisible: false`).
  - **Sent as** `model: "fusion"` plus `github.capi.fusionTier` on
    create/resume for a Fusion tier, `model: "auto"` plus `github.capi.autoTier:
    "intelligence"` for Intelligence (the two options cannot be combined); the
    stored model id stays `auto`. Live: `session.setFusionTier(tier)` (or
    `setAutoTier("intelligence")`), and `setModel("fusion", { fusionTier })`
    when the chat moves back to Auto.
  - **Old values keep working.** A saved `balance` (and the retired
    `efficiency`) is Standard; the runtime's `hydrafusion` and
    `hydrafusion-max` (in `session.model_change`) are High and Max
    (`normalizeCopilotAutoTier`). The CLI, the phone and older clients may still
    send `balance`.
  - **Only the account's tiers.** The worker's `models` read is the whole
    `models.list` answer, and its `auto.tiers[]` rides on the Auto row of the
    model catalog (`copilotAutoTiers`, cache version 5, which also names the
    Copilot login the list was read under), per machine. A tier
    Copilot hides from pickers is left out; one it lists but refuses (`status.enabled:
    false`, e.g. "This tier is not available for the user's Copilot plan") is
    shown disabled with that reason. With no metadata yet the picker offers
    Standard alone; High, Max and Intelligence are never offered blind. A
    refused live switch posts Copilot's own reason and keeps the last profile
    (`copilotAutoTierRefusalMessage`): the plan ("This tier is not available
    for your Copilot plan.") or a model the tier needs ("Copilot Fusion Max is
    unavailable because you do not have access to the following required
    models: GPT-6 Astra. …", an Enterprise seat, runtime 1.0.117). A chat saved
    on a tier the account can no longer use reopens on Copilot's default with
    that notice, since Copilot refuses the whole session otherwise.
  - **Cost.** High and Max run several passes per message (a first answer, then
    review and repair), and each pass is a billed model request. The picker
    says so under each, picking one posts a notice, and when a Fusion turn ran
    more than one pass (`session.fusion_completed` `phaseCount`) the chat says
    how many, with the models from each pass's `assistant.usage` `fusion`
    attribution, after the turn, with the premium requests it used (the
    worker's `usage_metrics` delta). One live Cascade turn on High (Claude
    Opus 5.5 solver, GPT-6 Luna judge that rejected it, Opus repair) ran 3
    passes, 4 model requests and 32 premium requests in 8 minutes.
  - **Auto is always `model: "auto"`.** Sending no model gives the account's
    default model (Claude Sonnet 5.5 on a live Enterprise seat), not Auto, and
    a later tier switch then fails ("requires the selected model to be
    `auto`"). A chat opened before this rule routes through Auto on resume.
  - **Cost is in AI credits.** Copilot bills per token in GitHub AI credits
    (1 credit = US$0.01); `session.fusion_completed` `totalNanoAiu` / 1e9 is
    the turn's exact cost, and the note after a High or Max turn gives it,
    with its passes or the one model a Single pass used. `totalPremiumRequests`
    undercounts (a live Critique turn: 31 "premium requests", 76 credits).
    Copilot picks Single, Cascade or Critique per prompt; DAEX cannot force one.
  - **The pass is the working line.** `assistant.fusion_phase_started` is a
    `working` activity marked `showDetail`, so the working indicator says its
    detail ("Copilot Fusion: reviewing the first answer (gpt-6-luna)"); other
    providers' details stay off that line unless they opt in. Every
    `assistant.fusion_phase_*` event, and any `assistant.*` event while a pass
    is open, counts as the turn's activity for the quiet watchdog
    (`isCopilotFusionPassEvent`), since the held drafts stream nothing to the
    chat. A turn Copilot starts itself (`/after`, `/every`) says its passes and
    cost too.
  - **Only the committed answer is the reply.** A multi-pass turn streams
    each pass's draft as ordinary `assistant.message` events, and a review can
    reject one; Copilot's saved history keeps only the committed answer
    (`fusion.commitId`). From `assistant.fusion_phase_started` to
    `session.fusion_commit_started` DAEX shows no reply text, only the pass in
    the activity line ("Copilot Fusion: reviewing the first answer
    (gpt-6-luna)"); the plan's `hint` (`session.fusion_resolved`) and a
    review's rejection with its rationale (`assistant.fusion_phase_completed`
    `verdict: "reject"`) are notices. A turn that commits nothing shows its
    last draft. A rejected draft's file edits are not undone by Copilot.
  - A `pending` answer shows "Applies from the next message";
    `session.auto_tier_switch_failed` restores the last confirmed profile.
  - The phone offers the account's tiers, or Standard alone when its machine
    reported none.
- **Model picker.** Copilot's rows keep its own order (Auto, or "Copilot
  Fusion" when the plan offers a Fusion tier, then `modelPickerCategory`
  Powerful, Versatile and Lightweight, models with a `model_pending_deprecation`
  notice last). Each row's line names its group and `modelPickerPriceCategory`
  band ("Low cost" … "Very high cost"), and a retiring model carries a
  "Retiring" pill with GitHub's notice (`copilotModelsDiscovery.ts`,
  `withCopilotCatalogOrder`). The phone keeps the same order and says the same
  facts under the name (`workCopilotModelFacts`). The saved list is served
  only for the Copilot login it was read under (cache v5 `login`).
- **Usage meter and account.** The meter asks the pinned runtime for its
  current account (`account.getCurrentAuth`), which signs in as chats do (an
  env or carried token, Copilot's own `copilot login`, else the GitHub CLI's),
  and reads its `copilotUser` record: plan, AI-credit quota, reset date, and
  the GitHub login, which names the account on the usage card. A runtime keeps
  that record from its start, and on disk (`copilot-user-cache.json`, safe to
  delete), so the meter drops the saved one and starts its own short-lived
  runtime: every 15 minutes at most, 5 after a Copilot turn, or on Refresh. A
  token is read only when the runtime cannot answer (a failed read is kept 15
  minutes too, so polls do not start a runtime each time) or when no
  `copilot login` is saved (the runtime would sign in with the same env token
  or GitHub CLI login). Signed in with no `copilotUser` record, the card says
  so for that login rather than reading another account's token. Reading the GitHub CLI's
  token first showed the wrong account whenever `gh` and `copilot login` were
  different people. The SDK's own `account.getQuota` reports the read time as
  `resetDate`, so it is not used.
- **Files changed.** A Copilot turn's row lists only the files its edit tools
  reported (`fileEdits` on `apply_patch` and the like), so another agent's or
  the person's edit in the lane during the turn is not shown as Copilot's. A
  turn that ran a shell or an MCP tool keeps the whole lane diff
  (`copilotTurnOwnPaths`), and so does one whose edit tool completed without
  naming a file (`fileEdits` is experimental).
- **Helper model.** Titles, lane names and summaries run on MAI Code 2 Flash
  when the account lists it (lightweight, low price band, on every paid plan;
  checked live), else the account's cheapest `low` band model; an Auto-only
  account (Free, Student) uses Auto (`copilotHelperModelId`). Copilot's price
  band (`modelPickerPriceCategory`) is the descriptor's `costTier`; the old
  per-request `billing.multiplier` is gone.

## Permission levels

| DAEX level | Copilot behavior |
|---|---|
| Plan | Session mode `plan`, approvals manual. Leaving plan shows DAEX's plan-approval card; approving picks Copilot's recommended action (never Autopilot) and moves the chat to Ask. |
| Ask (default) | Every request → approval card: Allow once / Allow for this session / Deny. |
| Assisted | Copilot's safety model attaches a recommendation; DAEX auto-approves only `approve`, everything else goes to the card. Unavailable plan → Ask, with a notice. When the reviewer itself fails (`recommendation: "error"`; intermittent on runtime 1.0.117, the next session's reviewer answered), the request goes to the card and the chat says so once per session. |
| Auto-edit | Reads and writes inside the lane worktree approved; everything else asks. |
| Full-auto | Approved once each; `managedApprovalRequired` still asks. |

Shared ladder: Plan → `plan`, Ask → `default`, Auto-edit → `edit`, Assisted → `auto`,
Full-auto → `full-auto`.

The level's Copilot permission mode (manual, assisted or allow-all) goes out
with session create and resume (`permissionMode`), so a resumed session never
starts a turn in the mode it was saved with. Plan's session mode, and the check
of what Copilot accepted, still follow once the session is open.

**Read-only commands run without a card.** From runtime 1.0.119, a manual
mode (Plan, Ask, Auto-edit) sends DAEX a shell request that Copilot would
have run unasked, marked `readOnly: true` (with `canOfferSessionApproval:
false`); 1.0.117 ran those itself. DAEX approves such a shell request once,
unless policy denies by fallback or it writes through a redirection, so
nothing changes for the person. Only `kind: "shell"` counts: an MCP request's
`readOnly` is the tool's own claim. Plan mode does not take the runtime's mark
(a command whose writing part was allowed for the session can carry it); there
only DAEX's own reader decides. Copilot's PowerShell parser marks no
command read-only (runtime 1.0.120 on Windows, checked live: `git status`,
`ls` and `Get-Content` arrive `readOnly: false`), so a request with
`shellType: "powershell"` is judged by DAEX's own PowerShell reader
(`copilotShellRequestReadsOnly`); `New-Item`, a `>` redirection and a
provider path (`gci env:`, `Get-Content env:GITHUB_TOKEN`, `HKCU:\…`, which
read secrets with no `$` to catch) still ask, as does a pipe into a reader that
takes paths (`Get-Content paths.txt | Get-Item`).

- **Allow for this session** appears only when Copilot can remember it
  (`canOfferSessionApproval` plus a `promptRequest` to scope the rule). The
  label names the scope, since `read`/`write`/`memory` rules cover the whole
  kind.
- A URL prompt can also offer the whole site when Copilot sends a
  `parentDomainPattern` (`copilotParentDomainApproval`): one more button, "Allow
  *.example.com for this session", which approves the registrable domain and its
  subdomains for this session only. Copilot leaves it out for IP addresses,
  private names, public suffixes and sandbox bypass, and so does DAEX. From the
  CLI, `daex chat pending --text` lists the card's choices and `daex chat
  respond <chat> --option <number or label>` picks one (accept plus the pick, as
  the phone sends it).
- **A person's answer is labeled as theirs.** When a person answers a
  permission, question, plan or MCP form card through `chat.respondToInput` (the
  desktop card, a phone's question answer, a reply on Linear), the worker sends
  it with the SDK's `createAttributedResult` (`source: "human_response"`), and
  Copilot records `permission.completed` `decisionSource: "human_response"`;
  Assisted treats that as the person's own authority. DAEX's automatic
  approvals (Auto-edit, Full-auto, an Assisted `approve`), cancels, timeouts and
  fallbacks go back unlabeled, and so does any answer an agent gives: a stamped
  agent or CTO caller of `chat.respondToInput`, and every answer through
  `approveToolUse`, which agents reach unstamped. The phone's approve buttons
  use `chat.approve`, which is that path, so they are unlabeled too.
- Questions → `onUserInputRequest` → question card. MCP elicitation →
  `onElicitationRequest` → question card (form fields, or URL with
  Accept/Decline).
- **Rate limits.** `onAutoModeSwitchRequest` asks "Switch to Auto" (or, with
  Auto-mode recovery, "Continue on Auto") or "Wait for the limit"; the error
  (and usage-limit resume) shows only if the user waits. DAEX never offers
  "Always": `yes_always` writes Copilot's own `continueOnAutoMode` setting,
  which would then apply outside DAEX too.
  - **Auto-mode recovery.** Sessions open with `interaction.autoModeRecovery:
    true`, kept only when the runtime acknowledges
    `session.capabilities.ui.autoModeRecovery`. An open the runtime refuses
    ("does not support autoModeRecovery"; the SDK detaches the session) is
    reopened without it, and that worker's later sessions skip it. With it,
    Copilot keeps the rate-limited request and, on "Continue on Auto", the
    same turn goes on on Auto; nothing is resent. When it happens the chat
    shows "Copilot switched to <model> (Auto) after <picked> hit a rate limit;
    this turn continues there." (`session.model_change` cause
    `auto_mode_recovery`, the model from the next `session.auto_mode_resolved`).
  - **Auto-resume.** The prompt's `retryAfterSeconds` is the reset time
    (`usageLimitResetAtMs`), so "Wait for the limit" arms the usage-limit
    auto-resume like Claude's and Codex's.
- **Shell password prompts.** A command the agent runs (`sudo -A`, `ssh`, git
  over HTTPS) that asks for a password, passphrase, user name or yes/no
  reaches `interaction.onShellAuthenticationRequest`. The worker posts only
  what asked (program, prompt, input kind, command, folder); the chat's
  machine holds it in memory and pushes it as live state (`session_meta_updated`
  `copilotShellAuth`, never written to the transcript or the chat's state,
  never sent to sync clients or the phone). The chat's window reads it with
  `chat.getCopilotShellAuthPrompts` by the chat's pin and shows a masked card
  above the prompt box; the person's answer goes once through
  `chat.answerCopilotShellAuthPrompt` (pin, user clients only; IPC traces
  redact `value`) straight to the worker's handler. Copilot gives it only to
  the program that asked. The card closes when Copilot's abort signal fires
  (the command ended or timed out). DAEX cancels a prompt in an automation
  run, during a goal (Autopilot), and when no window reads it within 30
  seconds (nobody is at the chat); the chat says which program asked and why
  it was cancelled. On Windows only git and ssh ask; Copilot never asks for
  sandboxed commands. Not on the phone. `shared/copilotShellAuth.ts`,
  `CopilotShellAuthCard.tsx`.
- **"Copilot can't use <model> on this account."** The chat's model is not in
  the account's model list. Runtime 1.0.117 opens the session and fails the
  first send with `Execution failed: Model "…" is not available.`, with or
  without an effort; 1.0.112 refused at open with "does not support reasoning
  effort configuration" when the chat had an effort. DAEX shows this line for
  both
  (`copilotModelUnavailableMessage`) and does not report it to Sentry.
- A live setting change Copilot refuses closes the session (conversation kept);
  the next message reopens it. A change to a stricter level stops a running turn
  at once.

## Goals (`/goal`)

Shared goal state with Claude's `/goal`. `/goal <objective>` sends the turn in
Autopilot (`agentMode: "autopilot"`); `/goal` shows it; `/goal clear` clears it
and interrupts. Plan and Ask refuse ("Copilot goals need Auto-edit or
higher…"). `session.task_complete` posts "Goal reached" or "Goal blocked" (also
on abort `autopilot_credit_limit`), with an OS notification and phone push. A
blocked goal gets a second line from the event's `blocker` and
`blockedActions` when Copilot sends them (`copilotGoalBlockedDetail`), such as
"Copilot stopped because a permission it asked for was denied. Blocked: shell
commands."

## Turns and events

- Send `session.send`; steer `mode: "immediate"`; queue `mode: "enqueue"`;
  interrupt `session.abort()`; turn end `session.idle`; close
  `session.disconnect()` (data kept; DAEX never deletes a chat's SDK session).
- A queued message waits on Copilot's own queue, not DAEX's. `send` returns its
  message id (`queuedMessageIdBySteerId`), which finds it in
  `session.rpc.queue.pendingItems()` to move (`moveItem`), edit (`updateText`)
  or cancel (`removeAt`) it.
- "Interrupt & continue" aborts the turn, waits for it to settle, then sends the
  message as the next turn on the same session (`interruptAndContinueTurn`).
- Stop's background modes also call `session.rpc.cancelAllBackgroundAgents()`
  (subagents, sidekicks and the shells they attached). A Stop that keeps the
  queue calls `interruptMainTurn({ flushQueued: true })` (a refusal falls back
  to the abort); Copilot then runs its queue as the next turn.
- A turn Copilot starts on its own (that kept queue, a `/after` or `/every`
  run it still owns) is followed: its root `user.message` opens a DAEX turn
  (`followCopilotOwnTurn`) and `session.idle` closes it. A queued row reads
  delivered when a `user.message` carries its message id.
- "Send now" on a queued row is `queue.sendNow` (into the live turn's steering
  lane); "interrupt" takes it off the queue and runs the redirect.
- `/after` and `/every` run as Copilot's own commands. Copilot's
  `session.schedule_created` moves the schedule to DAEX's scheduler
  (`mirrorCopilotScheduleEvent`: a one-shot as a wakeup, a cron or a
  whole-minute interval as a cron) and stops Copilot's copy
  (`schedule.stop`), so it fires once, durably. A self-paced schedule stays
  Copilot's.
- `/usage` adds Copilot's predicted AI-credit limit for the session
  (`limitPrediction.predict`).
- Mapping lives in `copilotSdkEventMapper.ts`. Notable rules:
  - A full `assistant.message` is skipped when its deltas streamed.
  - `tool.execution_complete` `fileEdits` → file-change rows with diffs from
    `result.detailedContent`; write approvals also carry a `diff`.
  - A running shell call's `tool.shell_output` chunks (append-only; runtime
    1.0.117 no longer sends the cumulative `tool.execution_partial_result`)
    are joined per call, so the live row shows the output so far (its last
    64,000 characters); the finished call's result replaces it.
  - `session.todos_changed` → re-read via `rpc.plan.readSqlTodos()`.
  - `session.usage_info` drives the context meter.
  - `session.error` is classed by `errorType`, then `errorCode`, then HTTP
    status (401 auth, 429 rate limit, 408/5xx network with retry). Details carry
    remediation and request ids (`providerCallId`, `serviceRequestId`). Logged
    as `agent_chat.copilot_session_error`.
  - `session.mcp_server_status_changed` failure → one notice per server per
    chat. `model.call_failure` is not shown (per-attempt retries).
  - Subagent events carry an envelope `agentId`; only their start/result cards
    and tool calls reach the transcript, but their tokens count. The subagent
    panel's full transcript is the open session's `getEvents()` filtered by
    that id (worker `subagent_events`), mapped as a turn of its own
    (`mapCopilotSubagentEventsToTranscript`). A closed chat shows none: opening
    the session to read it would resume it.
  - Interactive chats turn on Copilot's image generation
    (`tools.imageGeneration`, on by default in Copilot's CLI; not on a custom
    route). Its `image_generation` result names the file in a `saved_to:` line,
    which the media card reads. Settings › Providers › Copilot ("Let Copilot
    make images", `copilotImageGeneration` in the machine's provider settings,
    default on) turns it off on that machine.

## Attachments

Images → `{ type: "blob", … }`, other files → `{ type: "file", path }`. Images
are fitted by `fitImageForProviderInline` (Claude behind Copilot rejects > 5 MB
base64) and sent only to `vision` models; a skipped image becomes a note in the
prompt.

## MCP servers

- DAEX's servers and the MCP registry's go as `mcpServers` (stdio, HTTP, SSE;
  `registryMcpSupport` has a Copilot row), with `Authorization` headers for
  signed-in registry servers.
- Interactive chats keep Copilot's own discovery (workspace `.mcp.json`,
  `COPILOT_HOME/mcp-config.json`). A chat created with `strictMcpConfig`
  (`strictMcp` in the open payload) turns off every server
  `mcp.config.list()` and `mcp.discover()` find (user, workspace, plugin) that
  the caller did not supply, as `mcp.disabledServers`; Copilot's built-in
  servers stay, and a failed listing fails the open.
- `onMcpAuthRequest`: if DAEX already sends a header for that URL, cancel
  quietly; if the registry holds a sign-in for that URL (`sameMcpServerUrl`),
  return that token; otherwise cancel and post one notice per chat and server
  telling the user to add or sign in to the server in Settings → MCP servers.
  DAEX never starts a browser OAuth flow for these.

## Background tasks never start user MCP servers

Titles and summaries use a utility session: `disabledMcpServers` lists every
server in the user's Copilot config (fail closed if unlistable),
`availableTools: []`, no custom instructions, no infinite sessions, text only
(images refused), one `sendAndWait` with a 120 s timeout, then deleted.

## Skills and slash commands

- `skillDirectories` = DAEX's bundled skill roots; personal chats get none.
- Copilot's slash commands run through `session.rpc.commands.invoke` (sent as a
  message they would spend a request). The menu lists `commands.list`; before
  the runtime opens, a built-in list plus project prompt/skill files stand in.
  Output commands (`/context`, `/usage`, …) show as the reply with no model
  request; prompt-building commands (`/review`, `/rubber-duck`, `/plan`, a
  skill) send that prompt.
- DAEX-owned commands answer with where DAEX does it and are not in the menu:
  `/model`, `/permissions`, `/allow-all`, `/autopilot`, `/cwd`, `/rename`,
  `/every`, `/loop`, `/after`, `/remote`. Mid-turn, only commands Copilot
  allows then run (as a notice).
- Compaction: Compact and `/compact` run Copilot's own; Settings › Compaction
  "Compact at" sets `backgroundCompactionThreshold` (10–90%, default 80%) for
  the next session open (Auto keeps the default).

## Usage and quota

- Per turn: `assistant.usage` tokens; premium requests = account usage delta
  across the turn (or a higher count from an event), recorded as a
  `premium_request` unit.
- Quota: the usage poll reads GitHub's `copilot_internal/user`; missing counts
  or plan fall back to the SDK quota (cached 15 min).
- The account history scanner still reads the CLI's `session-store.db`. See
  [usage tracking](../onboarding-and-settings/usage-tracking.md).

## Fork and rewind

- **Rewind** points are root user turns, keyed by each turn's `user.message`
  event id recorded at turn start (`copilotRewindEventIds`); older chats match
  by text suffix. Preview shows files to restore; apply restores conversation
  and files and is refused mid-turn.
- **Fork** (Copilot → Copilot) uses the SDK's session fork, cut at the next
  top-level user message after the chosen turn; refused mid-turn. Same-machine
  handoff fork is offered; cross-machine fork is not.
- **Journal checkpoints.** Runtime 1.0.112 and later can split a long session's event log
  into numbered archives and a replay head whose records carry `checkpoint:
  true` (copies, not new turns). Fork boundaries and the turn-to-event mapping
  skip those copies, so a turn that lives only in an archive is refused with
  "fork the full chat instead" rather than forked at a copy. Session import
  reads `events.jsonl` with its checkpoint copies kept: that file is the replay
  head, which Copilot says is the view for previews, and the archives
  (`session.journal_link` `previousFile`) are not followed.

## CLI

`daex chat create` / `daex new chat`: `--copilot-permission-mode`
(`plan|ask|assisted|auto-edit|full-auto`), `--copilot-context-tier`
(`default|long_context`), `--copilot-auto-tier`
(`standard|high|max|intelligence`; `balance` and the retired `efficiency` are
still accepted and mean `standard`). Errors with another provider.

## Session import

DAEX chats and the user's CLI share `COPILOT_HOME`. The worker creates sessions
with `clientName: "ade"` (written as `client_name`); discovery skips those and
old `client_name: sdk` sessions carrying DAEX's prompt. A live chat's session id
marks a session "already in DAEX". Continue seeds `copilotSdkSessionId` and
resumes in the lane root, on the recorded model when known, in the new-chat
permission mode. See
[external session import](../terminals-and-sessions/external-session-import.md).

## Not built

Per-chat credit budget (`sessionLimits`), citations/canvases/workflows, a custom
agent as main agent, remote/cloud sessions, BYOK through Copilot, session-fetched
org managed settings, "fill from Passwords" on a shell password card, hiding the
context meter on Fusion High/Max (the CLI hides it there as inaccurate).

## Sentry

Failures are brain log lines (warn → Sentry Logs). Possible DAEX bugs are also
issues tagged `provider: copilot`, `copilot.kind`, `copilot.model`:
`session_error` (unclassified errors), `turn_failed`, `worker_exited`,
`commands_list_failed`, `command_failed`, `setting_failed`, `handler_failed`.
Worker uncaught exceptions are issues (`process: worker:copilot`). Each turn
leaves a `copilot` breadcrumb. See `copilotSentry.ts`.

## Related

[acp-providers-spec.md](acp-providers-spec.md) (Qwen, Kimi, Grok, Devin,
Antigravity), [agent-routing.md](agent-routing.md), [README.md](README.md).
