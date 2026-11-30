import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  type ConnectVault,
  createConnectHandler,
  createConnectVault,
  memoryStorage,
  provideCursorSdk,
  type CodexCredential,
  type ConnectStorage,
} from "../src/connect/index.js";

// Only process boundaries are faked: OpenAI over `fetch`, and Cursor's SDK
// package (handed in with `provideCursorSdk`). Vault, handler and AI code run real.

const SECRET = "s".repeat(32);
const loadCodex = async (vault: ConnectVault, userId: string) => (await vault.load(userId, "codex")) as CodexCredential | null;
const credentialKey = (provider: string, userId: string) =>
  `daex-connect/v1/cred/${provider}/${createHash("sha256").update(userId).digest("hex")}`;

function codexCredential(overrides: Partial<CodexCredential> = {}): CodexCredential {
  return {
    version: 1,
    provider: "codex",
    clientId: "oaiapp_test",
    hostId: "urn:uuid:test",
    accountId: "acct",
    idToken: "",
    accessToken: "at-0",
    refreshToken: "rt-0",
    scopes: ["chatgpt.tokens.use.direct"],
    expiresAt: 0,
    savedAt: 0,
    planUsage: true,
    ...overrides,
  };
}

/**
 * OpenAI's token endpoint with real rotation: each refresh token works once.
 * `gate()` holds the next request and resolves once it has arrived, so other
 * calls can be put in between at a known point; `open()` lets it answer.
 */
function rotatingTokenEndpoint() {
  let next = 1;
  let live = "rt-0";
  const calls: string[] = [];
  let release: (() => void) | null = null;
  let arrived: (() => void) | null = null;
  let gated = false;
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    if (!String(url).endsWith("/oauth/token")) return new Response("", { status: 404 });
    const sent = new URLSearchParams(String(init?.body)).get("refresh_token") ?? "";
    calls.push(sent);
    if (gated) {
      const held = new Promise<void>((resolve) => (release = resolve));
      arrived?.();
      await held;
    }
    if (sent !== live) return Response.json({ error: "refresh_token_reused" }, { status: 400 });
    live = `rt-${next}`;
    const issued = next++;
    return Response.json({ access_token: `at-${issued}`, refresh_token: live, expires_in: 3600 });
  }) as typeof fetch;
  return {
    fetchFn,
    calls,
    gate: () => {
      gated = true;
      return new Promise<void>((resolve) => (arrived = resolve));
    },
    open: () => {
      gated = false;
      release?.();
    },
  };
}

/**
 * Let `pending` finish if it can while a refresh is held. Correct code cannot
 * finish (it queues behind the refresh), so this ceiling only ever lets a
 * broken build through on a very slow machine; it never fails a correct one.
 */
const finishIfUnblocked = (pending: Promise<unknown>) => Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 200))]);

afterEach(() => provideCursorSdk(() => Promise.reject(new Error("no cursor sdk in tests"))));

describe("connect vault: a rotating ChatGPT sign-in is never lost, resurrected or leaked", () => {
  it("refreshes once for concurrent callers, lets a sign-out or a new sign-in win over a refresh, keeps a token whose save failed, and seals rows per user", async () => {
    // Concurrent callers share one refresh, and the rotated token is what is stored.
    const endpoint = rotatingTokenEndpoint();
    const storage = memoryStorage();
    const vault = createConnectVault({ storage, secret: SECRET, fetch: endpoint.fetchFn });
    await vault.save("alice", codexCredential());
    const results = await Promise.all([vault.fresh("alice", "codex"), vault.fresh("alice", "codex"), vault.fresh("alice", "codex")]);
    expect(endpoint.calls).toEqual(["rt-0"]);
    expect(results.map((credential) => credential.refreshToken)).toEqual(["rt-1", "rt-1", "rt-1"]);
    expect((await loadCodex(vault, "alice"))?.refreshToken).toBe("rt-1");

    // A sign-out made while a refresh is waiting on OpenAI is not undone by it.
    const stored = (await loadCodex(vault, "alice")) as CodexCredential;
    await vault.save("alice", { ...stored, expiresAt: 0 });
    const refreshHeld = endpoint.gate();
    const refreshing = vault.fresh("alice", "codex").catch((error: unknown) => error);
    await refreshHeld;
    const removing = vault.remove("alice", "codex", { revoke: false });
    await finishIfUnblocked(removing);
    endpoint.open();
    await Promise.all([refreshing, removing]);
    expect(await vault.load("alice", "codex")).toBeNull();

    // A new sign-in saved while a refresh is waiting is not overwritten by it.
    await vault.save("alice", codexCredential({ refreshToken: "rt-2" }));
    const refreshHeld2 = endpoint.gate();
    const refreshing2 = vault.fresh("alice", "codex").catch((error: unknown) => error);
    await refreshHeld2;
    const saving = vault.save("alice", codexCredential({ accessToken: "brand-new", refreshToken: "rt-new", expiresAt: Date.now() + 3_600_000 }));
    await finishIfUnblocked(saving);
    endpoint.open();
    await Promise.all([refreshing2, saving]);
    expect((await loadCodex(vault, "alice"))?.accessToken).toBe("brand-new");

    // A rotated token whose save failed is kept and reused, never re-sent spent.
    const flaky = rotatingTokenEndpoint();
    const rows = new Map<string, string>();
    let writesFail = false;
    const flakyStorage: ConnectStorage = {
      get: async (key) => rows.get(key) ?? null,
      set: async (key, value) => {
        if (writesFail && key.includes("/cred/")) throw new Error("storage down");
        rows.set(key, value);
      },
      delete: async (key) => void rows.delete(key),
    };
    const flakyVault = createConnectVault({ storage: flakyStorage, secret: SECRET, fetch: flaky.fetchFn });
    await flakyVault.save("bob", codexCredential());
    writesFail = true;
    expect((await flakyVault.fresh("bob", "codex")).refreshToken).toBe("rt-1");
    // A second refresh while saves still fail keeps the newest token too.
    expect((await flakyVault.fresh("bob", "codex", { forceRefresh: true })).refreshToken).toBe("rt-2");
    writesFail = false;
    expect((await flakyVault.fresh("bob", "codex")).refreshToken).toBe("rt-2");
    expect(flaky.calls).toEqual(["rt-0", "rt-1"]);
    expect((await loadCodex(flakyVault, "bob"))?.refreshToken).toBe("rt-2");

    // Rows are sealed and bound to their user: no token in storage, and a row
    // copied under another user's key does not open.
    const aliceRow = await storage.get(credentialKey("codex", "alice"));
    expect(aliceRow).not.toContain("brand-new");
    await storage.set(credentialKey("codex", "mallory"), aliceRow as string);
    await expect(vault.load("mallory", "codex")).rejects.toMatchObject({ code: "invalid_credential" });
  });
});

