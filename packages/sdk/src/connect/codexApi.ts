/**
 * ChatGPT plan usage once signed in: the model list and `POST /v1/responses`
 * as a stream. Plan usage takes `store: false` and `stream: true`; a stream that
 * ends without `response.completed` failed. Sign-in is in `codexAuth.ts`.
 */

import { CODEX_API_BASE, codexFetch, readJson, type CodexCallOptions } from "./codexHttp.js";
import { cancelledError, ConnectError, type ConnectErrorCode } from "./errors.js";
import { connectProvider, requestMessages } from "./providers.js";
import type { CodexCredential, ConnectEvent, ConnectModel, ConnectRequest } from "./types.js";

const USAGE_URL = connectProvider("codex").manageUrl;
const UNAVAILABLE = {
  code: "provider_unavailable",
  message: "ChatGPT plan usage is unavailable right now. Try again shortly.",
  retryable: true,
} as const;

const ERROR_MAP: Record<string, { code: ConnectErrorCode; message: string; retryable?: boolean }> = {
  subscription_sharing_user_not_eligible: {
    code: "plan_not_eligible",
    message: "This ChatGPT plan can't be used in other apps. ChatGPT Plus or Pro is needed.",
  },
  subscription_sharing_usage_limit_exceeded: {
    code: "usage_limit",
    message: "The ChatGPT plan's usage limit for this app is used up.",
  },
  subscription_sharing_usage_unavailable: UNAVAILABLE,
  subscription_sharing_user_unavailable: UNAVAILABLE,
  subscription_sharing_unsupported_capability: {
    code: "unsupported_request",
    message: "ChatGPT plan usage does not support part of this request.",
  },
  subscription_sharing_route_not_supported: {
    code: "unsupported_request",
    message: "ChatGPT plan usage does not support this endpoint.",
  },
  subscription_sharing_invalid_user: {
    code: "sign_in_required",
    message: "OpenAI did not accept this ChatGPT sign-in.",
  },
};

function errorFromBody(status: number, body: Record<string, unknown> | null, requestId?: string): ConnectError {
  const nested = typeof body?.error === "object" && body.error !== null ? (body.error as Record<string, unknown>) : null;
  const providerCode = typeof nested?.code === "string" ? nested.code : undefined;
  const param = typeof nested?.param === "string" ? nested.param : undefined;
  const base = { provider: "codex", httpStatus: status, ...(providerCode ? { providerCode } : {}), ...(requestId ? { requestId } : {}) };
  const mapped = providerCode ? ERROR_MAP[providerCode] : undefined;
  if (mapped) {
    return new ConnectError(mapped.code, param ? `${mapped.message} (${param})` : mapped.message, {
      ...base,
      retryable: mapped.retryable ?? false,
      ...(mapped.code === "usage_limit" || mapped.code === "plan_not_eligible" ? { manageUrl: USAGE_URL } : {}),
    });
  }
  const detail = typeof body?.detail === "string" ? body.detail : typeof nested?.message === "string" ? nested.message : "";
  if (status === 401) return new ConnectError("sign_in_required", "OpenAI did not accept this ChatGPT sign-in.", base);
  if (status === 503 || status === 502 || status === 504 || status === 429) {
    return new ConnectError("provider_unavailable", "ChatGPT is unavailable right now. Try again shortly.", { ...base, retryable: true });
  }
  return new ConnectError("provider_error", detail ? `ChatGPT refused the request: ${detail}` : `ChatGPT refused the request (HTTP ${status}).`, base);
}

function authHeaders(credential: CodexCredential): Record<string, string> {
  if (credential.signedOut || !credential.accessToken) {
    throw new ConnectError("sign_in_required", "The ChatGPT sign-in ended. Sign in again.", { provider: "codex" });
  }
  if (!credential.planUsage) {
    throw new ConnectError("plan_usage_disabled", "The user signed in without allowing ChatGPT plan usage. Sign in again and allow it.", {
      provider: "codex",
      manageUrl: USAGE_URL,
    });
  }
  return { Authorization: `Bearer ${credential.accessToken}` };
}

/** The models this user's plan can use, in OpenAI's order. */
export async function listCodexModels(credential: CodexCredential, options: CodexCallOptions = {}): Promise<ConnectModel[]> {
  const response = await codexFetch(`${CODEX_API_BASE}/models`, { headers: { ...authHeaders(credential), Accept: "application/json" } }, options, "ChatGPT");
  const body = await readJson(response);
  if (!response.ok) throw errorFromBody(response.status, body, response.headers.get("x-request-id") ?? undefined);
  const rows = Array.isArray(body?.models) ? body.models : Array.isArray(body?.data) ? body.data : [];
  const models: ConnectModel[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const record = row as Record<string, unknown>;
    if (record.visibility !== undefined && record.visibility !== "list") continue;
    const id = typeof record.slug === "string" ? record.slug : typeof record.id === "string" ? record.id : null;
    if (!id) continue;
    models.push({ id, name: typeof record.display_name === "string" ? record.display_name : id, raw: record });
  }
  return models;
}

