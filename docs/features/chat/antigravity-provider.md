# Antigravity provider

DAEX runs Google's Antigravity CLI, `agy`, two ways: chats run `agy acp` on the
shared ACP host ([acp-providers-spec.md](acp-providers-spec.md)); terminals run
the `agy` TUI. ACP lives in the CLI since 1.5.0 (the old standalone
`agy_acp_server` is gone), so DAEX pins the CLI (tool `antigravity`, currently
1.5.20). Facts below were verified on 1.5.6 and re-checked on 1.5.19
(2026-11-28, Windows x64); 1.5.20's `initialize`, help and session errors were
checked on 2026-11-29 without a sign-in. Re-verify when the pin moves.

## Source file map

| Path | Role |
|---|---|
| `apps/desktop/src/main/services/chat/acpHost/acpDialects/antigravity.ts` | Dialect: spawn plan, capabilities, mode mapping, system prompt meta, account tier, usage fix. |
| `…/acpDialects/antigravityTurnOutcome.ts` | A turn's real outcome (quota and API errors) from the session log. |
| `…/acpDialects/antigravitySessionUpdates.ts` | Tool-call fixes: edit paths and hunks, new-file text, command output. |
| `…/acpDialects/antigravitySessionLog.ts` | Read-only, bounded reader of the SQLite session log. |
| `…/acpDialects/antigravityChildWork.ts` | Background subagents read from the logs. |
| `apps/desktop/src/main/services/chat/acpHost/fixtures/antigravity.initialize.json` | Captured `initialize` (1.5.20). |
| `apps/desktop/src/main/services/usage/antigravityLiveQuota.ts` | The top bar's quota, from agy's own `/usage`. |
| `apps/desktop/src/main/services/chat/acpHost/acpScratchDirs.ts` | Per-launch temp dirs. |
| `apps/desktop/src/main/services/externalSessions/discoverAntigravity.ts`, `externalSessions/events/antigravity.ts` | Import of past agy conversations. |
| `apps/desktop/src/main/services/ai/antigravityAuth.ts` | Signed-in check, credential env, DAEX's own settings. |
| `apps/desktop/src/main/services/ai/antigravitySignIn.ts` | Sign-in runner. |
| `apps/desktop/src/renderer/components/settings/providers/bodies/AntigravitySignIn.tsx` | Settings sign-in panel. |
| `apps/desktop/src/shared/cliLaunch.ts` (`antigravity`), `apps/desktop/src/main/services/pty/pinnedProviderCli.ts` | Terminal launch lines. |
| `apps/ade-cli/scripts/pins/antigravity.json` | The pin. |

## Gotchas

- **The login is the user's own.** DAEX never passes `--gemini-dir` or
  `--app-data-dir`; sign-in and conversations are shared with `agy` in a
  terminal.
- **Ambient Google keys never pick the account.** Google credential variables
  are stripped; only the recorded method's come back
  (`antigravityCredentialEnv`).
- **MCP is stdio only** (no `mcpCapabilities`; `REGISTRY_ONLY_MCP_SUPPORT` in
  `callerMcpServers.ts`). Servers in agy's own `mcp_config.json` also load, and a
  same-named one there wins.
- **PDF resources never reach the model**; binary attachments go by path
  (`readsBinaryAttachments`), which agy's `read_file` can read.
- **Failed turns look like answers** over ACP; the session log is the truth
  (below).
- **The status check never reads the secret or prompts**, and the ACP auth probe
  never sends `authenticate`.
- `/logout` is hidden from the slash picker: it signs out every client on the
  machine.

## Pinned copy and spawn

- From GitHub releases of `google-antigravity/antigravity-cli`; one binary per
  archive. Resolution: `ANTIGRAVITY_CLI_EXECUTABLE` (or old
  `ANTIGRAVITY_ACP_EXECUTABLE`), then current pin, then previous pin; a miss
  downloads. Status and Download/Retry use `ai.pinnedToolStatus` /
  `ai.pinnedToolDownload`.
