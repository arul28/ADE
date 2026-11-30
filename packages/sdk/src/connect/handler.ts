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
 *   POST /respond                   { provider, prompt | messages, instructions?, model?, effort?,
 *                                     responseFormat?, rawEvents?, codex?, cursor?: { params?, send? } }
 *                                   → text/event-stream (`text`, `raw`, `done`, `error`), or JSON
 *                                     ({ text, model, usage, response }) for `Accept: application/json`.
 *                                     `prepareRequest` decides what a browser may set.
 *
 * Every route needs `getUserId` to name the signed-in user of the app.
 */

import { createConnectAI, type ConnectAI } from "./ai.js";
import { completeCodexSignIn, CODEX_SIGN_IN_TTL_MS, startCodexSignIn, type CodexPendingSignIn } from "./codex.js";
import { signInWithCursor } from "./cursor.js";
import { ConnectError } from "./errors.js";
import {
  CONNECT_PROVIDERS,
  isConnectProviderId,
  parseConnectCredential,
  signInStatus,
  type ConnectMessage,
  type ConnectProviderId,
  type ConnectEvent,
  type ConnectRequest,
} from "./providers.js";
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
   * tools or Cursor agent options yourself, add your own instructions, or throw
   * a `ConnectError` to refuse. Gets the request built from the body and the
   * raw body itself. Without it, a browser may set everything in the request
   * except `cursor.agent` (agent options such as MCP servers run on this server).
   */
  prepareRequest?(
    request: ConnectRequest,
    context: { userId: string; body: Record<string, unknown>; httpRequest: Request },
  ): ConnectRequest | Promise<ConnectRequest>;
  fetch?: typeof fetch;
};

/** Returns null for a path outside `basePath`, so the app can route it elsewhere. */
export type ConnectHandler = (request: Request) => Promise<Response | null>;

type CursorAttempt = {
  userId: string;
  state: "pending" | "done" | "failed";
  url?: string;
  error?: ConnectError;
  abort: AbortController;
  startedAt: number;
};

const CURSOR_ATTEMPT_TTL_MS = 15 * 60 * 1000;
const CURSOR_URL_WAIT_MS = 30 * 1000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function errorStatus(error: ConnectError): number {
  switch (error.code) {
    case "not_signed_in":
    case "sign_in_required":
      return 401;
    case "plan_not_eligible":
    case "plan_usage_disabled":
      return 403;
    case "usage_limit":
      return 429;
    case "provider_unavailable":
      return 503;
    case "invalid_request":
    case "invalid_credential":
    case "unsupported_request":
    case "sign_in_failed":
    case "sign_in_cancelled":
      return 400;
    default:
      return 502;
  }
}

function errorResponse(error: unknown): Response {
  const connectError = error instanceof ConnectError ? error : new ConnectError("provider_error", "Something went wrong.", { cause: error });
  return json({ error: connectError.toJSON() }, errorStatus(connectError));
}