/**
 * Server-sent events as parsed JSON objects. Line endings are normalized on the
 * whole buffer (a CRLF can be split across chunks), and a reader the consumer
 * stops early is cancelled so the response does not stay open.
 */
/** One event larger than this is not a reply this client can use. */
const MAX_SSE_EVENT_CHARS = 4 * 1024 * 1024;

async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data && data !== "[DONE]") {
          try {
            const parsed = JSON.parse(data) as unknown;
            if (typeof parsed === "object" && parsed !== null) yield parsed as Record<string, unknown>;
          } catch {
            // Not JSON: not an event this client reads.
          }
        }
        boundary = buffer.indexOf("\n\n");
      }
      if (buffer.length > MAX_SSE_EVENT_CHARS) {
        throw new ConnectError("provider_error", "ChatGPT sent an event too large to read.", { provider: "codex" });
      }
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** The Responses API body: this module's fields, then the developer's `codex` fields over them. */
function responsesBody(request: ConnectRequest & { model: string }): Record<string, unknown> {
  // `codex.input` replaces the conversation, so messages are optional then.
  const custom = request.codex ?? {};
  const body: Record<string, unknown> = { model: request.model, store: false };
  if (custom.input === undefined) {
    body.input = requestMessages(request).map((message) => ({ role: message.role, content: message.content }));
  }
  if (request.instructions) body.instructions = request.instructions;
  if (request.effort) body.reasoning = { effort: request.effort };
  if (request.responseFormat) {
    const format = request.responseFormat;
    body.text = {
      format: format.type === "json_schema"
        ? {
            type: "json_schema",
            name: format.name,
            schema: format.schema,
            ...(format.strict === undefined ? {} : { strict: format.strict }),
            ...(format.description ? { description: format.description } : {}),
          }
        : { type: format.type },
    };
  }
  // The developer's own fields win; only streaming is fixed (the reply is read as SSE).
  return Object.assign(body, custom, { stream: true });
}

async function* responseEvents(
  stream: ReadableStream<Uint8Array>,
  request: ConnectRequest & { model: string },
  requestId: string | undefined,
): AsyncGenerator<ConnectEvent> {
  const ids = requestId ? { requestId } : {};
  let text = "";
  for await (const event of readSse(stream)) {
    const type = event.type;
    if (request.rawEvents) yield { type: "raw", provider: "codex", event };
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
      text += event.delta;
      yield { type: "text", delta: event.delta };
    } else if (type === "response.completed") {
      const done = event.response as Record<string, unknown> | undefined;
      const model = typeof done?.model === "string" ? done.model : request.model;
      yield { type: "done", text, model, ...(done?.usage === undefined ? {} : { usage: done.usage }), ...(done ? { response: done } : {}) };
      return;
    } else if (type === "response.failed" || type === "error") {
      const failed = (event.response as Record<string, unknown> | undefined) ?? event;
      throw errorFromBody(400, { error: (failed.error as Record<string, unknown> | undefined) ?? failed }, requestId);
    } else if (type === "response.incomplete") {
      const details = (event.response as Record<string, unknown> | undefined)?.incomplete_details as Record<string, unknown> | undefined;
      const reason = typeof details?.reason === "string" ? details.reason : "unknown";
      throw new ConnectError("provider_error", `ChatGPT stopped before finishing (${reason}).`, { provider: "codex", providerCode: reason, ...ids });
    }
  }
  throw new ConnectError("provider_error", "ChatGPT's reply ended before it finished.", { provider: "codex", retryable: true, ...ids });
}

/**
 * Stream a reply on the user's ChatGPT plan. `model` must be set (see
 * `listCodexModels`); `createConnectAI` picks one when the caller does not.
 */
export async function* streamCodexResponse(
  credential: CodexCredential,
  request: ConnectRequest & { model: string },
  options: CodexCallOptions = {},
): AsyncGenerator<ConnectEvent> {
  const body = responsesBody(request);
  const signal = request.signal ?? options.signal;
  if (signal?.aborted) throw cancelledError("codex");
  const response = await codexFetch(
    `${CODEX_API_BASE}/responses`,
    {
      method: "POST",
      headers: { ...authHeaders(credential), "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
    options,
    "ChatGPT",
  );
  const requestId = response.headers.get("x-request-id") ?? undefined;
  if (!response.ok || !response.body) {
    throw errorFromBody(response.status, await readJson(response), requestId);
  }
  try {
    yield* responseEvents(response.body, request, requestId);
  } catch (error) {
    if (signal?.aborted) throw cancelledError("codex");
    throw error;
  }
}
