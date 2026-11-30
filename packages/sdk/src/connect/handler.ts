/**
 * Drop-in HTTP routes for "Sign in with <provider>" and AI calls, as a Fetch
 * API handler (Request in, Response out). Works with Next.js route handlers,
 * Hono, Bun, Deno and workers directly, and with Node's http/Express through
 * `toNodeListener`.
 *
 * Routes, under `basePath` (default `/connect`):
 *
 *   GET  /providers                 providers + this user's sign-in status
 *   POST /codex/start               { signInId, url }   open `url` in the browser
 *   POST /codex/complete            { signInId, callbackUrl }   the address the browser ended on
 *   POST /codex/import              { credential }   a sign-in made on the user's device
 *   POST /cursor/start              { signInId, url }   open `url`; the server waits
 *   GET  /cursor/status?signInId=   { state: "pending" | "done" | "failed" }
 *   POST /{provider}/sign-out
 *   GET  /models?provider=
 *   POST /respond                   a `ConnectBrowserRequest`
 *                                   → text/event-stream (`text`, `raw`, `done`, `error`), or JSON
 *                                     ({ text, model, usage, response }) for `Accept: application/json`
 *
 * Every route needs `getUserId` to name the signed-in user of the app, and
 * every POST must send `Content-Type: application/json` (a cross-site form
 * cannot, so it cannot act for a signed-in user).
 */

import { createConnectAI, type ConnectAI, type ConnectResponse } from "./ai.js";
import { callbackParams, completeCodexSignIn, CODEX_SIGN_IN_TTL_MS, startCodexSignIn, type CodexPendingSignIn } from "./codexAuth.js";
import { createCursorSignIns } from "./cursorSignIns.js";
import { ConnectError } from "./errors.js";
import { parseConnectCredential, signInStatus } from "./credentials.js";
import { CONNECT_PROVIDER_IDS, CONNECT_PROVIDERS, isConnectProviderId, unknownProviderError } from "./providers.js";
import type { ConnectDoneEvent, ConnectEvent, ConnectMessage, ConnectRequest } from "./types.js";
import type { ConnectVault } from "./vault.js";
import { randomToken } from "./webCrypto.js";

export type ConnectHandlerOptions = {
  vault: ConnectVault;
  /** Reuse an existing `createConnectAI`; one is made from the vault otherwise. */
  ai?: ConnectAI;
  /** Shown on the provider's consent screen and as the Cursor key's name. */
  appName: string;
  /** This server's stable host ID (`newCodexHostId()`, generated once and kept). */
  hostId: string;
  /** The app's own signed-in user for a request, or null when nobody is signed in. */
  getUserId(request: Request): string | null | Promise<string | null>;
  basePath?: string;
  /** Override for the ChatGPT redirect (`http://127.0.0.1:<port>/auth/callback`). */
  codexRedirectUri?: string;
  /**
   * Shape every `/respond` call before it runs: set the model, effort, format,
   * raw `codex` fields, tools or Cursor agent options yourself, add your own
   * instructions, or throw a `ConnectError` to refuse. Gets the request built
   * from the body (a `ConnectBrowserRequest`: no `codex`, `cursor.agent` or
   * `cursor.send`) and the raw body, so it can pass any of those on.
   */
  prepareRequest?(
    request: ConnectRequest,
    context: { userId: string; body: Record<string, unknown>; httpRequest: Request },
  ): ConnectRequest | Promise<ConnectRequest>;
  /**
   * Send raw provider events and the provider's final `response` object to the
   * browser. Off by default: they echo the request, including instructions and
   * tools that `prepareRequest` added on the server. Text, model and usage are
   * always sent.
   */
  exposeProviderDetails?: boolean;
  fetch?: typeof fetch;
};

/** Returns null for a path outside `basePath`, so the app can route it elsewhere. */
export type ConnectHandler = ((request: Request) => Promise<Response | null>) & {
  /** Where the routes live; `toNodeListener` skips other paths without reading their body. */
  readonly basePath: string;
};

type RouteContext = { userId: string; request: Request; url: URL };
type Route = (context: RouteContext) => Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

const ERROR_STATUS: Partial<Record<ConnectError["code"], number>> = {
  not_signed_in: 401,
  sign_in_required: 401,
  plan_not_eligible: 403,
  plan_usage_disabled: 403,
  usage_limit: 429,
  provider_unavailable: 503,
  invalid_request: 400,
  invalid_credential: 400,
  unsupported_request: 400,
  sign_in_failed: 400,
  sign_in_cancelled: 400,
  cancelled: 499,
};

/**
 * The error body a browser gets. A provider's own message can carry request
 * or server details, so `provider_error` text stays on the server unless the
 * app exposes provider details; the code and `providerCode` always go.
 */
