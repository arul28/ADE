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
| `…/acpDialects/antigravitySubagentTranscript.ts` | A subagent's transcript (thinking, replies, tools) from its own log. |
| `apps/desktop/src/main/services/chat/acpHost/fixtures/antigravity.initialize.json` | Captured `initialize` (1.5.20). |
| `apps/desktop/src/main/services/chat/acpHost/acpScratchDirs.ts` | Per-launch temp dirs. |
| `apps/desktop/src/main/services/externalSessions/discoverAntigravity.ts`, `externalSessions/events/antigravity.ts` | Import of past agy conversations. |
| `apps/desktop/src/main/services/ai/antigravityAuth.ts` | Signed-in check, credential env, DAEX's own settings. |
| `apps/desktop/src/main/services/usage/antigravityLiveQuota.ts` | Usage limits and AI credits from headless `agy -p /usage` and `/credits`, read only while a usage surface is on screen. |
| `apps/desktop/src/main/services/ai/antigravitySignIn.ts` | Sign-in runner. |
| `apps/desktop/src/renderer/components/settings/providers/bodies/AntigravitySignIn.tsx` | Settings sign-in panel. |
| `apps/desktop/src/shared/cliLaunch.ts` (`antigravity`), `apps/desktop/src/main/services/pty/pinnedProviderCli.ts` | Terminal launch lines. |
| `apps/ade-cli/scripts/pins/antigravity.json` | The pin. |

## Gotchas

- **Google's terms set the line.** DAEX talks to Antigravity only through
  Google's own, unmodified `agy`, never with agy's OAuth token directly. The
  rewritten Additional Terms (section 6, antigravity.google/terms) permit
  running the unmodified harness through its supported interfaces, including
  the CLI in headless mode and calling it from another harness. So DAEX uses
  ACP (`agy acp`, the documented editor path) for chats, the model list and
  sign-in; the TUI in terminals; and headless `agy -p /usage` and
  `agy -p /credits` for the limits popover (below). The FAQ still says
  wrapping agy is not supported on consumer plans; the owner chose to read
  usage anyway (2026-11-30). DAEX runs no `agy models` and never accepts
  Google's terms for the person.
- **The login is the user's own.** DAEX never passes `--gemini-dir` or
  `--app-data-dir`; sign-in and conversations are shared with `agy` in a
  terminal.
- **Ambient Google keys never pick the account.** Google credential variables
  are stripped; only the recorded method's come back
  (`antigravityCredentialEnv`).
- **MCP is stdio only** (no `mcpCapabilities`; `callerMcpServers.ts`). Servers
  in agy's own `mcp_config.json` also load, and a same-named one there wins.
  DAEX's own per-session HTTP MCP leases (such as `daex-cto` for scouts) reach
  Antigravity through `daex mcp stdio-bridge` (reading the loopback URL and auth
  headers from env, never argv or disk), and sessions with per-session leases
  run in a private `agy acp` process so they never share or leak MCP config
  across chats in the same folder.
- **Scouts / CTO:** Antigravity is eligible for scouts (`CTO_LIVE_REDIRECT_PROVIDERS`),
  using concurrent `session/prompt` mid-turn steering and the `daex-cto` stdio
  MCP bridge.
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
  earlier turns summarized and a notice in the chat. So does a load agy fails
  with -32603, and a load during which agy exits: the new session then opens
  on a fresh process, once, and the chat stores its id instead of the dead
  one. Those two fallbacks are Antigravity's own (`loadFailureOpensNewSession`
  on its dialect); other ACP providers keep the stored session and fail the
  open. DAEX never passes `--app-data-dir`, so its own chats are never
  "another app's".
- Images and embedded context; no audio.
- `_meta.antigravity.systemPrompt.append` carries DAEX's lane guidance on every
  `session/new`, `resume` and `load` (`systemPromptMeta`).
- Models are the `model` config option; `thought_level` (1.5.19: low, medium,
  high, xhigh) carries effort. A chat
  started without a model takes agy's current one from `session/new`.
