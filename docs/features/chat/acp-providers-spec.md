# ACP providers (Qwen, Kimi, Grok, Devin)

Qwen, Kimi, Grok and Devin chats run over one shared ACP host. Antigravity uses
the same host and has its own doc ([antigravity-provider.md](antigravity-provider.md)).
Copilot is an SDK provider ([copilot-sdk-provider.md](copilot-sdk-provider.md)),
not ACP. This page holds the verified per-provider facts; re-verify against the
pinned CLI when a pin moves.

## Source file map

| Path | Role |
|---|---|
| `apps/desktop/src/main/services/chat/acpHost/acpConnection.ts` | Spawn, process-tree kill, NDJSON JSON-RPC over stdio (stdout decoded across chunks; last unterminated line handled on exit). |
| `…/acpHost/acpSession.ts`, `acpSessionPool.ts` | Session lifecycle; pooling keyed `{provider, cwd, env}` with idle TTL and a generation counter. |
| `…/acpHost/acpMidTurn.ts` | A message sent into a running turn, in the dialect's style (`prompt`, `ext`, `drain`); a `prompt`-style steer holds the turn open until it answers. |
| `…/acpHost/acpEventTranslator.ts` | `session/update` → `AgentChatEvent`. |
| `…/acpHost/acpPermissionBridge.ts` | `session/request_permission` → DAEX approval cards. |
| `…/acpHost/acpRuntimeCoordinator.ts` | Mode/model/effort after every session entry. |
| `…/acpHost/acpTurnTelemetry.ts`, `acpTelemetryReaders.ts` | Turn usage, context samples, compaction, served model. |
| `…/acpHost/acpModelDiscovery.ts` | Background model-list warm and cache. |
| `…/acpHost/acpSupervisionGuard.ts` | Runtime invariant: writes with no permission request in an ask-style mode. |
| `…/acpHost/acpMcpServers.ts`, `acpPromptBlocks.ts`, `acpOneShotPrompt.ts`, `acpScratchDirs.ts` | MCP config, prompt blocks, one-shot tasks, temp dirs. |
| `…/acpHost/acpProtocolTypes.ts` | ACP v1 types mirrored from `@agentclientprotocol/sdk` (not a dependency). Do not target the v2 draft. |
| `…/acpHost/acpDialects/` | One dialect per provider: `qwen.ts` (+ `qwenSkillDefaults.ts`, `qwenUsageLedger.ts`), `kimi.ts`, `grok.ts` (+ `grokTelemetry.ts`), `devin.ts`, `devinCloud.ts`, Antigravity files, `acpAccounts.ts`, `shared.ts`. |
| `…/acpHost/mockAcpAgent.ts`, `fixtures/` | Mock agent and captured handshakes for tests. |
| `apps/desktop/src/main/services/ai/acpExecutables.ts` | Pinned-binary resolution. |
| `apps/desktop/src/main/services/ai/acpAuthProbe.ts` | Auth probe (`initialize` + `session/new`). |
| `apps/desktop/src/main/services/ai/grokPermissionPreflight.ts` | Grok supervision self-attestation. |
| `apps/desktop/src/main/services/chat/agentChatService.ts` | Host wiring (`commitChatEvent`, launch, resume, Stop). |

## Gotchas

- **Capabilities come from `initialize`, not versions.** Unknown update kinds,
  blocks, tool kinds, stop reasons and methods are ignored or answered
  unsupported. An unsupported protocol version fails at the handshake with
  "update DAEX".
- **Live events are not slimmed.** Live IPC publishes the uncompacted
  `liveEnvelope`.
- **Stable row ids:** `messageId` for text/thought, `toolCallId` for tools;
  synthesize when missing.
- **Suppress `session/load` replay** when DAEX has the transcript; prefer
  `session/resume` when advertised.
- **A stored session the agent says it has not got opens a new one** (with
  the earlier turns summarized and a notice): -32002 on the rejoin, for every
  dialect. A dialect that sets `loadFailureOpensNewSession` (only Antigravity)
  also gives the id up on -32603 from `session/load` or the agent's process
  exiting during the rejoin. That last opens the new session on a fresh
  process, once; its failure fails the open, and the dead id is never tried
  again (`openAcpSession`). Every other dialect (Devin Cloud's sessions are
  paid, remote work) keeps the stored id and fails the open with the error.