function publicError(error: unknown, exposeDetails: boolean): Record<string, unknown> {
  const connectError = error instanceof ConnectError ? error : new ConnectError("provider_error", "Something went wrong.", { cause: error });
  const body = connectError.toJSON();
  return connectError.code === "provider_error" && !exposeDetails ? { ...body, message: "The AI provider returned an error." } : body;
}

function errorResponse(error: unknown, exposeDetails: boolean): Response {
  const code = error instanceof ConnectError ? error.code : "provider_error";
  return json({ error: publicError(error, exposeDetails) }, ERROR_STATUS[code] ?? 502);
}

const codexSignInKey = (signInId: string) => `codex-signin/${signInId}`;

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = (await request.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/**
 * The request a browser body describes: everything in `ConnectBrowserRequest`.
 * Messages pass through as sent, so `requestMessages` refuses bad ones.
 */
function requestFromBody(input: Record<string, unknown>, signal: AbortSignal): ConnectRequest {
  if (!isConnectProviderId(input.provider)) throw unknownProviderError();
  const format = record(input.responseFormat);
  const rawParams = record(input.cursor)?.params;
  const params = Array.isArray(rawParams)
    ? rawParams
        .map((param) => record(param))
        .filter((param): param is Record<string, unknown> => typeof param?.id === "string" && typeof param?.value === "string")
        .map((param) => ({ id: param.id as string, value: param.value as string }))
    : undefined;
  return {
    provider: input.provider,
    ...(text(input.model) ? { model: text(input.model) } : {}),
    ...(text(input.instructions) ? { instructions: text(input.instructions) } : {}),
    ...(typeof input.prompt === "string" ? { prompt: input.prompt } : {}),
    ...(Array.isArray(input.messages) ? { messages: input.messages as ConnectMessage[] } : {}),
    ...(text(input.effort) ? { effort: text(input.effort) } : {}),
    ...(format && typeof format.type === "string" ? { responseFormat: format as ConnectRequest["responseFormat"] } : {}),
    ...(input.rawEvents === true ? { rawEvents: true } : {}),
    ...(params ? { cursor: { params } } : {}),
    signal,
  };
}

function donePayload(event: ConnectDoneEvent | undefined, exposeDetails: boolean): Record<string, unknown> {
  return {
    text: event?.text ?? "",
    ...(event?.model ? { model: event.model } : {}),
    ...(event?.usage === undefined ? {} : { usage: event.usage }),
    ...(exposeDetails && event?.response !== undefined ? { response: event.response } : {}),
  };
}

async function respondJson(reply: ConnectResponse, exposeDetails: boolean): Promise<Response> {
  let done: ConnectDoneEvent | undefined;
  let streamed = "";
  for await (const event of reply) {
    if (event.type === "text") streamed += event.delta;
    if (event.type === "done") done = event;
  }
  return json(donePayload(done ? { ...done, text: done.text || streamed } : undefined, exposeDetails));
}

async function respondStream(reply: ConnectResponse, exposeDetails: boolean, stop: AbortController): Promise<Response> {
  const iterator = reply[Symbol.asyncIterator]();
  // Pull the first event before answering, so a sign-in or plan error is a
  // plain JSON error with the right status rather than a broken stream.
  let pending: IteratorResult<ConnectEvent> | null = await iterator.next();
  const encoder = new TextEncoder();
  const frame = (event: string, data: unknown) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  let cancelled = false;
  // Pull-driven: the provider is read only as fast as the client reads.
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (!cancelled) {
          const result = pending ?? (await iterator.next());
          pending = null;
          if (cancelled) return;
          if (result.done) {
            controller.close();
            return;
          }
          const event = result.value;
          if (event.type === "raw" && !exposeDetails) continue;
          controller.enqueue(
            event.type === "text"
              ? frame("text", { delta: event.delta })
              : event.type === "done"
                ? frame("done", donePayload(event, exposeDetails))
                : frame("raw", { provider: event.provider, event: event.event }),
          );
          return;
        }
      } catch (error) {
        if (cancelled) return;
        controller.enqueue(frame("error", publicError(error, exposeDetails)));
        controller.close();
      }
    },
    async cancel() {
      // The reader went away: mark it first, then stop the provider now.
      cancelled = true;
      stop.abort();
      await iterator.return?.(undefined).catch(() => undefined);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" } });
}

