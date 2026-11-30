/**
 * AI calls on a user's own plan, for any provider in the vault:
 *
 *   const ai = createConnectAI({ vault });
 *   const reply = ai.respond(userId, { provider: "codex", prompt: "Summarize this note: …" });
 *   for await (const event of reply) if (event.type === "text") write(event.delta);
 *   // or: const text = await reply.text();
 */

import { listCodexModels, streamCodexResponse } from "./codex.js";
import { listCursorModels, streamCursorResponse } from "./cursor.js";
import { ConnectError } from "./errors.js";
import type { CodexCredential, ConnectEvent, ConnectModel, ConnectProviderId, ConnectRequest } from "./providers.js";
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

  const codexDefaultModel = async (credential: CodexCredential): Promise<string> => {
    const cached = defaultModels.get(credential.accountId);
    if (cached && Date.now() - cached.at < MODEL_CACHE_MS) return cached.model;
    const models = await listCodexModels(credential, { fetch: options.fetch });
    const first = models[0]?.id;
    if (!first) throw new ConnectError("plan_not_eligible", "This ChatGPT plan has no models available to other apps.", { provider: "codex" });
    defaultModels.set(credential.accountId, { model: first, at: Date.now() });
    return first;
  };

  async function* codexStream(userId: string, request: ConnectRequest): AsyncGenerator<ConnectEvent> {
    let credential = (await vault.fresh(userId, "codex")) as CodexCredential;
    let retried = false;
    while (true) {
      const model = request.model ?? (await codexDefaultModel(credential));
      let produced = false;
      try {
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
        credential = (await vault.fresh(userId, "codex", { forceRefresh: true })) as CodexCredential;
      }
    }
  }

  async function* cursorStream(userId: string, request: ConnectRequest): AsyncGenerator<ConnectEvent> {
    const credential = await vault.fresh(userId, "cursor");
    if (credential.provider !== "cursor") throw new ConnectError("invalid_credential", "Stored Cursor sign-in is malformed.");
    yield* streamCursorResponse(credential, request);
  }

  return {
    respond(userId, request) {
      const start = (): AsyncGenerator<ConnectEvent> => {
        if (request.provider === "codex") return codexStream(userId, request);
        if (request.provider === "cursor") return cursorStream(userId, request);
        throw new ConnectError("invalid_request", `Unknown provider: ${String(request.provider)}`);
      };
      let used = false;
      const claim = (): AsyncGenerator<ConnectEvent> => {
        if (used) throw new ConnectError("invalid_request", "A response can be read once.");
        used = true;
        return start();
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
      const credential = await vault.fresh(userId, provider);
      if (credential.provider === "codex") return listCodexModels(credential, { fetch: options.fetch });
      return listCursorModels(credential);
    },
  };
}
