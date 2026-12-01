/**
 * Cursor through Cursor's own SDK (`@cursor/sdk`, an optional peer dependency).
 *
 * - Sign-in: `Cursor.auth.login()` shows a link, waits while the user signs in
 *   in any browser, then mints a named user API key (90 days) that "bills to
 *   that user's plan". No loopback, so it runs on a server for a web sign-in:
 *   send the link to the page, keep waiting on the server.
 * - Use: a local Cursor agent created with that key, on an in-memory file tree
 *   (`tempFs()`), so nothing on the host (files, shell, git) reaches it. Its
 *   streamed assistant text is the reply.
 */

import { cancelledError, ConnectError } from "./errors.js";
import { isCursorUsable } from "./credentials.js";
import { connectProvider, requestMessages } from "./providers.js";
import type { ConnectEvent, ConnectMessage, ConnectModel, ConnectRequest, CursorCredential } from "./types.js";
import { sha256Hex } from "./webCrypto.js";

type CursorRun = {
  stream(): AsyncGenerator<unknown, void>;
  wait(): Promise<{ status?: string; result?: string; error?: { message?: string; code?: string }; usage?: unknown }>;
  cancel(): Promise<void>;
};
type CursorAgent = { send(message: string, options?: Record<string, unknown>): Promise<CursorRun>; close(): void };
type CursorSdk = {
  Agent: { create(options: Record<string, unknown>): Promise<CursorAgent> };
  Cursor: {
    auth: {
      login(options: Record<string, unknown>): Promise<{ apiKey: string; email?: string; apiKeyExpiresAtMs: number }>;
    };
    models: { list(options: { apiKey: string }): Promise<CursorCatalogRow[]> };
  };
  tempFs(files?: Record<string, string>): unknown;
  JsonlLocalAgentStore: new (rootDir: string) => unknown;
};

type CursorCatalogRow = {
  id: string;
  displayName?: string;
  aliases?: string[];
  parameters?: Array<{ id: string; values: Array<{ value: string }> }>;
};

let sdkPromise: Promise<CursorSdk> | null = null;
let sdkLoader: (() => Promise<unknown>) | null = null;

/**
 * Hand this module `@cursor/sdk` yourself: `provideCursorSdk(() => import("@cursor/sdk"))`.
 * Needed when a bundler (Next.js, a serverless build) must see the import to
 * ship it, or when `@cursor/sdk` is not resolvable from this package's folder.
 * Without it, the module is imported by name on first use.
 */
export function provideCursorSdk(loader: () => Promise<unknown>): void {
  sdkLoader = loader;
  sdkPromise = null;
}

async function loadCursorSdk(): Promise<CursorSdk> {
  if (!sdkPromise) {
    // A variable specifier keeps bundlers from pulling the optional peer in.
    const specifier = "@cursor/sdk";
    const load = sdkLoader ?? (() => import(specifier));
    sdkPromise = (load() as Promise<CursorSdk>).catch((cause: unknown) => {
      sdkPromise = null;
      throw new ConnectError("provider_sdk_missing", "Install @cursor/sdk to use Cursor: npm install @cursor/sdk", {
        provider: "cursor",
        cause,
      });
    });
  }
  return sdkPromise;
}

function mapCursorError(error: unknown): ConnectError {
  if (error instanceof ConnectError) return error;
  const name = typeof error === "object" && error !== null && "name" in error ? String((error as { name: unknown }).name) : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "AuthenticationError") {
    return new ConnectError("sign_in_required", "Cursor did not accept this sign-in. Sign in again.", { provider: "cursor", cause: error });
  }
  if (name === "RateLimitError") {
    return new ConnectError("usage_limit", "The Cursor plan's limit is reached for now.", {
      provider: "cursor",
      retryable: true,
      manageUrl: connectProvider("cursor").manageUrl,
      cause: error,
    });
  }
  if (name === "NetworkError") {
    return new ConnectError("provider_unavailable", "Could not reach Cursor.", { provider: "cursor", retryable: true, cause: error });
  }
  return new ConnectError("provider_error", `Cursor failed: ${message}`, { provider: "cursor", cause: error });
}

