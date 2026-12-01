/**
 * AI calls on a user's own plan, for any provider in the vault:
 *
 *   const ai = createConnectAI({ vault });
 *   const reply = ai.respond(userId, { provider: "codex", prompt: "Summarize this note: …" });
 *   for await (const event of reply) if (event.type === "text") write(event.delta);
 *   // or: const text = await reply.text();
 */

import { listCodexModels, streamCodexResponse } from "./codexApi.js";
import { listCursorModels, streamCursorResponse } from "./cursor.js";
import { cancelledError, ConnectError } from "./errors.js";
import { unknownProviderError } from "./providers.js";
import type { CodexCredential, ConnectEvent, ConnectModel, ConnectProviderId, ConnectRequest } from "./types.js";
import type { ConnectVault } from "./vault.js";

export type ConnectResponse = AsyncIterable<ConnectEvent> & {
  /** The whole reply text, once it finished. */
  text(): Promise<string>;
};

export type ConnectAI = {
  respond(userId: string, request: ConnectRequest): ConnectResponse;
  models(userId: string, provider: ConnectProviderId): Promise<ConnectModel[]>;
};

export type ConnectAIOptions = {
  vault: ConnectVault;
  fetch?: typeof fetch;
};

const MODEL_CACHE_MS = 10 * 60 * 1000;

export function createConnectAI(options: ConnectAIOptions): ConnectAI {
  const { vault } = options;
  const defaultModels = new Map<string, { model: string; at: number }>();

  const codexDefaultModel = async (credential: CodexCredential, signal: AbortSignal | undefined): Promise<string> => {
    const now = Date.now();
    // Per registration: two registrations of one OpenAI account can see different models.
    const cacheKey = `${credential.clientId}:${credential.accountId}`;
    const cached = defaultModels.get(cacheKey);
    if (cached && now - cached.at < MODEL_CACHE_MS) return cached.model;
    if (signal?.aborted) throw cancelledError("codex");
    const models = await listCodexModels(credential, { fetch: options.fetch, ...(signal ? { signal } : {}) });
    const first = models[0]?.id;
    if (!first) throw new ConnectError("plan_not_eligible", "This ChatGPT plan has no models available to other apps.", { provider: "codex" });
    for (const [account, entry] of defaultModels) {
      if (now - entry.at >= MODEL_CACHE_MS) defaultModels.delete(account);
    }
    defaultModels.set(cacheKey, { model: first, at: now });
    return first;
  };

  async function* codexStream(userId: string, request: ConnectRequest): AsyncGenerator<ConnectEvent> {
    let credential = await vault.fresh(userId, "codex");
    let retried = false;
    while (true) {
      let produced = false;
      try {
        // Inside the retry: a token OpenAI stopped accepting fails `/models` first.
        // An explicit model, top-level or in the raw fields, needs no lookup.
        const explicit = request.model ?? (typeof request.codex?.model === "string" ? request.codex.model : undefined);
        const model = explicit ?? (await codexDefaultModel(credential, request.signal));
        for await (const event of streamCodexResponse(credential, { ...request, model }, { fetch: options.fetch })) {
          produced = true;
          yield event;
        }
        return;
      } catch (error) {
        // An access token OpenAI stopped accepting early: refresh once, then retry.
        const rejected = error instanceof ConnectError && error.code === "sign_in_required" && error.httpStatus === 401;
        if (!rejected || produced || retried) throw error;
        retried = true;
        const refreshed = await vault.fresh(userId, "codex", { forceRefresh: true });
        // Never resend this prompt to another account that replaced the sign-in meanwhile.
        if (refreshed.clientId !== credential.clientId || refreshed.accountId !== credential.accountId) throw error;
        credential = refreshed;
      }
    }
  }

  async function* cursorStream(userId: string, request: ConnectRequest): AsyncGenerator<ConnectEvent> {
    yield* streamCursorResponse(await vault.fresh(userId, "cursor"), request);
  }

  const streams: Record<ConnectProviderId, (userId: string, request: ConnectRequest) => AsyncGenerator<ConnectEvent>> = {
    codex: codexStream,
    cursor: cursorStream,
  };
  const modelLists: Record<ConnectProviderId, (userId: string) => Promise<ConnectModel[]>> = {
    codex: async (userId) => listCodexModels(await vault.fresh(userId, "codex"), { fetch: options.fetch }),
    cursor: async (userId) => listCursorModels(await vault.fresh(userId, "cursor")),
  };

  return {
    respond(userId, request) {
      const stream = streams[request.provider];
      if (!stream) throw unknownProviderError();
      let used = false;
      const claim = (): AsyncGenerator<ConnectEvent> => {
        if (used) throw new ConnectError("invalid_request", "A response can be read once.");
        used = true;
        return stream(userId, request);
      };
      return {
        [Symbol.asyncIterator]: () => claim(),
        async text() {
          let text = "";
          for await (const event of claim()) {
            if (event.type === "text") text += event.delta;
            if (event.type === "done") return event.text || text;
          }
          return text;
        },
      };
    },

    async models(userId, provider) {
      const list = modelLists[provider];
      if (!list) throw unknownProviderError();
      return list(userId);
    },
  };
}