async function body(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = (await request.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messagesFrom(value: unknown): ConnectMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => {
    const record = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    return { role: record.role === "assistant" ? "assistant" : "user", content: typeof record.content === "string" ? record.content : "" };
  });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The request a browser body describes; `cursor.agent` is left for `prepareRequest`. */
function requestFromBody(input: Record<string, unknown>, signal: AbortSignal): ConnectRequest {
  if (!isConnectProviderId(input.provider)) throw new ConnectError("invalid_request", "provider must be \"codex\" or \"cursor\".");
  const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const messages = messagesFrom(input.messages);
  const format = record(input.responseFormat);
  const codex = record(input.codex);
  const cursor = record(input.cursor);
  const params = Array.isArray(cursor?.params)
    ? cursor.params
        .map((param) => record(param))
        .filter((param): param is Record<string, unknown> => Boolean(param) && typeof param?.id === "string" && typeof param?.value === "string")
        .map((param) => ({ id: param.id as string, value: param.value as string }))
    : undefined;
  const send = record(cursor?.send);
  return {
    provider: input.provider,
    ...(text(input.model) ? { model: text(input.model) } : {}),
    ...(text(input.instructions) ? { instructions: text(input.instructions) } : {}),
    ...(typeof input.prompt === "string" ? { prompt: input.prompt } : {}),
    ...(messages ? { messages } : {}),
    ...(text(input.effort) ? { effort: text(input.effort) } : {}),
    ...(format && typeof format.type === "string" ? { responseFormat: format as ConnectRequest["responseFormat"] } : {}),
    ...(input.rawEvents === true ? { rawEvents: true } : {}),
    ...(codex ? { codex } : {}),
    ...(params || send ? { cursor: { ...(params ? { params } : {}), ...(send ? { send } : {}) } } : {}),
    signal,
  };
}

function callbackHasState(callbackUrl: string, state: string): boolean {
  const text = callbackUrl.trim();
  const query = text.includes("?") ? text.slice(text.indexOf("?") + 1) : text;
  return new URLSearchParams(query.split("#")[0]).get("state") === state;
}

export function createConnectHandler(options: ConnectHandlerOptions): ConnectHandler {
  const basePath = (options.basePath ?? "/connect").replace(/\/$/, "");
  const ai = options.ai ?? createConnectAI({ vault: options.vault, fetch: options.fetch });
  const cursorAttempts = new Map<string, CursorAttempt>();

  const sweepCursorAttempts = () => {
    const now = Date.now();
    for (const [id, attempt] of cursorAttempts) {
      if (now - attempt.startedAt > CURSOR_ATTEMPT_TTL_MS) {
        attempt.abort.abort();
        cursorAttempts.delete(id);
      }
    }
  };

  const startCursor = async (userId: string): Promise<Response> => {
    sweepCursorAttempts();
    const signInId = randomToken(18);
    const attempt: CursorAttempt = { userId, state: "pending", abort: new AbortController(), startedAt: Date.now() };
    cursorAttempts.set(signInId, attempt);
    const urlReady = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, CURSOR_URL_WAIT_MS);
      void signInWithCursor({
        appName: options.appName,
        signal: attempt.abort.signal,
        onLoginUrl: (url) => {
          attempt.url = url;
          clearTimeout(timer);
          resolve();
        },
      })
        .then(async (credential) => {
          await options.vault.save(userId, credential);
          attempt.state = "done";
        })
        .catch((error: unknown) => {
          attempt.state = "failed";
          attempt.error = error instanceof ConnectError ? error : new ConnectError("sign_in_failed", "Cursor's sign-in did not finish.", { provider: "cursor", cause: error });
        })
        .finally(() => {
          clearTimeout(timer);
          resolve();
        });
    });
    await urlReady;
    if (!attempt.url) {
      cursorAttempts.delete(signInId);
      return errorResponse(attempt.error ?? new ConnectError("provider_unavailable", "Cursor did not start a sign-in.", { provider: "cursor", retryable: true }));
    }
    return json({ signInId, url: attempt.url });
  };

  const respond = async (userId: string, request: Request): Promise<Response> => {
    const input = await body(request);
    let connectRequest = requestFromBody(input, request.signal);
    if (options.prepareRequest) {
      connectRequest = await options.prepareRequest(connectRequest, { userId, body: input, httpRequest: request });
    }
    const reply = ai.respond(userId, connectRequest);
    if ((request.headers.get("accept") ?? "").includes("application/json")) {
      let done: Extract<ConnectEvent, { type: "done" }> | undefined;
      let text = "";
      for await (const event of reply) {
        if (event.type === "text") text += event.delta;
        if (event.type === "done") done = event;
      }
      return json({ text: done?.text || text, model: done?.model, usage: done?.usage, response: done?.response });
    }
    const iterator = reply[Symbol.asyncIterator]();
    // Pull the first event before answering, so a sign-in or plan error is a
    // plain JSON error with the right status rather than a broken stream.
    const first = await iterator.next();
    const encoder = new TextEncoder();
    const frame = (event: string, data: unknown) => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let result = first;
          while (!result.done) {
            const event = result.value;
            if (event.type === "text") controller.enqueue(frame("text", { delta: event.delta }));
            else if (event.type === "raw") controller.enqueue(frame("raw", { provider: event.provider, event: event.event }));
            else controller.enqueue(frame("done", { text: event.text, model: event.model, usage: event.usage, response: event.response }));
            result = await iterator.next();
          }
        } catch (error) {
          const connectError = error instanceof ConnectError ? error : new ConnectError("provider_error", "The reply failed.", { cause: error });
          controller.enqueue(frame("error", connectError.toJSON()));
        } finally {
          controller.close();
        }
      },
      cancel() {
        void iterator.return?.(undefined);
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" },
    });
  };

  return async (request) => {
    const url = new URL(request.url);
    if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) return null;
    const route = url.pathname.slice(basePath.length) || "/";
    const method = request.method.toUpperCase();
    try {
      const userId = await options.getUserId(request);
      if (!userId) return json({ error: { code: "unauthorized", message: "Sign in to the app first." } }, 401);

      if (method === "GET" && route === "/providers") {
        const statuses = await options.vault.status(userId);
        return json({
          providers: CONNECT_PROVIDERS.map((provider) => ({
            ...provider,
            status: statuses.find((status) => status.provider === provider.id) ?? signInStatus(null, provider.id),
          })),
        });
      }

      if (method === "POST" && route === "/codex/start") {
        const reauth = await options.vault.codexReauth(userId);
        const { url: signInUrl, pending } = await startCodexSignIn({
          appName: options.appName,
          hostId: options.hostId,
          ...(options.codexRedirectUri ? { redirectUri: options.codexRedirectUri } : {}),
          ...(reauth ? { reauth } : {}),
        });
        const signInId = randomToken(18);
        await options.vault.putTemporary(signInId, { userId, pending }, CODEX_SIGN_IN_TTL_MS);
        return json({ signInId, url: signInUrl, redirectUri: pending.redirectUri });
      }

      if (method === "POST" && route === "/codex/complete") {
        const input = await body(request);
        if (typeof input.signInId !== "string" || typeof input.callbackUrl !== "string") {
          throw new ConnectError("invalid_request", "signInId and callbackUrl are required.", { provider: "codex" });
        }
        const saved = await options.vault.readTemporary<{ userId: string; pending: CodexPendingSignIn }>(input.signInId);
        if (!saved || saved.userId !== userId) {
          throw new ConnectError("sign_in_failed", "This sign-in expired or belongs to someone else. Start again.", { provider: "codex" });
        }
        // A pasted address from another attempt leaves this one open to retry;
        // one that matches is used up here, whatever the exchange says.
        if (!callbackHasState(input.callbackUrl, saved.pending.state)) {
          throw new ConnectError("sign_in_failed", "That address is from a different sign-in. Paste the address this sign-in ended on.", { provider: "codex" });
        }
        await options.vault.deleteTemporary(input.signInId);
        const credential = await completeCodexSignIn(saved.pending, input.callbackUrl, { fetch: options.fetch });
        await options.vault.save(userId, credential);
        return json({ status: signInStatus(credential, "codex") });
      }

      if (method === "POST" && route === "/codex/import") {
        const input = await body(request);
        const credential = parseConnectCredential(input.credential);
        if (credential.provider !== "codex") throw new ConnectError("invalid_request", "Only a ChatGPT credential can be imported here.");
        await options.vault.save(userId, credential);
        return json({ status: signInStatus(credential, "codex") });
      }

      if (method === "POST" && route === "/cursor/start") return await startCursor(userId);

      if (method === "GET" && route === "/cursor/status") {
        const attempt = cursorAttempts.get(url.searchParams.get("signInId") ?? "");
        if (!attempt || attempt.userId !== userId) return json({ state: "failed", error: { code: "sign_in_failed", message: "Unknown sign-in." } }, 404);
        if (attempt.state !== "pending") cursorAttempts.delete(url.searchParams.get("signInId") ?? "");
        return json({ state: attempt.state, ...(attempt.error ? { error: attempt.error.toJSON() } : {}) });
      }

      const signOut = /^\/(codex|cursor)\/sign-out$/.exec(route);
      if (method === "POST" && signOut) {
        await options.vault.remove(userId, signOut[1] as ConnectProviderId);
        return json({ ok: true });
      }

      if (method === "GET" && route === "/models") {
        const provider = url.searchParams.get("provider");
        if (!isConnectProviderId(provider)) throw new ConnectError("invalid_request", "provider must be \"codex\" or \"cursor\".");
        return json({ models: await ai.models(userId, provider) });
      }

      if (method === "POST" && route === "/respond") return await respond(userId, request);

      return json({ error: { code: "not_found", message: "Unknown connect route." } }, 404);
    } catch (error) {
      return errorResponse(error);
    }
  };
}