export type CursorSignInOptions = {
  /** The name of the minted key on the user's Cursor API-keys page. */
  appName: string;
  /** Called with the link the user must open. Always called before waiting. */
  onLoginUrl: (url: string) => void;
  /** Opens a browser on this machine. Leave unset on a server. */
  openBrowser?: (url: string) => void | Promise<void>;
  /** Key lifetime in ms. Cursor's default is 90 days. */
  keyTtlMs?: number;
  signal?: AbortSignal;
};

/** Run Cursor's sign-in. Resolves once the user finished in the browser. */
export async function signInWithCursor(options: CursorSignInOptions): Promise<CursorCredential> {
  const appName = options.appName?.trim();
  if (!appName) throw new ConnectError("invalid_request", "appName is required.", { provider: "cursor" });
  const sdk = await loadCursorSdk();
  try {
    const result = await sdk.Cursor.auth.login({
      apiKeyName: appName,
      // Never write ~/.cursor/sdk/auth.json: the key belongs to the caller's store.
      store: null,
      openBrowser: options.openBrowser ?? false,
      onLoginUrl: options.onLoginUrl,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.keyTtlMs ? { apiKeyTtlMs: options.keyTtlMs } : {}),
    });
    return {
      version: 1,
      provider: "cursor",
      apiKey: result.apiKey,
      ...(result.email ? { email: result.email } : {}),
      expiresAt: result.apiKeyExpiresAtMs,
      savedAt: Date.now(),
    };
  } catch (error) {
    if (options.signal?.aborted) {
      throw new ConnectError("sign_in_cancelled", "The sign-in was cancelled.", { provider: "cursor", cause: error });
    }
    const mapped = mapCursorError(error);
    if (mapped.code === "sign_in_required") {
      throw new ConnectError("sign_in_failed", "Cursor's sign-in did not finish.", { provider: "cursor", cause: error });
    }
    throw mapped;
  }
}

function usableKey(credential: CursorCredential): string {
  if (!isCursorUsable(credential)) {
    throw new ConnectError("sign_in_required", "The Cursor sign-in ended. Sign in again.", { provider: "cursor" });
  }
  return credential.apiKey;
}

export async function listCursorModels(credential: CursorCredential): Promise<ConnectModel[]> {
  const apiKey = usableKey(credential);
  const sdk = await loadCursorSdk();
  try {
    const rows = await cursorCatalog(sdk, apiKey);
    return rows.map((row) => ({ id: row.id, name: row.displayName || row.id, raw: row }));
  } catch (error) {
    throw mapCursorError(error);
  }
}

/** Cursor's own router ("Auto"): first in the catalog, and it has no tier to bill wrong. */
const CURSOR_DEFAULT_MODEL = "default";
const CATALOG_CACHE_MS = 10 * 60 * 1000;
const CATALOG_CACHE_MAX = 500;
/** Keyed by a hash of the key (no secret kept in memory), expired on write, capped. */
const catalogCache = new Map<string, { rows: CursorCatalogRow[]; at: number }>();

async function cursorCatalog(sdk: CursorSdk, apiKey: string): Promise<CursorCatalogRow[]> {
  const cacheKey = await sha256Hex(apiKey);
  const now = Date.now();
  const cached = catalogCache.get(cacheKey);
  if (cached && now - cached.at < CATALOG_CACHE_MS) return cached.rows;
  const rows = await sdk.Cursor.models.list({ apiKey });
  for (const [key, entry] of catalogCache) {
    if (now - entry.at >= CATALOG_CACHE_MS) catalogCache.delete(key);
  }
  while (catalogCache.size >= CATALOG_CACHE_MAX) {
    const oldest = catalogCache.keys().next().value;
    if (oldest === undefined) break;
    catalogCache.delete(oldest);
  }
  catalogCache.set(cacheKey, { rows, at: now });
  return rows;
}

const EFFORT_PARAMETER_IDS = ["reasoning_effort", "effort"];