export function createConnectHandler(options: ConnectHandlerOptions): ConnectHandler {
  const basePath = (options.basePath ?? "/connect").replace(/\/$/, "");
  const ai = options.ai ?? createConnectAI({ vault: options.vault, fetch: options.fetch });
  const cursorSignIns = createCursorSignIns({ vault: options.vault, appName: options.appName });
  const exposeDetails = options.exposeProviderDetails === true;

  const routes: Record<string, Route> = {
    "GET /providers": async ({ userId }) => {
      const statuses = await options.vault.status(userId);
      return json({
        providers: CONNECT_PROVIDERS.map((provider) => ({
          ...provider,
          status: statuses.find((status) => status.provider === provider.id) ?? signInStatus(null, provider.id),
        })),
      });
    },

    "POST /codex/start": async ({ userId }) => {
      const reauth = await options.vault.codexReauth(userId);
      const { url, pending } = await startCodexSignIn({
        appName: options.appName,
        hostId: options.hostId,
        ...(options.codexRedirectUri ? { redirectUri: options.codexRedirectUri } : {}),
        ...(reauth ? { reauth } : {}),
      });
      const signInId = randomToken(18);
      await options.vault.putTemporary(codexSignInKey(signInId), { userId, pending }, CODEX_SIGN_IN_TTL_MS);
      return json({ signInId, url, redirectUri: pending.redirectUri });
    },

    "POST /codex/complete": async ({ userId, request }) => {
      const input = await body(request);
      if (typeof input.signInId !== "string" || typeof input.callbackUrl !== "string") {
        throw new ConnectError("invalid_request", "signInId and callbackUrl are required.", { provider: "codex" });
      }
      const saved = await options.vault.readTemporary<{ userId: string; pending: CodexPendingSignIn }>(codexSignInKey(input.signInId));
      if (!saved || saved.userId !== userId) {
        throw new ConnectError("sign_in_failed", "This sign-in expired or belongs to someone else. Start again.", { provider: "codex" });
      }
      // A pasted address from another attempt leaves this one open to retry;
      // one that matches is used up here, whatever the exchange says.
      if (callbackParams(input.callbackUrl).get("state") !== saved.pending.state) {
        throw new ConnectError("sign_in_failed", "That address is from a different sign-in. Paste the address this sign-in ended on.", { provider: "codex" });
      }
      await options.vault.deleteTemporary(codexSignInKey(input.signInId));
      const credential = await completeCodexSignIn(saved.pending, input.callbackUrl, { fetch: options.fetch });
      await options.vault.save(userId, credential);
      return json({ status: signInStatus(credential, "codex") });
    },

    "POST /codex/import": async ({ userId, request }) => {
      const credential = parseConnectCredential((await body(request)).credential);
      if (credential.provider !== "codex") throw new ConnectError("invalid_request", "Only a ChatGPT credential can be imported here.");
      await options.vault.save(userId, credential);
      return json({ status: signInStatus(credential, "codex") });
    },

    "POST /cursor/start": async ({ userId }) => json(await cursorSignIns.start(userId)),

    "GET /cursor/status": async ({ userId, url }) => {
      const state = await cursorSignIns.status(userId, url.searchParams.get("signInId") ?? "");
      if (!state) return json({ state: "failed", error: { code: "sign_in_failed", message: "Unknown sign-in." } }, 404);
      return json(state);
    },

    "GET /models": async ({ userId, url }) => {
      const provider = url.searchParams.get("provider");
      if (!isConnectProviderId(provider)) throw unknownProviderError();
      return json({ models: await ai.models(userId, provider) });
    },

    "POST /respond": async ({ userId, request }) => {
      const input = await body(request);
      const stop = new AbortController();
      const transport = AbortSignal.any([request.signal, stop.signal]);
      let connectRequest = requestFromBody(input, transport);
      if (options.prepareRequest) {
        const shaped = await options.prepareRequest(connectRequest, { userId, body: input, httpRequest: request });
        // A disconnect or a cancelled body still stops the provider, whatever signal the hook returned.
        const signal = shaped.signal && shaped.signal !== transport ? AbortSignal.any([transport, shaped.signal]) : transport;
        connectRequest = { ...shaped, signal };
      }
      const reply = ai.respond(userId, connectRequest);
      return (request.headers.get("accept") ?? "").includes("application/json")
        ? respondJson(reply, exposeDetails)
        : respondStream(reply, exposeDetails, stop);
    },

    ...Object.fromEntries(
      CONNECT_PROVIDER_IDS.map((provider): [string, Route] => [
        `POST /${provider}/sign-out`,
        async ({ userId }) => {
          if (provider === "cursor") await cursorSignIns.cancel(userId);
          const { revoked } = await options.vault.remove(userId, provider);
          return json({ ok: true, revoked });
        },
      ]),
    ),
  };

  const handler = async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) return null;
    const method = request.method.toUpperCase();
    const route = routes[`${method} ${url.pathname.slice(basePath.length) || "/"}`];
    try {
      if (method === "POST" && !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
        return json({ error: { code: "invalid_request", message: "Send Content-Type: application/json." } }, 415);
      }
      const userId = await options.getUserId(request);
      if (!userId) return json({ error: { code: "unauthorized", message: "Sign in to the app first." } }, 401);
      if (!route) return json({ error: { code: "not_found", message: "Unknown connect route." } }, 404);
      return await route({ userId, request, url });
    } catch (error) {
      return errorResponse(error, exposeDetails);
    }
  };
  return Object.assign(handler, { basePath });
}
