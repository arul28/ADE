# DAEX SDK › Connect (bring your own AI plan)

`@daex-dev/sdk/connect` lets another app's users power its AI features with a
plan they already pay for. The user signs in once (web, desktop or phone); the
app's server keeps the sign-in sealed and renewed and makes AI calls with it.
It does not use the DAEX runtime: no sidecar, no DAEX account.

v1 providers: **Codex** (Sign in with ChatGPT, plan usage) and **Cursor**
(`@cursor/sdk` login). Both use the provider's own sign-in for third-party
apps. DAEX's `providerLogins/` copies CLI login files to a person's own cloud
computer; none of that code is used here, and none of it may be: no provider
allows a copied CLI login in someone else's app.

## Source file map

| Path | Role |
|---|---|
| `packages/sdk/src/connect/types.ts` | Every shared type (credentials, requests, events, `ConnectBrowserRequest`). Types only: `connect/browser` imports it with `import type`. |
| `packages/sdk/src/connect/providers.ts` | The provider table (`CONNECT_PROVIDERS`, `CONNECT_PROVIDER_IDS`) and `requestMessages`. Add a provider here first; routes and messages derive from it. |
| `packages/sdk/src/connect/credentials.ts` | `parseConnectCredential`, `isCursorUsable`, `signInStatus`. |
| `packages/sdk/src/connect/codexAuth.ts`, `codexHttp.ts` | Sign in with ChatGPT: authorize URL (PKCE, `dynamic_agent_client` registration), `callbackParams`, code exchange, refresh, revoke; the API base, one fetch wrapper and JSON reader. |
| `packages/sdk/src/connect/codexApi.ts` | `/v1/models`, the `/v1/responses` body and SSE stream, error mapping. |
| `packages/sdk/src/connect/codexLoopback.ts` | On-device sign-in: a `127.0.0.1` listener for the redirect (Node only). |
| `packages/sdk/src/connect/cursor.ts` | `Cursor.auth.login` with `store: null`; a local Cursor agent on `tempFs()` for replies; model selection; the per-run folder; `provideCursorSdk`. |
| `packages/sdk/src/connect/cursorSignIns.ts` | Cursor sign-ins in progress on a server: state sealed in the vault, waiting in the starting process, at most 3 per user. |
| `packages/sdk/src/connect/vault.ts` | Sealed per-user storage over any key-value store; single refresher; temporary values for pending sign-ins. |
| `packages/sdk/src/connect/ai.ts` | `createConnectAI`: `respond` (stream or `.text()`) and `models` across providers. |
| `packages/sdk/src/connect/handler.ts`, `nodeAdapter.ts` | Fetch API routes for sign-in buttons and AI calls; Node/Express adapter. |
| `packages/sdk/src/connect/browser.ts` | `@daex-dev/sdk/connect/browser`: the page client (no secrets, no Node imports). |
| `packages/sdk/src/connect/webCrypto.ts` | Web Crypto helpers (HKDF, AES-GCM, PKCE). |
| `packages/sdk/examples/connect/` | Runnable web app with both buttons and a chat box (not installed by CI). |

## How each sign-in works

**Codex.** Authorization Code + PKCE against `auth.openai.com`, public client,
no secret. The first sign-in registers with `client_id=dynamic_agent_client`
and the callback returns the issued client ID (`oaiapp_…`), which every later
call uses. The redirect must be `http://127.0.0.1:<port>/auth/callback`
(never `localhost`; the port may change, the path may not).
- On a device, `signInWithCodexOnThisDevice` listens there (port 1455, else a
  free port).
- From a web page there is no listener: the tab ends on a page that cannot
  load, and the user pastes that address (`/codex/complete`). A pasted address
  from another attempt leaves the attempt open; a matching one is used up.
- Tokens: access 1 h, refresh 30 days and rotating on every use. Inference is
  `POST https://api.openai.com/v1/responses` with `store: false`,
  `stream: true`, system text in `instructions`; success only on
  `response.completed`.

**Cursor.** `Cursor.auth.login` shows a link and polls until the user finishes
in any browser, then mints a user API key (90 days) that bills the user's plan.
No loopback, so the server runs it and the page only opens the link
(`/cursor/start`, then `/cursor/status`). Replies come from a local Cursor
agent on an in-memory tree, so no host files, shell or git reach it. With no
model asked it uses Cursor's `default` ("Auto"); a local agent refuses to run
without one.

## Developer control

Nothing in the request is fixed except streaming. `ConnectRequest` carries:
- `model`, `instructions`, `messages` / `prompt`.
- `effort`: Codex `reasoning.effort`; Cursor's `reasoning_effort` / `effort`
  parameter when the model has one. Passed as given, never checked.
- `responseFormat` (`text`, `json_object`, `json_schema`): Codex `text.format`
  (enforced by OpenAI); Cursor gets it as an instruction.
- `rawEvents`: every provider event untouched as `{ type: "raw" }` (reasoning
  summaries, tool calls, usage deltas).
- `codex`: any Responses API fields, merged last so they win (`tools`,
  `tool_choice`, `reasoning`, `text`, `input`, `include`, …). `stream` stays
  true. OpenAI refuses what plan usage does not support.
- `cursor.params` (model parameters, applied last), `cursor.agent` (any
  `Agent.create` option, including `local`, merged last), `cursor.send`.
- `done` carries `usage` and the provider's final `response`; `models()` rows
  carry the catalog row as `raw` (effort levels, parameters).