/**
 * The model selection a local agent needs (it refuses to run without one).
 * - No model asked: Cursor's "Auto".
 * - A model with a `fast` option gets `fast: false`: Cursor's catalog defaults
 *   some (Composer 2.5, Grok) to Fast at several times the price.
 * - `effort` goes to the model's own effort parameter, when it has one.
 * - The caller's `params` are applied last, so they win (including fast: true).
 */
async function cursorModelSelection(
  sdk: CursorSdk,
  apiKey: string,
  request: Pick<ConnectRequest, "model" | "effort" | "cursor">,
): Promise<{ id: string; params?: Array<{ id: string; value: string }> }> {
  const wanted = request.model?.trim();
  const custom = request.cursor?.params ?? [];
  const isAuto = !wanted || wanted === CURSOR_DEFAULT_MODEL || wanted === "auto";
  let rows: CursorCatalogRow[] = [];
  if (!isAuto) {
    try {
      rows = await cursorCatalog(sdk, apiKey);
    } catch (cause) {
      // A refused key or a used-up plan is the answer itself: pass it on.
      const mapped = mapCursorError(cause);
      if (mapped.code === "sign_in_required" || mapped.code === "usage_limit") throw mapped;
      // Without the catalog the model's tier is unknown, and Cursor's default
      // can be Fast at several times the price. Only a caller who chose `fast`
      // may go ahead.
      if (!custom.some((param) => param.id === "fast")) {
        throw new ConnectError("provider_unavailable", "Cursor's model list is unavailable, so the standard tier can't be confirmed. Try again shortly.", {
          provider: "cursor",
          retryable: true,
          cause,
        });
      }
    }
  }
  const row = isAuto ? undefined : rows.find((entry) => entry.id === wanted || entry.aliases?.includes(wanted ?? ""));
  const params = new Map<string, string>();
  if (row?.parameters?.find((parameter) => parameter.id === "fast")?.values.some((entry) => entry.value === "false")) {
    params.set("fast", "false");
  }
  if (request.effort && row) {
    const effortParameter = row.parameters?.find((parameter) => EFFORT_PARAMETER_IDS.includes(parameter.id));
    if (effortParameter) params.set(effortParameter.id, request.effort);
  }
  for (const param of custom) params.set(param.id, param.value);
  const id = isAuto ? CURSOR_DEFAULT_MODEL : row?.id ?? (wanted as string);
  return params.size > 0 ? { id, params: [...params].map(([key, value]) => ({ id: key, value })) } : { id };
}

function formatInstruction(format: ConnectRequest["responseFormat"]): string | undefined {
  if (!format || format.type === "text") return undefined;
  if (format.type === "json_object") return "Reply with one JSON object and nothing else.";
  return `Reply with one JSON value that matches this JSON Schema, and nothing else:\n${JSON.stringify(format.schema)}`;
}

/**
 * A private folder for one run. Cursor keeps each local run's transcript and
 * agent store under `~/.cursor/projects/<folder named after cwd>/`; with a
 * throwaway cwd and the store inside it, both are deleted when the run ends,
 * so no user's conversation stays on the server's disk.
 */
async function runFolder(sdk: CursorSdk): Promise<{ cwd: string; store: unknown; remove(): Promise<void> }> {
  const [{ mkdtemp, readdir, rm }, os, path] = await Promise.all([
    import("node:fs/promises"),
    import("node:os"),
    import("node:path"),
  ]);
  const cwd = await mkdtemp(path.join(os.tmpdir(), "daexconnect"));
  const tag = path.basename(cwd);
  const store = new sdk.JsonlLocalAgentStore(path.join(cwd, "store"));
  return {
    cwd,
    store,
    async remove() {
      // Retries cover files Cursor still holds open (Windows refuses to delete
      // those); a second pass catches what it flushes just after closing.
      const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };
      const sweep = async () => {
        await rm(cwd, options).catch(() => undefined);
        const projectRoots = [
          process.env.CURSOR_CONFIG_DIR ? path.join(process.env.CURSOR_CONFIG_DIR, "projects") : null,
          path.join(os.homedir(), ".cursor", "projects"),
        ].filter((root): root is string => Boolean(root));
        for (const root of projectRoots) {
          const entries = await readdir(root).catch(() => [] as string[]);
          for (const entry of entries) {
            if (entry.endsWith(tag)) await rm(path.join(root, entry), options).catch(() => undefined);
          }
        }
      };
      await sweep();
      setTimeout(() => void sweep(), 3000).unref?.();
    },
  };
}

