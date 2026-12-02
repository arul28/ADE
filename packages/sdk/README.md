# @daex-dev/sdk

Typed Node / Electron-main client that spawns a slim DAEX runtime as a sidecar
and exposes chat as durable named threads.

Formerly `@ade-dev/sdk`. To move, change your imports to `@daex-dev/sdk`; the
`Ade*` names (`createAdeChat`, `AdeError`, ...) still work as deprecated aliases
of the `DAEX*` names.

**Docs:** [DAEX SDK](https://ade-app.dev/docs/sdk/overview) — install, threads, MCP honesty table, chat UI, runtime, and API reference.

| Page | What it covers |
|---|---|
| [Threads](https://ade-app.dev/docs/sdk/threads) | Lifecycle, attachments, paged history, configuration and model switching |
| [Accounts](https://ade-app.dev/docs/sdk/accounts) | Isolated sign-in, provider accounts, credentials, endpoint presets and usage limits |
| [Bring your own AI plan](https://ade-app.dev/docs/sdk/connect) | Sign in with ChatGPT or Cursor; AI calls on the user's own plan |
| [MCP servers](https://ade-app.dev/docs/sdk/mcp) | Injected tools, credentials that change, resource links, and the strict-mode honesty table |
| [Permissions](https://ade-app.dev/docs/sdk/permissions) | The policy object, per-provider enforcement, answering approvals |
| [Accounts](https://ade-app.dev/docs/sdk/accounts) | Isolated sign-in, provider accounts, stored credentials, presets and usage limits |
| [Chat UI](https://ade-app.dev/docs/sdk/chat-ui) | `@daex-dev/chat-ui`, theming, approval cards, provider cards |
| [Electron](https://ade-app.dev/docs/sdk/electron) | The main / preload / renderer bridge under `sandbox: true` |
| [WebSocket server](https://ade-app.dev/docs/sdk/server) | Authorized server bridge and browser remote client |
| [Testing](https://ade-app.dev/docs/sdk/testing) | Mock clients and transcript replay without a runtime or provider tokens |
| [Bundling](https://ade-app.dev/docs/sdk/bundling) | Platform packages, `codesign`, entitlements, electron-builder |
| [Runtime](https://ade-app.dev/docs/sdk/runtime) | The sidecar, exit events and `autoRestart`, version compatibility, and `doctor().runtime` provenance |
| [Reference](https://ade-app.dev/docs/sdk/reference) | Every option, shape, and error code |
| [License](https://ade-app.dev/docs/sdk/license) | What each artifact is licensed under |

```bash
npm install @daex-dev/sdk
```

Requires Node 22.13 or newer. The sidecar is a guest: isolated `home`, sync off, no
machine-brain authority. It dies with your process.

SDK 0.7 supports runtime `>=1.2.82 <2.0.0` (`SUPPORTED_RUNTIME_RANGE`). The
lower bound did not move in 0.5 or 0.6, so a host on runtime 1.2.82 keeps
working. On an older runtime, MCP tool filters are refused before they are
sent (they need `capabilities.personalChats.mcpToolFilters`), and a mid-turn
`updateMcpServers` is refused with `turn_in_flight` instead of queued; the
header refresh needs nothing new. An older or newer runtime still
connects, logs one warning, and degrades feature by feature. Pass
`requireCompatibleRuntime: true` to refuse it with
`runtime_incompatible`. `doctor().runtime.compatibility` reports the verdict.

## Quickstart

```ts
import { createDaexChat } from "@daex-dev/sdk";

const daex = await createDaexChat({ home: "./.ade-embed" });
const thread = await daex.threads.open("support", {
  provider: "claude",
  model: "claude-sonnet-4-5",
});
thread.on("event", (envelope) => console.log(envelope.event.type));
await thread.send("Summarise today's incidents");
console.log(thread.usage());
```

`thread.usage()` reports cumulative token totals and provider-reported cost.
Pass `budget: { maxTokens, maxCostUsd }` when creating a thread to interrupt it
when a reported limit is reached. Budgets persist with the thread key.

Use `daex.run(prompt, { provider, model, schema })` for a temporary one-shot
thread. A schema response is parsed and checked locally, retried once when it
does not match, then rejected with `InvalidOutputError` carrying `rawText`.

Reopening `"support"` after a restart resumes the same conversation. Call
`daex.dispose()` when the host shuts down.

## Provider auth

The sidecar reuses the provider CLIs and logins already on the machine
(`claude`, `codex`, `cursor`, …). DAEX state under `home` is isolated; Claude /
Codex / Cursor credentials still live in those tools' own config homes
(`~/.claude`, `~/.codex`, `~/.cursor`). If the host user can already run that
provider in a terminal, the sidecar can too. SDK 0.7 defaults to isolated
provider logins. **BREAKING from SDK 0.6:** pass
`useMachineLogin: true` to keep relying on the host machine's Claude or Codex
login, or sign the user in through `daex.accounts.signIn()` (see
[Accounts](https://ade-app.dev/docs/sdk/accounts)).

`daex.providers.status()` reports, per provider, whether a binary was found, at
which path and version, and whether credentials are present. Read `source`
first: `"probed"` means the runtime looked at the filesystem, `"derived"` means
it is an older runtime inferring from the model catalog. `daex.providers.refresh()`
bypasses the runtime's 60-second probe cache.

`daex.doctor()` is the structured health check: binary path and provenance,
socket, event transport, providers, and known threads.

```ts
const report = await daex.doctor();
if (!report.ok) console.error(report);
```

Pin a specific DAEX build with `binaryPath`, or let the client download a
release. Downloads are fail-closed against that release's `SHA256SUMS`.

## Threads

```ts
const thread = await daex.threads.open("support", {
  provider: "claude",
  model: "claude-sonnet-4-5",
  permissions: "always-allow",
});

await thread.send("What changed?");
await thread.steer("Focus on the outage");   // mid-turn follow-up
await thread.steer("", { attachments: [{ path: "/abs/path/log.txt" }] });
await thread.interrupt();
await thread.setModel("claude-opus-4");      // see setModel below
await thread.update({ title: "Outage review" });

const page = await thread.historyPage({ limit: 200 });   // newest page
const rows = await daex.threads.list();                   // title, archived, updatedAt, modelSelection
await daex.threads.archive("support");                    // or unarchive / delete
```

`threads.open(key)` is open-or-resume by key stored under `home`. Keys survive
host restarts. `exportThread(key)` returns the transcript as one JSON envelope
per line. `thread.title` and `thread.model` (with `displayName`) are on the
handle.

`threads.delete(key)` removes the runtime session, the transcript and the key.
`archive` keeps both. Each interrupts a running turn first.

`thread.update({ title, reasoningEffort, fastMode }, { force })` renames at any
time. The other two fields are refused mid-turn unless `{ force: true }`.

Attachments are `{ path, name?, mimeType?, type?, hydrate? }` refs. `type`
(`"file"` or `"image"`) is inferred from the MIME type or extension when
absent, so an image reaches the model as an image. `hydrate: false` sends the
path only and the runtime never reads the bytes. An absolute path must be
inside the chat's `cwd`, `<home>/personal-chats/state`, or a directory in the
thread's `attachmentRoots` (0.4, runtime 1.2.82). See
[Attachments](https://ade-app.dev/docs/sdk/threads#attachments) for the
size limits.

One refused `attachmentRoots` entry fails the whole open, and a host normally
sends the same roots every time. Test a candidate with `checkAttachmentRoot`,
or prepare the whole list with `filterAttachmentRoots`, which drops a bad entry
and reports why (both 0.5). A list identical to the one already in use is not
sent again, so a repeated list costs no update call.

`thread.retry()` and `thread.editLast(text)` (0.4, runtime 1.2.82) roll the
provider back and run the last user message again, and the transcript shows it
once. Claude and Codex only; another provider throws `unsupported`, and a
running turn throws `turn_in_flight`. The rollback covers the conversation, not
the disk: files the old turn wrote stay, and the result does not report them.
If you allow writes, inspect the events at or after `retractedFromSequence` in
your own history copy and warn the user.

`models.defaultModel({ prefer })` (0.5) takes your own ranking inside one
provider's models. Return a number above zero to prefer a model — the highest
score wins — so a host that wants the newest Sonnet, not the provider's
default, states it here instead of keeping its own copy of the rule. A model
nobody scores falls back to `isDefault`, then to catalog order.

Host configuration applies on **create only**. A resume re-applies what the key
was created with and ignores the `cwd`, `instructions`, `settingSources`,
`permissions`, `mcpServers` and `loadUserMcpServers` passed to that call,
logging one line per option it ignored. Open a different key to run under
different configuration — do not assume a tighter policy took effect because you
passed one. The one exception is `refresh.mcpServers` (see below).

When the runtime lost a key's session, the SDK **recreates** it from the stored
record. The record wins for `provider`, `model`, `cwd`, `instructions`,
`settingSources`, `permissions`, `mcpServers` and `loadUserMcpServers`; the
call's options only fill a field the record lacks. Before 0.3 the call's
options won. A recreate changes `thread.id`, so key your state on `key`.

`setModel` returns the resolved model with `displayName` and the four
capability reports on the new provider, and emits `capabilities_changed` on the
`status` channel.

`setModel` refuses while a turn is in flight — call `interrupt()` first, or
pass `{ force: true }` to accept losing the turn. `dispose()` is not guarded
that way: a shutdown that can refuse is worse than a truncated reply. The
transcript is durable either way.

## MCP servers and strict mode

```ts
const thread = await daex.threads.open("ops", {
  provider: "claude",
  model: "claude-sonnet-4-5",
  mcpServers: {
    docs: { type: "http", url: "https://mcp.example/mcp" },
  },
  // default: withhold the user's own MCP config
  // loadUserMcpServers: true  // opt back in
});

if (thread.mcpCapability?.strictRequested && thread.mcpCapability.level !== "enforced") {
  console.warn(thread.mcpCapability.residual);
}
```

Supplying `mcpServers` turns on strict mode unless you set
`loadUserMcpServers: true`. **False is not a uniform guarantee.** Only Claude
can enforce it. Everywhere else DAEX applies the strongest mechanism that
provider exposes:

| Provider | Strict mode | What still loads under strict |
|---|---|---|
| claude | enforced | nothing MCP-wise (user rules/commands/output styles still load — they are not MCP) |
| codex | best-effort | servers contributed by a Codex *plugin* |
| cursor | best-effort | user-layer servers (`~/.cursor`; DAEX's own preToolUse hook lives there) |
| droid | best-effort | tools that appear only after the first disable pass |
| opencode | best-effort | the global OpenCode config directory (for auth) |
| muse | best-effort | servers in `~/.config/muse` and a trusted workspace's `.mcp.json` |
| copilot | best-effort | Copilot's built-in servers (GitHub's MCP server), and a server added after the thread opened |
| kimi | best-effort | servers in Kimi's own `mcp.json` |
| antigravity | best-effort | servers in its own `mcp_config.json`; a web server that needs a header or a key in its URL is left out |
| pi | best-effort | servers a person's own Pi extension registers |
| qwen, grok, devin | best-effort | servers in the agent's own MCP config; a Devin Cloud thread gets no servers |

The server shape is checked against the selected provider before launch.
Codex, Pi, Muse and Antigravity do not support `sse`, so a request to one of
them containing an SSE entry is rejected rather than opening a thread without it.
Server names `computer_use` and `daex-cto` are reserved (so is `ade-cto`, its
name before the DAEX rename), and a request may contain at most 32 servers.

Read `thread.mcpCapability` after open. `strictRequested` first, then `level`.
`"enforced"` is the only value that means "nothing but the servers I supplied".
Do not tell your users "only your tools are loaded" without checking that.

### Credentials that change

The SDK never writes MCP header values to disk. The thread store keeps header
names only, and a pre-0.3 store is migrated on first read. The runtime does the
same. So supply current values in one of three ways:

```ts
const daex = await createDaexChat({
  home,
  mcpHeaders: (key, server) => (server === "app" ? { Authorization: `Bearer ${token()}` } : undefined),
});
await daex.threads.open("support", { refresh: { mcpServers: { app: { type: "http", url, headers } } } });
await thread.updateMcpServers({ app: { type: "http", url: newUrl, headers: newHeaders } });
```

`refresh.mcpServers` replaces the servers on a resume or a recreate.
`thread.updateMcpServers()` replaces them on a live thread, for the next turn;
mid-turn the runtime queues them for the end of the turn, and a runtime before
1.2.81 refuses. Without any of the three, a server connects without its
headers and the SDK logs a line.

`mcpHeaders` may be async, and it runs before every `send`, `retry` and
`editLast` of a thread with remote servers: a token that changed (an OAuth
access token that expired) is pushed before the turn, and the provider resumes
the same conversation with it. `thread.refreshMcpHeaders()` does the same on
demand, right after you rotate a token.

Each server can also carry `allowedTools` / `disallowedTools` (bare tool
names). Codex enforces both; Claude enforces `disallowedTools` only; other
providers refuse both rather than ignore them. URL query
strings and stdio `env` values are still stored; do not put secrets there.

Tool results carry MCP `resource_link` items as `event.resourceLinks` on Codex
and on Claude (MCP tools only). Other providers do not pass them.

## Shaping the session

`threads.open` takes four options beyond the provider and model. Each one is
optional, each persists on the thread record, and omitting all four reproduces
0.1.x behavior exactly.

```ts
const thread = await daex.threads.open("assistant", {
  provider: "claude",
  model: "claude-sonnet-4-5",
  instructions: { mode: "replace", text: "You are Ada, MyApp's assistant." },
  cwd: "/Users/me/Library/Application Support/MyApp/work",
  settingSources: "project",
  permissions: {
    allowedTools: ["mcp:catalog:*", "Read"],
    deniedTools: ["Bash"],
    fallback: "deny",
  },
});
```

- **`instructions`** — your own system instructions, never a hidden first
  message. A bare string means append. See [Threads](https://ade-app.dev/docs/sdk/threads).
- **`cwd`** — the absolute directory the provider runs in. Defaults to a scratch
  workspace under `home`. Relative paths and `~` are refused.
- **`settingSources`** — which on-disk config the provider loads. `"none"` is the
  default and is what every 0.1.x thread got.
- **`permissions`** — a policy object is the third form, alongside `"default"`
  and `"always-allow"`. `fallback` is required. See
  [Permissions](https://ade-app.dev/docs/sdk/permissions).

Each one reports back what the provider actually did, the same way
`mcpCapability` does. Read `thread.instructionsCapability`,
`thread.settingSourcesCapability` and `thread.permissionCapability`, and branch
on `level` — the presence of a report is never itself a guarantee.

An approval blocks the turn until it is answered. Handle `approval_request` with
`thread.approve(itemId, decision)`, restore cards after a reload with
`thread.pendingApprovals()`, or pass `fallback: "deny"` so nothing ever asks.
`approvalTimeoutMs` on the policy (opt-in, enforced by the SDK) declines an
approval-shaped request that this client saw and nobody answered in time.

On Codex, every MCP tool call raises an approval, and the policy judges it as
`mcp:<server>:<tool>`: `deniedTools`, then `allowedTools` /
`autoApproveMcpServers`, then `fallback`. `accept_always` remembers the answer
for the session only. On Codex, `sandboxRoot` still decides command and file
escapes, and the tool fields do not.

The CTO's own tool server is `daex-cto`. `ade-cto`, its name before the DAEX
rename, is a deprecated alias: `mcp:ade-cto:*` (or `ade-cto` in
`autoApproveMcpServers`) still matches the server, in allow and deny rules
alike. Write `daex-cto` in new policies.

On Claude (Agent SDK 0.3.280), `canUseTool` fires for MCP tools and for
commands that change things, not for commands Claude Code classifies as
read-only. `fallback: "ask"` stays `best-effort` for that reason.

On Claude a deny fallback does more than skip the prompt. It removes every
mutating built-in the policy does not name from the model's catalog, and scopes
MCP to the servers the policy names — including servers you injected yourself,
so name those in the policy too. `sandboxRoot` is not applied in that mode: an
unnamed tool is refused outright rather than contained. Read
`thread.permissionCapability.residual`, and see
[Permissions](https://ade-app.dev/docs/sdk/permissions).

## Bring your own AI plan (`@daex-dev/sdk/connect`)

Let your app's users power its AI features with a plan they already pay for,
so your app pays for no AI. They press **Sign in with ChatGPT** or **Sign in
with Cursor** once; your server keeps the sign-in sealed and renewed and makes
AI calls with it. This entry point does not start a DAEX runtime.

```ts
import { createConnectHandler, createConnectVault, provideCursorSdk } from "@daex-dev/sdk/connect";

provideCursorSdk(() => import("@cursor/sdk")); // only if you offer Cursor

const vault = createConnectVault({ storage: yourKeyValueStore, secret: process.env.CONNECT_SECRET! });
const handler = createConnectHandler({
  vault,
  appName: "My App",
  hostId: process.env.CONNECT_HOST_ID!, // newCodexHostId(), generated once
  getUserId: (request) => yourSession(request)?.userId ?? null,
});
// Fetch API (Next.js route handlers need a Response, never null):
const route = (request: Request) => handler(request).then((response) => response ?? new Response("Not found", { status: 404 }));
export { route as GET, route as POST };
// Node/Express: app.use(toNodeListener(handler))
```

On the page:

```ts
import { createConnectClient } from "@daex-dev/sdk/connect/browser";

const connect = createConnectClient({ baseUrl: "/connect" });
await connect.signIn("cursor");
await connect.signIn("codex", { askForRedirectUrl: () => askUserToPaste() });
for await (const event of connect.respond({ provider: "codex", prompt: "Summarize my notes" })) {
  if (event.type === "text") append(event.delta);
}
```

On the server, `createConnectAI({ vault }).respond(userId, { provider, prompt })`
does the same without HTTP. Every request can set `model`, `effort`,
`responseFormat` (JSON schema), `rawEvents`, raw OpenAI Responses fields
(`codex: { tools, reasoning, text, … }`) and Cursor model parameters and agent
options (`cursor: { params, agent, send }`); yours win over the defaults. A
browser may set model, instructions, effort, format and Cursor `params`;
`prepareRequest` decides everything else (raw `codex` fields and Cursor agent
options run with your server's authority, so they never come from a page
unless you pass them on). `ConnectError.code` says what to show:
`not_signed_in`, `sign_in_required`, `usage_limit` (with `manageUrl`),
`plan_usage_disabled`, `provider_unavailable` and more.

- **ChatGPT** (Plus or Pro): OpenAI returns the browser to
  `http://127.0.0.1:…`. A desktop app catches it with
  `signInWithCodexOnThisDevice`; a web page asks the user to paste the address
  the tab ended on. Tokens renew themselves; one server holds each sign-in.
- **Cursor**: `npm install @cursor/sdk`. The user opens a link and your server
  waits; Cursor mints a 90-day key on the user's plan. Replies run as a Cursor
  agent on an in-memory file tree.
- Storage is any key-value store (`get`/`set`/`delete`, optional `lock` for
  several server instances). Rows are AES-256-GCM sealed and keyed by a hash of
  the user ID. Runnable example: `examples/connect`.

## Electron

Run this from the main process, not the renderer. Spawn owns a child process
and a socket / named pipe.

```ts
const daex = await createDaexChat({
  home: path.join(app.getPath("userData"), "ade"),
});
```

Do not write the bridge yourself. `@daex-dev/sdk/electron`,
`@daex-dev/sdk/electron/preload` and `@daex-dev/sdk/electron/renderer` ship one
function per process, with listener teardown on reload and the history-and-live
ordering rule already in code. None of the three depends on `electron`.
`@daex-dev/sdk/electron/global` types `window.ade`. For a `sandbox: true`
preload, point `webPreferences.preload` at
`require.resolve("@daex-dev/sdk/electron/preload-auto")` (default key and
prefix), copy the ten-line preload from the docs, or bundle `exposeDaexBridge`
into one file. `@daex-dev/sdk/electron/preload` alone only exports the function
and exposes nothing. See
[Electron](https://ade-app.dev/docs/sdk/electron).

The renderer does not configure threads. Pass `openOptions: (key, rendererOptions) => ThreadOpenOptions`
to `registerDaexIpc` and main decides; without it, only `provider`, `model`,
`title` and `reasoningEffort` cross (breaking in 0.3). `allowModel` gates model
choice. `registerDaexIpc` also accepts `() => client`, for a host that replaces
its client per account.

`onThreadRemoved(key, kind)` (0.5) fires for every delete and archive the served
client reports, whether the renderer or your own main-process code made it, so
your chat list stays exact. It follows a client swapped per account as soon as
the bridge serves a call. Refuse `threads.delete` or `threads.archive` in
`authorize` to stop the renderer from making them at all — there is no separate
deny list.

To ship the runtime inside a signed app instead of downloading it, install
`@daex-dev/runtime`, copy it into your resources, and pass
`...resolvePackagedRuntime(process.resourcesPath)` with `allowDownload: false`.
`doctor().runtime.source` then reports `"packaged"`. See
[Bundling](https://ade-app.dev/docs/sdk/bundling).

## Runtime exits

```ts
const daex = await createDaexChat({ home, autoRestart: true });
daex.on("exit", ({ code, signal, error }) => {});
daex.on("transport", ({ state }) => {});          // "closed" | "reconnected"
daex.on("restart", ({ attempt, ok }) => {});
```

When the runtime exits, each live thread gets a synthetic
`{ type: "status", turnStatus: "failed", message, synthetic: true }` envelope.
`autoRestart` (off by default; `true` = 5 attempts, 1 s doubling backoff)
respawns the runtime and re-opens every live thread. The client object stays
the same. A turn in flight is not resumed. See
[Runtime](https://ade-app.dev/docs/sdk/runtime#when-the-runtime-exits).

## The live seam test

`npm test` runs against an in-process fake runtime, so it can only prove the SDK
agrees with itself. `test/live.integration.test.ts` boots a real DAEX runtime and
checks that both sides agree on the wire. It is opt-in and skips itself when the
binary is not named.

Build the runtime first, then point the test at it:

```sh
cd apps/ade-cli && npm run build
cd packages/sdk
ADE_SDK_LIVE_BINARY=../../apps/ade-cli/dist/cli.cjs npm run test:live
```

That run spends no provider tokens. It covers the advertised capabilities, the
`providers.status` probe, the host configuration on the raw session summary,
the cwd refusals on both sides, `pendingApprovals()`, and a cold resume.

Add `ADE_SDK_LIVE_SPEND=1` to also run the cases that need a model turn. They
need a provider that is installed and logged in, and they cost a few cents on
the cheapest model in the catalog:

```sh
ADE_SDK_LIVE_BINARY=../../apps/ade-cli/dist/cli.cjs ADE_SDK_LIVE_SPEND=1 npm run test:live
```

Read the header of `test/live.integration.test.ts` before you trust a green
spending run. Claude's own permission default can accept every tool without
asking, and on a machine configured that way the approval cases record that
fact instead of proving the round trip.

## License

MIT. See [LICENSE](./LICENSE). DAEX (formerly ADE) itself remains AGPL-3.0-only; see the [DAEX Runtime Embedding Exception](https://github.com/arul28/DAEX/blob/main/RUNTIME-EMBEDDING-EXCEPTION.md) for shipping the runtime binary in your app.