Over HTTP, a browser is not the developer. `createConnectHandler` takes a
`ConnectBrowserRequest` from the page: model, instructions, messages, effort,
format, `rawEvents` and `cursor.params`. It never takes `codex`, `cursor.agent`
or `cursor.send` from a body: raw Responses fields could replace the app's own
instructions and tools, and Cursor agent or send options can start MCP servers,
which are processes on the server. `prepareRequest(request, { userId, body,
httpRequest })` shapes or refuses every `/respond` and can pass any of them on
from `body`. Raw events and the provider's `response` object echo the request
(instructions, tools), so the handler sends them to the page only with
`exposeProviderDetails: true`; text, model and usage always go.

## Gotchas / fragile areas

- **One refresher per ChatGPT sign-in.** The refresh token rotates; two
  holders sign each other out. The vault runs refreshes, saves and sign-outs of
  one sign-in through one queue, so a refresh never writes back over a
  sign-out or a new sign-in; a multi-instance server must give its storage a
  `lock` for the same guarantee across instances. A
  device that signed in and uploaded (`/codex/import`) must drop its copy.
- **A dead refresh keeps the registration.** `invalid_grant`,
  `refresh_token_reused` and the other terminal codes leave a `signedOut`
  record with the client ID, ID token and email, so the next sign-in reuses the
  registration (`codexReauth`). Network and 5xx failures never clear anything.
- **Sealing binds the storage key.** AES-256-GCM with the storage key as
  associated data: a row copied to another user's key does not open. Keys hold
  a SHA-256 of the user ID, never the ID. Changing the vault secret makes every
  stored sign-in unreadable.
- **The ID token is not signature-checked.** It comes straight from the token
  endpoint over TLS (OIDC Core 3.1.3.7 item 6); issuer, audience and nonce are
  checked.
- **Plan usage is a separate consent.** A sign-in whose scopes lack
  `chatgpt.tokens.use.direct` is kept but refused with `plan_usage_disabled`.
- **Cursor sign-ins in progress.** Their state is sealed in the vault, so
  `/cursor/status` works on any instance; the wait itself runs in the process
  that started it. A user holds at most 3 attempts (a new one aborts the
  oldest); an attempt whose link never arrives within 30 s is aborted.
- **A Cursor sign-in link can be phished.** Whoever opens the link from
  `/cursor/start` finishes that sign-in, and the key lands in the account that
  started it. An attacker can start one and send the link to a victim. Show
  the signed-in email in the app so a wrong account is noticed; attempts last
  15 minutes.
- **POSTs must be JSON.** The handler refuses a POST without
  `Content-Type: application/json` (415). A cross-site form cannot send that
  without a CORS preflight, so it cannot act for a signed-in user.
- **The Node adapter reads `originalUrl`.** `app.use("/connect", …)` works;
  requests outside `basePath` go to `next()` with their body unread; a body a
  parser already read is reused; bodies over 1 MiB get 413.
- **Cursor writes every run to disk.** A local agent keeps its transcript and
  store under `~/.cursor/projects/<folder named after cwd>/`. Each run gets a
  throwaway cwd (`daexconnect*` in the temp folder) with the store inside it;
  both, and the matching `projects` folder, are deleted when the run ends,
  with retries (Windows holds open files) and a second pass 3 s later. A caller
  that passes its own `cursor.agent.local.cwd` or `store` owns that cleanup.
- **Cursor's Fast tier.** The catalog defaults some models (Composer 2.5,
  Grok) to `fast: true` at several times the price. A named model with a
  `fast` option gets `fast: false` unless `cursor.params` says otherwise.
- **`@cursor/sdk` is an optional peer.** It is imported by name on first use;
  bundlers and strict layouts need `provideCursorSdk(() => import("@cursor/sdk"))`.
- **OpenAI's terms.** OpenAI's open-source flow is written for local and
  user-controlled hosts; a developer-hosted server is the case their terms send
  to an interest form. The module does not enforce where it runs; the app
  decides.

## Failure modes callers must handle

`not_signed_in` and `sign_in_required` (show the button), `plan_not_eligible`
and `plan_usage_disabled` (explain, offer another provider), `usage_limit`
(link `manageUrl`), `provider_unavailable` (retry later), `unsupported_request`
(change the request), `sign_in_failed` / `sign_in_cancelled` (start again).

## Validation done

Live against OpenAI and Cursor (2026-11-29, Windows): the authorize request is
accepted (302 to login; a bogus client ID gets 400); a fake code reaches the
real token endpoint and comes back `invalid_grant`; Cursor's login returns a
real link and the poll stays pending; per-user isolation of sign-in attempts.
Against a fake OpenAI: sign-in completion, sealing and the moved-row refusal,
SSE parsing across chunk splits, one refresh for concurrent callers, rotation
saved, a 401 refreshing once and retrying, usage-limit mapping, a stream with
no `response.completed`, terminal refresh, returning sign-in, missing plan
consent, wrong nonce, the loopback listener (wrong state refused, busy port,
cancel). Live with a real ChatGPT and Cursor account (2026-11-29, rerun after the
review fixes): both sign-ins from
the example page; replies on Cursor Auto and Composer 2.5; Cursor Grok 4.6 with
`effort: "low"`, a JSON schema and raw events; Composer with `fast: true` from
`cursor.params`; ChatGPT with `effort`, a strict JSON schema and raw events;
raw `codex` fields (`reasoning.summary`, `text.verbosity`); no Cursor run
folder or transcript left after a reply.