/** Cursor's agent takes one message: fold the system text and history into it. */
function cursorPrompt(instructions: string | undefined, messages: ConnectMessage[]): string {
  const last = messages[messages.length - 1];
  const history = messages.slice(0, -1);
  const parts: string[] = [];
  if (instructions) parts.push(`<instructions>\n${instructions}\n</instructions>`);
  if (history.length > 0) {
    parts.push(
      `<conversation>\n${history.map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`).join("\n\n")}\n</conversation>`,
    );
  }
  parts.push(last?.content ?? "");
  return parts.join("\n\n");
}

function assistantText(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  const record = message as { type?: unknown; message?: { content?: unknown } };
  if (record.type !== "assistant" || !Array.isArray(record.message?.content)) return "";
  return record.message.content
    .map((block) => (typeof block === "object" && block !== null && (block as { type?: unknown }).type === "text" ? String((block as { text?: unknown }).text ?? "") : ""))
    .join("");
}

/** Stream a reply from a Cursor agent on the user's plan. */
export async function* streamCursorResponse(credential: CursorCredential, request: ConnectRequest): AsyncGenerator<ConnectEvent> {
  const apiKey = usableKey(credential);
  const messages = requestMessages(request);
  const sdk = await loadCursorSdk();
  let agent: CursorAgent | null = null;
  let run: CursorRun | null = null;
  let folder: Awaited<ReturnType<typeof runFolder>> | null = null;
  const onAbort = () => {
    void run?.cancel().catch(() => undefined);
  };
  request.signal?.addEventListener("abort", onAbort, { once: true });
  const stopIfCancelled = () => {
    if (request.signal?.aborted) throw cancelledError("cursor");
  };
  try {
    stopIfCancelled();
    const model = await cursorModelSelection(sdk, apiKey, request);
    stopIfCancelled();
    folder = await runFolder(sdk);
    const custom = request.cursor?.agent ?? {};
    const customLocal = typeof custom.local === "object" && custom.local !== null ? (custom.local as Record<string, unknown>) : {};
    agent = await sdk.Agent.create({
      apiKey,
      model,
      ...custom,
      // The caller's local options win too; the private folder is only the default.
      local: { fs: sdk.tempFs(), cwd: folder.cwd, store: folder.store, ...customLocal },
    });
    const instructions = [request.instructions, formatInstruction(request.responseFormat)].filter(Boolean).join("\n\n") || undefined;
    run = await agent.send(cursorPrompt(instructions, messages), request.cursor?.send);
    // An abort while the run was starting had nothing to cancel yet.
    if (request.signal?.aborted) {
      await run.cancel().catch(() => undefined);
      stopIfCancelled();
    }
    let text = "";
    for await (const message of run.stream()) {
      if (request.rawEvents) yield { type: "raw", provider: "cursor", event: message };
      const delta = assistantText(message);
      if (delta) {
        text += delta;
        yield { type: "text", delta };
      }
    }
    const result = await run.wait();
    // RunResultStatus is "finished" | "error" | "cancelled".
    if (result.status && result.status !== "finished") {
      if (result.status === "cancelled" || request.signal?.aborted) throw cancelledError("cursor");
      throw new ConnectError("provider_error", `Cursor's run ended as ${result.status}${result.error?.message ? `: ${result.error.message}` : ""}.`, {
        provider: "cursor",
        ...(result.error?.code ? { providerCode: result.error.code } : {}),
      });
    }
    yield {
      type: "done",
      text: text || result.result || "",
      model: model.id,
      ...(result.usage === undefined ? {} : { usage: result.usage }),
      response: result,
    };
  } catch (error) {
    if (request.signal?.aborted) throw cancelledError("cursor");
    throw mapCursorError(error);
  } finally {
    request.signal?.removeEventListener("abort", onAbort);
    agent?.close();
    await folder?.remove();
  }
}