- **Cancel is decided once, client-side,** when the `session/prompt` result
  arrives (DAEX's cancel, a `cancelled` stopReason, or `isInterrupted()`). A Stop
  during turn-end telemetry finds `AcpSession.turnAnswered` true and sends no
  `session/cancel`.
- **`session/cancel` is a notification** on every one of these CLIs; the request
  form answers `-32601`.
- **Never inject the Codex-signed computer-use MCP** into ACP providers; MCP at
  `session/new` is capability-gated per dialect.
- **Grok's supervision hatch is undocumented** (below). The runtime invariant is
  the net, not the preflight.
- **Devin's `session/new` succeeds without a login,** so the `session/new` auth
  proof does not hold for Devin; only a prompt reveals the auth error.
- Preview labels appear only in Settings; pickers show every provider the same.

## Last verified versions

Pins: `apps/ade-cli/scripts/pins/<tool>.json`.

| Provider | Pin | Older version checked | Verified scope | Date |
|---|---|---|---|---|
| grok | 1.0.92 | 1.0.46 | Handshake, live turns (image, write, delete), permissions (write and execute), Claude-settings kill switch, close | 2026-11-28 |
| qwen | 0.29.1 | 0.28.7 | 0.29.1: handshake identical to 0.28.7 apart from the version (fixture re-captured), the same unauthenticated `session/new` error, no `session/close`, and the ACP extensions DAEX uses (`craft/drainMidTurnQueue`, rewind snapshots/rewind, goal/get, task status/cancel) present with byte-identical parsers; release notes for 0.29.0 and 0.29.1 list no breaking change. 0.28.7 (2026-11-28): config options, resume/load of a 0.25.0 session, cancel, close, fork, stdio MCP injection; no live turn | 2026-11-29 |
| kimi | 2.8.1 | 2.3.1 | Handshake, config options, fork/close/resume/load across 2.3.1↔2.8.1 homes, stdio MCP injection (API-key provider on a dead loopback endpoint); no login, no live turn | 2026-11-28 |
| devin | 3000.15.14 | 3000.11.3 | Handshake, methods without a prompt, set mode, unauthenticated prompt (auth error), signed-in session new/close/delete, each of the five chat modes set and read back, one Ask turn refusing an edit, terminal modes (`--permission-mode` footers, Normal asking before a write, `/ask`, `/plan`); no other signed-in chat turn | 2026-11-28 |
| antigravity | 1.5.19 | 1.5.6 | Handshake, signed-in turns (edit and command permissions, a subagent, a background and a daemon command, a large read, a stdio MCP tool, cancel, an API error), usage, terminal modes; no resume/load ([antigravity-provider.md](antigravity-provider.md)) | 2026-11-28 |

## Architecture

The host owns spawn and kill, JSON-RPC, `initialize`, session lifecycle
(`session/new|load|resume|prompt|cancel|close`), permission round-trips, the
event mapper and telemetry. Dialects own argv, env, auth probe, capability
quirks, cancel/close/usage behavior and the slash-command allowlist.

## Qwen (`qwen --acp`)

- Spawn: the pinned bundle's own Node runs its script
  (`<root>/node/bin/node <root>/lib/cli-entry.js --acp`; the script rides
  `binaryArgs`). Never a `.cmd` shim or Electron-as-Node.
- Caps: loadSession, list/resume, image **and audio**, MCP http/sse, slash via
  `available_commands_update` (0.22.3 through 0.28.7 agree). **No
  `session/close`** (`-32601`): DAEX ends the process (one process per
  session), first sending Qwen's extension close
  `qwen/control/session/close { sessionId }` (0.29.1 `closeStoredSession`:
  flushes the session's recording, answers `{ sessionId, closed }`; 5 s bound,
  `closeBeforeKill`). `session/cancel` as a request is `-32601` on 0.22.3,
  0.25.0 and 0.28.7; DAEX sends the notification. Its handler
  (`cancelPendingPrompt`) aborts the pending prompt, which answers
  `cancelled`, so DAEX's interrupt-and-resend (cancel, then the message as the
  next turn) works as on Kimi.
- Startup refusal: with `tools.executionSandbox` in Qwen's settings, 0.29.1
  refuses `--acp`, `--mcp-config` and `-i` at startup and prints one line
  ("tools.executionSandbox does not yet support …"). DAEX shows the fix
  instead (`qwenExecutionSandboxRefusal`): in the chat card, the provider's
  Settings status, and the terminal as Qwen exits.
- 0.28.7 (checked 2026-11-28 against 0.25.0 in scratch homes): `initialize` is
  the same apart from the version; it resumes and loads a 0.25.0 session in the
  same home (mode kept), and `settings.json` stays `"$version": 4`.
  `session/new` adds a `workflow_mode` option (off/on,
  `_meta["qwen.workflowMode"]`), which DAEX leaves alone on purpose, and
  `_meta.generatedUi` (MCP Apps, off until the client sends
  `clientCapabilities._meta["qwen.mcpAppHost"]`; DAEX does not). Model entries
  gain `_meta` fields (`authType`, `baseModelId`, `baseUrl`, `envKey`, …); DAEX
  keeps only id and name. A created but unused session no longer appears in
  `session/list`. New slash commands `/workflows`, `/pr`, `/autofix-pr`; the
  bundled `browser-use` and `computer-use` skills are gone. 0.28.7 drops Qwen's
  own model-loop detection and tool-call cap.