- Every spawn gets `AGY_CLI_DISABLE_AUTO_UPDATE=true` (`pinnedToolSpawnEnv.ts`).
  Only the exact value `true` stops the updater; `1` is ignored (1.5.6 and
  1.5.19). Only the TUI runs it (`agy acp` never does). Left running, it
  replaces the running binary in its own folder, which is DAEX's tools cache,
  and keeps the old one as `antigravity.exe.<n>.old` (seen live: a 1.5.6 copy
  became 1.5.19).
- Chat command: `acp --disable-telemetry`. `TMPDIR`/`TEMP`/`TMP` point at a
  per-launch dir removed on exit. `BROWSER` is a no-op command.
- DAEX's background tasks on Antigravity (a chat title, a summary) start
  `agy acp` for one prompt (`acpOneShotPrompt.ts`). The session runs in
  `default` (DAEX sets it if the session opened in another mode) and every
  permission request is refused, so nothing it does writes or runs.

## Capabilities

- `authMethods`: `oauth-personal`, `oauth-business`, `gemini-api-key`,
  `agent-platform`. Unauthenticated `session/new` → `-32000`.
- `loadSession`; session `resume`, `close`, `load`, `list`,
  `additionalDirectories`. With close, chats in one lane share a process.
- Rejoin: DAEX resumes a chat's session with `session/resume`. A session agy
  cannot read answers -32603 "Failed to read session …; retry, or load it with
  session/load" (1.5.19, 1.5.20), so DAEX tries `session/load` once; its
  -32002 (gone, or since 1.5.20 "belongs to another app", a different
  `--app-data-dir` such as the desktop app's) opens a new session with the
  earlier turns summarized and a notice in the chat. DAEX never passes
  `--app-data-dir`, so its own chats are never "another app's".
- Images and embedded context; no audio.
- `_meta.antigravity.systemPrompt.append` carries DAEX's lane guidance on every
  `session/new`, `resume` and `load` (`systemPromptMeta`).
- Models are the `model` config option; `thought_level` (1.5.19: low, medium,
  high, xhigh) carries effort. A chat
  started without a model takes agy's current one from `session/new`.
- `thought_level` lists only the current model's levels and is absent for a
  model with none (Claude, GPT-OSS). With no chat open, the model list comes
  from `agy models` (1.5.20: `<id>\t<name>` per line, no JSON flag; it opens
  no conversation, where the old `session/new` probe left one behind each
  run). Its ids carry the effort (`gemini-3.8-flash-low`), so a model's
  variants fold into its base id with those levels; one variant keeps its
  full id, and Claude and GPT-OSS get no levels
  (`ai/antigravityModelsDiscovery.ts`). A chat's report keeps the list's age
  so the list read still comes due (`acpModelDiscovery.ts`; lists saved before
  1.5.20's change were dropped once).
- Usage: `agy -p /usage` and, right after it on the same cadence,
  `agy -p /credits` (`--output-format json`, `command.data.remaining_credits`),
  shown on the usage panel when above 0 (`usage/antigravityLiveQuota.ts`).
- `session/new` returns `_meta.antigravity.tier` (`{ name, id, upgradeUri }`);
  its name is the turn account's plan.
- Usage arrives on the prompt result. agy's `inputTokens` excludes cached
  tokens (still so on 1.5.19), so `antigravityUsage` adds them back. Since
  1.5.8 `usage_update` (`used`, `size`) also comes, at session start and after
  each model call; a turn's last one arrives before the prompt result, so the
  context meter shows that turn.
- Quota (top bar, Usage): `agy -p /usage --output-format json`, run from the
  pin with agy's own login (DAEX reads no token). It sends no prompt, opens no
  conversation and takes about 2 s. Groups of models share a weekly and a 5 h
  limit (on a free account "Gemini Models" and "Claude and GPT models"); DAEX
  shows each window's group closest to its limit and lists every group in
  the window's breakdown. A key method has no quota (`/usage` exits 2). It is
  read at the first poll, on a person's Refresh, after an Antigravity chat
  turn ends here (at most every 2 min), after a shown reset passes, and
  otherwise hourly.
- Gaps: no rewind or edit of earlier turns.

### Failed turns

agy reports quota, rate-limit and API errors as a chat message plus `end_turn`
(1.5.19: an empty message; an exhausted quota can also be `stopReason:
"refusal"`). Every session is a SQLite file,
`~/.gemini/antigravity-cli/conversations/<sessionId>.db`; a failed turn ends
with an error step (`step_type` 17; on 1.5.19 its text starts "Agent execution
terminated due to error." and then the API error). DAEX notes the last step
before each prompt and reads only the newest new step after it
(`dialect.turnOutcome`).

- Quota / 429 → usage-limit card, and the named reset time arms auto-resume; so
  do agy's own "You have exhausted your quota on this model." and a Gemini
  Enterprise `…_QUOTA_EXHAUSTED` reason.
- A turn the account cannot pay for (agy's "Your organization's prepaid balance
  is insufficient…" from 1.5.17, "Your AI credits balance is too low to
  continue.", or a Gemini API spend cap or depleted prepaid credits) fails with
  a usage-limit card in agy's words and no auto-resume, since waiting does not
  fix it.
- Other API errors fail the turn with the agent's message. An unreadable log
  leaves the turn as answered.

### Tool calls

- Permission options are only `allow_once` and `reject_once`.
- Edit paths like `/C:/Users/…` lose the leading slash. A snippet edit is placed
  on its real lines when the snippet occurs once (files ≤ 512 KB).
- `write_file`: new-file text comes from the `Content` argument (the diff had an
  extra newline until 1.5.9).
- `run_command`: agy's header is stripped (a command that went to the
  background has no time lines); `rawOutput.exit_code` goes on the row. Its
  input names the command `CommandLine`, copied to `command` so the row opens
  while it runs; a command that outlives the turn completes on that row when
  agy reports it.
- Since 1.5.19 file reads and MCP tools put their output in the finished
  update. agy bounds both itself: a read returns at most 800 lines, and MCP
  output past about 10 KB becomes a note naming the file that holds all of it.
  DAEX's stored transcript bounds tool results as for every provider.
- `ask_question` ends the turn; DAEX raises a question card from the tool call
  (`dialect.asyncQuestions`) and sends the answer as the next message.

### Modes

| DAEX permission | `agy acp` mode |
|---|---|
| Plan | `plan` |
| Ask | `default` |
| Accept edits | `accept-edits` |
| Auto | `auto` (not for Gemini Enterprise accounts, which stay `default`) |
| Full access | `default`, with DAEX answering every request (`hostAnswersFullAccess`) |

A new ACP session opens in `default` (1.5.19, also with Auto saved in agy's
`/config`), and DAEX sets the chat's mode on every session it opens.

### Subagents

`invoke_subagent` returns at once; the child runs in agy's process with its
own log. What comes over ACP (verified 1.5.19, Windows):

- The turn stays open until its non-daemon subagents and background commands
  finish (1.5.15). The subagent's result goes to agy as a message, and agy's
  reply streams in the same turn.
- A subagent's own steps never come over ACP. Its tool calls that need approval
  do, on the parent's session, with a `<childId>:<callId>` tool call id, and so
  does their `session/request_permission` (with the parent's `sessionId`), so
  they show as rows and cards in the running turn.
- Work after a turn (a daemon command, `IsDaemon`, that wakes agy when it
  finishes) comes over ACP as it happens (1.5.10): the tool's update and agy's
  reply, outside any turn.

So DAEX reads the logs for subagent cards only (`dialect.backgroundWork`,
`antigravityChildWork.ts`):

- At turn end, each launch in the new steps becomes a subagent card (child id in
  the launch's result), and a child that already reported settles its card. A
  subagent the turn waited for shows its card already finished. The card is
  titled with the launch's `Role` ("Secret Word Reader"); its prompt stays on
  the parent's `invoke_subagent` row.
- While a child is open (and for 90 s after one settles), a 2 s poll reads the
  child's log for progress and the parent's for its result and any later
  launch, skipping unchanged files. agy's own replies and tool calls are never
  read from the log, since ACP already carried them.
- An open child keeps the chat from idling out. A child silent for 30 min, or
  every open child when agy exits, is reported stopped.
- A daemon command still running when the turn ends (its `run_command` step
  left at status 2, flipped to 3 in place when it ends, verified 1.5.19) also
  keeps the chat from idling out: the idle close sends `session/close`, which
  cancels the command (status 6) and loses its wake-up. While one runs, the
  poll re-reads only that step's status when the parent's log changed; its
  output and the reply it wakes still come only over ACP. One still running
  after 3 h (`SESSION_STALE_AFTER_MS`, the stale bar) is let go, so a dev
  server left up does not hold agy's process forever.
- `steps.status`: 3 done, 6 cancelled (also a command stopped by
  `session/cancel`), 12 interrupted (read as cancelled), 7 failed/denied, 9
  awaiting approval, else running.

### Session log

`antigravitySessionLog.ts` reads the `.db` read-only (`busy_timeout` 50 ms,
payloads ≤ 256 KB) and never throws. The protobuf fields it reads are listed in
its header; `trajectory_metadata_blob` holds the workspace, creation time and an
ACP client's system prompt.

### Saved conversations

agy keeps every conversation in `conversations/`, each one's artifacts in
`brain/<id>/`, and (1.5.20) the backups `agy conversations compact` makes in
`conversations_precompact/`. Settings › Health › "Provider history on this
machine" measures those three folders. agy manages them: `agy conversations
clean` deletes old ones and `compact` shrinks idle ones.

### Import

The importer lists conversations as "Antigravity" by recorded workspace (none →
only in an unscoped import). It skips subagents and conversations a DAEX chat
opened (DAEX system prompt, or a live chat's `acpSessionId`). CLI continue runs
`agy --conversation <id>`; agy has no fork, so no CLI copy. Chat copy replays
into a new DAEX chat; chat continue is off, as for other ACP providers.

## Terminals

The `antigravity` profile runs the TUI from the same pin. Permission →
`--mode plan|accept-edits|auto` or `--dangerously-skip-permissions`. Ask
(Default) has no `--mode` value (`--mode default` is ignored with a warning),
and since 1.5.7 a TUI with no saved mode starts in Auto, so DAEX passes
`--settings '{"agentMode":""}'`, the session-only overlay of what `/config`
saves for Default. Verified on 1.5.19: with it the TUI asks before running a
command (without it, the same command runs and the status line says "auto");
edits inside the workspace go through, as in 1.5.6's Default; the overlay
merges over the user's own `settings.json` (their `toolPermission` stays); and
it holds on a resumed conversation that was in Auto. Model and effort →
`--model <id>` (the model option's id, `gemini-3.8-flash`) and `--effort`,
which is sent only when the model's row lists that level: agy drops a model
given an effort it does not take (any effort on Claude or GPT-OSS, `xhigh` on
Flash) and runs the account's default instead (1.5.6 and 1.5.19). With no row
for the model yet, the effort goes as chosen. Every start logs "failed to apply
model override: … not recognized" for any id, full ids included: agy tries
before its model list has loaded, then applies the model (the status line and
the later "Propagating selected model override" line show it); the line is
harmless. Prompt → `-i`. Resume is `--conversation <id>`
when known (read from the TUI's exit line by `terminalSessionSignals.ts`), else
`--continue`. There is no default resume line (`agy -c` may pick a chat's
conversation). The TUI rejects `--disable-telemetry`. On a machine where
agy's onboarding never finished (`~/.gemini/antigravity-cli/cache/onboarding.json`,
not `settings.json`), the TUI opens on its wizard (theme, then terms with the
data-use consent, which agy saves with the account) before DAEX's first
prompt. No flag, `--settings` key or variable skips it, so in a lane DAEX
answers it on screen (`antigravityFirstRunKeys` in `ptyService.ts`): Enter on
the default `terminal` color scheme, then the terms accepted with the data-use
box ("Yes, I agree to help improve … by allowing …") off. DAEX turns that box
off if it shows on, never presses Enter on it, and stops (Work row "needs
you") on any screen it cannot read. DAEX also answers agy's folder-trust
dialog ("Yes, I trust this folder"), which it cannot pre-trust. Only the color
scheme screen is captured; the terms layout is checked live. In a plain shell only
`agy` is swapped for the pinned binary (`antigravity` is also the editor's
launcher).

## Sign-in

Settings › Providers › Antigravity (also the chat sign-in card and first-run
rail), on the machine the page shows. Actions `ai.antigravitySignInStatus`,
`…Start`, `…Complete`, `…Cancel` are remote-reachable; preload takes `pin` via
`callPinnedOrBoundRuntimeActionOr`; the panel passes
`useSettingsMachineScope().pin`. Every method ends with a `session/new` that
proves the login; a flow times out after 5 min.

| Method | What DAEX does |
|---|---|
| Google account (`oauth-personal`, default) | Runs `agy acp --login`. The link's redirect is `https://antigravity.google/oauth-callback`, which shows a code; the user pastes the code (or that page's address). Nothing listens locally, so it works from any machine, phone, web or DAEX Cloud. DAEX validates the link and pasted value before writing to stdin. |
| Gemini Enterprise (`oauth-business`) | ACP `authenticate`. agy opens the OS browser itself and waits on a `localhost` listener, so it completes only in a browser on the agent's machine. Licence errors become guidance (`enterpriseFailureSentence`); DAEX does not write agy's `gcp` settings block. Not yet run against a real Enterprise account. |
| Gemini API key (`gemini-api-key`) | `GEMINI_API_KEY` from DAEX's key store (slot `antigravity-gemini`), passed only for this method. agy's `modelProvider: "gemini"` setting outranks `auth.type`, so DAEX reads it as this method. |
| Agent Platform (`agent-platform`) | `GOOGLE_API_KEY` (slot `antigravity-agent-platform`), or ADC variables plus a project and location kept in `<ADE_HOME>/providers/antigravity.json`. |

The link, `state`, code and tokens are never logged.

### Where the login lives

- State is in `~/.gemini/antigravity-cli/`. The sign-in is one JSON value in the
  OS keyring (go-keyring service `gemini`, user `antigravity`; macOS stores
  `go-keyring-base64:<base64>`). Without a working keyring (containers, WSL,
  DAEX Cloud computers) it is the file
  `~/.gemini/antigravity-cli/antigravity-oauth-token`, which agy rewrites on
  refresh.
- agy records the method in `settings.json` `auth.type` and in
  `cache/acp-auth-state.json`; the setting wins, and a stale key method makes a
  Google login fail. So a Google sign-in sets `auth.type` to `oauth-personal`
  (`pointAntigravitySettingsAtGoogle`), the only write DAEX makes to agy's
  settings. Both read `settings.json` as strict JSON.

### Status without a spawn

`inspectAntigravityCredentials` reads `settings.json` (mtime-cached), then:
Google/Enterprise → the token file, else keyring presence by attributes only
(`security find-generic-password` without `-w`, `cmdkey /list:gemini:antigravity`,
Secret Service via `gdbus`), async, cached 30 s (10 min after a timeout). Key
methods → a key in DAEX's store or env; Agent Platform → a key or a
project/location. The ACP auth probe runs only when the pin is on disk.

## Surfaces

Settings descriptor and logo, model picker, `daex chat models --provider
antigravity`, terminals and CLI sessions (`start_cli_session` provider
`antigravity`), web client, iOS (`WorkModelCatalog.swift`, provider
label/color, CLI launches).