- `thought_level` lists only the current model's levels and is absent for a
  model with none (Claude, GPT-OSS). The model list comes over ACP only: a
  chat's `session/new` reports it (and counts as a fresh list), and with no
  chat open the shared probe opens one `session/new`, reads the `model`
  option and closes it with `session/close` (`acpModelDiscovery.ts`; 6 h TTL,
  failure backoff and the person's Refresh as for every ACP provider). Close
  does not delete: agy keeps the probe's empty conversation in its own
  history (there is no ACP delete; DAEX's import skips it, as it has no
  prompt). `session/new` names only the current model's levels, so other
  models keep the levels they last had (from a chat, or from the older
  `agy models` list, revision 3, still kept) and get none otherwise.
- Usage limits: `agy acp` reports no quota, so DAEX runs agy's own
  `agy -p /usage --output-format json` and then `agy -p /credits` headless,
  from the pinned copy in a temp folder (`usage/antigravityLiveQuota.ts`).
  Neither sends a prompt or opens a conversation (`num_turns` 0, every token
  count 0; rechecked on 1.5.20, 2026-11-30). Each group's weekly and 5-hour
  buckets become the weekly and 5-hour windows (the group closest to its limit,
  each group's use in the breakdown); a credit balance above 0 is a line on
  the row.
  - **Only while someone looks.** The read runs when the limits popover, the
    welcome usage band or Settings › Usage is on screen (each notes demand;
    the poll context's `onScreen`) or the person presses Refresh, never on the
    tracker's timer or at launch. A reading (or a failed read) is kept 5 min;
    Refresh reads again after 1 min. One read at a time, each `agy -p` killed
    with its process tree after 20 s. Every other poll keeps the snapshot's
    reading and its age, with no I/O.
  - **Per machine.** The reader runs in the brain of the machine whose agy
    sign-in it reads, like Claude's and Codex's; a reading belongs to that
    machine's sign-in method and a sign-out drops it. Nothing is stored on
    the account server.
  - **Fallback.** With no reading (agy not downloaded, a key sign-in with no
    account quota, or a failed read), a signed-in Antigravity shows a line
    and links to Google's own places instead of an error: Google's AI credits
    page (`one.google.com/ai/credits`) and agy's `/usage`
    (`antigravity.google/docs/cli/commands/usage`) (`USAGE_READ_ELSEWHERE` in
    `shared/types/usage.ts`). The header link opens `one.google.com/ai/credits`,
    and the top-bar chip shows the last reading.
- `session/new` returns `_meta.antigravity.tier` (`{ name, id, upgradeUri }`);
  its name is the turn account's plan.
- Usage arrives on the prompt result. agy's `inputTokens` excludes cached
  tokens (still so on 1.5.19), so `antigravityUsage` adds them back. Since
  1.5.8 `usage_update` (`used`, `size`) also comes, at session start and after
  each model call; a turn's last one arrives before the prompt result, so the
  context meter shows that turn.
- Gaps: no rewind or edit of earlier turns. agy 1.5.19's own rewind
  (transcript `r`, `/rewind`) is chat-only and leaves files alone; it is a TUI
  feature, not an ACP call. DAEX's Undo is files only (`rewindFilesOnly`): it
  restores the files and says agy still remembers the later messages.

### What each surface offers (checked 2026-11-29)

Sources: the 1.5.20 binary (its ACP handler names, strings and embedded
changelog), `agy --help`, antigravity.google/docs (customization-discovery,
subagents, mcp, commands/goal, commands/compact, faq), and the Python SDK
`google-antigravity` 0.1.24 (PyPI wheel, read, not run). 1.5.20 is the newest
agy release; 0.1.24 the newest SDK.

`agy acp` handles `initialize`, `authenticate`, `logout`, and `session/new`,
`load`, `resume`, `list`, `close`, `cancel`, `prompt`, `set_mode`,
`set_model` and `set_config_option` (`server.handle*`). It has no vendor
request methods: no subagent, goal, compact or rewind calls. Its `_meta`
extensions are `antigravity.systemPrompt.append` and `antigravity.tier`; a
prompt's `_meta` can also add a workspace folder (the key is not in the
strings; not used).

| Capability | `agy acp` | agy TUI / headless | Python SDK 0.1.24 | DAEX now |
|---|---|---|---|---|
| Mid-turn steer | A second `session/prompt` steers the running turn (1.5.0); refused while the turn waits on an answer | Typed prompts queue behind the turn | None: `send` waits out the turn; `automated_trigger` injects a system message | Concurrent prompt (`midTurnMessage`, `style: "prompt"`); the turn follows the steer to its end (live, 1.5.20) |
| Native skills | Workspace folders (`additionalDirectories`) are scanned for `.agents/skills`; skills list in `/` | `--add-dir`, same scan | `skills_paths`, `inline_skills`, per-subagent skills | Shim folder on `session/new` and `--add-dir` in terminals |
| Subagents | Only their tool calls that need approval; Cancel/close stops them all (1.5.10) | `/agents` list, `k` stop, `@<name> msg` | Steps carry `trajectory_id` / `parent_trajectory_id` (child transcript); no stop or message input | Cards and child transcripts from agy's logs |
| Goals | `/goal <objective>` as a prompt; the reply ends with `<!-- GOAL_COMPLETE -->` or `<!-- GOAL_CANCELLED -->` | Same; a new `/goal` replaces the old | No goal API | Set, edit, clear (a stop request); markers settle it |
| MCP | stdio only (no `mcpCapabilities`) | `mcp_config.json`: stdio and Streamable HTTP (`serverUrl`); no SSE | stdio and Streamable HTTP | stdio only (unchanged) |
| Plan approval | `plan` mode; plan review goes through `exit_plan_mode` | Same | Policies and hooks | Plan mode (unchanged) |
| Compact | `/compact` runs as a slash command over ACP (1.5.15) | `/compact [message]` | `compaction_config` | Typed `/compact` reaches agy; no meter control (no completion event to wait on) |
| Rewind | None | Chat-only `/rewind` | None | Files only: DAEX restores the files; agy keeps the conversation |

So the remaining gaps are Google's, not DAEX's, apart from what needs a live
check. The SDK adds a child transcript, per-subagent skills and Streamable
HTTP MCP, but it signs in only with a Gemini API key or Vertex (no Google
account, so no Antigravity plan quota) and has no steering, subagent stop or
goals.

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
  (`dialect.asyncQuestions`), every question in the call's order, and sends
  the answer as the next message. A multi-select's own answer is the card's
  free text on the same step. DAEX advertises no ACP elicitation, so agy's
  elicitation form (`qN` / `qN_other` fields) never reaches it.

### Skills, steering and goals

- **Skills.** A chat DAEX opens gets the lane's skill shim as
  `additionalDirectories` on `session/new` (`dialect.nativeSkillDirs`, logged
  as `antigravity-additional-directories`); personal chats get none. agy lists
  the skills in its `/` menu, so `/daex-*` runs as agy's own skill
  (`nativeBundledSkillInvocation`); otherwise DAEX sends the skill's text.
  1.5.20 logs "Backend already running with other MCP servers or project
  directories; this session's are not added to its configuration", so a chat
  that joins a lane process started without the folder may not get it.
- **Steering.** A message sent during a turn goes as a second `session/prompt`
  (`dialect.midTurnMessage`). The steer takes the turn over: agy answers the
  running prompt `end_turn` at once, with no usage, and the work and reply
  that follow end with the steer's own answer, which carries the whole
  turn's usage (1.5.20, checked live 2026-12-02). So the turn ends only when
  every prompt sent into it has answered, and its usage is the last answer's
  (`followSteers` in `acpSession.ts`). Ending at the first answer cut the
  turn short and left the rest of it (text, tools, the finished state) outside
  any turn. agy refuses a steer while the turn waits on a permission or
  question answer; DAEX then sends it after the turn and stops trying for
  that chat.
- **Goals.** `/goal <objective>` sets or replaces the goal. Clear sends
  `ANTIGRAVITY_GOAL_STOP_MESSAGE` (agy's documented way to cancel). agy's goal
  prompt makes the model end with `<!-- GOAL_COMPLETE -->` or
  `<!-- GOAL_CANCELLED -->`; at each turn end DAEX reads the turn's reply for
  them (`antigravityGoalOutcome`) and marks the goal reached or drops it. A
  typed `/goal clear` is still sent as is, and agy reads it as a goal named
  "clear".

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
  the launch's result), and a child that already reported settles its card
  once its own log is done: it ends on a finished reply, or stays unchanged for
  one poll (30 s at most), since agy can write the child's closing reply just
  after its result. A subagent the turn waited for shows its card already
  finished. The card is
  titled with the launch's `Role` ("Secret Word Reader"); its prompt stays on
  the parent's `invoke_subagent` row.
- While a child is open (and for 90 s after one settles), a 2 s poll reads the
  child's log for progress and the parent's for its result and any later
  launch, skipping unchanged files. agy's own replies and tool calls are never
  read from the log, since ACP already carried them.
- An open child keeps the chat from idling out. A child silent for 30 min, or
  every open child when agy exits, is reported stopped.
- A card's transcript is the child's own log (`dialect.storedSubagentTranscript`,
  `antigravitySubagentTranscript.ts`): the parent's task and later messages,
  its thinking, replies, tool calls and results (a tool still running shows
  its call only). It is read from the file on the chat's machine each time
  the drawer asks, so it is the same while the child runs, after it ended, and
  with agy's process closed. Only a subagent's log is served (its first step is
  its parent's message); the newest steps up to 4 MB are read, and a longer
  log says its start is cut.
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

The `antigravity` profile runs the TUI from the same pin. DAEX adds
`--add-dir <lane skill shim>` for its bundled skills (`pty/cliNativeSkills.ts`)
and `AGY_CLI_OSC7501=on`, so agy reports its turn state over OSC 7501 without
the support probe DAEX's PTY cannot answer (`antigravityOscTurnSignal`; the
person's own value wins). Permission →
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
not `settings.json`), the TUI opens on its wizard before DAEX's first prompt.
Signed out, 1.5.20 shows sign-in first ("Welcome to the Antigravity CLI. You
are currently not signed in." / "Select login method:", captured on a fresh
DAEX Cloud computer); DAEX's sign-in gate keeps a signed-out agy from starting,
never answers that screen, and never types a message into it. After sign-in
come the theme, then the terms with the data-use consent, which agy saves with
the account. No flag, `--settings` key or variable skips them, and DAEX never
answers them: Google's terms are the person's to accept, so DAEX types
nothing into the wizard (not the theme either). While it shows, the Work row
says "Antigravity needs you to accept Google's terms once on this computer",
a first message waits (however long the wizard takes) and goes in once agy's
prompt opens, and a message sent meanwhile is refused untyped
(`runStep` in `pty/launchDialogAnswerer.ts`). It happens once per computer and
Google account (agy saves the answer with the account). DAEX still answers
agy's folder-trust dialog ("Yes, I trust this folder"), a safety prompt it
cannot pre-trust, also when it follows the wizard. The sign-in and color
scheme screens are captured; the terms layout is not. In a plain shell only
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