- Auth: `openai` method (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, or a custom
  provider in `~/.qwen/settings.json`). DAEX never writes that file. The probe
  uses `session/new` as proof (`authenticate` with no key errors even when the
  key is in settings). Unauthenticated `session/new` → `-32000`
  ("Authentication required: Use Qwen Code CLI to authenticate first." through
  0.25.0, "Authentication required: Use /auth to sign in or configure a model
  first." on 0.28.7; DAEX matches "authentication required"). The `qwen-oauth`
  and `qwen-subscription` (0.26.8+, the paid plan) sign-ins happen in the TUI's
  `/auth`, not over ACP.
- Config home `QWEN_HOME`; runtime state `QWEN_RUNTIME_DIR`.
- Config options: `mode`, `model`, `reasoning_effort`. Approval modes
  plan|default|auto-edit|auto|yolo. 0.25.0 and 0.28.7 efforts: none|low|medium|high|xhigh
  (default marked in `_meta.qwenCode/reasoning.defaultEffort`); `default` is
  still accepted to clear. ACP model ids carry an auth-type suffix
  (`gpt-5.5(openai)`) that DAEX strips to match.
- Usage: `usage_update { used, size }` is the context meter. Token totals come
  from Qwen's ledger `<runtime dir>/usage/token-usage-YYYY-MM.jsonl`: DAEX reads
  rows appended during the turn (size mark at start, bounded tail, both month
  files across a boundary) → `usageConfidence: "derived"`, `requestCount`,
  `servedModel`, and `subagentUsage` per non-`main` source. Ledger
  `inputTokens` includes cached tokens. `qwen/notify/session/model-update`
  (both spellings registered) names the model after a switch.
- Account: `qwen-oauth` or `qwen-subscription` = subscription (neither is
  carried to a cloud computer); a loopback `baseUrl` = `local` (origin only);
  else API key.
- Tracked CLI: `qwen -i "<prompt>" -m <model> --approval-mode=<m> --session-id
  <uuid>`; resume `--resume <id>` / `--continue`. Never `--yolo` with
  `--approval-mode` (use `--approval-mode=yolo`); never `--session-id` with
  resume flags. `--append-system-prompt` carries DAEX guidance. The flag set and
  its parse errors are the same on 0.22.3, 0.25.0 and 0.28.7 (0.28.7 only adds
  flags and subcommands). On Windows the prompt rides the PTY, not argv.
  DAEX's MCP registry servers go in a private file passed as `--mcp-config
  <path>` (`trackedCliUserMcp.ts`), which Qwen puts above its own settings.
- Inline steer: Qwen 0.28.7 asks its ACP client for waiting input with the
  reverse request `craft/drainMidTurnQueue { sessionId, promptId? }` after each
  tool batch (2 s timeout; a `-32601` turns it off for the session). DAEX holds
  a message typed during the turn and answers `{ items: [{ content,
  displayText }] }` (`midTurnMessage` style `drain`); one the turn ends
  without asking for goes after the turn. Each such send also asks
  `craft/midTurnSendNow { sessionId }` (answered `{}`; Qwen's own web shell
  sends it for "Send now"), so a turn streaming a reply or waiting on a shell
  drains at once. Not yet checked in a live turn.
- Vendor extensions over `--acp` (exact names, probed 2026-11-29 with an
  unknown session id: each answers "Session not found", not `-32601`):
  `qwen/status/session/tasks`, `qwen/control/session/task/cancel { taskId,
  taskKind: agent|shell|monitor|workflow }`, `qwen/control/session/goal/get|
  control|clear`, `qwen/status/session/rewind_snapshots`,
  `qwen/control/session/rewind`, `qwen/status/session/agents|agent_trace`, and
  `craft/midTurnSendNow`. DAEX uses rewind (`qwenRewind`; a point's place is
  the snapshot's `turnIndex`, since the promptId's number runs ahead after a
  rewind), goal/get on `qwen/notify/session/goal-changed` and after a goal
  turn (`qwenGoalStatus`; `createdAt`/`updatedAt` are epoch ms), goal/control
  `{ request: { action: pause|resume, expectedGoalId, expectedRevision } }`
  and goal/clear for the goal card's pause, resume and clear, during a turn
  too (`qwenGoalControl`), task status/cancel for Stop on a subagent row
  (`qwenSubagentStop`; rows come from Qwen's `agent` tool calls,
  `createQwenSubagentTracker`), and `midTurnSendNow`. A subagent row's transcript (`qwenSubagentTranscript`, read
  from the 0.29.1 bundle, not yet on a live subagent): `agent_trace
  { sessionId }` answers `{ nodes: [{ agentId, toolUseId?, agentType,
  description, parentAgentId, rootAgentId, status?, createdAt }] }`, whose
  `toolUseId` is the row's `agent` tool call; `agents { sessionId }` answers
  `{ tasks: [{ kind: "agent", id, toolUseId?, outputFile }] }` for finished
  and backgrounded agents (one running inside the turn is left out); DAEX
  reads the tail of that `agent-<id>.jsonl` (`{ type, message: { parts } }`,
  Gemini-style parts) from the live chat only. Its compact command is `/compress` (alias
  `summarize`), which DAEX lists and sends as `/compact` (`compactCommand`).
  `--fallback-model` is never passed: it switches models without asking.

## Kimi (`kimi acp`, MoonshotAI/kimi-code)

- Spawn: plain `kimi acp`. Its subcommand reads only `--login` and `--region`
  (2.8.1 `cli/sub/acp.ts`), so the top-level `--model`, `--plan`, `--auto` and
  `--yolo` never reach the server; the `mode` and `model` config options set
  after each entry do. DAEX's `auto-edit` is refused (no Kimi equivalent).
- Modes (`nativeModeValue`): Kimi's `auto` is its broadest ("Never Ask": the
  dangerous-command guard is skipped and the agent's questions are refused),
  `yolo` is "Ask When Needed" (dangerous commands, sensitive files and git
  control paths still ask), and `default`/`plan` are `manual`. So Full access
  sets `auto`, DAEX's Auto sets `yolo`, and Edit stays on `default`. The ACP
  mode list still calls `auto` "safe operations"; the engine's policy chain
  (`permissionPolicyService.ts`) is what DAEX reads. The terminal uses the
  same mapping (`permissionModeToKimiFlags`).
- Failed turns: Kimi answers a rate limit, network or provider error with
  `end_turn` and no error (`turnEndReasonToStopReason`). DAEX reads the
  turn's `turn.ended` line from
  `<KIMI_CODE_HOME>/sessions/<ws>/<id>/agents/main/wire.jsonl` once the prompt
  answers (`watchKimiTurnOutcome`, as T3 Code's `kimiAcp.ts`):
  `provider.rate_limit` is a usage limit, any other failure fails the turn
  with Kimi's reason.
- Caps (the same on 0.39.1, 2.1.1, 2.3.1 and 2.8.1): loadSession, list, resume,
  `session/close`, delete, fork, additionalDirectories; images, no audio; MCP
  http/sse. `fixtures/kimi.initialize.json` is from 2.8.1. With an API-key
  provider in a scratch home, `session/new`, the config options, fork, close,
  resume and load answer the same on 2.3.1 and 2.8.1, and each opens the
  other's sessions.
- MCP: stdio entries are pinned to the local runtime
  (`acpMcpServersToConfigRecord`: `runtime_id: "local"` through 2.3.x,
  `environment_id: "local"` in 2.8.1). Verified on 2.3.1 and 2.8.1: an injected
  stdio server starts and answers `initialize` and `tools/list`. 2.8.0+ waits
  for injected servers to connect before answering `session/new` or a resume.
- Fork: `session/fork` copies the whole session and takes no cut point. Through
  2.3.x it refuses mid-turn; 2.8.1 forks a running session from a history
  snapshot and refuses only during another history operation (binary read; not
  live-verified). Side chats still use it between turns. Sessions are locked to
  their process (since 2.3.0), so DAEX closes the fork in the main process
  before the side chat resumes it.
- Compaction: Kimi reports a finished compaction as one `agent_message_chunk`
  ("Compaction completed." plus messages compacted and tokens before/after).
  The dialect's `normalizeSessionUpdate` turns exactly that chunk into a
  completed `compaction_update`, so DAEX shows a compaction divider instead of
  the text. Its "Compacting conversation context." start line stays text.
- Config options: `mode`, `model` (catalog aliases like `kimi-code/k3`, equal to
  DAEX's `providerModelId`), `thinking` (`off` plus the model's levels; sent only
  when offered).
- Usage: `usage_update` arrives **after** the prompt result, so the host waits
  up to 250 ms (`ACP_SETTLED_USAGE_WAIT_MS`; the same code in 2.3.1 and 2.8.1).
  The prompt result may carry the ACP `usage` block; 2.3.1 and 2.8.1 send only
  `stopReason`. Not live-verified (no login on the test machine).
- Auth: `kimi login --region <mainland-cn|global>` in-app
  (`agentCliLoginRunner.ts`); method `login`, type `terminal`. DAEX never writes
  `~/.kimi-code/config.toml`. Config home `KIMI_CODE_HOME`. A
  `credentials/kimi-code.json` login = subscription; `MOONSHOT_API_KEY` alone =
  API key. Unauthenticated `session/new` is `-32000 Authentication required` on
  0.39.1, 2.1.1, 2.3.1 and 2.8.1.
- Tracked CLI: no argv prompt for the TUI → `initialInput` with a 750 ms delay.
  `-p` cannot combine with `--yolo`/`--auto`/`--plan`; `--yolo` XOR `--auto`.
  Resume `-S [<id>]` / `-c`. Session id is not assignable at launch (captured
  afterwards; `session_<uuid>` on 2.3.1 and 2.8.1). Sessions live in
  `sessions/wd_<slug>_<hash12>/<id>/`; an aliased bucket is listed in Kimi's
  workspace registry, `projects.json` since 2.8 (migrated once from
  `workspaces.json`, which is left in place), and DAEX reads both.
- Title tasks use `--prompt` with a temporary `--agent-file` whose `tools` list
  is empty.
- Windows needs Git for Windows (Git Bash is its shell): preflight and a clear
  error.

## Grok (`grok agent stdio`; there is no `grok acp`)

- Spawn: `grok --no-auto-update --no-plan --permission-mode <mode> agent
  --no-leader stdio` with `_GROK_CLAUDE_MARKER_OVERRIDE=1` in the env, plus
  `-m <model>` (process default only) and `--reasoning-effort` (`spawnFlag`, for
  builds whose session lacks the option). Auto-update swaps binaries, native plan
  mode hangs hosts, leader mode mixes sessions. DAEX plan maps to
  `--permission-mode default`.
- Caps: loadSession, list/resume/close; MCP http/sse; no audio. 1.0.92 adds
  `promptCapabilities.image: true` (1.0.46 said false), so DAEX sends inline
  images. Checked live on Windows: grok-4.6, grok-4.7 and grok-4.7-build-fast
  described a red PNG correctly, while grok-4.5 drops the image and answers as
  if it saw something else. The audio note shows on every Grok chat; the image
  note (`degradationNoteForModel`) only on a chat that runs grok-4.5, from its
  first send on 4.5, also after a switch mid-chat. Never
  advertise client `fs` (Grok corrupts binary reads through it). Slash commands
  are re-emitted repeatedly → dedupe.
- Config options: `model`, `reasoning_effort`; no `mode`, so full-auto
  auto-approves permission cards on the DAEX side. Resume brings back the last
  model and effort and ignores `-m`; the coordinator sets both after every
  entry. Grok serves models under build names (`grok-4.7` as `grok-4.7-build`).
  On 1.0.92 a new session opens at `high` effort.
- Usage rides xAI extension notifications (`x.ai/` and `_x.ai/` both
  registered): `response_completed` per request (`input_tokens` excludes cache
  reads), `turn_completed` totals (camelCase, `inputTokens` includes cache
  reads, `costUsdTicks` in xAI ticks, 10^10 to the dollar, `modelUsage` keyed
  by served model),
  `x.ai/models/update` (current model and `totalContextTokens` per model),
  `subagent_spawned`/`_finished` → subagent events, `auto_compact_*` →
  provider `context_compact`. `pending_interaction{kind:"permission"}` is a
  spinner hint, never answered.
- Stamp `_meta.clientIdentifier: "ade"` at `initialize`.
- Config home `GROK_HOME` (default `~/.grok`); DAEX never writes it. Auth:
  `grok login` (device flow, in-app) outranks `XAI_API_KEY`.
- Tracked CLI: positional prompt, `-s <uuid>`, `-r <id>` / `-c`,
  `--permission-mode`, `--reasoning-effort`, `--rules`, `--no-alt-screen`. Never
  `-w/--worktree` (collides with lanes). `--permission-mode plan` really opens
  the TUI in plan mode since 1.0.65 (1.0.46 opened in default).
- Self-update off: `--no-auto-update` plus `GROK_DISABLE_AUTOUPDATER=1`.
- Vendor extensions on the stdio route (1.0.92, probed 2026-11-29 with an
  unknown session id): answered (not `-32601`) are `_x.ai/rewind/points
  { sessionId }`, `_x.ai/rewind/execute { sessionId, targetPromptIndex |
  targetResponseId }` (`initialize` `_meta.cancelRewind: true`),
  `_x.ai/task/kill { sessionId, taskId }`, `_x.ai/compact_conversation`,
  `_x.ai/session/fork { sourceSessionId }` and `_x.ai/skills/list { cwd }`;
  `_x.ai/queue/*`, `_x.ai/subagent/list` and `_x.ai/session/turns/list` are
  `-32601` (leader route only). DAEX uses the rewind pair (`grokRewind`, the
  shared ACP rewind; the points' field names are read tolerantly, since no
  signed-in session was available to capture them). Grok's rewind rolls back
  only the conversation (`mode: "conversation_only"`), so after it succeeds
  DAEX restores the files from Git the way it does after a Codex rewind
  (`planGitFileRewind`: each turn's starting commit and dirty-at-start
  snapshot, shell edits included; dirty or peer-touched files are skipped).
  Background commands
  (partial, not yet checked on a live task): the binary's `SessionUpdate`
  enum has `task_backgrounded { tool_call_id, task_id, command, cwd,
  output_file, monitor_description, background_reason }` and `task_completed
  { task_snapshot, will_wake }` (field names from the 1.0.92 strings, not a
  capture), and Grok also sends `x.ai/task_backgrounded` on its own; DAEX
  opens one background row per `task_id` and closes it on `task_completed`.
  Stop on that row is `_x.ai/task/kill { sessionId, taskId }`
  (`grokBackgroundTaskStop`): on a fresh signed-in session (no prompt) an
  unknown id answered `{ result: { taskId, outcome: "not_found" } }`, a
  missing `taskId` is `-32602`, and the bare `x.ai/task/kill` is `-32601`.
  The binary's outcomes are `killed`, `already_exited` and `not_found`; any
  other answer reads as not stopped. Manual compaction is Grok's listed
  `/compact` command.

### Grok supervision

Grok merges permission rules from several sources, including the user's
`~/.claude/settings.json`, and evaluates mode flags after them. A Claude
`permissions.defaultMode: "auto"` silently seeds Grok's auto-classifier. Two
halves are both required:

1. `--permission-mode default` overrides `~/.grok/config.toml [ui]
   permission_mode`.
2. `_GROK_CLAUDE_MARKER_OVERRIDE=1` (an undocumented vendor hatch) disables the
   Claude import.

Checks:

- **Preflight** (`grokPermissionPreflight.ts`): one handshake-only spawn
  (`initialize` + `session/new`, no prompt) with the session's argv and env plus
  `--debug --debug-file`, then looks for "Claude compat disabled" and the absence
  of "auto permission mode seeded". A missing line, empty log, crash or timeout
  reads as failed. The log goes to OS temp and is deleted. Do not gate on
  `grok inspect`: it cannot see `defaultMode`. Each probe leaves a small session
  dir under `$GROK_HOME/sessions/` (empty `events.jsonl`); any future Grok
  session import must skip those.
- **Runtime invariant** (`acpSupervisionGuard.ts`, the real net): writes or
  executes with zero permission requests in an ask-style mode mark the session
  unsupervised and post one dismissible notice. It reports the observation, not
  a cause: per-project remembered approvals ("always allow", maybe from Grok's
  own TUI) are also silent.
- Permission option ids vary by tool (write: `allow-edits-session`,
  `allow-once`, `reject-once`; execute: `always-allow`, `allow-once`,
  `reject-once`, `reject-always`). The bridge derives a kind from the id, so an
  unknown id lands on a safe kind.
- Re-checked on 1.0.92 (2026-11-28, Windows, signed in): with
  `defaultMode: "bypassPermissions"` in a scratch `USERPROFILE`'s
  `.claude/settings.json`, `grok inspect` lists that file as a source without
  the marker and none with it, and a write and a delete both asked. The
  permission option ids above held on 1.0.41, 1.0.46 and 1.0.92.
- Fallback if the hatch disappears: a DAEX-owned `GROK_HOME` with
  `[claude_compat] imported = true` (copy `auth.json`, never symlink). Not the
  default: it drops Claude-derived skills, agents and MCP.

## Devin (`devin acp`, preview)

- Spawn: `devin acp --process-model in-process [--model <name>]` (`--model` is
  the server-wide default; the session `model` option overrides). `devin acp
  --cloud` is the separate `devinCloud.ts` dialect (options `repos`,
  `devin_version`, `platform`; load-only rejoin; unverified here).
- `--process-model in-process` (3000.13+): Devin can otherwise run sessions in
  a shared background daemon (`devin daemon start|stop|status`), picked by the
  account's server default. A daemon ignores the launching process's settings
  and outlives it, so DAEX's key, model and pinned binary would not apply and
  closing a chat would not end its session. Chats, terminals (`cliLaunch.ts`,
  launch and resume) and `devin -p` tasks (`pinnedCliTaskRunners.ts`) all pass
  it. A signed-in account checked on 2026-11-28 defaulted to in-process.
- Verified on 3000.15.14 (Windows x64, 2026-11-28; first on 3000.11.3, macOS
  arm64): `initialize` `agentInfo` is `affogato` 3000.15.14 (3000.11.3 said
  `0.0.0-dev`); `fixtures/devin.initialize.json` is that handshake. Beyond one
  Ask turn (modes, below), a signed-in prompt, usage, compaction, closing a
  busy session and `authenticate` are unverified.
- Caps: loadSession, images, MCP http/sse, session list/delete/
  additionalDirectories/close. **No resume, fork or `session/set_model`**
  (`-32601`). Rejoin is `session/load`. `session/close` is new in 3000.13
  (`_meta["cognition.ai/force"]`; 3000.11.3 answered `-32601`): one process
  holds several sessions, closing one leaves the others working, and
  `session/load` reopens it. So the dialect closes with `session/close`
  (`closeStyle: "close_request"`) and chats in one lane share a process
  (`oneProcessPerSession: false`). 3000.15.14 also advertises many
  `cognition.ai/*` `_meta` capabilities. DAEX uses `midTurnPrompts`: an
  inline steer is a concurrent `session/prompt` that Devin folds into the
  running turn and answers with it (`midTurnMessage`, as Devin's SDK
  `postMessage` does; not yet checked in a signed-in turn). A turn ends
  only once every prompt sent into it has answered, as agy needs. DAEX's bundled
  skills ride `session/new` `additionalDirectories` (the lane's skill shim):
  Devin loads the folder's `.agents/skills` and lists each skill as a
  `/<name>` command. Rename, share and mention types are unused.
- Vendor extensions (Devin SDK `@cognition-ai/sdk` 0.0.1-beta.9 lists them;
  probed on local 3000.15.14 with no login, 2026-11-29): answered are
  `_cognition.ai/subagents/list`, `_cognition.ai/goal/get` (and the
  `goal/set|resume|clear` family), `_cognition.ai/skills/list` and
  `_cognition.ai/terminal/killBackgroundShell`; `-32601` locally are
  `subagent/cancel`, `revert/*`, `session/loadChildSessions` and
  `mcp/listServers` (cloud-side). DAEX reads `goal/get` after each turn while
  a goal is live (`devinGoalStatus`). `subagents/list { cwd,
  additionalDirectories? }` is not a list of running subagents: the SDK's
  generated types call its answer "the directory's custom subagent profiles"
  (`{ subagents: [{ name, description, path, provider, providerLabel, model?,
  scope }] }`; `{ subagents: [] }` locally, also when passed a `sessionId`), so
  DAEX does not fill helper rows from it. Subagent runs ride the `_meta` of
  Devin's session updates instead: `cognition.ai/subagent_started { agentId,
  title?, task?, profile?, isBackground?, model?, runId? }`,
  `cognition.ai/subagent_completed { agentId, success?, summary? }` and
  `cognition.ai/subagent_paused { agentId, paused }` (SDK types; the
  3000.15.14 binary holds the same structs). `createDevinSubagentTracker`
  turns start and complete into subagent rows (partial: not yet seen in a
  signed-in turn, and not wired for Devin Cloud). No Stop: `subagent/cancel`
  is `-32601` and `initialize` does not advertise `cognition.ai/subagentControl`.
- Shared ACP contracts (`acpHostTypes.ts`): `rewind` (list points, execute
  one; `chat.rewindFiles` matches the message to a point by start time),
  `goalStatus` (read back on the agent's notification or a turn end, never a
  timer), `subagentTracker` (rows from the agent's own tool calls or update
  `_meta`), `subagentStop.lookup` (resolve the row to the agent's task id),
  `backgroundTaskStop` (Stop on a `background_task_started` row),
  `subagentTranscript` (served through `chat.getSubagentTranscript`, already
  pinned; asked on demand, from a live chat only), `compactCommand`, and
  `midTurnMessage` style `drain`.
- Config options: `mode` and `model` (empty choices before login). An unknown
  `mode` value is accepted and leaves the session in `accept-edits` (3000.11.3
  and 3000.15.14; the terminal's `normal` and `dangerous` land there too).
- Modes are Devin's own, under Devin's names, not DAEX's generic words. A
  Devin chat or terminal stores `devinPermissionMode` (the per-provider field,
  like Droid's, Copilot's and Muse's) and the composer, launch dialogs, Quick
  slots and `daex new chat --provider devin --permissions <mode>` offer only
  what Devin has. The list is static: the live `session/new` options do not
  reach the renderer.

  | Surface | Mode | Label | How it applies |
  |---|---|---|---|
  | Chat | `accept-edits` | Code | `session/set_config_option` `mode` |
  | Chat | `smart` | Smart | same |
  | Chat | `ask` | Ask | same (read-only; fails closed) |
  | Chat | `plan` | Plan | same (fails closed) |
  | Chat | `bypass` | Bypass Permissions | same |
  | Terminal | `normal` | Normal | `--permission-mode normal` (asks before edits) |
  | Terminal | `accept-edits` | Accept edits | `--permission-mode accept-edits` |
  | Terminal | `smart` | Smart | `--permission-mode smart` |
  | Terminal | `bypass` | Bypass | `--permission-mode dangerous` (the REPL footer calls it "bypass") |
  | Terminal | `ask` | Ask | `/ask` as the first message, over `--permission-mode normal` |
  | Terminal | `plan` | Plan | `/plan` as the first message, over `--permission-mode normal` (`--permission-mode` rejects `plan`) |

  With no `--permission-mode`, a Devin session takes `permission_mode` from
  Devin's config file, so Ask and Plan pass `normal` on launch and on resume:
  the session under them never runs a broader configured mode. Leaving Plan
  with Shift+Tab lands on Normal (verified on 3000.15.14).

  Verified signed in on 3000.15.14 (Windows x64, 2026-11-28): each chat mode
  reports itself back after it is set, Ask declined a file edit ("I can't
  create `made.txt` while in Ask mode"), `--permission-mode normal` asked
  before a write, the REPL footer names each flag's mode, and `/ask`, `/plan`
  answer "Switched to Ask/Plan mode". `autonomous` needs `--sandbox` (macOS
  seatbelt, Linux bwrap; research preview), so DAEX does not offer it.
- A chat has no `normal`; one given it (a terminal's choice, a CLI flag) runs
  as Ask, the read-only mode, never the broader Code. A chat saved before
  Devin had its own modes keeps the mode it ran as: `default` and `auto-edit`
  → `accept-edits`, `auto` → `smart`, `yolo` and full access → `bypass`,
  `plan` → `plan`. A new chat with no pick follows the DAEX default through
  the same mapping (full access → `bypass`). The generic word is still stored
  beside the Devin mode (Ask and Plan → plan, Normal → default, Code → edit,
  Smart → auto, Bypass → full-auto) for the ladder, the parent ceiling and
  older clients; an older brain that drops `devinPermissionMode` runs that
  word, so Ask degrades to Plan, never to an editing mode.
- A refused Plan or Ask fails the chat closed rather than running in
  `accept-edits`. Devin's Plan and Ask share one ladder level, so a switch
  between them still reopens the session with the new mode.
- Downloads: `static.devin.ai` serves only the current release; older versions'
  `manifest.json` and archives answer 403. A pin works only while it is the
  newest build, which is why the pin has a fall-forward
  ([agent-tools-cache.md](../onboarding-and-settings/agent-tools-cache.md#devin-fall-forward-deleted-pin)),
  and `tools:pin -- devin <v>` works only for the current `<v>`.
- Auth: `devin auth login --force-manual-token-flow` in-app (link, then pasted
  code). Unauthenticated prompts answer "Please log in to use Devin…", which
  `isAcpAuthError` reads as auth. Config in `~/.config/devin`
  (`%APPDATA%\devin`); no override env.
- No self-update switch found (3000.15.14 has a user-config `auto_update` key,
  no env var; it runs only for Devin's own curl install).

## Shared telemetry

`acpTurnTelemetry.ts` owns it; dialects translate their payloads
(`extensionNotifications`), read ledgers (`localUsage`) and the account
(`readAccount`).

- `done` fields: `usage` is the turn total (`inputTokens` uncached, cache in its
  own fields), `usage.contextTokens` the latest sample, `contextWindow`,
  `requestCount`. Trust order: provider turn report (Grok `turn_completed`),
  local ledger (`derived`), prompt result, sum of per-request reports
  (`derived`). A dialect with a ledger that returned nothing reports the prompt
  result as `estimated`. `costUsd` only from the provider.
- **Served model.** The requested model is kept; `isServedModelMismatch`
  (`chat/servedModelMismatch.ts`) treats spellings, build/effort variants and
  router picks as the same model. A real mismatch sets `done.servedModel`, logs
  `agent_chat.served_model_mismatch` once per turn, and posts one warning notice
  per served model per session.
- `account` is `{ provider, kind, upstream?, endpoint? }` from non-secret local
  config. `subagentUsage` (ledger helpers) is usage only, never a transcript
  card; Grok's `subagent_finished` is real work and stays `subagent_result`.
- Compaction: `compaction_update` → `context_compact { detection: "provider" }`
  (DAEX does not advertise `clientCapabilities.session.compaction`). Grok's own
  `auto_compact_*` is provider-detected, and Kimi's completion text becomes a
  `compaction_update` in its dialect. Otherwise a `usage_update.used` drop of
  > 40% **and** > 20k tokens (same window, no model switch, no provider
  compaction) publishes one inferred `context_compact`
  (`ACP_INFERRED_COMPACTION_MIN_DROP_RATIO`, `ACP_INFERRED_COMPACTION_MIN_DROP_TOKENS`).
- The prompt-result `tokens` fallback is published only for a turn with no
  context sample. Ledger reads and the post-turn wait are bounded at 250 ms and
  never fail a turn; a throw while building telemetry ends with a plain `done`
  and one warning per session.

## Model and effort selection

`acpRuntimeCoordinator.ts` owns this; the chat service passes the model token and
effort.

- **Picker list.** `acpModelDiscovery.ts` warms each downloaded, signed-in
  provider in the background (`initialize`, `session/new`, `session/close`, no
  prompt; `devin models list` for Devin), one at a time, cached in
  `userData/acp-model-catalog-cache.json` for 6 h; failures retry after 5 min.
  It probes only pins already on disk. With a live list, `modelRegistry.ts`
  serves exactly it (curated rows keep their metadata; unnamed curated rows are
  hidden).
- **A person's read waits** (`refreshAcpModelCatalog`). Opening a provider's
  page waits for a missing or old list (a sign-in marks it old). The page's
  **Refresh** (`userRefresh` on the catalog call) asks even when fresh,
  re-checks the sign-in (a cached verdict, ready or not, may be out of date),
  and skips the backoff; a `force` the host schedules for a stale catalog does
  neither. A warm and a refresh share one spawn. A runtime failure keeps the
  last list; only a sign-in failure drops it, and only a sign-in change,
  compared with the last sign-in verdict, marks it old. Each catalog build
  publishes every provider's latest completed read, taken after its last await.
- **After every entry** (`new`, `resume`, `load`): mode (only if the dialect's
  `configOptionIds` lists it), then model, then effort. A model change tears the
  runtime down; the next send rejoins.
- **Model** is always the `model` config option (no dialect uses
  `session/set_model`). `resolveAcpConfigValue`: exact choice wins, else the
  dialect's `modelIdFromAgent` mapping (current value wins ties, so Qwen never
  changes auth type). Already-current values are not resent. A model not offered
  is not sent (`agent_chat.acp_model_not_offered`); the turn runs on the
  session's model and the served-model notice explains. No advertised choices →
  sent as is. Failures log `agent_chat.acp_set_model_failed` and never fail the
  turn. An accepted model is recorded with `AcpSession.noteCurrentModel`.
- **Effort** (`reasoningEffortOption`): Qwen and Grok use `reasoning_effort`,
  Kimi `thinking`. `null` / `default` = no effort: Qwen sends `resetValue`
  `default`; Grok and Kimi restore the session's initial value if still offered.
  Grok maps `max`/`ultracode` to `xhigh`. Values not offered are logged
  (`agent_chat.acp_reasoning_effort_not_offered`) and skipped. Invalid-params /
  method-not-found is a non-fatal rejection. Other failures (incl. the 60 s
  request deadline) are fatal only for Qwen (`failClosed`). Live changes
  (`setAcpReasoningEffort`) answer `applied`, `unchanged`, `rejected` or
  `transient_failure`.
- **Snapshot.** `set_config_option` replies carry the whole option set; the
  coordinator publishes the latest one.

## Pinned CLIs and self-update

DAEX runs its own pinned, checksum-verified copy from the machine tools cache
([agent-tools-cache.md](../onboarding-and-settings/agent-tools-cache.md)); never
the user's install.

- **Resolution** (`acpExecutables.ts`): dev env override
  (`ACP_EXECUTABLE_ENV_KEYS`, e.g. `GROK_EXECUTABLE`) → current pin → previous
  pin → missing (`source: "fallback-command"`, empty path; nothing spawns a bare
  command). `AcpExecutableResolution` carries `args` and `files`; callers pass
  `binaryArgs` to the dialect (Qwen uses them).
- **Download before use.** Chat start, auth probe and diagnostics await the
  download and report its state ("DAEX is downloading <Tool>…", "Couldn't
  download…", "not available on this machine"). Settings and the chat card use
  `ai.pinnedToolStatus` / `ai.pinnedToolDownload` against the row's or chat's
  machine. Sign-in is read from disk even before the download.
- **Self-update off** (`pinnedToolSelfUpdateEnv`, `shared/pinnedToolSpawnEnv.ts`):
  qwen `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true` plus a system-defaults file
  (`QWEN_CODE_SYSTEM_DEFAULTS_PATH`, `qwenSkillDefaults.ts`) with
  `general.enableAutoUpdate: false`; kimi `KIMI_CODE_NO_AUTO_UPDATE=1`; grok
  `GROK_DISABLE_AUTOUPDATER=1` + `--no-auto-update`; devin none; antigravity
  `AGY_CLI_DISABLE_AUTO_UPDATE=true` (chats and terminals; only `true` works,
  `1` is ignored; verified on 1.5.6 and 1.5.19).
- **Logins** stay in the default homes, shared with the user's CLI. Login
  terminals run the pinned binary (`acpProviderMetadata.ts`).
- **Bumping:** `npm run tools:pin -- <tool>`, then a live check (handshake,
  turn, cancel, close, resume, permissions) and update
  [Last verified versions](#last-verified-versions).
