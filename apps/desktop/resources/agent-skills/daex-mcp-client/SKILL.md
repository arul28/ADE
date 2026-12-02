---
name: daex-mcp-client
description: Use this skill when you reach DAEX from outside through its MCP server (a cloud bot, a hosted agent, claude.ai, ChatGPT, a script) and need to pick a machine and project, use a device there, start a chat with an exact model, effort and permissions, follow chats and learn when they finish, read its results and proof, see its pictures, or send pictures and files to it.
disable-model-invocation: true
---

# Using DAEX over MCP

DAEX was called ADE: the MCP tool `daex` was named `ade` (that name still runs), and old `ade-*` prompt names still open.

DAEX runs on the person's own machines. You reach them through one URL. Each
tool call is one short HTTP request, and every tool is also a `daex` command,
so `["<command>","--help"]` through the `daex` tool explains any of them.

A script or bot sends its own `User-Agent` (e.g. `my-bot/1.0`): the relay's
Cloudflare front refuses default library user agents (Python's urllib) with
"Error 1010: Access denied".

## 1. Find the machine and project

1. `machines_list`: pick one with `online: true` and `serving: true`. Pass its
   `key` as `machine`. Its name or `hostname` (`Mac.lan`) works when unique.
2. `projects_list` with that `machine`: pass its `projectId` as `project`.
3. A device there: `["devices","--text"]` through the `daex` tool with that
   `machine` lists them; device commands take `--lane <lane there>`.
   `--machine` and `devices use` are refused: pick the machine with `machine`.
   The one exception is `--machine cloud` (and `--size`) on `chat create`,
   `lanes create` and `chat launch-status`, for DAEX Cloud.

**Device work (an iPhone simulator, an emulator) stays inside DAEX.** Best:
`chat_start` a chat whose prompt asks for it; the chat drives its own lane's
device and files proof. Driving it yourself: `["apple","start","--lane",
"<lane>"]`, then `apple` verbs with that same `--lane`, in ONE lane. Each lane
boots its own simulator, so never spread device work over many lanes. Never
pass `--window`, `--foreground` or `--open-simulator` (they open Simulator.app,
which gives every booted simulator a window on the person's screen; MCP
refuses them). `["apple","screenshot","--lane","<lane>"]` shows the screen;
`["apple","stop","--lane","<lane>"]` when done.

`chat_start` and `lanes_create` need `project`, because the last opened
project changes as the person works. Every other tool defaults `machine` to
the machine serving this URL and `project` to the last opened one. Every
result starts with `[machine: …]` and `[project: …]`, so check them.

A `project` with no `machine` goes to a machine that has the project when the
one serving this URL has none; the result says which answered. A change
(`chat_start`, `chat_send`, …) goes only when exactly one machine has it;
when several do, it is refused with their names: pass `machine`. That holds
for the machine serving this URL too: `chat_start` and `lanes_create` with no
`machine` run there when it is the only machine with the project.

`chat_list` with `machine: "all"` and no `project` lists the recent chats of
every recent project on every machine, `limit` per machine, each with its
`project`; `more` says how many were left out.

A chat id finds its own project and machine. `chat_status`, `chat_read`,
`chat_send`, `chat_wait`, `chat_events` and the others need only `session`.

## 2. Start a chat

```json
{"name":"chat_start","arguments":{
  "machine":"<key>", "project":"<projectId>",
  "prompt":"Fix the flaky checkout test",
  "provider":"claude", "model":"anthropic/claude-opus-5-5",
  "reasoning_effort":"high"
}}
```

- `model` is required: DAEX never picks one for you. `["chat","models",
  "--text"]` through the `daex` tool lists the ids, and `["harness","routes",
  "--text"]` lists every model each harness can reach. `provider` is the
  harness (`claude`, `codex`, `opencode`, …).
- `permission_mode` defaults to `full-auto`, the highest level for each
  provider. `bypass` and `bypassPermissions` mean the same thing.
- A new lane is made unless you pass `lane` (from `lanes_list` or
  `lanes_create`). `lane_name` and `base` shape a new one.
- `instance` picks the provider account (`usage_limits` lists them).
- `dry_run: true` shows what would launch and starts nothing.
- The answer gives the chat's real `model`, `reasoningEffort`,
  `permissionMode`, its account (`instanceLabel`), with `provider` its
  `access` (`plan`, `ask`, `auto-edit`, `full-auto` or `unknown`), `laneId`
  and a `link` to hand the person. `chat_status` shows `access` and
  `instanceLabel` too. On a new lane it also gives `branch` and `startedFrom`
  (`ref`, `sha`, and `notes`: e.g. a fetch that failed, or a main checkout
  with uncommitted files or behind its upstream when the lane starts from its
  branch locally). It waits up to 45 s; `phase: "setting_up"` means the lane
  is still being made: `chat_wait` next.
- `chat_update` changes model, effort or permissions in place; the id stays.
- A lane on its own cloud computer: only when the `daex-cloud` prompt is
  listed (the account has it); that prompt has the steps and the rules.

## 3. Know when it is done

**Keep up with chats: `follow`.** When the person says "track this", "tell me
when it's done" or "keep me posted", follow the chat. It lasts until stopped.

```json
{"name":"follow","arguments":{"session":"<id>"}}
```

- `session` follows one chat; `project` a project; neither follows every chat
  and PR you can read. `chat_start` and `chat_send` take `follow: true`.
- You get: turns ended (with the reply and `trigger`, who started the turn:
  `person`, `app`, `schedule`, `chat` or `daex`), questions waiting, chats it
  started finishing, notices from the agent, proof filed, usage-limit pauses
  and resumes, PR changes, and the chat's deletion. Each has a one-line
  `summary` you can tell the person as it is. Scheduled turns that found
  nothing to say are left out; `include_quiet: true` keeps them. `what` narrows
  the groups (`turns`, `input`, `children`, `notices`, `proof`, `limits`,
  `prs`).
- A chat follow covers that chat even when another chat started it, and its
  lane's PRs when DAEX can see the chat from the machine that answers; when it
  can't, the answer's list leaves `prs` out. A project or every-chat follow
  leaves out chats another chat started (their parent's `children` covers them).
- **With a webhook** (a bot, a server): pass `url` once, a public https
  address. DAEX sends it a signed `{"type":"verification","challenge":"…"}`
  first: answer 200 with `{"challenge":"<the same value>"}`. Without `secret`, DAEX
  makes one and shows it once in the answer: keep it. Each event is a signed
  POST:

  ```json
  {"eventId":"evt_…","name":"chat.turn_ended","timestamp":"2026-12-01T12:00:00.000Z",
   "data":{"sessionId":"…","title":"Fix login","outcome":"completed","trigger":"schedule",
   "reply":"…","summary":"Fix login ran on schedule: All 240 tests pass.","machine":{"key":"…","name":"…"}},
   "cursor":"ade1_…"}
  ```

  Check it: HMAC-SHA256 with key = base64-decode(the secret after `whsec_`)
  over `<webhook-id>.<webhook-timestamp>.<raw body>`, base64 it, and compare
  with each `v1,…` value in `webhook-signature`; refuse a timestamp more than
  5 minutes off. The `standardwebhooks` package does this. When a follow ends
  without you asking (its chat was deleted, the connection was removed, or
  POSTs kept failing for 14 days with none getting through) one `{"type":"ended","reason":"…"}` POST
  comes.
- **No webhook** (claude.ai, ChatGPT, a script that runs now and then): the
  answer gives a `cursor`. Call `events_poll` with only that cursor when the
  person asks or every few minutes while you work alongside, and pass back
  each answer's `cursor`. It reads just what you follow. One cursor reads every
  follow: after a second `follow`, keep the cursor you have. Such a follow lasts
  14 days past your last `follow` or `events_poll` call.
- `{"list":true}` shows your follows; the same scope with `"stop":true` ends
  one.

**Wait a moment for one turn: `chat_wait`.** It waits 25 s by default and at
most 45 s a call (a larger `timeout_seconds` counts as 45), under the 60 s most
clients put on one request. When the time runs out the answer says
`waitAgain: true`: call it again, or follow the chat. Cancelling a call from
your client stops it on DAEX too.

**What happened since a point: `chat_events`.** It answers at once. Pass the
`cursor` from the last answer as `since`, and no change is missed:

```json
{"name":"chat_events","arguments":{"session":"<id>","since":412}}
```

Each answer has `phase` (`running`, `waiting`, `blocked`, `idle`) and `events`
(`turn_started`, `turn_completed`, `turn_failed`, `turn_interrupted`,
`input_needed`, `input_resolved`, `error`); without `since`, the newest.
`truncated: true`: more follow, call again with the new `cursor`. `gap: true`:
some events were missed; trust `phase`, and use `chat_read`.

**One chat's webhook: `notify_url`.** Pass a public https URL and, when it
needs one, `notify_token` (sent as `Authorization: Bearer …`) to `chat_start`.
The chat's machine POSTs each time the chat goes idle, needs input or fails:

```json
{"event":"chat.idle","sessionId":"…","laneId":"…","title":"…","status":"idle","at":"2026-11-09T13:00:00.000Z"}
```

It lasts 7 days past the chat's last activity. When the chat is deleted it
POSTs `{"event":"chat.deleted",…}` once; when its time runs out,
`{"event":"chat.webhook_ended","reason":"expired",…}` once. The machine must
be awake to send it. If it can't be armed, the chat still starts, and the
answer says `notify: {armed: false}`.

**Every chat at once: `events_poll`** with `names`, `project` or `session`
reads those events on every machine since `cursor`; with no filters it reads
what you follow. A client with MCP Events support gets the same through
`events/poll`, or `events/subscribe` for signed webhooks that end after a TTL.

When a chat waits on the person, `inbox` shows the question and `chat_respond`
answers it, if the person told you to. With full access that is approvals,
questions, and a secret card (its answer is saved to the project's secrets,
not to the chat). Screen-control consent stays with the person: they answer it
in DAEX.

A chat that is gone says why: `state: "deleted"` with `deletedAt` and
`reopenable` (null when DAEX could not check), or `state: "not_found"`.

## 4. Read results and proof

- `chat_read` for what it said, `diff_changes` and `diff_patch` for what it
  changed, `prs_*` for its pull request.
- A watcher that relays reports: `chat_read` with `final: true` gives only the
  last reply. Each message has `timestamp`, `turnId` and `messageId`: keep the
  last `messageId` you relayed, and pass its `timestamp` as `since` next time.
  `before: 0` gives the newest page and a `nextCursor`; pass that as `before`
  for older messages.
- `proof_review` with `session` returns the image inline. A video comes as a
  sheet of key frames. A tall page comes one page at a time: the result says
  `page` and `pages`, and `page: 2` shows the next. `y_from` and `y_to` cut any
  band. `ade-proof://` links open only inside DAEX, so don't try to fetch them.

## 5. Pictures and files

- **See a picture** in a lane: `files_read` with its path. A PNG, JPEG, WebP
  or GIF comes back as an image you see, up to 2.5 MB. SVG reads as text.
  A picture a chat made: `proof_review` with `session`. A picture a message
  carried: `chat_read` lists it in that entry's `attachments` (`path`,
  `type`); `files_read` with the chat's lane and that path shows it.
- **Show a picture to a chat**: `chat_send` (or `chat_start`) with `images`,
  each `{"data":"<base64>","name":"bug.png"}`, up to 700 KB in all per call.
  DAEX tells the type from the bytes, and
  the agent gets it as a picture pasted in DAEX.

  ```json
  {"name":"chat_send","arguments":{"session":"<id>","text":"This is what I see",
   "images":[{"data":"iVBORw0KGgo…"}]}}
  ```
- **Show a file already in the lane**: `attach` with its path from the
  lane's root, e.g. `"attach":["shots/bug.png"]`. At most 10 pictures and
  files a message.
- **Send a larger picture or any file**: `files_write` takes `lane`, `path`
  and `text` (base64 with `base64: true`), up to 256 KB a call. For more, send
  chunks with `offset` set to the bytes already written; with `base64`, split
  the bytes, then encode each chunk on its own. Each answer gives `bytes` and
  `sha256`: compare the last with yours. A chunk at the wrong offset is refused
  and names the file's real size. Then `chat_send` with `attach` and that path.
- Sending pictures needs full access.

## Limits

- Secrets an agent printed are removed from what `chat_read` returns, but don't
  ask an agent to print one.
- Secrets, with full access, through the `daex` tool: `["secrets","list"]`,
  `["secrets","get","NAME"]`, `["secrets","set","NAME","--stdin"]` with the
  value as `stdin`, and `["secrets","request","NAME","--reason","…"]` to ask
  the person with a card. Read only can list names, never values.
- A machine that is offline can't answer; the error names the ones that can.
- Lane scratch files belong in `.ade/tmp`.
