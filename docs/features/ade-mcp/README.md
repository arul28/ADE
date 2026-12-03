# DAEX MCP

Lets AI apps the person picks (claude.ai, ChatGPT, Cursor, VS Code, Claude Code,
Grok, scripts) run the DAEX CLI on any of their computers. The account has one
MCP server, reached through DAEX Relay (`apps/tunnel-relay`): any included
computer that is online answers its URL, and a call for another computer is sent
on to it ([Account server](#account-server)). Off until the person turns it on.

The main tool is **`daex`**: the words after `daex`, run as the real CLI on that
computer (a call to the old name `ade` still runs, but only `daex` is listed).
Every CLI command is available with no per-command MCP work. Beside it,
[typed tools](#typed-tools) take named inputs, and tools with a view return an
[MCP App](#mcp-apps).

Settings › You › DAEX MCP shows the account's state; its **Computers** card shows
which computers answer (with **Check again**).

## Source file map

All under `apps/ade-cli/src/services/remoteMcp/` unless noted.

| Path | Role |
|---|---|
| `remoteMcpService.ts` | The server: HTTP router (stateless Streamable HTTP, JSON answers), token checks (`authenticate`), OAuth endpoints, Settings actions. |
| `remoteMcpProtocol.ts` | MCP JSON-RPC: tools, the `daex://commands` resource, prompts, run limits. |
| `remoteMcpRunSlots.ts` | The run slots: the per-machine and per-connection caps and the line a call waits in for a slot. |
| `remoteMcpCallCancel.ts` | Calls in progress by request id, so `notifications/cancelled` stops one. |
| `remoteMcpOAuth.ts`, `remoteMcpOAuthRoutes.ts`, `remoteMcpKnownApps.ts` | Stateless registration, redirect rules, PKCE, pending sign-ins and codes, the pages; which app a sign-in is. |
| `remoteMcpTools.ts` | Typed tools: inputs, argv, JSON trimming, `next` hints, result shapes, `printsAgentOutput`. |
| `remoteMcpImages.ts` | Pictures both ways: `files_read`/`proof_review` image blocks, saving a call's `images`, checking `attach`. |
| `remoteMcpCommandPolicy.ts` | Which commands each access level runs; argv splitting; log redaction. The CLI's own flag-before-subcommand repair (`cliFlagValueVerbs.ts`) uses its read check, so a command wrongly listed as a read here can also run from a mistyped CLI line. |
| `remoteMcpRunner.ts` | Runs the CLI as a child of the brain: no shell, role by access, timeout, output cap, tree kill. |
| `remoteMcpStore.ts`, `remoteMcpAccount.ts`, `remoteMcpShared.ts` | Connections in the account vault (hashes only) and the legacy-file migration; the account secret and settings keys; the machine's one service instance. |
| `remoteMcpForward.ts`, `remoteMcpHttp.ts`, `remoteMcpChatRouting.ts`, `remoteMcpProjects.ts` | The account's computers and forwarding; brain→relay requests, retry rules and the replay guard; chat-id routing; project resolution, and sending a call to a computer that holds the project. |
| `remoteMcpEventHub.ts`, `remoteMcpEvents.ts`, `remoteMcpEventCatalog.ts`, `remoteMcpEventWebhooks.ts` | MCP Events: the in-memory hub, `events/*` and `events_poll`, types and cursor, webhooks, an app's callback address. |
| `remoteMcpFollow.ts`, `remoteMcpEventSignals.ts`, `remoteMcpEventSummary.ts` | The `follow` tool and the follow-scoped `events_poll`; who started a turn and quiet endings; each event's one-line `summary`. |
| `remoteMcpActivityLog.ts` | `<ade home>/remote-mcp/activity.jsonl` (512 KB, one rolled file). |
| `remoteMcpApps.ts`, `remoteMcpApp/` | The MCP App HTML (`npm run mcp-app:build` writes `app.generated.ts`; `mcp-app:check` fails when stale). |
| `remoteMcpContextBudget.test.ts`, `.json` | The context-size ratchet. |
| `apps/ade-cli/src/cliRemoteMcp.ts`, `cliChatInbox.ts` | `daex mcp` commands; `daex chat inbox`. |
| `apps/ade-cli/src/multiProjectRpcServer.ts` | `remoteMcp.call` behind `daex mcp` (operator only). |
| `apps/ade-cli/src/services/sync/syncTunnelClientService.ts`, `machineRelayTunnel.ts` | Control-socket `http` / `http_res` and `mcp_state`; attaching to the relay tunnel. |
| `apps/tunnel-relay/src/relay.ts`, `tunnelDo.ts`, `mcpAccountObject.ts`, `mcpMachineForwarding.ts`, `relayShared.ts` | Relay routes, account and endpoint objects, per-machine limits, replay-safe body check. |
| `apps/desktop/src/main/services/net/publicHttpsPost.ts` | Public-https-only POST (DNS pinned, no redirects) for chat and Events webhooks. |
| `apps/desktop/src/main/services/adeActions/actionPolicy.ts`, `apps/desktop/src/shared/adeActionAccess.ts` | `remote_mcp` is CTO-only, writes user-only, `createToken` secret-bearing. |
| `apps/desktop/src/shared/types/remoteMcp.ts` | Shared wire types. |
| `apps/desktop/src/renderer/components/settings/AdeMcpPage.tsx` | The Settings page (calls this desktop's brain with no pin; only Activity is per-computer). |
| `apps/desktop/resources/agent-skills/daex-mcp-client/SKILL.md` | The outside-bot walkthrough, served as an MCP prompt. |
| `evals/ade-mcp/` | Eval of how models use the tools; run it when tool text changes. |

## Gotchas / fragile areas

- **Never run `wrangler dev` on port 8787** on a machine with DAEX: the brain's
  sync listener uses it, and the phone loses relay.
- Cloudflare's bot check answers `error code: 1010` to some default user agents
  (Python `urllib`); test scripts must send one.
- **Deploy order:** push relay (accepts vault kind `ade_mcp`), then the tunnel
  relay, then DAEX. The vault uploads `ade_mcp` rows in their own batch
  (`NEWER_VAULT_KINDS`) so an older push relay holds back only those.
- Pending sign-ins and codes are in memory on one computer; an account-URL
  sign-in relies on the relay keeping the same front computer.
- Forwarding assumes all computers use the same relay URL; one on a custom
  `ADE_TUNNEL_RELAY_URL` answers only its own calls.
- The relay must pass `x-ade-mcp-call-id` through, or the target cannot tell a
  retry from a new call.
- Connections imported from a per-computer DAEX MCP, or made on a per-machine
  URL, reach only that computer (`onlyMachine`).
- The `ade_mcp` vault kind and `ade_mcp.*` settings are written only by the
  service in process; the `account_vault` / `account_settings` actions refuse
  them for every caller.
- **New CLI commands are off until classified.** A top-level command in neither
  `FULL_ACCESS_COMMANDS` nor `BLOCKED_COMMANDS` is refused;
  `remoteMcpCommandPolicy.test.ts` fails for an unclassified command.

## Account server

The person turns it on once (Settings, or `daex mcp on`) and gives an app
`https://<relay>/a/<accountKey>/mcp`. State lives in the account stores, never
the relay:

| Where | Key | What |
|---|---|---|
| Vault (`ade_mcp`) | `account-secret` | 32 random bytes. See [The account secret](#the-account-secret). |
| Vault | `connection:<id>` | `{id, kind, label, scope, tokenHash, tokenHint, createdAt, redirectHost, app, clientKey?}`; never the token. |
| Settings | `ade_mcp.enabled` | On/off for the account. |
| Settings | `ade_mcp.machine.<machineKey>` | `{name, endpointKey, included, version, serving, notServingReason, reportedAt, …}`, written by each computer for itself (any computer may set `included`). |
| Settings | `ade_mcp.lastUsed.<id>` | Last use, written at most every 10 minutes. |

`accountKey = hex(HMAC-SHA256(secret, "ade-mcp-account")).slice(0, 40)`
(`deriveRemoteMcpAccountKey`). The brain sends the secret in `mcp_state` and the
relay derives the key, so a brain joins only an account whose secret it holds.

A computer **serves** when it is signed in, DAEX MCP is on, it is included, it
has the secret, and it has a relay identity (`servingBlocker`). Otherwise it tells
the relay it is off. It reports why it does not serve
(`RemoteMcpNotServingReason`: `off_for_account`, `left_out`, `signed_out`,
`relay_disconnected` after 45 s, `account_vault_unreachable`,
`waiting_for_account_secret`) into its own entry when the state changes (at most
once a minute; starting to serve goes out at once). Other computers show that
report, overridden by rules that hold now (`older_ade`, `offline`). An entry that
never reported is "serving unknown" and calls are still tried.

### The account secret

The account URL is derived from the secret, so it must never change under an app.

- Only `setEnabled(true)` and the legacy migration may mint one, and they pull
  first and adopt an existing secret.
- `setEnabled(true)` succeeds only once the secret has uploaded; otherwise it
  fails with a sentence and leaves `ade_mcp.enabled` alone.
- `maintain()` on other computers never mints; it pulls (every minute while
  waiting) and reports `waiting_for_account_secret`. (Minting there once let two
  secrets race and killed a URL already handed out.)

**Tokens across computers.** Each computer checks a bearer against its own vault
copy. A miss forces a shared pull (at most one per 15 s; only for `ade_mcp_`
bearers). A hit on a copy older than 60 s starts a background pull. Revocation is
immediate where it happened and within about a minute elsewhere. Signing out
purges the copy.

**Migration.** A legacy `<secrets>/remote-mcp.json` is copied into the vault (same
ids and hashes) once signed in, then emptied. Old per-machine URLs keep working.

### Another computer

Every tool takes an optional `machine` (name or key from `machines_list`; unique
match only). On the account URL every result starts `[machine: <name>]`. A call
for another computer is resent to `https://<relay>/m/<endpointKey>/mcp` with the
app's own bearer and `x-ade-mcp-via`; the target checks the token and runs the
call under its own policy. No new trust between brains.

- One hop: a request with `x-ade-mcp-via` never forwards again.
- The run tool goes out under its old name `ade`, with a leading `daex` word
  sent as `ade` (`forwardedCall`), because released brains answer only `ade`.
  Typed tools go out as they came. Keep this until the `ade` alias is dropped.
- A computer that does not serve is refused with the sentence for its reason
  (`notServingSentence`); 401, 404 `ade_mcp_off`, 429 and 503 each have a
  sentence.
- **Retries** (once, inside the same deadline): always when nothing was sent
  (`ECONNREFUSED`, `ENOTFOUND`, …); after a reset only for read-only typed tools;
  never after a timeout. Every try carries `x-ade-mcp-call-id`, and the receiver
  answers a repeated (connection, call id) once for two minutes.
- Budget: the tool's timeout + 30 s, at most 10 minutes.
- **A project another computer has.** A call with `project` and no `machine`
  runs here when this computer has a copy of the project (or its folder is
  only gone or unplugged here). When it has none, the account's project list
  (`accountProjects`, as this computer last read it, no network call) names
  the computers with a copy (`accountCopiesOf`, matched by account id,
  `owner/name`, a computer's own project id or path, or a name only one
  account project has). A read goes to the first of them that can take it
  (online and serving first, then by name, then key); a write (a write tool,
  or the run tool on a full-access connection) goes only when exactly one has
  a copy, and is refused with their names and keys when several do. A project
  named by name goes on as its account id, since the other computer's folder
  may be named differently. The answer adds `[<here> has no copy of <name>,
  so <there> answered]` and `structuredContent.projectRoute` (`project`,
  `from`, `to`, `alsoOn`). This costs one roster read (directory reused 15 s)
  and only for a project this computer lacks. On the account address,
  `chat_start` and `lanes_create` with no `machine` run here when this
  computer is the only one with the project; when others have it too, the
  call is refused with each computer's name and key, this one included. A
  roster read that fails keeps the old refusal (name the computer).
- **Cancel.** An app's `notifications/cancelled` stops the call it names: the
  run's process tree is stopped and its run slot is free at once, and a call
  waiting in line for a slot leaves it. Calls are tracked by connection and
  JSON-RPC request id while they run; a cancel that matches two calls (two
  clients on one token reusing an id) stops neither. A forwarded call carries
  its call id as its JSON-RPC id, and a cancel here sends
  `notifications/cancelled` with that id to the other computer (once, 5 s,
  never retried), which stops its run the same way. An older DAEX there
  ignores it; its run still ends by its own timeout. On the account address
  the relay sends the cancel to whichever computer it picks; a computer that
  is not running the call ignores it.
- `machine: "all"` on `projects_list`, `chat_list`, `inbox`, `usage_limits`,
  `lanes_list` runs on every included computer (six at a time) and returns one
  row per computer. `chat_list` without `project` there lists each
  computer's recent projects (the `inbox` sweep: opened in the last 30 days,
  at most six), newest first, `limit` rows a computer (default 30), each row
  with its `project`; `more` counts the rows left out. The fan-out sets the
  hidden input `every_project` on each computer; an older DAEX lists one
  project as before. Each computer, the answering one included, gets 30 s:
  20 s to answer plus the 10 s a busy one may keep the call in line for a run
  slot. One that does not answer in time (asleep, busy, stuck, a half-open
  socket) gets the row "<name> didn't answer within 30s. It may still be
  running the call." and the others' rows stand; the answering machine's own
  run goes on to finish in the background.
- Online state comes from the account directory (cached 15 s).

## Typed tools

Reads: `projects_list`, `lanes_list`, `lanes_show`, `files_tree`, `files_read`,
`files_search`, `diff_changes`, `diff_patch`, `git_status`, `prs_list`,
`prs_show`, `prs_checks`, `chat_list`, `chat_read`, `chat_status`, `chat_wait`,
`chat_events`, `proof_review`, `usage_limits`, `machines_list`, `inbox`,
`events_poll`, `bots_list`. Writes (full access only): `chat_respond`,
`chat_send`, `chat_start`, `chat_update`, `chat_interrupt`, `lanes_create`,
`files_write`, `projects_clone`, `bots_ask`.

`bots_list` and `bots_ask` reach the person's [scouts](../bots/README.md)
from any folder (`daex scouts list`, `daex scouts ask --wait`). `bots_ask`
waits up to 10 minutes for the scout's answer; a refusal or a timeout is an
answer (`state`), not an error. No tool makes, changes or deletes a scout,
and the command tool runs only `scouts list|show|status|ask`
(`SCOUT_MCP_SUBCOMMANDS` in `remoteMcpCommandPolicy.ts`).

- **One command each.** A typed tool builds the argv of one CLI command and runs
  it through the same policy and runner as `daex`, so it can never exceed the
  connection's scope (`inbox` is `daex chat inbox`, `chat_start` is
  `daex chat launch --wait`). Free text goes as one `--flag=<text>` word.
- **Results** are `structuredContent` `{ project, result, next? }`, trimmed;
  chat results carry a `link` naming this computer and project. `next` is the
  next step, written where the model decides it. A `chat_wait` that times out is
  an answer, not an error: it carries `waitAgain: true`.
- **Naming where things go.** `chat_start` requires `model` (full name; DAEX never
  picks one for an outside app) and, like `lanes_create`, `project` (and
  `machine` on the account URL, unless only another computer has the project).
  `chat_start` sends `full-auto` unless told otherwise and reports the chat's
  real settings, its account (`instanceLabel`) and, with `provider`, its
  `access`; it waits up to 45 s for the lane and agent, and its `phase` is the
  chat's (`running`, `setting_up`, `failed`, `cancelled`). On a new lane it also
  gives the lane's `branch` and `startedFrom` (`ref`, `sha`, and `notes`: how
  the start went another way than asked, and for a `local` or `uncommitted`
  start from the main checkout's own branch, the main checkout's uncommitted
  files the lane leaves out or how far it is behind its upstream, from one
  local `git status` there, no fetch); `title` names the chat.
- **Access and account.** `chat_status` adds `access` (`plan`, `ask`,
  `auto-edit`, `full-auto`, or `unknown`), read from the chat's permission
  fields by the ladder the CTO's `spawnChat` uses (`spawnedChatAccess`), and
  shows the provider account as `instanceLabel`. `chat status` prints every
  provider's own access fields (`CHAT_SETTING_FIELDS`), so `access` is read
  from those, and is `unknown` only when the provider sets none of them.
- **A chat id finds its computer.** Chat tools without `machine` run here first;
  if the project has no such chat, `daex chat locate` asks every online computer,
  and the call reruns in the right project or forwards there, remembered per
  connection. Gone chats answer `state: "deleted"` (with `reopenable`) or
  `"not_found"`.
- **Knowing a chat finished.** `chat_events` answers what happened since a cursor;
  `chat_wait` waits 25 s by default and at most 45 s a call, whatever
  `timeout_seconds` asks (the schema still takes up to 300, counted as 45),
  because the MCP SDK client gives up on a request after 60 s (-32001) and a
  wait for a run slot can add 10 s. Its
  run is stopped 8 s after its wait. When the time runs out the answer says
  `waitAgain: true` and the next step says to call it again. `chat_start`'s `notify_url` / `notify_token` arm a
  webhook (`chatWebhookRegistry.ts`, stored in `.ade/secrets/chat-webhooks.json`
  because the project database syncs) that POSTs on idle, needs-input or failure,
  retried about 13 minutes. It lives 7 days past the chat's last activity (a
  message sent to it, or a delivery that got through; moved at most once a
  day). When the chat is deleted it posts `{"event":"chat.deleted","sessionId",
  "at"}` once and ends; when its time runs out it posts
  `{"event":"chat.webhook_ended","reason":"expired","sessionId","at"}` once.
  Cancelling posts nothing. The token travels on stdin. Only the brain running
  the chat posts. `follow` (below) is the newer way and needs no per-chat URL.
- **Files.** `files_write` sends text or base64 on stdin, 256 KB per call;
  `offset` must equal the file size (appends cannot repeat; a chunked file
  stops at 64 MB). Answers `{path, bytes, sha256}`. `files_read` answers a
  picture as an MCP `image` block ([Pictures and files](#pictures-and-files)).
- **Proof.** `proof_review` runs `daex proof review --json` and returns frames
  plus a contact sheet or picture as an MCP `image` block (PNG/JPEG/WebP/GIF by
  its bytes, under the project's `.ade/cache` or `.ade/artifacts`, at most
  2.5 MB; `readToolImage` in `remoteMcpImages.ts`). No video bytes cross MCP.
- **Secrets.** Agent- and shell-written output (chat transcripts, `terminal read`,
  `files search`, …) is masked with `redactOutgoingChatText` on the way out
  (`printsAgentOutput`). Read-only connections cannot read `.env` files.
- `projects_list` hides projects whose folder is gone (`include_missing` lists
  them).

`daex chat inbox` lists every chat and live agent CLI session in a project that
waits on the person, each item with its options and `requestId` (or an `ask`,
answered with `chat send`). `--all-machines` merges machines.

### Pictures and files

An app sees pictures in DAEX and shows pictures to a chat, with no setup.
All of it lives in `remoteMcpImages.ts`.

| Do | How | Limit |
|---|---|---|
| See a picture in a lane | `files_read` with its path: an `image` block plus `{path, size, mimeType, picture: true}` | 2.5 MB (`MAX_TOOL_IMAGE_BYTES`) |
| See a picture a chat made | `proof_review` with `session` (its newest) or `proof` | 2.5 MB |
| See a picture a message carried | `chat_read` lists it in the entry's `attachments` (`{path, type}`); `files_read` with the chat's lane and that path | 10 per message listed; 2.5 MB |
| Show a picture to a chat | `chat_send` (or `chat_start`) with `images: [{data, name?}]`, `data` in base64 | 700 KB in all per call (`MAX_SEND_IMAGE_BYTES`) |
| Show a lane file to a chat | `chat_send` (or `chat_start`) with `attach: ["<path from the lane's root>"]` | 10 pictures and files per message, `images` and `attach` together |
| Send a larger picture or any file | `files_write` with `base64: true` in 256 KB chunks (`offset`), then `attach` its path | 64 MB per chunked file |

- **Read.** `files_read` runs `daex files read` with `--arg maxImageBytes=2500000`
  (the file service's inline picture limit is 1 MB otherwise, 2.5 MB at most), so
  it keeps the lane containment, the link checks and the read-only `.env` rule of
  any read. The bytes decide (`sniffWebPictureType`, `shared/imageSniff.ts`):
  PNG, JPEG, WebP or GIF become an image block; SVG and other text read as text
  (an SVG can carry script); BMP, HEIC, TIFF and the like answer their type and
  a next step, never bytes. A larger picture answers its size and to save a
  smaller copy. Text past 200,000 characters is cut (`isPartial`).
- **Send.** The protocol checks every picture before it saves one, then saves
  each with `stageAttachmentBytes` in the project's `.ade/attachments` (where
  the desktop saves a pasted picture), and the command gets `--attach <path>`
  (`chat send`, `chat create --prompt`, `chat launch`). Every provider then gets
  it as it gets a pasted picture. Pictures saved for a call whose command did
  not run or failed are deleted; after a timeout or a cancel they stay, since
  the message may have gone. A dry run saves nothing.
- **A new lane.** `chat launch` keeps the attachments in the launch record and
  sends them with the first message once the lane exists. `attach` on a new lane
  names files its branch has.
- **Another computer.** A forwarded call carries `images` in its request and the
  target saves them; an `image` block comes back in the answer. The relay and
  the brain take a request of at most 1 MiB (`MCP_MAX_REQUEST_BYTES` in
  `apps/tunnel-relay/src/relayShared.ts`, `MAX_REQUEST_BODY_CHARS` in
  `remoteMcpService.ts`) and an answer of at most 4 MiB
  (`MAX_HTTP_RESPONSE_ENVELOPE_CHARS` in `syncTunnelClientService.ts`); 700 KB in
  and 2.5 MB out fit them once base64 adds a third.

Safety, one line each:

- Only write connections send pictures (`chat_send`, `chat_start` are write tools).
- Only PNG, JPEG, WebP and GIF, judged by their bytes; a `mime_type` an older app sends is ignored.
- 700 KB per picture and per call, 10 pictures and files per message.
- DAEX makes every saved file's name (a UUID); `name` is only a label in the answer.
- `attach` takes paths from the lane's root: absolute paths, `..` and DAEX's own folder are refused, and the chat checks again, through links, that the file stays in its lane.
- Nothing is run: a picture is saved, attached and shown to the model.

- **A message's pictures.** `transcriptEntriesFromEnvelopes`
  (`chatTranscriptEntries.ts`) keeps a `user_message`'s pictures on its entry
  as `attachments: [{path, type: "image"}]`, at most 10
  (`MAX_TRANSCRIPT_ENTRY_ATTACHMENTS`), never bytes. The path is absolute on
  the chat's machine, in the project's `.ade/attachments`. `files_read` with
  that path reads it there (`readChatAttachmentPicture` in `fileService.ts`):
  only after links are resolved, only inside that folder, only PNG, JPEG, WebP
  or GIF by their bytes, never for a lane-sharing guest. Nothing else under
  `.ade` becomes readable. A connection that may read the project's chats may
  read their pictures; a lane on another computer forwards like any read.
  A chat's own pictures and videos come through `proof_review`.

**Context budget.** `remoteMcpContextBudget.test.ts` measures `initialize`
instructions plus `tools/list` bytes per scope against
`remoteMcpContextBudget.json`; bigger or smaller both fail, so growth is a
reviewed JSON edit. Each rule is stated once, where the model reads it.

## Request path

```
AI app ──HTTPS──► tunnel-relay Worker ──► TunnelDurableObject(machineKey)
                   /m/<endpointKey>/mcp      │  {t:"http", rid, method, path, headers, body, mount?}
                   /a/<accountKey>/mcp       ▼  over the brain's existing control socket
                   (account object picks     brain: remoteMcpService.handleHttp
                    a member machine)        │  {t:"http_res", rid, status, headers, body}
AI app ◄────────────────────────────────────┘
```

- The relay holds no key and runs no DAEX logic. It answers early only when the
  machine is offline (503), off (404 `ade_mcp_off`, with `reason` `off` or
  `unknown_address` on the account route), or over limits (16 in flight, 300 a
  minute: 429, `mcpMachineForwarding.ts`).
- The account route tries the machine that answered last, then others newest
  first, moving on only when a machine was offline or off before the request
  reached it. A request lost with a closed control socket gets 503
  `x-ade-mcp-lost`, and the route retries elsewhere only for replay-safe bodies
  (`isReplaySafeMcpBody`: `initialize`, `ping`, lists and reads).
- The brain answers an account mount only for its own derived key while serving.
- A brain sends `mcp_state` (`{enabled, endpointKey, account?: {secret}}`) on
  every control open and on change; `account` is present only while serving.
- **URLs never contain the relay key.** The per-machine endpoint key is derived
  from the relay secret (`mcpEndpointKeyFor`), so an MCP URL cannot open `/connect`
  tunnels.

Routes (on both `<base>` = `https://<relay>/a/<accountKey>` and
`…/m/<endpointKey>`): `<base>/mcp` (POST only), RFC 9728 and RFC 8414 metadata
under `/.well-known/`, `<base>/oauth/register`, `<base>/oauth/authorize`,
`<base>/oauth/token`, the fixed `https://<relay>/oauth/callback` (routed to the
computer that started the sign-in), and `/m/<endpointKey>/oauth/consent`.

## Signing in

Both ways end in a **connection**: label, access level, and a token whose SHA-256
is in the vault. Tokens do not expire; revoke in Settings or `daex mcp remove`.
At most 50 connections per account; signing in again from the same registration
and return address replaces the old connection.

1. **Web sign-in.** The app registers (stateless: the client id is `ade1.` +
   base64url of its redirect URIs and name) and opens `<base>/oauth/authorize`.
   `recogniseRemoteMcpApp` names known apps from the redirect URI (and from the
   registered name only for loopback and app schemes); an unknown HTTPS app shows
   with its host and no logo. **Continue with DAEX** runs Clerk sign-in (public
   "DAEX CLI" client `Az7TbviBocyXjZk1`, PKCE) back to the relay's fixed callback.
   The brain redeems the code with a verifier only it holds and checks the
   subject is this computer's account (`verifyClerkAccountAttestation`). The
   person picks **Read & write** or **Read only** and allows; the token is minted
   at the code exchange. A per-machine URL grants `onlyMachine`.
2. **Token**: Settings › New token, or
   `daex mcp token create --read-only|--full-access` (access required). Shown once.

The relay cannot mint access: it never holds the PKCE verifier and never issues
tokens. Redirect URIs: HTTPS, loopback HTTP, or an app scheme; never
`javascript:`/`data:`/`file:` or fragments. Sign-ins last 10 minutes (20
waiting); codes 2 minutes, single use. Signing in as a different DAEX account is
refused.

## Access levels

| Level | Runs | CLI role |
|---|---|---|
| Read & write (default) | `FULL_ACCESS_COMMANDS`, minus the refusals below | `cto` |
| Read only | `describeReadOnlyCommands()` plus `daex actions run` for actions declared `read` that return no secret | `agent` |

Refused at every level (they would outlive or bypass the grant, or cut the
connection):

- commands `mcp`, `account`, `login`, `logout`, `connect`, `setup`, `reset`,
  `brain`, `serve`, `runtime`, `rpc`, `code`, `desktop`, and `machines`
  subcommands other than `list`/`show`;
- signing services in or out (`github app-auth login|clear`, `jira
  connect|disconnect`, `integrations connect`, provider account removal) and the
  matching credential actions through `daex actions`, plus `remote_mcp.*`, most
  `account.*`, and `actions call|direct|tool`;
- `daex android start --restart-adb` (and `restartAdb: true`);
- opening Simulator.app (`--window`, `--foreground`, `--open-simulator`, and the
  matching `ios_simulator` action flags);
- a first word that is not a plain command word (`--socket`, `--role`, …);
- `--machine`, `--all-machines`, `--machine-project`, and `--to` on chat
  handoff/move (use the tools' `machine` input), with one exception: exactly
  `--machine cloud` (and `--size`) on `chat create`, `lanes create` and
  `chat launch-status` (`isCloudLaneMachineUse`);
- `daex devices use`.

Read only also refuses `search --rebuild` and `chat wait --async|--background|--cancel`,
and allows `--help` only as the last word after plain words. A read-only
connection can only list lane shares; a full-access one can make Watch shares
only (at most 5 an hour; [lane sharing](../lanes/lane-sharing.md#shares-made-by-an-agent)).

The blocklist stops obvious routes, not a determined app: full access is real.
Revoking stops new calls, not what already ran.

## Running a command

- The brain spawns its own CLI entry with `process.execPath` (or the native
  binary), never a shell or a `.cmd` / `.ps1` shim, `--socket` first and
  `ADE_DEFAULT_ROLE` from the access level. The child does not inherit the
  brain's own lane or chat identity (`brainInheritedIdentity.ts`).
- `cwd` is the `project` argument or the most recently opened project whose
  folder exists (`projectFolderPresence.ts`, 250 ms budget). Every result starts
  `[project: <name> · <id> · <path>]`. Ambiguous names are refused.
- The child gets `ADE_REMOTE_MCP_CONNECTION_ID`, `…_LABEL` and `…_SCOPE` (named
  `ADE_*` for historical reasons): the CLI trims its help to the scope, hides
  personal skills, and labels chat turns "via <label>".
- stdin is closed unless the call passes `stdin` (256 KB max); stdin-reading
  commands are refused without it.
- 120 s default (5–600 s), then a process-group kill; 200 KB per stream; at most
  4 runs per machine and 3 per connection. A cancel from the app stops the run
  at once (see Cancel above). The `daex` tool's own timeout can pass the
  client's 60 s; such a run is stopped only by the app's cancel or its own
  timeout. Typed tools stay under it except `lanes_create` and `proof_review`
  (180 s) and `projects_clone` (6 minutes). A call over a cap waits in line
  (oldest first, at most 12 waiting) up to 10 s for a slot, then is refused;
  its own timeout starts when it gets the slot. Runs past 20 s log
  `remote_mcp.slow_run`.
- Failures come back as `isError: true` results with an actionable sentence;
  typed tools know their commands' non-error exit codes.

## Resources and prompts

`daex://commands` (`ade://commands` still reads) is `daex help --json` for the
connection's scope, cached five minutes.

The project's skills are MCP prompts (`prompts/list` for the default project,
`prompts/get` with `project`), from `agentSkillCatalogService`. **Personal skills
in the home folder never reach a connected app** (compared by real path).

DAEX Cloud guidance arrives through the `daex-cloud` prompt (only for accounts
with DAEX Cloud). An app counts as an unattended agent: held to agent limits, and
on the Free plan the server refuses its create, start, resize, copy, move and
message with 403 `outside_agent_free_plan`. See
[Guidance for agents](../ade-cloud/README.md#guidance-for-agents).

## MCP Apps

Hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps)
show a tool result as a small DAEX view; others get the same text and
`structuredContent`.

- One self-contained HTML app (`ui://ade/app-<hash>.html`, no network); any
  `ui://ade/app*.html` read returns today's HTML.
- Tools with a view carry `_meta.ui.resourceUri`: `inbox`, `chat_list`,
  `chat_read`, `chat_status`, `chat_wait`, `chat_respond`, `chat_send`,
  `chat_start`, `proof_review`, `prs_*`, `lanes_list`, `git_status`, `diff_*`,
  `usage_limits`, `machines_list`. Unknown results render as a key/value card.
- Chat cards (`chat_read`, `chat_status`, `chat_wait`, `chat_start`) show the
  chat's title, lane, model, thinking level, permissions and live phase;
  `chat_read` stays compact by default with on-demand paging (`Load earlier`),
  expand/collapse, refresh and inline reply. `proof_review` renders the
  captured screenshot or video keyframe sheet inline from the tool's image
  block with zoom, paging and sign-off feedback. `prs_list` drills into
  `prs_show` and `prs_checks` in place.
- The inbox view answers in place through `chat_respond` / `chat_send`; read-only
  connections see disabled buttons. Grok Bot renders views natively; `grok.com`
  stays excluded in `APPS_WITHOUT_VIEWS`.
- Everything uses `textContent`; links open only `https:`, `http:` and `ade:`;
  proof images accept only allowlisted image MIME types with base64 payloads;
  messages are accepted only from the host frame.

## Events (SEP-3415)

`initialize` advertises `io.modelcontextprotocol/events` (and a top-level
`capabilities.events` for pre-SEP clients).

| Event | When | Main `data` fields |
|---|---|---|
| `chat.turn_ended` | A turn completed, failed or was interrupted. | `outcome`, `trigger`, `reply` (≤ 4,000 chars, secrets removed), `error`, `httpStatus`, `quiet` |
| `chat.needs_input` / `chat.input_resolved` | A chat waits on an approval, question or secret / that was settled. | `kind`, `requestId`, `description`, `secret` / `resolution` |
| `chat.child_finished` | A chat this one started finished a turn, or a background job it waited on ended. | `kind` (`chat` or `background_job`), `childSessionId`, `childTitle`, `status`, `childSummary` |
| `chat.notified` | The chat's agent notified the person (the notify tool). | `notice`, `body` |
| `chat.proof` | The chat filed proof: a picture or a video (`daex proof attach`, a capture or recording). | `kind` (`image`/`video`), `artifactId`, `caption`, `more` |
| `chat.usage_limit` | The chat stopped at its provider's usage limit / went on after it. | `state` (`paused`/`resumed`), `provider`, `resetAt`, `resumesAt`, `autoResume` |
| `chat.deleted` | A chat or tracked provider CLI was deleted. | |
| `pr.changed` | A PR opened, closed, merged, reopened, or its checks or reviews changed. | `kind`, `prNumber`, `title`, `state`, `checksStatus`, `reviewStatus` |

Every event's `data` also has `summary` (one plain line, at most 200
characters, secrets removed, e.g. `Fix login finished its turn: Opened PR
#12.`), `projectId`, `project`, `accountProjectId` when the project is on the
account, and `machine {key, name}`; chat events add `sessionId`, `title`,
`laneId`, `turnId`, `parentSessionId`.

Arguments: `project`, `machine`, and for chat events `session`,
`include_subagents` (`include_reply` and `include_quiet` on `turn_ended`).

- **Source**: each project runtime feeds `remoteMcpEventHub.ts` (newest 1,000
  events, in memory); titles and replies are read when an app reads the event.
  The hub keeps a few small per-chat maps (the running turn's trigger, a
  pending quiet ending, a 10 s child-report dedupe, the limited state), capped
  like its other per-chat state.
- **Trigger** (`remoteMcpEventSignals.ts`), from the message that started the
  turn: `app` (sent over DAEX MCP), `schedule` (a scheduled wake or an
  automation run), `chat` (another chat: a CTO child report, a spawn result,
  a relay, a subagent question), `daex` (DAEX itself: a usage-limit resume, the
  resume after a restart, a PR or terminal watch, other host continuations),
  else `person` (the person's own Resume now on a usage-limit pause too).
- **Quiet turns**: a turn that completes with no reply and either ended on
  purpose (the CTO's `noReply` tool or a reaction) or was started by a
  schedule or DAEX is left out unless `include_quiet` is true; then it comes
  with `quiet: true`. A read stops before such a turn until it is 1.5 s old,
  so its reply can land; the next read (or the webhook's next try) gets it.
- **Poll**: `events/poll` asks every reachable machine (others via a hidden
  forwarded call); the cursor holds one position per machine. `nextPollMs` is
  15 s; machines that did not answer are listed in
  `_meta["dev.ade/unreadMachines"]`. `events_poll` is the same as a tool for
  clients without Events. With no filter arguments it reads what the
  connection follows (below); the cursor stays the app's.
- **Gaps**: a restart or more than 1,000 events gives `truncated: true` once (a
  webhook gets a `gap` envelope).
- **Webhooks**: `events/subscribe` checks the URL (public https) and `whsec_`
  secret, sends a signed verification, and stores the subscription in the
  account vault; each machine POSTs its own events (Standard Webhooks signing,
  DNS-pinned, 10 s per POST, retries at 30 s, 1, 2, 4 minutes). TTL 1 minute to
  1 day (default 1 hour). A webhook body's `eventId` equals `webhook-id` for
  draft-era clients.
- DAEX MCP speaks protocol `2025-11-25`, so SDKs built on the final SEP
  (`2026-07-28`) see no Events yet. `events/stream` answers `Unsupported`.

### Follow

`follow` is the zero-setup way for any app (a Grok bot, claude.ai, ChatGPT, a
script) to get live updates. The model finds it from the instructions, its
description, and the `next` hints of `chat_start`, `chat_send` and
`chat_wait`; no settings.

- **Scope**: `session` (one chat), `project`, `machine`, or none (every chat
  and PR the connection can read). `what` picks groups (`turns`, `input`,
  `children`, `notices`, `proof`, `limits`, `prs`; default all); `chat.deleted` always
  comes. `include_quiet` adds quiet turns. `list` shows the follows; `stop`
  with the same scope ends one. `chat_start` and `chat_send` take
  `follow: true` to follow the chat they start or message.
- **A chat follow** covers that chat even when another chat started it, and
  the PRs of its lane when the machine that takes the `follow` call can see
  the chat (it saves the lane on the follow). When it can't, `prs` is left
  out of the answer's list, and `what: ["prs"]` alone is refused. A project,
  machine or every-chat follow leaves out chats another chat started; the
  parent's `children` group reports them.
- **Address**: `url` is given once per connection. DAEX checks it (public
  https), sends the signed verification challenge, and keeps it in the account
  vault (`event-callback:<connection id>`). Without `secret`, DAEX makes a
  `whsec_` secret and shows it once in the answer. A new `url` replaces the
  old one for every follow; the same `url` with a new secret keeps the old
  one valid for a short overlap (two signatures).
- **No address**: the follow is still kept. `events_poll` with no filters
  reads every follow's events with one cursor, since the first follow began.
  The first `follow` answer carries a starting cursor; a later one says to
  keep the cursor the app has, and gives the earliest live follow's cursor
  only for an app that has none (repeats are possible, a missed update is
  not). Such a follow lasts 14 days past the
  connection's last `follow` or `events_poll` call (renewal writes at most once
  a day).
- **Lifetime with an address**: no fixed end. A follow ends on `stop`, when
  its chat is deleted (the `chat.deleted` event goes first), when the
  connection is removed, or once deliveries failed for 14 days with no success
  between. The callback record keeps `failingSince` (the first failure) and
  `lastFailureAt` (moved at most once a day); the address counts as dead only
  when the failures span the period, so one failure and quiet days end
  nothing. The machine that saved the address decides, any machine a day
  later. A removed connection's address and follows go the same way: its own
  machine removes them at once, any machine once the address (or, with no
  address, the follow) is a day old. An
  end the app did not ask for sends one signed message:
  `{"type":"ended","reason":"chat_deleted"|"connection_removed"|"delivery_failed","follow":{"id","session",...}}`.
- **Storage and limits**: a follow is one vault record (`v: 2`, with `names`,
  and `lane` for a chat follow when known; no URL or secret of its own) and counts toward the 100
  subscriptions a connection may keep. Older brains skip `v: 2` records. Two
  follows that cover one event deliver it once per machine.
- **Access**: a read-only connection may follow, like `events_poll`; follows
  only carry what that connection can already read.
- **Cost**: no new timer or poll. The existing service refresh and the hub's
  event kicks drive deliveries; a follow adds one vault read per refresh with
  the others and one POST per event.

An event as the app receives it:

```http
POST /daex HTTP/1.1
content-type: application/json
webhook-id: evt_3kq9...
webhook-timestamp: 1764590400
webhook-signature: v1,K5o2...=
x-mcp-subscription-id: fol_Xy...

{"eventId":"evt_3kq9...","name":"chat.turn_ended","timestamp":"2026-12-01T12:00:00.000Z",
 "data":{"sessionId":"chat-login","title":"Fix login redirect","outcome":"completed",
 "trigger":"schedule","reply":"Nightly run: all 240 e2e tests pass.",
 "summary":"Fix login redirect ran on schedule: Nightly run: all 240 e2e tests pass.",
 "project":"ADE","projectId":"...","machine":{"key":"k-mbp","name":"MacBook Pro"}},
 "cursor":"ade1_..."}
```

Other `data` examples:

```json
{"kind":"chat","childSessionId":"chat-7","childTitle":"Bump deps","status":"completed","summary":"CTO: Bump deps finished its turn: Updated 14 packages."}
{"notice":"Deploy done","body":"v1.2.140 is live.","summary":"Release notified you: Deploy done v1.2.140 is live."}
{"kind":"video","artifactId":"cua_8f2k...","caption":"Login redirect works on iPhone","more":2,"summary":"Fix login filed a video as proof: Login redirect works on iPhone (and 2 more)."}
{"state":"paused","provider":"claude","resetAt":"...","resumesAt":"...","autoResume":true,"summary":"Fix login paused at its usage limit; DAEX resumes it at ..."}
```

To check a POST: take the bytes after `whsec_`, base64-decode them as the
HMAC key, compute `base64(HMAC-SHA256(key, "<webhook-id>.<webhook-timestamp>.<raw body>"))`,
and compare it (constant time) to each `v1,` value in `webhook-signature`.
Refuse a timestamp more than 5 minutes off. The `standardwebhooks` package
does this in one call.

What each provider and surface gives:

| Signal | Chat (all 13 providers) | CLI (provider program in a terminal) |
|---|---|---|
| `turn_ended` | Yes; DAEX sees every turn end. | Claude Code (hooks) and Codex (OSC 7501) report turn ends; others are guessed from output. No `trigger` and no reply, so the summary says only that the turn ended. |
| `trigger` | Yes, from the message DAEX sent. | No. |
| Quiet turns | Yes: CTO chats on any provider (`noReply`, reactions); scheduled and DAEX-started turns. | No. |
| `needs_input` | Yes. | Where the CLI's prompt is detected. |
| `child_finished` | DAEX-spawned chats on any provider; background jobs only from Codex background terminals. | No. |
| `notified` | Any chat with DAEX tools. | No. |
| `proof` | Any chat that files proof (DAEX tools or `daex proof`). | Not checked: only when the proof is linked to the CLI's session. |
| `usage_limit` | Any provider whose limit error says so (category or wording); auto-resume where DAEX arms it. | No. |

`chat.proof` comes from the proof broker's `artifact-ingested` event
(`apps/ade-cli/src/bootstrap.ts`, `noteChatProofForMcp`): a screenshot or video
recording linked to a chat. Scene stills, traces and logs are not proof. The
event carries the kind, the caption (secrets removed, at most 200 characters)
and the artifact id, never bytes or a path; `proof_review` or `daex proof`
reads the file. Proof one chat files close together (a capture loop, several
files in one attach) is one burst: it waits 2 s after its last item (10 s at
most) and gives at most 3 events, videos first, the last with `more` counting
the rest. An artifact is told once.

## Chat turns from an app

A message an app sends carries `metadata.remoteMcp = { connectionId, label }` and
shows "via <label>". It is still a person-side message (it clears attention, and
a rebuilt thread labels it "User:"). This is provenance, not a boundary. The
agent reads one line above the text: `DAEX note: sent through DAEX MCP by
"<label>", on behalf of the person in this chat.` The bubble, the title and the
`lastUserMessage` previews keep what the app sent. Every provider gets the line
from one place (`messageSourceNote`, used by `prepareSendMessage` for sends and
steers), and a resend strips it before adding it again. A steer into a running
Claude turn stays synthetic: only a client that may say `sentByUser` speaks as
the person. A CTO's message gets its own line (see
[CTO](../cto/README.md#where-cto-launched-work-runs)). `serverInfo.name` is
`daex` and `serverInfo.version` is DAEX's version.

## Cost

Per call: one Worker request, one Durable Object request, and Durable Object time
while the command runs. An idle machine adds nothing; the control socket
hibernates.