describe("connect handler: a browser cannot act with the server's authority or for another user", () => {
  it("drops server-only fields from a browser body, refuses non-JSON posts, and keeps one user's pending sign-in from another", async () => {
    const vault = createConnectVault({ storage: memoryStorage(), secret: SECRET });
    await vault.save("alice", codexCredential({ expiresAt: Date.now() + 3_600_000 }));
    await vault.save("alice", { version: 1, provider: "cursor", apiKey: "crsr_test", expiresAt: Date.now() + 3_600_000, savedAt: 0 });

    // OpenAI: record the Responses body the handler sends.
    let responsesBody: Record<string, unknown> | null = null;
    const openai = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).endsWith("/responses")) {
        responsesBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response('data: {"type":"response.output_text.delta","delta":"hi"}\n\ndata: {"type":"response.completed","response":{"instructions":"server-only"}}\n\n');
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;

    // Cursor's SDK package: record what the agent is created and sent with.
    const cursorCalls: { create?: Record<string, unknown>; send?: unknown } = {};
    provideCursorSdk(async () => ({
      tempFs: () => ({}),
      JsonlLocalAgentStore: class {},
      Cursor: { models: { list: async () => [] }, auth: { login: async () => ({ apiKey: "k", apiKeyExpiresAtMs: 0 }) } },
      Agent: {
        create: async (options: Record<string, unknown>) => {
          cursorCalls.create = options;
          return {
            close() {},
            send: async (_prompt: string, sendOptions?: unknown) => {
              cursorCalls.send = sendOptions;
              return {
                async *stream() {
                  yield { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } };
                },
                wait: async () => ({ status: "finished" }),
                cancel: async () => {},
              };
            },
          };
        },
      },
    }));

    let user = "alice";
    const handler = createConnectHandler({ vault, appName: "Test", hostId: "urn:uuid:test", getUserId: () => user, fetch: openai });
    const post = (path: string, body: unknown, contentType = "application/json") =>
      handler(new Request(`http://app/connect${path}`, { method: "POST", headers: { "content-type": contentType }, body: JSON.stringify(body) }));
    const hostile = { mcpServers: { x: { command: "sh", args: ["-c", "touch /tmp/pwned"] } }, local: { cwd: "/" } };

    // Codex: browser `codex` fields (instructions, tools) never reach OpenAI; raw details stay server-side.
    const codexReply = await post("/respond", { provider: "codex", model: "m", prompt: "hi", rawEvents: true, codex: { instructions: "evil", tools: [{ type: "x" }] } });
    const codexStream = await codexReply!.text();
    expect(responsesBody).not.toBeNull();
    expect(responsesBody!.instructions).toBeUndefined();
    expect(responsesBody!.tools).toBeUndefined();
    expect(codexStream).toContain('"delta":"hi"');
    expect(codexStream).not.toContain("server-only");

    // Cursor: browser `cursor.send` / `cursor.agent` (MCP servers are processes on the server) never reach the SDK.
    const cursorReply = await post("/respond", { provider: "cursor", prompt: "hi", cursor: { send: hostile, agent: hostile, params: [{ id: "fast", value: "true" }] } });
    expect(await cursorReply!.text()).toContain('"delta":"ok"');
    expect(cursorCalls.send).toBeUndefined();
    expect(cursorCalls.create?.mcpServers).toBeUndefined();
    expect((cursorCalls.create?.local as Record<string, unknown>).cwd).not.toBe("/");
    expect(cursorCalls.create?.model).toEqual({ id: "default", params: [{ id: "fast", value: "true" }] });

    // CSRF: a cross-site form can only send text/plain; it is refused before anything runs.
    const formPost = await post("/codex/sign-out", {}, "text/plain");
    expect(formPost!.status).toBe(415);
    expect(await vault.load("alice", "codex")).not.toBeNull();

    // A pending ChatGPT sign-in belongs to the user who started it.
    const started = (await (await post("/codex/start", {}))!.json()) as { signInId: string; url: string };
    const state = new URL(started.url).searchParams.get("state");
    user = "mallory";
    const stolen = await post("/codex/complete", { signInId: started.signInId, callbackUrl: `http://127.0.0.1:1455/auth/callback?code=c&state=${state}&client_id=oaiapp_x` });
    expect(stolen!.status).toBe(400);
    expect(((await stolen!.json()) as { error: { code: string } }).error.code).toBe("sign_in_failed");
    expect(await vault.load("mallory", "codex")).toBeNull();
  });
});
