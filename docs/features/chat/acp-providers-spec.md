# ACP Provider Expansion — Build Spec (locked 2026-08-30)

Locked by /plan deliberation in ADE session `1504018b-e2c5-4fd4-a954-f86c9f9c67e7`.
Three ACP providers over one shared ACP host: **qwen**, **kimi**, **grok** (plus **devin**, its own section).
Copilot left ACP for the SDK provider in `copilot-sdk-provider.md`.
Full Settings → Models redesign for all providers. Research record lives in that chat.

## Version policy

ADE runs its own pinned, checksum-verified copy of each ACP CLI, downloaded on
demand into the machine tools cache, never a CLI the user installed. See
[Pinned CLIs and self-update](#pinned-clis-and-self-update) and
`../onboarding-and-settings/agent-tools-cache.md`. A new version reaches users
only when the pin moves. What a CLI can do is still read from the `initialize`
handshake at runtime, not from a version number: unknown `session/update`
kinds, content blocks, tool kinds/statuses, stop reasons, and agent-to-client
methods are ignored or answered as unsupported. ACP stdout is decoded across
byte chunks and its final unterminated line is processed on exit, preserving
multibyte text and the last message. If an agent advertises an ACP
protocol version this build of ADE does not speak, the launch fails at the
handshake with a message naming the CLI and telling the user to update ADE.

### Last verified versions

The current pins are grok 1.0.92, qwen 0.28.7, kimi 2.8.1, devin 3000.15.14 and
antigravity 1.5.19, the latest verified versions below.

| Provider | Latest verified | Older version checked | Scope | Date |
|---|---|---|---|---|
| grok | 1.0.92 | 1.0.46 | Handshake, live turns (image, write, delete), permissions, Claude-settings kill switch, close | 2026-11-28 |
| qwen | 0.28.7 | 0.25.0 | Handshake, config options, resume/load of a 0.25.0 session, cancel, close, fork, stdio MCP injection; no live turn (fake key on a dead loopback endpoint) | 2026-11-28 |
| kimi | 2.8.1 | 2.3.1 | Handshake, config options, fork/close/resume/load across 2.3.1↔2.8.1 homes, stdio MCP injection (API-key provider on a dead loopback endpoint); no login, no live turn | 2026-11-28 |
| devin | 3000.15.14 | 3000.11.3 | Handshake, methods without a prompt, signed-in session new/close/delete, terminal `/plan`; no chat prompt | 2026-11-28 |
| antigravity | 1.5.19 | 1.5.6 | Handshake, signed-in turns (edit and command permissions, a subagent, a background and a daemon command, a large read, a stdio MCP tool, cancel, an API error), usage, terminal modes; no resume/load ([antigravity-provider.md](antigravity-provider.md)) | 2026-11-28 |

> **Copilot is out of this spec.** It is an SDK provider now, documented in
> `copilot-sdk-provider.md`. Copilot facts in sections 3.5 through 8 below are
> history from the retired ACP build. They describe no live path, and the
> picker rows and icons for Copilot follow the SDK provider.

## 1. Architecture

One shared ACP host module + four thin dialects. The host owns: process spawn +
process-tree kill, NDJSON JSON-RPC over stdio, `initialize`, session lifecycle
(`session/new|load|resume|prompt|cancel|close`), permission round-trips
(`session/request_permission` → ADE `approval_request`/`PendingInputRequest`),
and the event mapper `session/update` → `AgentChatEvent`. Dialects own: spawn
argv, env, auth probe, capability quirks, cancel/close/usage behavior, and the
slash-command allowlist.

- New host code lives in `apps/desktop/src/main/services/chat/acpHost/`.
- Protocol types: mirrored in-repo (`acpHost/acpProtocolTypes.ts`) from `@agentclientprotocol/sdk` 1.7.0, protocol v1; the SDK is not a dependency. Do NOT target the v2 draft.
- Live IPC publishes uncompacted `liveEnvelope` — the mapper must not slim live
  events (see `commitChatEvent` in `agentChatService.ts`).
- Stable row identity: `messageId` (text/thought) and `toolCallId` (tool rows).
  Synthesize stable ids when a chunk has none.
- `session/load` replay must be suppressed when ADE already has a transcript;
  prefer `session/resume` when advertised.
- Cancel is tracked client-side: ADE records that it cancelled and treats the
  turn as `interrupted` regardless of the provider's stopReason. The verdict
  is taken once, when the `session/prompt` result arrives: ADE's own cancel,
  a `cancelled` stopReason, or the caller's `isInterrupted()` flag, a pure
  read taken at that moment. A Stop pressed during the turn-end telemetry
  reads finds a finished turn: it neither changes the verdict nor sends
  `session/cancel` to the idle agent. `AcpSession.turnAnswered` is true in
  exactly that window (from the prompt result until `prompt()` exits), and
  the host's Stop reads it instead of keeping its own answered-turn record.
- MCP injection at `session/new` is capability-gated per dialect; never inject
  the Codex-signed computer-use MCP into ACP providers.
- Connection/process pooling keyed `{provider, cwd, env}` with idle TTL and a
  generation counter (pattern: Emdash `connection/source.ts`).
- Telemetry is host-owned (§3.5): one `AcpTurnTelemetry` per ACP session
  folds context samples, dialect extension notifications, and the provider's
  own local usage ledger into the turn's `done` fields (`outcome.done`).

## 2. Tier policy

| Provider | Tier | Notes |
|---|---|---|
| qwen | first-class | cleanest surface |
| kimi | first-class | two holes, absorbed (below) |
| grok | first-class | **Graduated 2026-09-18.** A real `session/request_permission` was observed in a host-driven ACP session on 1.0.13 once both halves of §3's neutralization were applied. The undocumented vendor hatch remains a compatibility risk, so the preflight and runtime supervision invariant stay load-bearing. |

Preview labels appear ONLY in Settings (tile + detail page). Pickers render all
providers identically.

## 3. Per-provider dialects (verified facts — do not re-derive)

### Qwen (`qwen --acp`, **0.22.3 / 0.24.0 / 0.25.0 / 0.28.7**; ADE pins the vendor's standalone bundle 0.28.7)
- Caps (0.22.3, 0.24.0, 0.25.0 and 0.28.7 agree): loadSession, session list/resume,
  image **and audio** prompts, MCP http/sse. Slash via
  `available_commands_update`. **`session/close` is not advertised and answers
  -32601 on all of them.** ADE ends the process (one process per session). Cancel
  is a **notification**: a `session/cancel` request answers -32601 on 0.22.3,
  0.25.0 and 0.28.7 (the shipped ACP SDK registers only the notification handler), so ADE
  sends the notification directly. Through 0.24.0, default `qwen --help` hides
  `--acp`, `--approval-mode`, `--session-id`, `--yolo`, and
  `--append-system-prompt`; they exist (error-path help lists them). 0.25.0 lists
  them in the default help. The `--yolo` vs `--approval-mode` and
  `--session-id` vs `--resume`/`--continue` parse errors are unchanged.
- 0.28.7 (verified 2026-11-28 against 0.25.0 in scratch homes): `initialize`
  is identical apart from the version; it resumes and loads a 0.25.0 session
  in the same home (mode kept), and `settings.json` stays `"$version": 4`.
  `session/new` adds a `workflow_mode` option (off/on, `_meta["qwen.workflowMode"]`),
  which ADE leaves alone on purpose, and `_meta.generatedUi` (MCP Apps, off until
  the client sends `clientCapabilities._meta["qwen.mcpAppHost"]`; ADE does not).
  Model entries gain `_meta` fields (`authType`, `baseModelId`, `baseUrl`,
  `envKey`, …); ADE keeps only id and name. A created but unused session no
  longer appears in `session/list`. New slash commands `/workflows`, `/pr`,
  `/autofix-pr`; the bundled `browser-use` and `computer-use` skills are gone.
  0.28.7 drops Qwen's own model-loop detection and tool-call cap.
- Auth: `qwen auth` is **removed**. The advertised method set varies: 0.22.3,
  0.25.0 and 0.28.7 advertise only `openai`; 0.24.0 also advertised `openai-responses` (all
  use `OPENAI_API_KEY`; `OPENAI_BASE_URL` and a custom provider in
  `~/.qwen/settings.json` remain supported). ADE probes the stable `openai`
  method, which every version advertises. It does **not** write that file — it
  reuses the Qwen CLI the user already configured, including a local
  OpenAI-compatible proxy. Unauthenticated `session/new` is
  `-32000 Authentication required: Use Qwen Code CLI to authenticate first.` on
  0.22.3 and 0.25.0, and `-32000 Authentication required: Use /auth to sign in
  or configure a model first.` on 0.28.7 (ADE matches "authentication
  required"). The `qwen-oauth` and `qwen-subscription` (0.26.8+, the paid
  plan) sign-ins happen in the TUI's `/auth`, not over ACP. `authenticate` with `openai` and no key is `-32603 Internal
  error` whose `data.details` say "Missing API key" even when the key already
  lives in settings.json, so ADE's auth probe uses `session/new` as the proof.
  Free OAuth tier is dead (2026-04). Live model ids come from `settings.json`
  `modelProviders` plus anything a session later reports.
- Config home: `QWEN_HOME` names the config dir (CODEX_HOME shape). Runtime
  state axis: `QWEN_RUNTIME_DIR`. Live probe: `QWEN_HOME` relocates
  `installation_id`, extensions, `output-language.md`.
- Usage: `usage_update { used, size }` after each main request is the context
  meter. Token totals are not on the wire; Qwen appends one row per model
  request to `<runtime dir>/usage/token-usage-YYYY-MM.jsonl` (local month;
  runtime dir = `QWEN_RUNTIME_DIR`, else the Qwen home) with `sessionId` = the
  ACP session id, `source` = `main` or a helper/subagent name, and an
  `inputTokens` that counts `cachedTokens`. ADE reads the rows appended during
  the turn (file-size mark at turn start, bounded tail read, both month files
  across a month boundary) → `done` totals marked `usageConfidence: "derived"`,
  `requestCount`, `servedModel` (row `model`), and one derived
  `done.subagentUsage` entry per non-`main` source (usage, not a transcript
  card). `qwen/notify/session/model-update
  { currentModelId }` (sent without an underscore by 0.24/0.25's ACP SDK; both
  spellings are registered) names the model after a switch; ACP model ids
  carry an auth-type suffix (`gpt-5.5(openai)`) that ADE strips. Account: the
  row's `authType` is the upstream; `qwen-oauth` and `qwen-subscription` are a
  subscription (neither is carried to a cloud computer). Any other
  type whose `settings.json` `model.baseUrl` (or `OPENAI_BASE_URL`) is
  loopback is a `local` account, with only the URL's origin
  (`scheme://host:port`, never userinfo, path, or query) as the endpoint;
  every other type is an API key with no endpoint.
- Session config via `session/set_config_option` (mode/model/reasoning_effort).
  Approval modes on all of them: plan|default|auto-edit|auto|yolo. The
  `reasoning_effort` choices differ: 0.22.3 lists
  default|low|medium|high|xhigh|max; 0.25.0 and 0.28.7 list none|low|medium|high|xhigh (no
  `default`, no `max`) and mark the default through
  `_meta.qwenCode/reasoning.defaultEffort` (`medium` for gpt-5.5). All still
  accept `default` when ADE clears the effort; an unknown value is -32602.
- Model selection (verified 2026-09-23 with no-prompt sessions on 0.22.3, and
  re-verified on 0.25.0 and 0.28.7). `session/new` advertises the `model` option. Its
  values are the suffixed ids of the models in `settings.json`
  (`gpt-5.5(openai)`). Qwen accepts the suffixed id and the bare id (`gpt-5.5`).
  A model that is not configured for the auth type fails with `-32603` `Model
  '<id>' not found for authType 'openai'`, and the session stays on its model.
  An unknown `reasoning_effort` value fails with `-32602`. ADE matches its id
  against the advertised ids through the suffix strip and sends the advertised
  id. ADE sends nothing for a model that Qwen does not offer (see 3.6).
- Tracked CLI: `qwen -i "<prompt>" -m <model> --approval-mode=<m> --session-id
  <uuid>`; resume `--resume <id>` / `--continue`; NEVER pass `--yolo` together
  with `--approval-mode` (parse error: use `--approval-mode=yolo`). NEVER pass
  `--session-id` with `--resume`/`--continue`. `--append-system-prompt` carries
  ADE guidance. The flag set and its parse errors are identical on 0.22.3,
  0.25.0 and 0.28.7; only the default help text changed (0.25.0 lists the load-bearing
  flags that older builds hid; 0.28.7 only adds flags and subcommands).
- Spawn: the pinned bundle's own Node runs its script, `<root>/node/bin/node
  <root>/lib/cli-entry.js --acp` (`node\node.exe` on Windows); the script rides
  `binaryArgs`. Never a `.cmd` shim or Electron-as-Node.
- Windows terminal: prompt rides PTY (`promptRidesInArgv = platform
  !== "win32"`), same rule as Claude. The rule dates from the npm `.cmd` shim
  and is kept.

### Kimi (`kimi acp`, latest verified **2.8.1**, baseline **0.39.1**,
repo MoonshotAI/kimi-code — NOT the deprecated Python kimi-cli)
- Caps (live-verified identical on 0.39.1, 2.1.1 and 2.3.1, 2026-10-23, and on 2.8.1, 2026-11-28): loadSession,
  list, resume, **`session/close` (implemented; a dummy id returns `{}`)**,
  plus delete/fork/additionalDirectories. Image prompts yes, audio no. MCP
  http/sse. `agentCapabilities.auth.logout` is advertised; ADE has no ACP
  logout yet. `fixtures/kimi.initialize.json` is captured from 2.8.1; the only
  difference from 0.39.1 is `agentInfo.version`. With an API-key provider in a
  scratch home, `session/new`, the config options, fork, close, resume and load
  answer the same on 2.3.1 and 2.8.1, and each opens the other's sessions.
- Fork: `session/fork` copies the whole session and opens it live in the
  same process and takes no cut point over ACP. Through 2.3.x it refuses
  mid-turn (`SESSION_FORK_ACTIVE_TURN`); 2.8.1 forks a running session from a
  history snapshot and refuses only during another history operation (binary
  read; not live-verified). Side chats still use it between turns. Since 2.3.0 a session is
  locked to its process (`KIMI_CODE_SESSION_LOCK=0` turns that off), so ADE
  closes the fork in the main chat's process before the side chat resumes it.
- Cancel: `session_cancel` is a notification in both binaries. A
  `session/cancel` REQUEST answers `-32601` on both (verified live), so the
  dialect sends the spec notification directly. `stopReason: "cancelled"` maps
  to ADE's interrupted turn.
- MCP: Kimi converts ACP `session/new` `mcpServers` and pins stdio entries to
  the local runtime (`acpMcpServersToConfigRecord`: `runtime_id: "local"`
  through 2.3.x, `environment_id: "local"` in 2.8.1), which satisfies the
  engine's stdio requirement (MoonshotAI/kimi-code #3167). Verified 2026-11-28
  on 2.3.1 and 2.8.1 with an API-key provider: an injected stdio server starts
  and answers `initialize` and `tools/list`. 2.8.0+ waits for injected servers
  to connect before answering `session/new` or a resume.
- Compaction: Kimi reports a finished compaction as one `agent_message_chunk`
  ("Compaction completed." plus messages compacted and tokens before/after).
  The dialect's `normalizeSessionUpdate` turns exactly that chunk into a
  completed `compaction_update` with the before/after context, so ADE shows a
  compaction divider instead of the text. Its "Compacting conversation
  context." start line stays text.
- Usage (code-verified in the 0.39.1 binary; **not live-verified on either
  version**, this machine has no usable Kimi login): after every settled turn
  Kimi's
  `emitUsageUpdate()` pushes one `usage_update { used, size }` (context token
  count against the bound model's catalog window), skipped while the bound
  model is not in Kimi's catalog. It arrives AFTER the `session/prompt`
  result, so the host waits up to 250 ms for it (and stops waiting in a
  session where it never came; the same code in 2.3.1 and 2.8.1). The prompt result may carry the ACP `usage`
  block (`inputTokens`, `outputTokens`, `cachedReadTokens`,
  `cachedWriteTokens`, `thoughtTokens`, `totalTokens`); 2.3.1 and 2.8.1 send
  only `stopReason`. ADE reads both when
  present; absent stays absent, with no degradation note. The `model` config
  option's `currentValue` names the served model. Account: a
  `$KIMI_CODE_HOME/credentials/kimi-code.json` login is a subscription,
  `MOONSHOT_API_KEY` alone an API key.
- ACP v1 config: both 0.39.1 and 2.1.1 implement `session/set_config_option`
  for the `mode`, `model`, and `thinking` options (verified live: an unknown
  session answers `-32602`, so the method exists). ADE forwards those options
  to the native ACP session and surfaces the agent's returned values in the
  generic ACP composer controls. A live authenticated turn is still required to
  validate usage and cancellation behavior end to end.
- Model and thinking (code review of the 0.39.1 and 2.1.1 binaries; this
  machine has no usable Kimi login). `set_config_option` `model` and
  `session/set_model` run the same `setModel`. The `model` values are the
  catalog aliases (`kimi-code/k3`), which match ADE's `providerModelId`. The
  `thinking` option lists `off` and the model's declared effort levels. Kimi
  shows it only for a model with thinking control. ADE sends the chat's
  effort as `thinking` only when the session offers that level. With no
  effort picked, ADE sends nothing.
- Vendor references: [Kimi ACP reference](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp) and
  [Kimi Code 2.0.0 release](https://github.com/MoonshotAI/kimi-code/releases/tag/%40moonshot-ai%2Fkimi-code%402.0.0).
- Auth: `kimi login` / `kimi acp --login` device-code; region
  `mainland-cn` (kimi.com) or `global` (kimi.ai). Settings and first-run
  setup run `kimi login --region <region>` in-app (`agentCliLoginRunner.ts`);
  the device code is read from the link's `user_code`. ADE does **not** write
  `~/.kimi-code/config.toml`. `authenticate` method id
  `login`, type `terminal`. Unauthenticated `session/new` is `-32000
  Authentication required` on 0.39.1, 2.1.1, 2.3.1 and 2.8.1.
- Config home: `KIMI_CODE_HOME` (dir itself, default `~/.kimi-code`),
  `config.toml`. Live probe: `kimi doctor` and ACP both honour it. Installer
  default bin is `$HOME/.kimi-code/bin` — ADE's known-dir lookup includes that
  path because `KIMI_NO_MODIFY_PATH` skips rc edits. Model flag takes an ALIAS,
  not a raw model id. ADE forwards the selected model alias and supported
  abstract permission mode before the `acp` subcommand (`--model <alias>`,
  `--plan`, `--auto`, or `--yolo`); ADE rejects `auto-edit` because Kimi has no
  equivalent mode. In ACP mode those flags do not change the session's mode
  (verified on 2.3.1 and 2.8.1); the `mode` config option set after each entry
  does.
- Tracked CLI: NO argv prompt for interactive TUI → use
  `{ initialInput: prompt, initialInputDelayMs: 750 }` (Cursor-branch shape).
  Non-interactive `-p/--prompt` exists and **cannot** combine with `--yolo`,
  `--auto`, or `--plan`. Resume `-S [<id>]` / `-c` (lowercase c). Permission:
  `--yolo` XOR
  `--auto` (parse error: "Cannot combine --yolo with --auto"); `--plan`. Vendor
  docs say permission flags ARE allowed on resume (Emdash's omit-on-resume is
  stale) — verify with one live probe after login.
- Metadata/title tasks use Kimi's native `--prompt` route with a temporary
  `--agent-file` whose `tools` list is empty; they never receive project tools.
  Kimi has no accept-edits equivalent, so ADE's generic accept-edits selection
  keeps Kimi at its normal approval posture. An explicit native `auto-edit`
  request remains rejected rather than being silently broadened to `--auto`.
- Session id: NOT assignable at launch. Capture via sessions-dir disk-adopt
  (pattern: `scheduleCodexSessionIdCaptureBestEffort` in `ptyService.ts`) or a
  `SessionStart` hook. IDs are `session_<uuid>` (2.3.1, 2.8.1). Sessions live in
  `sessions/wd_<slug>_<hash12>/<id>/`; an aliased bucket is listed in Kimi's
  workspace registry, `projects.json` since 2.8 (migrated once from
  `workspaces.json`, which is left in place), and ADE reads both.
- Windows: native binary; REQUIRES Git for Windows (bundled Git Bash is its
  shell) → preflight check + clear error.

### Grok (`grok agent stdio` — there is NO `grok acp`; npm `@xai-official/grok`,
Rust, Apache-2.0)
- Spawn: `_GROK_CLAUDE_MARKER_OVERRIDE=1 grok --no-auto-update --no-plan
  --permission-mode <mode> agent --no-leader stdio` (flags between `agent` and
  `stdio` are agent-scoped). `--permission-mode` is global and comes before
  `agent`; it defaults to `default`. It is one HALF of the approval
  neutralization — see the permission rules below; the environment variable is
  the other half and neither works alone. Reasons for the other flags:
  auto-update swaps the binary under the host; native plan mode hangs external
  hosts; leader mode cross-contaminates sessions. ADE owns plan UX. The same
  pair rides the tracked-CLI launch and resume commands.
- Caps: loadSession, list/resume/close all advertised and verified across host
  restart. MCP http/sse. Re-verified on 1.0.41 (installed) and 1.0.46: the
  `initialize` handshake is byte-identical apart from `agentVersion` and model
  context-window metadata. 1.0.92 adds `promptCapabilities.image: true`
  (1.0.46 said false); ADE now sends inline images. Checked live on Windows: a
  red PNG was described correctly by grok-4.6, grok-4.7 and
  grok-4.7-build-fast, while grok-4.5 drops the image and answers as if it saw
  something else (the dialect's degradation note says so). No audio.
- 1.0.92 re-check (2026-11-28, Windows, signed in): the model list, the
  `model`/`reasoning_effort` options and the permission option ids are as
  below; a new session opens at `high` effort. The Claude-settings kill switch
  still holds: with `defaultMode: "bypassPermissions"` in the scratch
  `USERPROFILE`'s `.claude/settings.json`, `grok inspect` lists that file as a
  source without the marker and none with it, and a write and a delete both
  asked. `--permission-mode plan` now really opens the terminal TUI in plan
  mode (fixed in 1.0.65; 1.0.46 opened in default).
- Permissions ARE standard `session/request_permission`. Critical rules
  (rewritten 2026-08-31 after a live 6-arm experiment on 1.0.13):
  1. Grok merges permission RULES from several sources and evaluates MODE
     flags only AFTER those rules. No CLI flag, `startupHints` value, or ACP
     `_meta` field can force ask-always on its own. `x.ai/yolo_mode_changed`
     is method-not-found on 1.0.13. `_meta.autoMode:false` at `session/new`
     does nothing.
  2. ROOT CAUSE of the silent auto-approval is the user's
     `~/.claude/settings.json` `permissions.defaultMode: "auto"` — that value
     seeds Grok's auto-classifier (`permission/manager/mod.rs:1487`, logs
     "auto permission mode seeded from Claude defaultMode"). The 3 allow rules
     `grok inspect` also reports from `settings.local.json` are near-harmless
     by comparison. `GROK_HOME` does not scope the Claude read. Rules and mode
     are steps 2 and 5 of the same pipeline, which is why removing the source
     is the only lever.
  3. KILL SWITCH: `_GROK_CLAUDE_MARKER_OVERRIDE=1` in the child environment
     (Grok source: `permission/claude_settings.rs::is_claude_import_marked`,
     gating `resolve_permissions_with_provenance` +
     `load_claude_env_with_project`). With it set, `grok inspect` reports
     `Permissions └ Source: (none) └ 0 loaded`, and a cwd write raises a real
     `session/request_permission`; rejecting it prevents the write.
     **BOTH HALVES ARE MANDATORY**: `--permission-mode default` cancels the
     user's own `~/.grok/config.toml [ui] permission_mode`, and the env var
     cancels the Claude inheritance. Arm E proved dropping the mode flag
     re-breaks approvals even with the env var set.
     RISK: the underscore prefix marks a vendor-internal hatch. It is
     undocumented and Grok ships ~daily, so ADE verifies the effect with a
     cached, offline `grok inspect` preflight
     (`main/services/ai/grokPermissionPreflight.ts`) and backs it with a
     provider-agnostic runtime invariant
     (`acpHost/acpSupervisionGuard.ts`): writes with zero
     `session/request_permission` in an ask-style mode mark the session
     unsupervised and emit one dismissible `system_notice`.
     **THE RUNTIME INVARIANT IS THE LOAD-BEARING NET, NOT THE PREFLIGHT.** It
     observes what the agent actually did. Every static pre-check attempted
     here has been wrong three times running (single-source parse,
     print-order dependence, and `defaultMode` invisibility — GATE GOTCHA A),
     each time failing OPEN. Treat the preflight as an early warning and never
     describe it, in code or in UI, as proof of supervision.
     GATE GOTCHA A — **`grok inspect` CANNOT SEE `permissions.defaultMode`,
     so DO NOT build the gate on it.** Its `Permissions` rows come from
     per-rule provenance (`tag_with_source` over `config.rules`), so a
     `settings.json` holding only `{"permissions":{"defaultMode":"auto"}}`
     contributes zero rules and prints zero rows — byte-identical to a clean
     machine — while still setting `prompt_policy: Auto`. Measured live
     (fake HOMEs, /tmp): `defaultMode only → Source: (none), 0 loaded`;
     `defaultMode + 1 rule → settings.json, 1 loaded`; `rule only →
     settings.json, 1 loaded`. Same file, real ACP session,
     `--permission-mode default`: no marker → 0 permission requests, write
     COMPLETED; marker → 1 request, write prevented. An inspect-parsing gate
     fails OPEN on exactly the documented root cause. (It also lists one
     `Source:` row PER CONTRIBUTOR with a combined count, so a single-row
     parse is additionally print-order dependent — a second, smaller trap.)
     THE GATE ADE SHIPS instead is self-attestation: one throwaway
     handshake-only agent spawn (`initialize` + `session/new`, never a prompt,
     so zero spend and no user content in the log) using the session's exact
     argv and env plus `--debug --debug-file`, then two tracing lines.
     Verified on the defaultMode-only machine: no marker → `Claude compat
     disabled` ×0, `auto permission mode seeded` ×1; marker → ×1, ×0.
     `auto permission mode seeded from Claude defaultMode / prompt_policy`
     reports actual manager state, so it sees what inspect cannot. `Claude
     compat disabled (marker set in config.toml)` is positive proof the hatch
     fired on THIS build — measured ×1 on every marker run even with no Claude
     settings present — which makes this signal a LIVE REGRESSION DETECTOR: if
     xAI renames or drops `_GROK_CLAUDE_MARKER_OVERRIDE`, the attestation
     vanishes and ADE degrades loudly instead of silently losing supervision.
     Renamed string, empty log, crash, and timeout all read as FAILED. Note
     `inspect` does not honor `--debug-file` (no logger init), so this signal
     exists only on the `agent stdio` path — the path sessions actually use.
     Debug log is written to OS temp, size-capped, and deleted on every exit
     path; `--debug` is deliberately NOT put on the user's real session, whose
     logs would carry prompts and file contents.
     PROBE RESIDUE (low, accepted) — `session/new` materializes a real session
     directory that `session/close` does NOT remove, so each probe leaves
     ~13.7 KB in `$GROK_HOME/sessions/<urlencoded-cwd>/<uuid>/`. Accepted
     rather than fixed: containing it would mean pointing the probe at a
     private `GROK_HOME`, which would stop it exercising the user's real
     `~/.grok/config.toml` — including `[ui] permission_mode`, one of the two
     halves under test — and fidelity to the session's real environment is the
     probe's entire value. ADE also must not delete from `~/.grok`. Bounded by
     the cache to roughly once per lane per Grok version. It is invisible in
     Grok's own UI (`grok sessions list` reports "No sessions found").
     **If Grok session disk-adopt or session import is ever built, that code
     MUST skip probe sessions**, or phantom entries will surface in ADE that
     the user never created. They sit in the same `sessions/<encoded-cwd>/`
     directory as real ones and are NOT filtered by whatever makes `sessions
     list` skip them. Discriminator, measured: `events.jsonl` is exactly 0
     bytes and `chat_history.jsonl` contains only the system entry — no user
     turns.
     GATE GOTCHA B — silence has TWO causes. Step 3 of Grok's pipeline is
     per-project remembered approvals (`CachedStateStore` /
     `remember_tool_approvals`), evaluated BEFORE prompt policy, so a user who
     once chose "always allow" — possibly in Grok's own TUI, outside ADE —
     legitimately gets edits with zero RPCs. ADE cannot tell the two apart, so
     the notice reports the OBSERVATION ("changed files here without asking
     ADE to approve") and never attributes the decision; the detail body names
     both causes. A banner that misfires is a banner users learn to ignore.
     FALLBACK if the hatch disappears: point `GROK_HOME` at an ADE-owned dir
     whose `config.toml` sets `[claude_compat] imported = true`. Documented
     and verified working, but NOT the default: it strips Claude-derived
     skills 50→47, agents 11→3, and MCP 4→2, and it moves `auth.json` and
     the sessions dir. COPY `auth.json`, never symlink — Grok's token refresh
     is rename-based and a symlink silently forks the credential. The env var
     is surgical by comparison (skills/agents/MCP/`Claude.md` unaffected) and
     writes nothing to the user's machine.
  3b. SHELL-PERMISSION PROBE re-run on 1.0.41 (2026-10-05, three runs across
     clean and real `GROK_HOME`): the model's `echo ping > acp-probe.txt`
     raised one `session/request_permission` (execute; `always-allow`,
     `allow-once`, `reject-once`, `reject-always`) and rejecting it left the
     file unwritten every time, `stopReason: "cancelled"`. A previously
     reported 150 s stall with zero tool calls and zero requests did NOT
     reproduce. `pencil` (spawn failure) and `higgsfield` (401) MCP startup
     errors appear on every run, including the clean `GROK_HOME`, and do not
     block gating. The execute kind rides the `tool_call_update` (`kind:
     "execute"`), and `acpSupervisionGuard` reads both `tool_call` and
     `tool_call_update` kinds, so a silent execute would still be flagged.
     `fixtures/grok.shell-permission-probe.json` is recaptured from this run
     (it previously recorded 0 requests and no tools).
  4. Stamp `_meta.clientIdentifier: "ade"` at `initialize`.
  5. `x.ai/session_notification` `pending_interaction{kind:"permission"}` is a
     spinner hint, NOT a permission request. Never answer it. The same method
     carries usage (below); its reader maps the hint to nothing.
  6. Read/Grep/WebSearch never prompt (SAFE_COMMAND) — absence of prompts for
     reads is normal.
  7. Option ids depend on the tool. A write offers `allow-edits-session`,
     `allow-once`, `reject-once`; an execute offers `always-allow`,
     `allow-once`, `reject-once`, `reject-always` (measured on 1.0.41, 1.0.46
     and 1.0.92) — NOT `enable-always-approve`. The bridge derives a kind from the
     id, so an unrecognized id still lands on a safe kind.
- Cancel: send `session/cancel` as a JSON-RPC NOTIFICATION (request → -32601).
  Result arrives as `stopReason:"cancelled"`.
- Usage: no standard `usage_update`. Verified live on 1.0.40, it rides xAI
  extension notifications (1.0.40 prefixes them `_x.ai/`, 1.0.13 sent
  `x.ai/`; both spellings are registered):
  - `x.ai/session_notification` `response_completed` per model response, with
    snake_case `usage { input_tokens, output_tokens, cache_read_input_tokens,
    cache_creation_input_tokens, reasoning_tokens }`; `input_tokens` EXCLUDES
    the cache read (18962 + 3456 = 22418 in the capture). Each one is a live
    `context_usage` (its input side against the current model's
    `totalContextTokens`) and one request.
  - `turn_completed` with camelCase turn totals whose `inputTokens` INCLUDES
    the cache read, `modelCalls`, `costUsdTicks`, and `modelUsage` keyed by the
    SERVED model (a `grok-4.5` request served by `grok-4.5-build`). The
    `session/prompt` result `_meta` repeats these (on 1.0.13 under
    `_meta.usage`, with totals also at the top level); ADE reads both.
    `costUsdTicks` are nano-dollars (1_000_000_000 = $1.00): a captured
    30k-token ping at 86_649_000 ticks is $0.0866, not $86.65.
  - `x.ai/models/update { currentModelId, availableModels[{ modelId,
    _meta.totalContextTokens }] }` — the requested model and every window.
    `totalContextTokens` is version-specific: 1.0.41 reported grok-4.6/4.5 at
    500000, while 1.0.46 reports all four models at 256000 and adds
    `_meta.contextWindows: [256000, 500000]` (its TUI-only picker sizes). ADE
    reads `totalContextTokens`, so its meter follows the installed CLI.
  - `x.ai/session/update` `subagent_spawned` / `subagent_finished`
    (`tokens_used`, `tool_calls`, `duration_ms`, `output`) → `subagent_started`
    / `subagent_result`; `auto_compact_started` / `_completed`
    (`tokens_before`, `tokens_after`) / `_failed` / `_cancelled` → provider
    `context_compact` (strings in the 1.0.40 binary, not yet seen live).
  - Account: a `grok login` entry in `$GROK_HOME/auth.json` (`auth_mode`) is a
    subscription and outranks `XAI_API_KEY`, which alone is an API key.
- Model and effort ride `session/set_config_option` (verified live
  2026-09-23 on 1.0.40). The `session/new` and `session/resume` results
  advertise `model` (grok-4.7, grok-4.7-build-fast, grok-4.6, grok-4.5) and
  `reasoning_effort` (xhigh, high, medium, low). There is no `mode` option.
  `session/set_config_option { configId, value }` moves the session and
  answers with the whole option set. An unknown value fails with `-32602`.
  The spawn flags do not hold:
  - `-m grok-4.6` opened on grok-4.6, but `-m grok-4.7-build-fast` opened on
    grok-4.7 and served `grok-4.7-build`.
  - `--reasoning-effort low` opened the session at `medium`.
  - `session/resume` brings back the model and effort that the session last
    ran with. It ignores `-m`.
  ADE keeps `-m` as the process default. ADE also keeps
  `--reasoning-effort` on the spawn for builds before 1.0.40: their session
  advertises no `reasoning_effort` option, so the flag is the only way to set
  the effort. The dialect names the flag (`spawnFlag`). When the open session
  advertises the option, a change to this flag alone does not restart the
  runtime, because the config option already moved the effort. After every
  entry, the coordinator sets the model and the effort through the config
  option (see 3.6). Live proof through ADE's coordinator: a session
  opened on grok-4.6, then rejoined in a process spawned with `-m grok-4.7`.
  The resume reported grok-4.6/medium. ADE set grok-4.7/low, and the turn
  served `grok-4.7-build` at `reasoning_effort: low` (Grok's own
  `chat_history.jsonl`), for $0.157. Grok serves a model under its build name
  (`grok-4.7` as `grok-4.7-build`); `grok-4.7-build-fast` keeps its own id.
- NEVER advertise client `fs` capability (Grok proxies binary reads through
  text fs and corrupts assets). `terminal` capability optional.
- Slash: `available_commands_update`, re-emitted repeatedly → dedupe.
- Config home: `GROK_HOME` IS a valid env override (`xai-dirs` reads it;
  earlier "no override" text was wrong). ADE passes the resolved value to the
  ACP child and auth probe, defaulting to the user's `~/.grok`; it never writes
  the directory. This keeps custom credential homes first-class without
  changing the default login path.
- Tracked CLI: positional prompt `grok "<p>"`, `-s <uuid>` assign, `-r <id>` /
  `-c` resume, `--permission-mode {default,acceptEdits,auto,dontAsk,
  bypassPermissions,plan}`, `--reasoning-effort`, `--rules` (append guidance),
  `--no-alt-screen`. NEVER pass `-w/--worktree` (collides with lanes).
- Auth: reuse `grok login` (`~/.grok/auth.json`) or `XAI_API_KEY`; stored
  session token outranks env key. No free tier. Settings and first-run setup
  run `grok login` (its device flow, not `--oauth`, which needs a loopback
  callback) in-app (`agentCliLoginRunner.ts`).
- Version churn ~daily; record the binary version in diagnostics; compatibility
  baseline remains ≥1.0.13. Verified live on 2026-10-05 against 1.0.41
  (installed) and 1.0.46 (throwaway prefix): `initialize`, `session/new` config
  options, cancel-as-notification, close, resume, and a
  `session/request_permission` for a write and an execute in
  `--permission-mode default` with `_GROK_CLAUDE_MARKER_OVERRIDE=1`, including a
  symlinked cwd. ADE pins `@xai-official/grok-<target>` 1.0.92 and downloads it
  on demand; `--no-auto-update` plus `GROK_DISABLE_AUTOUPDATER=1` keep it at
  the pin.

### Copilot (removed from ACP)

Copilot is no longer an ACP provider. It runs as an SDK provider on
`@github/copilot-sdk` against ADE's pinned Copilot runtime. Its dialect, probes,
usage ledger wiring and tests were removed with the move. The current design
is in `copilot-sdk-provider.md`. The Copilot CLI facts that still matter for
the terminal CLI and for usage history stay in `terminals-and-sessions/` and
`onboarding-and-settings/usage-tracking.md`.

### Devin (`devin acp`, latest verified **3000.15.14**, PREVIEW)
- Spawn: `devin acp --process-model in-process [--model <name>]`. `--model` is
  a global default for every session the server opens (accepts the same fuzzy
  family name as `/model` and `DEVIN_MODEL`); the per-session `model` config
  option still overrides it. `--cloud` is the separate relay dialect;
  `--agent-type` and `--model` are ignored under `--cloud`.
- `--process-model in-process` (3000.13+): Devin can otherwise run sessions in
  a shared background daemon (`devin daemon start|stop|status`), picked by the
  account's server default. A daemon ignores the launching process's settings
  (it says so: "the daemon runs without per-process settings") and outlives
  it, so ADE's key, model and pinned binary would not apply and closing a chat
  would not end its session. Chats, terminals (`cliLaunch.ts`, launch and
  resume) and `devin -p` tasks (`pinnedCliTaskRunners.ts`) all pass it. A
  signed-in account checked on 2026-11-28 defaulted to in-process; with the
  flag no daemon started either.
- Verification scope (2026-11-28, Windows x64, 3000.15.14; first 2026-10-05,
  macOS arm64, 3000.11.3): handshake and methods that need no prompt, plus a
  signed-in `session/new`/`close`/`delete`. `session/prompt` beyond the auth
  error, usage, compaction, closing a busy session, and `authenticate` are
  unverified. `--version` is `3000.15.14 (cfa79668e1a5)`; `initialize`
  `agentInfo` reports `affogato` 3000.15.14 (3000.11.3 said `0.0.0-dev`).
  `fixtures/devin.initialize.json` is the 3000.15.14 handshake.
- Caps: `loadSession`, image prompts (`image: true`, audio false), MCP http/sse,
  and session `list`/`delete`/`additionalDirectories`/`close`. `session/close`
  is new in 3000.13 (`_meta["cognition.ai/force"]`; 3000.11.3 answered -32601).
  **No `session/resume`, no `session/set_model`** (-32601). 3000.15.14 adds many
  `cognition.ai/*` `_meta` capabilities ADE does not use yet (mid-turn prompts,
  rename, share, mention types). `_meta.mcpConfigPath` lands in Devin's config
  dir (`%APPDATA%\devin` on Windows, `$XDG_CONFIG_HOME/devin` elsewhere).
- Lifecycle: `session/cancel` is a **notification** — the request form answers
  -32601, same as the other four CLIs. Rejoin is `session/load` only; a stored
  id replays through it. One process holds several sessions: closing one
  leaves the others working, the closed one then answers -32002, and
  `session/load` reopens it. So the dialect closes with `session/close` and
  chats in one lane share a process (`oneProcessPerSession: false`).
- `session/new` succeeds **without** a login and advertises `mode` (`accept-edits`
  "Code", `smart`, `ask`, `plan`, `bypass`) and `model` config options. An
  unknown config id is -32002 and an unknown `model` value -32602, but **an
  unknown `mode` value is accepted and leaves the session in `accept-edits`**
  (3000.11.3 and 3000.15.14; the -32602 recorded here before was wrong). So the
  dialect maps ADE's words (`nativeModeValue`): plan → `plan`, edit →
  `accept-edits`, auto → `smart`, full access → `bypass`. Ask has no Devin
  mode and keeps the `accept-edits` it always got (owner decision pending).
  A refused Plan fails the chat closed rather than running in `accept-edits`.
  `session/set_mode` returns `{}`. `model` has a `currentValue`
  and an empty choice list pre-login. **Model selection is the `model` config
  option**: `session/set_model` is -32601, so the dialect declares no
  `modelSelection` and ADE sends `session/set_config_option` (as for Grok,
  Qwen, and Kimi).
- Terminals: `devin --permission-mode` takes normal, accept-edits, smart,
  dangerous (bypass) and autonomous, and rejects `plan` (3000.11.3 and
  3000.15.14). A Plan terminal sends `/plan` as its first message instead
  (`/plan` and a newline before the first prompt); the REPL answers "Switched
  to Plan mode" and keeps the prompt (verified 3000.15.14).
- Downloads: `static.devin.ai` serves only the current release. Older
  versions' `manifest.json` and archives answer 403 (3000.11.3 and every
  older version tried were gone once 3000.15.14 shipped), so a pin works only
  while it is the newest build, and
  `tools:pin -- devin <v>` only for the current `<v>`.
- Auth: `devin auth login` browser OAuth; the handshake advertises only the
  `devin-browser` method. Settings and first-run setup run
  `devin auth login --force-manual-token-flow` in-app
  (`agentCliLoginRunner.ts`): a link, then a code pasted back into the sheet. `devin acp` exports `WINDSURF_API_KEY` when a user
  saved one, but that path is unverified here. An unauthenticated
  `session/prompt` is `-32000 "Please log in to use Devin. Use \`/login\` to
  authenticate again."`, which `isAcpAuthError` reads as auth; the CLI
  registry's `notAuthErrorPatterns` gained patterns for it and for
  `devin acp --cloud`'s `"Not logged in. Please run \`auth login\` first."`.
- **Auth-probe false positive (unfixed, needs a decision):** because
  `session/new` succeeds without a login, `probeAcpProviderAuth` reads Devin as
  `ready` even when the user is not signed in; only a prompt reveals the auth
  error. The probe's "session/new proves the credential" rule does not hold for
  Devin.
- Devin Cloud (`devin acp --cloud`): the relay needs a login and exits before
  `initialize` without one, so its handshake is not verifiable here. The cloud
  dialect's recorded relay facts (config options `repos`/`devin_version`/
  `platform`, load-only rejoin) remain from an earlier session and were not
  re-checked.

### 3.5 Shared telemetry (all four dialects)

`acpTurnTelemetry.ts` owns it; dialects only translate their payloads into
`AcpTelemetrySignal`s (`extensionNotifications`), read their ledgers
(`localUsage`), and read the account (`readAccount`).

- `done` fields (`outcome.done`, spread into the turn's `done` event):
  `usage` token fields are the TURN TOTAL, and `inputTokens` is uncached input
  with cache reads/writes in their own fields; `usage.contextTokens` is the
  latest context sample of the turn (`usage_update.used`, or the last Grok
  response's input side); `contextWindow`; `requestCount`. Totals come, in
  order of trust, from the provider's turn report (Grok `turn_completed`), the
  local ledger (`usageConfidence: "derived"`), the prompt result, and last the
  sum of per-request reports (`derived`). The ledger outranks the prompt result
  because Copilot 1.0.88 answers a slash command such as `/compact` with the
  PREVIOUS turn's usage verbatim (verified live), while the ledger holds the
  turn's real rows; for the same reason a dialect that has a ledger but got
  nothing back from it reports the prompt result as `usageConfidence:
  "estimated"`. `costUsd` is only the provider's own
  figure (`costSource: "provider"`). `servedModel` is set when the provider
  names the model that answered and it differs from the requested one. The
  requested model is the launch model token the session opened with (in the
  agent's plain naming, so Qwen's `(authType)` suffix is stripped), replaced
  by Grok's `x.ai/models/update` `currentModelId` when that arrives.
  **Served-model mismatch.** The telemetry also keeps the model that ADE asked
  for, and no agent report replaces it. The shared `isServedModelMismatch`
  (`chat/servedModelMismatch.ts`) decides whether the model that answered is
  another model. Another spelling, a build or effort variant
  (`grok-4.7-build` for `grok-4.7`), or a router pick (a chat that asked
  Copilot for `auto`) is the same model. For another model, `done.servedModel`
  always carries it, also when the agent's own catalog named it as current.
  The chat service then logs the one warning for the turn,
  `agent_chat.served_model_mismatch { provider, requestedModel, servedModel }`.
  The host logs no ACP-specific warning. The host returns one
  `system_notice` (`noticeKind: "warning"`), for example "GitHub Copilot
  answered with gpt-5.6-luna, not claude-haiku-4.5." It does this once per
  served model per session. A dialect can add one line of detail (Copilot
  names the Auto rule). When the provider names no served model, the
  fallback is the session's current model: the model that ADE set on the
  session after the entry call, not the model that the entry call reported.
  `account` is `{ provider, kind, upstream?, endpoint? }` from local non-secret
  config (`endpoint` is an origin only); the email is the quota service's job.
  `planUsage` carries Copilot's premium requests and AI units.
  `subagentUsage` carries helper agents' usage from a ledger (`agentId`,
  `label`, `model`, `parentToolUseId`, token split, `usageConfidence:
  "derived"`); it is usage, so it never becomes a `subagent_result` event,
  which would draw a transcript card. Grok's live `subagent_finished` is real
  work and stays a `subagent_result`.
- Compaction: the session-compaction RFD's `compaction_update`
  (`in_progress` / `completed` / `failed` / `cancelled`, by `compactionId`)
  maps to `context_compact { detection: "provider" }`; unknown statuses and
  `compaction_summary_chunk` map to nothing. The translator reads
  `compaction_update` whether or not the client advertised
  `clientCapabilities.session.compaction`, and ADE does NOT advertise it:
  telemetry must not change what an agent does, and no dialect's agent has
  been seen to use it. The `initialize` handshake is the same as before
  telemetry, and no dialect switch exists to change it.
  Copilot runs its compaction as a model request that the ledger records with
  `initiator = "compaction"` (verified live with `/compact` on 1.0.88; no ACP
  update is sent), so ADE reports each such row as `context_compact { state:
  "completed", detection: "provider", preTokens: input }`. There is no
  `postTokens`: the row's output is the summary alone, not the context that
  follows. When the same turn's context drop already published an inferred
  compaction, the ledger row confirms that one and is not published again, so
  the session's compaction count rises once.
  Grok sends its own compaction on `_x.ai/session_notification`
  (`auto_compact_completed` with `tokens_before`/`tokens_after`, verified live
  with `/compact`). Both accepted `clientCapabilities.session.compaction` without
  error, and neither was seen to send `compaction_update`. Kimi reports a
  finished compaction only as assistant text, which its dialect turns into a
  `compaction_update` (§3 Kimi). Qwen never reports a compaction, Kimi's text
  carries no start, and Copilot's ledger can be unreadable, so a
  `usage_update.used`
  that falls by more than 40% AND more than 20k tokens against the previous
  sample in the same session — same window, no model switch, no provider
  compaction in between or still open — publishes one `context_compact { state:
  "completed", detection: "inferred", trigger: "auto", preTokens, postTokens }`.
- The `tokens` fallback row from the prompt result is published only for a
  turn that produced no context sample, so an exact sample keeps the meter.
- Ledger reads and the post-turn `usage_update` wait are each bounded to
  250 ms and can never fail a turn; the ledger deadline is armed before the
  reader is called. A throw while building the turn's telemetry ends the turn
  with a plain `done` and one warning per session.
- Live context samples go through the shared `liveContextUsageEvent` builder,
  so the meter's percentage rounds to two decimals like every other runtime.

### 3.6 Model and effort selection (all four dialects)

`acpRuntimeCoordinator.ts` owns these rules. The chat service only passes the
chat's model token and effort.

- **The picker shows the provider's live list.** `acpHost/acpModelDiscovery.ts`
  warms each downloaded, signed-in provider in the background (`initialize`,
  `session/new`, `session/close`, never a prompt; `devin models list` for
  Devin), one provider at a time, and saves the last good list per provider in
  `userData/acp-model-catalog-cache.json` for 6 hours. A stale list is served
  while it refreshes, and a failed warm is not retried for 5 minutes. An open
  chat session's own report refreshes the same cache. Once a provider has a
  live list, `modelRegistry.ts` serves exactly that list: curated rows the
  list names keep their researched name, color and context window, and curated
  rows it does not name are hidden. The curated rows are the fallback for a
  provider that has never reported (offline, never probed). Copilot background
  model and auth probes first list MCP definitions without connecting, then
  disable every listed server and all built-ins for the temporary process.
  If that metadata cannot be read, ADE skips opening the probe session and
  reports the failure. Real chat sessions continue to load configured MCPs.
- **Copilot effort.** Copilot accepts `none`, `minimal`, `low`, `medium`,
  `high`, `xhigh` and `max` (`--effort` is its alias for
  `--reasoning-effort`), and exits at startup on any other value, so only
  those seven are passed. A live Copilot model gets the levels the session
  lists for it, else the levels ADE already learned, else all seven, except
  `Auto`, `gpt-3*`/`gpt-4*` and models the curated table marks as
  non-reasoning. Cached Copilot models from older ADE builds receive the same
  fallback when loaded, so thinking controls are available immediately after
  an upgrade.

- **Order after every entry** (`session/new`, `session/resume`,
  `session/load`): mode, then model, then effort. A resumed session comes
  back on the model and effort that it last ran with (Grok 1.0.40), so a
  mid-chat model change reaches the agent here. The chat service tears the
  runtime down on a model change, and the next send rejoins the session.
- **Mode** is set only when the dialect lists `mode` in `configOptionIds`
  (Qwen, Kimi, Copilot). Grok has no `mode` option. For the same reason, the
  chat service auto-approves permission cards in full auto for any dialect
  without `mode`, Grok included.
- **Model.** Copilot uses `session/set_model`. Grok, Qwen, and Kimi use the
  `model` config option. Before it sends, the coordinator checks the value
  against the choices that the session advertised
  (`resolveAcpConfigValue`):
  - An exact choice wins. Otherwise the dialect's `modelIdFromAgent` maps
    each choice to a plain id (Qwen's suffix). When two choices share the
    plain id, the current value wins, so a model pick never changes Qwen's
    auth type.
  - A value that the session already has is not sent again.
  - A model that the session does not offer is not sent. The coordinator
    logs `agent_chat.acp_model_not_offered { model, offered }`, keeps the
    session's model, and runs the turn. The served-model notice then tells
    the user which model answered.
  - An option with no advertised choices is sent as is, and the agent
    judges it. A failure is logged as `agent_chat.acp_set_model_failed` and
    never fails the turn.
  - A model that the agent accepts becomes the session's current model
    (`AcpSession.noteCurrentModel`), and the runtime's local `model` option
    takes the value. Copilot's `session/set_model` answers `{}`, and Kimi can
    answer `session/set_config_option` with no option set, so nothing else
    records the change.
- **Effort.** A dialect declares `reasoningEffortOption { configId,
  toAgentValue, resetValue?, sendWhenUnadvertised?, failClosed?, spawnFlag? }`.
  Qwen and Grok use `reasoning_effort`; Kimi uses `thinking`; Copilot has
  none (its effort rides `--effort`). `null` and the chat service's `default`
  both mean "no effort picked". That clears the effort that ADE set:
  - Qwen sends its `resetValue`, `default`, for every clear. It sends
    `default` also when the session does not list it, because Qwen accepts
    it. Qwen also sends a picked value when the session advertises no
    choices.
  - Grok and Kimi send the effort that the session reported when it opened
    (`initialConfigOptions`), if the session still offers it. If the session
    reported no effort, they send nothing.
  - Grok maps ADE's ladder onto its own (`max` and `ultracode` become
    `xhigh`). Kimi sends the level as is, and only when the session offers
    it.
  - A picked value that the session does not offer is logged as
    `agent_chat.acp_reasoning_effort_not_offered` and not sent.
  - An invalid params or method-not-found reply is always a non-fatal
    rejection (`rejected`).
  - Any other failure (transport, server, the 60 s request deadline) is fatal
    only for Qwen (`failClosed`): at startup it tears the runtime down, so a
    resumed session cannot keep a stale effort. For Grok and Kimi it is
    logged as `agent_chat.acp_set_reasoning_effort_failed { result:
    "rejected" }`, and the session starts and keeps its own effort.
  - An agent that accepts the value with no option set in its reply still
    runs that value, so the runtime's local option takes it. A later call
    then does not skip a value as current when it is not.
  - A live effort change (`setAcpReasoningEffort`) follows the same rules on
    the open session. It answers `applied`, `unchanged`, `rejected`, or
    `transient_failure` (Qwen only).
  - `spawnFlag` (Grok's `--reasoning-effort`): see §3 Grok. A runtime whose
    spawn plan differs only in this flag is reused when its session
    advertises the effort option, and restarted when it does not.
- **Snapshot.** `session/set_config_option` replies carry the whole option
  set. The coordinator keeps the latest set on the runtime and publishes it
  after the calls, not the entry call's older snapshot.

## 4. ADE contract extensions (all move together, one PR-layer)

From the internal audit (all file:line refs verified 2026-08-30):
- `shared/types/chat.ts`: `AgentChatProvider` + `"qwen"|"kimi"|"grok"`,
  `AgentChatModelCatalogRefreshProvider`, `PendingInputSource` + `"acp"`,
  session fields → ONE generic `acpConfigSnapshot`/`acpPermissionMode` shape
  (mirroring `cursorModeSnapshot`/`cursorConfigValues`), NOT four bespoke
  field families. `ACTIVE_TURN_DISPATCH_MODES`: all four queue-only.
  `HANDOFF_FORK_PROVIDERS`: exclude all four (brief-only handoff). (Later:
  Kimi joined it once ADE called its `session/fork`, 2026-10-24; Kimi also
  gained an ADE-run `interrupt` mode.)
- `shared/modelRegistry.ts`: `ProviderFamily` + `"qwen"|"moonshot"|"xai"|
  "github"` (or equivalent), `ModelProviderGroup` + the ACP providers, curated descriptors
  per provider (small set: the models users actually pick), helpers.
- `shared/modelCatalog.ts`: `ProviderGroupKey`, `PROVIDER_ORDER`,
  `PROVIDER_GROUP_ORDER/COLORS`, `classifyProviderGroup` — replace silent
  `default → "opencode"` with exhaustive `Record` tables.
- `shared/types/config.ts`: `AiProviderConnections` + four keys;
  `AiSettingsStatus.availableProviders/models` records extended.
- `main/services/ai/authDetector.ts` (+ `CliName`), `providerConnectionStatus`,
  `providerRuntimeHealth`: arms for four providers (binary detect + protocol
  auth probe; Jean pattern: spawn, `initialize`+`authenticate`, map JSON-RPC
  error to "Run `<cli> login` first").
- `main/services/shared/providerConfigHomes.ts`: `qwenConfigHome` (QWEN_HOME),
  `copilotConfigHome` (COPILOT_HOME), `kimiCodeConfigHome` (KIMI_CODE_HOME),
  and `grokConfigHome` (GROK_HOME) — config-directory env overrides. Grok
  defaults to `~/.grok`.
- `shared/cliLaunch.ts`: `CliProvider` + four; launch/resume builders. Template:
  claude branch for qwen/grok/copilot, cursor branch (initialInput) for kimi.
- `renderer/lib/sessions.ts`: `KnownChatProvider` + four; both maps + tool types.
- `agentChatService.ts`: `catalogProviders` + `loadAvailableModels` arms
  (cached-or-fallback fast tier — NEVER probe synchronously on catalog read);
  cross-machine preflight `activateRuntime` list + four (agentChatService.ts
  ~:33921); fork capability → generic brief fallback.
- Catalog sync: connected-only filter + size cap (4.85 MB incident guard).
- Picker greying: `useProviderAuthStatus.familiesFromStatus` + four arms;
  `providerEmptyState.PROVIDER_COPY` + four; `runtimeCatalogCache`
  `REFRESH_PROVIDERS` + four and `refreshProviderForFamily` (qwen / moonshot→kimi
  / xai→grok / github-copilot→copilot); `pickerFamilyForCatalogGroup` exhaustive.
  Desktop `ALL_PROVIDER_FAMILIES` includes the four ACP families so the Work
  picker rail always has Qwen / Kimi / Grok / GitHub Copilot tabs (Favorites
  is a starred subset and will not list them until starred).
- TUI: `AdeCodeProvider`, `TUI_PROVIDER_OPTIONS`, `PROVIDER_FAMILY_LABELS`,
  `PROVIDER_ORDER`, `modelPickerProviderAuthStatus`, `providerFromCatalogGroup`
  (exhaustive, no codex fallback), icons (qwen + copilot marks needed; grok +
  kimi exist), peripheral lists (`adeRpcServer` enum, `remoteLauncher`,
  `agentRegistry`, login commands).
- iOS: `workModelGroupOrder` (+4 or the phone silently drops the groups),
  label/icon/tint/asset/family switch tables, `ProviderGitHub` asset reusable
  for copilot; qwen/kimi/grok assets needed. Ship in the same release train.
- Preload/IPC: extend generic `ade.ai.*` surfaces; keep preload/shared/renderer
  types in sync (runtime-backed null services rule).

## 5. Settings → Models redesign (all 9-10 providers)

- Routing: single settings route stays; sub-view via `?tab=agents&provider=
  <id>`. ~10 new `SETTINGS_ENTRIES` (one per provider) so ⌘K + deeplinks work;
  `#ai-providers` and legacy aliases keep resolving (settingsManifest.test.ts
  invariants).
- Grid: responsive `repeat(auto-fit, minmax(280px, 1fr))`. Reuse/extend
  `providerSectionPrimitives.tsx` (`ProviderGrid`/`ProviderTile`).
- Tile (labeled): logo · name · status dot + word (Connected / Sign in /
  Needs attention / Not downloaded / Checking / Disabled) · model count ·
  version · Preview chip (grok) · one-line error when unhealthy.
  "Checking" is a first-class state distinct from "Not detected".
- Detail page: two-column. Left rail: identity, status, version, auth actions
  (sign in/out), diagnostics entry, disable toggle, and the pinned-copy row
  (Ready (pinned vX) / Downloading / Couldn't download + Retry / Not available
  on this machine). There is no update surface: ADE moves the pin. Right: models
  (curated ★default + discovered, search), permission defaults, default model,
  usage bars where the provider reports them (Kimi's appear once Kimi reports
  usage).
- Architecture: descriptor-driven. One `ProviderCard`/`ProviderDetailPage`
  parameterized by a per-provider descriptor + an auth-body slot for the
  genuinely bespoke flows (Pi catalog, OpenCode catalog, Cursor OAuth). Do not
  copy-paste per-provider JSX (the disease being cured).
- Permission defaults move here; keep the composer tables as the write path is
  one-way abstract→native — the detail page writes the ABSTRACT mode only.
- The model-list call IS the health check: a failed enumerate renders as an
  error row under that provider (VS Code pattern); no Verify button.

## 6. Extras (locked)

1. Embedded terminal sign-in modal: real PTY running the provider login
   command; auto-open OAuth URL; auto-close when auth probe flips green;
   reachable from Settings AND the chat auth_required error card.
2. Settings search aliases: brand keywords (qwen, moonshot, kimi, copilot,
   github, grok, xai, acp…) route settings search/⌘K to provider pages.
3. Vendor doctor in diagnostics: run `grok doctor` / `kimi doctor` where
   available; fold output into the copyable diagnostic report.
4. Honest-degradation first-use notes: one dismissible line per known hole
   (e.g. "Copilot sometimes reports a stopped turn as finished. ADE marks it
   stopped.").

Rejected: env-var provenance surfacing, authenticating pulse animation,
picker overhaul beyond greying.

## Pinned CLIs and self-update

ADE runs its own pinned copy of each ACP CLI from the machine tools cache
(`../onboarding-and-settings/agent-tools-cache.md`). The user's installed CLI is
never run, and there is no version check, update button or tested range any
more. An old persisted `acp_provider_outdated` notice renders as a plain
warning line.

- **Resolution** (`ai/acpExecutables.ts`): the dev/test env override
  (`ACP_EXECUTABLE_ENV_KEYS`, e.g. `GROK_EXECUTABLE`) → the current pin → the
  previous pin → missing. A miss returns `source: "fallback-command"` with an
  empty path; nothing spawns a bare `qwen`/`kimi`/`grok`/`devin`.
  `AcpExecutableResolution` carries `args` (leading args) and `files` (the pin's
  named files, absolute).
- **Spawn context.** Callers pass `binaryArgs: executable.args` into
  `AcpSpawnContext`, and each dialect's `buildSpawnPlan` puts them before its
  own argv. Only Qwen uses them today (`<pinned node> <cli-entry.js> --acp`).
- **Download before use.** A chat start, auth probe (`acpAuthProbe.ts`) or
  diagnostics run awaits the pin's download; a miss reports the download state
  ("ADE is downloading <Tool> for this machine…", "Couldn't download <Tool>: …
  Retry from Settings > Providers.", "<Tool> is not available on this machine
  (<target>).") and is not cached as health. Model discovery
  (`acpModelDiscovery.ts`) probes only a pin already on disk and never starts a
  download.
- **Status.** Sign-in is read from disk credentials even before the download, so
  a row can read "signed in, downloading". Settings and the chat card show the
  pinned-copy line from `ai.pinnedToolStatus` with Download/Retry
  (`ai.pinnedToolDownload`), against the row's or chat's machine.
- **Self-update off.** Each dialect applies `pinnedToolSelfUpdateEnv`
  (`shared/pinnedToolSpawnEnv.ts`):

| Provider | Switch |
|---|---|
| qwen | `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE=true`; ADE's system-defaults file (`QWEN_CODE_SYSTEM_DEFAULTS_PATH`, `qwenSkillDefaults.ts`) always sets `general.enableAutoUpdate: false` and is written for every lane launch. The user's `~/.qwen/settings.json` is never written. |
| kimi | `KIMI_CODE_NO_AUTO_UPDATE=1` |
| grok | `GROK_DISABLE_AUTOUPDATER=1` plus `--no-auto-update` |
| devin | none found; its updater targets its own layout (3000.15.14: a user-config `auto_update` key, no env var; it runs only for Devin's own curl install) |
| antigravity | `AGY_CLI_DISABLE_AUTO_UPDATE=1` (chats and terminals; still in the 1.5.19 binary) |

- **Logins** stay in the default homes (`QWEN_HOME`, `KIMI_CODE_HOME`,
  `GROK_HOME`, Devin's XDG dirs), shared with the user's own CLI. Login
  terminals run the pinned binary (the PTY swaps the bare login word in
  `acpProviderMetadata.ts` for the pinned path) and wait for the download.
- **Bumping** a pin: `npm run tools:pin -- <tool>`, then a live check of the new
  version against this spec (handshake, a turn, cancel, close, resume,
  permissions) before the pin PR merges. Record the result in
  [Last verified versions](#last-verified-versions).

## 7. Test contract

- `run | degrade` conformance matrix (AgentConnect pattern): every
  (feature × provider) cell asserts either works, or gracefully absent —
  never throws, never hangs. Features: capabilities, lifecycle, prompt/stream,
  permission round-trip, cancel, close/eviction, resume, slash advertise,
  usage fold, MCP injection.
- Scripted mock ACP agent + recorded fixture replay for CI (no credentials).
- Capability declarations use a `requiresBehavior`-style invariant: a dialect
  that declares a capability must supply the behavior (compile-time where
  possible).
- Exhaustive `Record` tables + `AssertNever` replace switch-defaults.
- Windows parity is default-required: hidden console, process-tree kill
  (`taskkill /T /F`), `.cmd` shim prompt rule, Kimi Git-Bash preflight.

## 8. Work-unit ownership (build order)

- **W1-contracts**: §4 sweep (types, registry, plumbing, cliLaunch, cross-
  machine, picker greying, TUI lists). Owner boundary: everything in §4.
- **W2-host**: `acpHost/` module + mock-agent test harness. New files only;
  integration seam documented, not wired.
- **W3-settings-ui**: §5 redesign against existing six providers with the
  descriptor architecture; four ACP descriptors plug in later.
- **W4-wire**: agentChatService integration (runtime adapter per provider using
  W2 host + W1 contracts), auth probes, catalog arms live.
- **W5-dialect-verify**: live smoke per provider + preview graduation probes
  (grok permission prompt, kimi resume-permission-flag).
- **W6-extras**: §6 items.
- **W7-parity**: TUI + iOS surfaces, sync allowlists.
- **W8-tests**: §7 harness + regression suites; then /quality → /test → /ship
  as stacked PRs.
