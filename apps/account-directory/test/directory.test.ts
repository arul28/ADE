import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyCallerToken } from "../src/callerToken";
import { handleRequest, machineRemovalStatusMessage, type Env } from "../src/directory";
import worker from "../src/index";
import { handleCloudRequest } from "../src/cloud/routes";
import { runMachineGrantRevokes } from "../src/machineGrants";
import { sqliteD1 } from "./sqliteD1";
import {
  activityRelayStub,
  completeDeviceLogin,
  DIRECTORY_AUTH_SECRET,
  deviceConfirmationRequest,
  FakeD1Database,
  ISSUER,
  makeEnv,
  mintFreshAuthToken,
  mintToken,
  OAUTH_CLIENT_ID,
  register,
  registerBody,
  registrationWithRelayRetention,
  RELAY_URL,
  request,
} from "./helpers";

describe("Clerk JWKS authentication", () => {
  it("extracts sub from a valid OAuth token whose aud is the Clerk client id", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_oauth", audience: OAUTH_CLIENT_ID, azp: OAUTH_CLIENT_ID });

    await expect(verifyCallerToken(token, env)).resolves.toBe("user_oauth");
  });

  it("accepts native session tokens with no aud even when azp is origin-based", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_native", azp: "https://desktop.ade.dev" });

    await expect(verifyCallerToken(token, env)).resolves.toBe("user_native");
  });

  it("accepts an OAuth token authorized to the Clerk client through azp", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_oauth", audience: "clerk-api", azp: OAUTH_CLIENT_ID });

    await expect(verifyCallerToken(token, env)).resolves.toBe("user_oauth");
  });

  it.each([
    ["wrong issuer", { issuer: "https://wrong-issuer.test" }, "invalid issuer"],
    ["expired", { expired: true }, "token expired"],
    ["bad signature", { useBadKey: true }, "invalid token"],
    ["missing sub", { sub: null }, "missing token subject"],
    ["unapproved audience", { audience: "different-client", azp: "different-client" }, "invalid audience"],
  ] as const)("returns a classified 401 for %s", async (_label, tokenArgs, expectedError) => {
    const env = makeEnv();
    const token = await mintToken(tokenArgs);

    const response = await handleRequest(request("GET", "/account/machines", token), env);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: expectedError });
  });

  it("returns 401 when the bearer token is absent", async () => {
    const response = await handleRequest(request("GET", "/account/machines"), makeEnv());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "missing bearer token" });
  });

  it.each([
    "CLERK_JWKS_URL",
    "CLERK_ISSUER",
    "CLERK_OAUTH_CLIENT_ID",
  ] as const)("returns 503 when %s is not configured", async (key) => {
    const env = makeEnv();
    delete env[key];

    const response = await handleRequest(
      request("GET", "/account/machines", "opaque-bearer"),
      env,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "authentication unavailable" });
  });
});

describe("machine directory", () => {
  it("serves an unauthenticated health check", async () => {
    const response = await handleRequest(request("GET", "/health"), makeEnv());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("allows only the configured hosted origin to preflight and read the directory", async () => {
    const env = makeEnv({ WEB_CLIENT_ORIGIN: "https://app.ade.dev" });
    const token = await mintToken();
    const preflight = await handleRequest(new Request("https://directory.test/account/machines", {
      method: "OPTIONS",
      headers: {
        origin: "https://app.ade.dev",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    }), env);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.ade.dev");
    expect(preflight.headers.get("access-control-allow-headers")).toBe(
      "authorization, x-ade-correlation-id, if-none-match",
    );
    expect(preflight.headers.get("x-ade-correlation-id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );

    const deletePreflight = await handleRequest(new Request(
      "https://directory.test/account/machines/machine-a",
      {
        method: "OPTIONS",
        headers: {
          origin: "https://app.ade.dev",
          "access-control-request-method": "DELETE",
          "access-control-request-headers": "authorization, x-ade-correlation-id",
        },
      },
    ), env);
    expect(deletePreflight.status).toBe(204);
    expect(deletePreflight.headers.get("access-control-allow-methods")).toBe(
      "DELETE, OPTIONS",
    );

    const allowed = await handleRequest(new Request("https://directory.test/account/machines", {
      headers: { origin: "https://app.ade.dev", authorization: `Bearer ${token}` },
    }), env);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.ade.dev");
    expect(allowed.headers.get("access-control-expose-headers")).toBe(
      "Server-Timing, X-ADE-Correlation-ID, ETag",
    );

    const hostilePreflight = await handleRequest(new Request("https://directory.test/account/machines", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    }), env);
    expect(hostilePreflight.status).toBe(403);
    const hostileRead = await handleRequest(new Request("https://directory.test/account/machines", {
      headers: { origin: "https://evil.example", authorization: `Bearer ${token}` },
    }), env);
    expect(hostileRead.status).toBe(403);
    expect(hostileRead.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("upserts registration heartbeats and isolates rows by Clerk sub", async () => {
    const env = makeEnv();
    const firstToken = await mintToken({ sub: "user_1" });
    const secondToken = await mintToken({ sub: "user_2" });
    const now = Date.now();
    const dateNow = vi.spyOn(Date, "now");
    dateNow.mockReturnValue(now - 5_000);

    const first = await register(env, firstToken, "machine-a", [{ kind: "lan", host: "old.local", port: 8787 }]);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(expect.objectContaining({
      machineKey: "machine-a",
      lastSeenAt: now - 5_000,
      createdAt: now - 5_000,
      reachableEndpoints: [{ kind: "lan", host: "old.local", port: 8787 }],
    }));

    dateNow.mockReturnValue(now);
    const second = await register(env, firstToken, "machine-a", [{ kind: "relay", url: "wss://relay.test/machine-a" }]);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(expect.objectContaining({
      machineKey: "machine-a",
      lastSeenAt: now,
      createdAt: now - 5_000,
      reachableEndpoints: [{ kind: "relay", url: "wss://relay.test/machine-a" }],
    }));
    expect(env.DB.rows).toHaveLength(1);

    const otherUserList = await handleRequest(request("GET", "/account/machines", secondToken), env);
    expect(await otherUserList.json()).toEqual({ machines: [], forgotten: [] });
  });

  it.each([
    ["spaces around it", "  Studio Mac  ", "Studio Mac"],
    ["control and bidi characters in it", "Studio\u202e\u0007\n Mac", "Studio Mac"],
    ["an emoji joined with a zero-width joiner (kept)", "Studio Mac \u{1F469}\u200D\u{1F4BB}", "Studio Mac \u{1F469}\u200D\u{1F4BB}"],
    ["nothing but joiners (no name left, so none)", "\u200D \u200C\u200D", null],
  ])("renames an owned machine with customName (%s cleaned) and prefers it over the reported hostname", async (_label, customName, expected) => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");

    const renamed = await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      token,
      { customName },
    ), env);

    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual(expect.objectContaining({
      machineKey: "machine-a",
      name: "Machine machine-a",
      customName: expected,
      online: true,
    }));

    const listed = await handleRequest(request("GET", "/account/machines", token), env);
    expect(await listed.json()).toEqual({
      machines: [
        expect.objectContaining({
          machineKey: "machine-a",
          name: "Machine machine-a",
          customName: expected,
        }),
      ],
      forgotten: [],
    });
  });

  it("does not clobber customName when registration heartbeats report a new hostname", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      token,
      { customName: "Build Mac" },
    ), env);

    const heartbeatBody = registerBody("machine-a");
    heartbeatBody.name = "Renamed Hostname";
    const heartbeat = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      heartbeatBody,
    ), env);

    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toEqual(expect.objectContaining({
      name: "Renamed Hostname",
      customName: "Build Mac",
    }));
  });

  it("rejects invalid or cross-account machine renames and allows clearing a customName", async () => {
    const env = makeEnv();
    const ownerToken = await mintToken({ sub: "user_1" });
    const otherToken = await mintToken({ sub: "user_2" });
    await register(env, ownerToken, "machine-a");

    const missing = await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      otherToken,
      { customName: "Stolen" },
    ), env);
    expect(missing.status).toBe(404);

    const invalid = await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      ownerToken,
      { customName: "x".repeat(81) },
    ), env);
    expect(invalid.status).toBe(400);

    await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      ownerToken,
      { customName: "Studio" },
    ), env);
    const cleared = await handleRequest(request(
      "PATCH",
      "/account/machines/machine-a",
      ownerToken,
      { customName: null },
    ), env);
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual(expect.objectContaining({ customName: null }));
  });

  it("echoes safe correlation ids in responses and structured logs", async () => {
    const env = makeEnv();
    const token = await mintToken();
    const correlationId = "123e4567-e89b-42d3-a456-426614174000";
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const response = await handleRequest(new Request(
      "https://directory.test/account/machines?ignored=secret",
      {
        headers: {
          authorization: `Bearer ${token}`,
          "x-ade-correlation-id": correlationId.toUpperCase(),
        },
      },
    ), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("x-ade-correlation-id")).toBe(correlationId);
    const lifecycle = log.mock.calls
      .map(([line]) => String(line))
      .find((line) => line.includes('"kind":"request_completed"'));
    expect(lifecycle).toBeDefined();
    expect(JSON.parse(lifecycle ?? "{}")).toMatchObject({
      svc: "ade-account-directory",
      kind: "request_completed",
      correlationId,
      route: "list",
      method: "GET",
      status: 200,
      outcome: "ok",
    });
    expect(lifecycle).not.toContain(token);
    expect(lifecycle).not.toContain("ignored=secret");
    log.mockRestore();
  });

  it("replaces invalid correlation ids instead of reflecting them", async () => {
    const token = await mintToken();
    const response = await handleRequest(new Request(
      "https://directory.test/account/machines",
      {
        headers: {
          authorization: `Bearer ${token}`,
          "x-ade-correlation-id": "unsafe-value",
        },
      },
    ), makeEnv());

    expect(response.status).toBe(200);
    expect(response.headers.get("x-ade-correlation-id")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(response.headers.get("x-ade-correlation-id")).not.toBe("unsafe-value");
  });

  it("retains the authenticated machine's verified Relay route during a transient health dip", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    const relayEndpoint = { kind: "relay", url: "wss://relay.test/machine-a" };
    await register(env, token, "machine-a", [
      { kind: "lan", host: "old.local", port: 8787 },
      relayEndpoint,
    ]);

    const transient = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      registrationWithRelayRetention("machine-a", [
        { kind: "lan", host: "new.local", port: 8787 },
      ]),
    ), env);

    expect(transient.status).toBe(200);
    expect(await transient.json()).toEqual(expect.objectContaining({
      machineKey: "machine-a",
      reachableEndpoints: [
        { kind: "lan", host: "new.local", port: 8787 },
        relayEndpoint,
      ],
    }));
  });

  it("never retains Relay routes across owners, deletion, or an authoritative replacement", async () => {
    const env = makeEnv();
    const firstToken = await mintToken({ sub: "user_1" });
    const secondToken = await mintToken({ sub: "user_2" });
    const relayEndpoint = { kind: "relay", url: "wss://relay.test/shared-machine" };
    await register(env, firstToken, "shared-machine", [relayEndpoint]);

    const otherOwner = await handleRequest(request(
      "POST",
      "/account/machines/register",
      secondToken,
      registrationWithRelayRetention("shared-machine", [
        { kind: "lan", host: "second.local", port: 8787 },
      ]),
    ), env);
    expect(await otherOwner.json()).toEqual(expect.objectContaining({
      reachableEndpoints: [{ kind: "lan", host: "second.local", port: 8787 }],
    }));

    const authoritative = await register(env, firstToken, "shared-machine", [
      { kind: "lan", host: "first.local", port: 8787 },
    ]);
    expect(await authoritative.json()).toEqual(expect.objectContaining({
      reachableEndpoints: [{ kind: "lan", host: "first.local", port: 8787 }],
    }));

    const relay = activityRelayStub();
    await handleRequest(request(
      "DELETE",
      "/account/machines/shared-machine",
      firstToken,
    ), env, relay.options);
    // Re-adding a removed machine is a deliberate pairing, not a heartbeat, and
    // it needs a freshly proven sign-in on top of the `pairing` flag.
    const afterDelete = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintFreshAuthToken("user_1"),
      {
        ...registrationWithRelayRetention("shared-machine", [
          { kind: "lan", host: "after-delete.local", port: 8787 },
        ]),
        pairing: true,
      },
    ), env, relay.options);
    expect(await afterDelete.json()).toEqual(expect.objectContaining({
      reachableEndpoints: [{ kind: "lan", host: "after-delete.local", port: 8787 }],
    }));
  });

  it("rejects a non-boolean Relay-retention instruction", async () => {
    const env = makeEnv();
    const token = await mintToken();
    const response = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      {
        ...registerBody("machine-a"),
        retainRelayEndpoints: "yes",
      },
    ), env);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid request body" });
  });

  it("stores and lists a bounded Ed25519 machine public key", async () => {
    const env = makeEnv();
    const token = await mintToken();
    const pubkey = `ed25519:${Buffer.alloc(32, 4).toString("base64")}`;
    const registered = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      { ...registerBody("machine-keyed"), pubkey },
    ), env);
    expect(registered.status).toBe(200);
    expect(await registered.json()).toEqual(expect.objectContaining({ pubkey }));

    const listed = await handleRequest(
      request("GET", "/account/machines", token),
      env,
    );
    expect(await listed.json()).toMatchObject({
      machines: [expect.objectContaining({ pubkey })],
    });

    const oversized = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      { ...registerBody("machine-oversized-key"), pubkey: "x".repeat(129) },
    ), env);
    expect(oversized.status).toBe(400);
    expect(await oversized.json()).toEqual({ error: "invalid request body" });
  });

  it("returns online and offline machines, online first and newest first", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    const now = Date.now();
    const dateNow = vi.spyOn(Date, "now");

    dateNow.mockReturnValue(now - 200_000);
    await register(env, token, "offline");
    dateNow.mockReturnValue(now - 70_000);
    await register(env, token, "online-old");
    dateNow.mockReturnValue(now - 10_000);
    await register(env, token, "online-new");
    dateNow.mockReturnValue(now);

    const response = await handleRequest(request("GET", "/account/machines", token), env);
    const body = await response.json() as { machines: Array<Record<string, unknown>> };

    expect(response.status).toBe(200);
    expect(body.machines.map((machine) => machine.machineKey)).toEqual(["online-new", "online-old", "offline"]);
    expect(body.machines.map((machine) => machine.online)).toEqual([true, true, false]);
    expect(body.machines[2]).toEqual(expect.objectContaining({
      lastSeenAt: now - 200_000,
      reachableEndpoints: [{ kind: "lan", host: "mac.local", port: 8787 }],
    }));
    expect(response.headers.get("server-timing")).toMatch(
      /^auth;dur=\d+\.\d{2}, db;dur=\d+\.\d{2}$/,
    );
  });

  it("returns only the 500 most recently seen machines", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    env.DB.rows = Array.from({ length: 501 }, (_, index) => ({
      user_id: "user_1",
      machine_key: `machine-${index}`,
      device_id: `device-${index}`,
      hardware_id: null,
      name: `Machine ${index}`,
      custom_name: null,
      platform: "macOS",
      device_type: "desktop",
      pubkey: null,
      reachable_endpoints: "[]",
      power: null,
      sleep_state: null,
      sleep_state_at: null,
      channel: null,
      ade_home: null,
      last_seen_at: index,
      created_at: index,
    }));

    const response = await handleRequest(request("GET", "/account/machines", token), env);
    const body = await response.json() as { machines: Array<{ machineKey: string }> };

    expect(body.machines).toHaveLength(500);
    expect(body.machines[0]?.machineKey).toBe("machine-500");
    expect(body.machines[499]?.machineKey).toBe("machine-1");
  });

  it("honors an environment override for the online window", async () => {
    const env = makeEnv({ ONLINE_WINDOW_MS: "5000" });
    const token = await mintToken();
    const now = Date.now();
    const dateNow = vi.spyOn(Date, "now");
    dateNow.mockReturnValue(now - 10_000);
    await register(env, token, "machine-a");
    dateNow.mockReturnValue(now);

    const response = await handleRequest(request("GET", "/account/machines", token), env);
    const body = await response.json() as { machines: Array<{ online: boolean }> };
    expect(body.machines[0]?.online).toBe(false);
  });

  it("purges the removed machine's Activity through the relay with the caller's token", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();

    const deleted = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );

    expect(deleted.status).toBe(200);
    expect(relay.calls).toEqual([{
      url: `${RELAY_URL}/attention/account/machines/machine-a?signOut=1`,
      method: "DELETE",
      authorization: `Bearer ${token}`,
      directoryAuth: DIRECTORY_AUTH_SECRET,
    }]);
    expect(env.DB.revocations).toEqual([expect.objectContaining({
      user_id: "user_1",
      machine_key: "machine-a",
      device_id: "device-machine-a",
    })]);
  });

  it("never follows a relay redirect with the caller's token on it", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const redirectModes: Array<RequestRedirect | undefined> = [];
    const relay = activityRelayStub((_url, init) => {
      redirectModes.push(init?.redirect);
      return new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example/steal" },
      });
    });

    const deleted = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );

    // One call to the relay, no second hop, and the removal reports the relay
    // as failed rather than as done.
    // The stub never follows a redirect itself, so the mode is what proves
    // the real runtime will not follow one either.
    expect(redirectModes).toEqual(["manual"]);
    expect(relay.calls.map((call) => call.url)).toEqual([`${RELAY_URL}/attention/account/machines/machine-a?signOut=1`]);
    expect(deleted.status).not.toBe(200);
  });

  it("reports a failed Activity purge instead of a clean removal", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub(() => new Response("boom", { status: 500 }));

    const deleted = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );

    expect(deleted.status).toBe(502);
    expect(await deleted.json()).toMatchObject({
      ok: false,
      code: "activity_purge_failed",
      machineRemoved: true,
      activityPurged: false,
    });
    // Retried once before giving up, and the removal itself still stuck.
    expect(relay.calls).toHaveLength(2);
    expect(env.DB.rows).toHaveLength(0);
    expect(env.DB.revocations).toHaveLength(1);
  });

  it("calls the relay through the ACTIVITY_RELAY binding, and fails without one", async () => {
    const token = await mintToken({ sub: "user_1" });
    const publicFetch = vi.spyOn(globalThis, "fetch");

    const bound = activityRelayStub();
    const withBinding = makeEnv({ ACTIVITY_RELAY: { fetch: bound.options.activityRelay.fetchImpl } });
    await register(withBinding, token, "machine-a");
    const removed = await handleRequest(request("DELETE", "/account/machines/machine-a", token), withBinding);
    expect(removed.status).toBe(200);
    expect(bound.calls.map((call) => call.url)).toEqual([`${RELAY_URL}/attention/account/machines/machine-a?signOut=1`]);

    // No binding: no public-URL fallback (workers.dev refuses it with 1042).
    const unbound = makeEnv();
    await register(unbound, token, "machine-b");
    const refused = await handleRequest(request("DELETE", "/account/machines/machine-b", token), unbound);
    expect(refused.status).toBe(502);
    expect(await refused.json()).toMatchObject({ ok: false, code: "activity_purge_failed" });
    expect(publicFetch).not.toHaveBeenCalled();
  });

  it("refuses a removed machine's heartbeat registration until it pairs again", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();
    await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );

    // The removed machine keeps a valid token and re-registers every 30 s.
    const heartbeat = await register(env, token, "machine-a");
    expect(heartbeat.status).toBe(403);
    expect(await heartbeat.json()).toMatchObject({ code: "machine_revoked" });
    expect(env.DB.rows).toHaveLength(0);

    // A `pairing: true` heartbeat from the same stale token is still refused:
    // the flag is caller-supplied, so it proves nothing on its own.
    const staleAuthPairing = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      { ...registerBody("machine-a"), pairing: true },
    ), env, relay.options);
    expect(staleAuthPairing.status).toBe(403);
    expect(await staleAuthPairing.json()).toMatchObject({
      code: "pairing_authentication_required",
    });
    expect(env.DB.revocations).toHaveLength(1);
    expect(env.DB.rows).toHaveLength(0);

    const repaired = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintFreshAuthToken("user_1"),
      { ...registerBody("machine-a"), pairing: true },
    ), env, relay.options);
    expect(repaired.status).toBe(200);
    expect(env.DB.revocations).toHaveLength(0);
    expect(relay.calls.at(-1)).toMatchObject({
      url: `${RELAY_URL}/attention/account/machines/machine-a/pairing`,
      method: "POST",
    });
  });

  it("holds the machine cap, and a full account keeps a removed machine revoked", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const template = { ...env.DB.rows[0]! };
    const relay = activityRelayStub();
    await handleRequest(request("DELETE", "/account/machines/machine-a", token), env, relay.options);
    for (let index = 0; index < 500; index += 1) {
      env.DB.rows.push({ ...template, machine_key: `filler-${index}`, device_id: `device-filler-${index}` });
    }
    relay.calls.length = 0;

    const added = await register(env, token, "machine-new");
    expect(added.status).toBe(409);
    expect(await added.json()).toMatchObject({ code: "too_many_machines" });
    expect(env.DB.rows).toHaveLength(500);

    // A machine already on the roster still updates at the cap.
    expect((await register(env, token, "filler-0")).status).toBe(200);

    // A removed machine with a fresh sign-in is refused before the gate spends
    // the proof or clears the revocation, so it cannot register later unpaired.
    const repaired = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintFreshAuthToken("user_1"),
      { ...registerBody("machine-a"), pairing: true },
    ), env, relay.options);
    expect(repaired.status).toBe(409);
    expect(env.DB.revocations).toHaveLength(1);
    expect(relay.calls).toEqual([]);
    expect(env.DB.rows).toHaveLength(500);
  });

  it.each([
    ["an auth_time older than the freshness bound", { authTime: Math.floor(Date.now() / 1000) - 11 * 60 }],
    ["a Clerk fva first factor older than the freshness bound", { fva: [11, -1] }],
    ["no authentication-time claim at all", {}],
    ["an fva whose first factor was never verified", { fva: [-1, -1] }],
    ["a non-numeric fva", { fva: ["fresh", -1] }],
  ] as const)("refuses a pairing registration carrying %s", async (_label, claims) => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();
    await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );
    relay.calls.length = 0;

    const attempt = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintToken({ sub: "user_1", ...claims }),
      { ...registerBody("machine-a"), pairing: true },
    ), env, relay.options);

    expect(attempt.status).toBe(403);
    expect(await attempt.json()).toMatchObject({ code: "pairing_authentication_required" });
    // Never reached the relay: the directory must not spend its shared secret
    // on a re-pair it has no proof of.
    expect(relay.calls).toEqual([]);
    expect(env.DB.revocations).toHaveLength(1);
  });

  it.each([
    ["a fresh OIDC auth_time", { authTime: Math.floor(Date.now() / 1000) - 60 }],
    ["a fresh Clerk fva", { fva: [0, -1] }],
    ["a Clerk fva just inside the bound", { fva: [9, -1] }],
  ] as const)("accepts a pairing registration carrying %s", async (_label, claims) => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();
    await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );

    const repaired = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintToken({ sub: "user_1", ...claims }),
      { ...registerBody("machine-a"), pairing: true },
    ), env, relay.options);

    expect(repaired.status).toBe(200);
    expect(env.DB.revocations).toHaveLength(0);
  });

  it("keeps a machine revoked when its device ID changes", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();
    await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );
    relay.calls.length = 0;

    // `deviceId` is attacker-supplied: a removed machine can mint a new one on
    // every heartbeat, so it can never be the thing that un-revokes.
    const forged = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      { ...registerBody("machine-a"), deviceId: "device-i-just-made-up" },
    ), env, relay.options);

    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ code: "machine_revoked" });
    expect(relay.calls).toEqual([]);
    expect(env.DB.revocations).toHaveLength(1);
    expect(env.DB.rows).toHaveLength(0);
  });

  it("preserves the recorded device id across a retried removal", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");

    // First pass: the relay purge fails, so the desktop tells the user to try
    // removing it again — but the `machines` row is already gone.
    const firstAttempt = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      activityRelayStub(() => new Response("boom", { status: 500 })).options,
    );
    expect(firstAttempt.status).toBe(502);
    expect(env.DB.revocations[0]?.device_id).toBe("device-machine-a");

    // Second pass finds `existing === null`. Overwriting the stored device id
    // with NULL here would erase which install the owner actually removed.
    const retry = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      activityRelayStub().options,
    );
    expect(retry.status).toBe(200);
    expect(env.DB.revocations[0]?.device_id).toBe("device-machine-a");

    // The same machine still cannot heartbeat its way back in...
    const heartbeat = await register(env, token, "machine-a");
    expect(heartbeat.status).toBe(403);

    // ...nor can a "reinstall" it declares by inventing a new device id.
    const reinstalled = await handleRequest(request(
      "POST",
      "/account/machines/register",
      token,
      { ...registerBody("machine-a"), deviceId: "device-after-reinstall" },
    ), env, activityRelayStub().options);
    expect(reinstalled.status).toBe(403);
    expect(env.DB.revocations).toHaveLength(1);

    // A genuine reinstall recovers the same way every re-pair does: the user
    // signs in again, and ADE re-pairs on that fresh authentication.
    const repaired = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintFreshAuthToken("user_1"),
      {
        ...registerBody("machine-a"),
        deviceId: "device-after-reinstall",
        pairing: true,
      },
    ), env, activityRelayStub().options);
    expect(repaired.status).toBe(200);
    expect(env.DB.revocations).toHaveLength(0);
  });

  it("refuses to hand a membership change to the relay without directory provenance", async () => {
    const env = makeEnv({ DIRECTORY_AUTH_SECRET: undefined });
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    const relay = activityRelayStub();

    // Fails closed rather than calling the relay with only the caller's bearer
    // token — the exact credential a removed machine still holds.
    const deleted = await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      relay.options,
    );
    expect(deleted.status).toBe(502);
    expect(await deleted.json()).toMatchObject({
      code: "activity_purge_failed",
      detail: expect.stringContaining("directory relay authentication"),
    });
    expect(relay.calls).toEqual([]);
  });

  it("keeps a machine revoked when the relay cannot clear the pairing block", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await register(env, token, "machine-a");
    await handleRequest(
      request("DELETE", "/account/machines/machine-a", token),
      env,
      activityRelayStub().options,
    );

    const failing = activityRelayStub(() => new Response("down", { status: 503 }));
    const repaired = await handleRequest(request(
      "POST",
      "/account/machines/register",
      await mintFreshAuthToken("user_1"),
      { ...registerBody("machine-a"), pairing: true },
    ), env, failing.options);

    // A machine back on the roster but unable to publish is worse than one
    // that retries the re-pair, so the block stays until the relay agrees.
    expect(repaired.status).toBe(503);
    expect(await repaired.json()).toMatchObject({ code: "activity_relay_unavailable" });
    expect(env.DB.revocations).toHaveLength(1);
    expect(env.DB.rows).toHaveLength(0);
  });

  it("deletes only the caller's row for a shared machine key", async () => {
    const env = makeEnv();
    const firstToken = await mintToken({ sub: "user_1" });
    const secondToken = await mintToken({ sub: "user_2" });
    await register(env, firstToken, "shared-machine");
    await register(env, secondToken, "shared-machine");

    const deleted = await handleRequest(
      request("DELETE", "/account/machines/shared-machine", firstToken),
      env,
      activityRelayStub().options,
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true, machineKey: "shared-machine", grantsRevoked: 0, grantsUnknown: true });

    const firstList = await handleRequest(request("GET", "/account/machines", firstToken), env);
    const secondList = await handleRequest(request("GET", "/account/machines", secondToken), env);
    expect(await firstList.json()).toEqual({ machines: [], forgotten: [] });
    expect(await secondList.json()).toEqual({
      machines: [expect.objectContaining({ machineKey: "shared-machine" })],
      forgotten: [],
    });

    const removed = await env.DB.prepare("delete from machines where user_id = ? and machine_key = ?")
      .bind("user_2", "shared-machine")
      .run();
    const missing = await env.DB.prepare("delete from machines where user_id = ? and machine_key = ?")
      .bind("user_2", "shared-machine")
      .run();
    expect(removed.meta.changes).toBe(1);
    expect(missing.meta.changes).toBe(0);
    expect(env.DB.rows).toHaveLength(0);
  });
});

/**
 * Every refusal here is a user who cannot get their computer back onto their
 * account, and by the time they ask for help the request is long gone. These
 * lines are the only window support has into WHY a call was turned away — the
 * tables record what the state is, never that.
 */
describe("refusal observability", () => {
  const LONG_MACHINE_KEY = "machine-key-0123456789abcdef";
  const LONG_DEVICE_ID = "device-id-0123456789abcdef";
  const CORRELATION_ID = "3f1d9c4e-2b7a-4c8d-9e5f-6a1b2c3d4e5f";

  /** Structured lines only; the request-lifecycle log shares the channel. */
  function captureRefusals(): Array<Record<string, unknown>> {
    const lines: Array<Record<string, unknown>> = [];
    vi.spyOn(console, "log").mockImplementation((value: unknown) => {
      if (typeof value !== "string") return;
      try {
        const parsed = JSON.parse(value) as Record<string, unknown>;
        if (typeof parsed.event === "string") lines.push(parsed);
      } catch {
        // Not one of ours.
      }
    });
    return lines;
  }

  function correlatedRegister(token: string, body: Record<string, unknown>): Request {
    return new Request("https://directory.test/account/machines/register", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-ade-correlation-id": CORRELATION_ID,
      },
      body: JSON.stringify({
        ...registerBody(LONG_MACHINE_KEY),
        deviceId: LONG_DEVICE_ID,
        ...body,
      }),
    });
  }

  async function removedLongKeyMachine(
    env: Env & { DB: FakeD1Database },
    token: string,
  ): Promise<ReturnType<typeof activityRelayStub>> {
    await handleRequest(correlatedRegister(token, {}), env);
    const relay = activityRelayStub();
    await handleRequest(
      request("DELETE", `/account/machines/${LONG_MACHINE_KEY}`, token),
      env,
      relay.options,
    );
    relay.calls.length = 0;
    return relay;
  }

  it("emits one joinable line per refused registration and never a whole key", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    const relay = await removedLongKeyMachine(env, token);
    const lines = captureRefusals();

    const heartbeat = await handleRequest(correlatedRegister(token, {}), env, relay.options);

    expect(heartbeat.status).toBe(403);
    expect(lines).toEqual([{
      ts: expect.any(String),
      svc: "ade-account-directory",
      event: "directory.register_refused",
      userId: "user_1",
      machineKeyPrefix: "machine-",
      deviceIdPrefix: "device-i",
      code: "machine_revoked",
      // Ties the line to the request the client already logged.
      correlationId: CORRELATION_ID,
    }]);
    // Prefixes, not identifiers: a machine key is capability-shaped.
    expect(JSON.stringify(lines)).not.toContain(LONG_MACHINE_KEY);
    expect(JSON.stringify(lines)).not.toContain(LONG_DEVICE_ID);
  });

  it("separates a missing proof from a rejected one", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    const relay = await removedLongKeyMachine(env, token);
    const lines = captureRefusals();

    await handleRequest(correlatedRegister(token, { pairing: true }), env, relay.options);
    await handleRequest(
      correlatedRegister(token, { pairing: true, pairingGrant: "not-a-real-grant" }),
      env,
      relay.options,
    );

    // Same wire code both times — the contract is unchanged — but support's
    // first question is always which of the two it was: a client that never
    // presented a grant, or one whose grant was expired, replayed, or foreign.
    expect(lines.map((line) => [line.code, line.reason])).toEqual([
      ["pairing_authentication_required", "no_proof"],
      ["pairing_authentication_required", "grant_rejected"],
    ]);
    expect(JSON.stringify(lines)).not.toContain("not-a-real-grant");
  });

  it("reports a relay outage on both the re-pair and the removal that needs it", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    const relay = await removedLongKeyMachine(env, token);
    const failing = activityRelayStub(() => new Response("down", { status: 503 }));
    const lines = captureRefusals();

    await handleRequest(
      correlatedRegister(await mintFreshAuthToken("user_1"), { pairing: true }),
      env,
      failing.options,
    );
    expect(lines).toEqual([expect.objectContaining({
      event: "directory.register_refused",
      code: "activity_relay_unavailable",
      reason: expect.stringContaining("503"),
    })]);

    lines.length = 0;
    // Put the machine back so there is a live row to remove, this time with a
    // relay that answers.
    await handleRequest(
      correlatedRegister(await mintFreshAuthToken("user_1"), { pairing: true }),
      env,
      relay.options,
    );
    await handleRequest(
      request("DELETE", `/account/machines/${LONG_MACHINE_KEY}`, token),
      env,
      failing.options,
    );
    expect(lines).toEqual([expect.objectContaining({
      event: "directory.remove_refused",
      machineKeyPrefix: "machine-",
      deviceIdPrefix: "device-i",
      code: "activity_purge_failed",
    })]);
  });

  it("records a duplicate the caller could not prove its way past", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await handleRequest(correlatedRegister(token, {}), env);
    const lines = captureRefusals();

    const rotated = await handleRequest(
      correlatedRegister(token, { machineKey: "machine-key-rotated" }),
      env,
    );

    // The registration itself succeeded — only the dedup was refused — and
    // "why is my Mac listed twice" is the question this line answers.
    expect(rotated.status).toBe(200);
    expect(lines).toEqual([expect.objectContaining({
      event: "directory.supersede_refused",
      code: "supersede_authentication_required",
      reason: "duplicates=1",
    })]);
  });
});

describe("machine power and sleep state", () => {
  async function registerWithPower(
    env: Env & { DB: FakeD1Database },
    token: string,
    machineKey: string,
    extra: Record<string, unknown>,
  ): Promise<Response> {
    return handleRequest(
      request("POST", "/account/machines/register", token, {
        ...registerBody(machineKey),
        ...extra,
      }),
      env,
    );
  }

  it("stores and returns a laptop's battery and announced sleep state", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await registerWithPower(env, token, "laptop", {
      power: { batteryPercent: 63, charging: false, onExternalPower: false },
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      power: { batteryPercent: 63, charging: false, onExternalPower: false },
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    }));
  });

  it("keeps a battery-less desktop battery-less rather than reporting 0%", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await registerWithPower(env, token, "studio", {
      power: { batteryPercent: null, charging: null, onExternalPower: true },
      sleepState: "awake",
    });

    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      power: { batteryPercent: null, charging: null, onExternalPower: true },
      sleepState: "awake",
    }));
  });

  it("accepts a host that reports no power at all", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await register(env, token, "old-host");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      power: null,
      sleepState: null,
      sleepStateAt: null,
    }));
  });

  it("degrades malformed power fields to null instead of rejecting the machine", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await registerWithPower(env, token, "confused", {
      power: { batteryPercent: 240, charging: "yes", onExternalPower: true },
      sleepState: "hibernating",
      sleepStateAt: "recently",
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      // The machine stays reachable; only the unusable values are dropped.
      power: { batteryPercent: null, charging: null, onExternalPower: true },
      sleepState: null,
      sleepStateAt: null,
    }));
  });

  it("drops a power object with nothing usable in it", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await registerWithPower(env, token, "garbage", {
      power: { batteryPercent: "full", charging: 1, onExternalPower: "yes" },
    });

    await expect(response.json()).resolves.toEqual(expect.objectContaining({ power: null }));
  });

  it("timestamps a sleep state the host reported without one", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await registerWithPower(env, token, "untimed", { sleepState: "asleep" });

    const body = await response.json() as { sleepStateAt: number | null };
    expect(body.sleepStateAt).toEqual(expect.any(Number));
  });

  it("does not let an older host's heartbeat erase a stored power state", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await registerWithPower(env, token, "laptop", {
      power: { batteryPercent: 41, charging: true, onExternalPower: true },
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    });

    // A second brain on the same machine, built before power existed.
    const response = await register(env, token, "laptop");

    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      power: { batteryPercent: 41, charging: true, onExternalPower: true },
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    }));
  });

  it("publishes the wake that follows a sleep", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await registerWithPower(env, token, "laptop", {
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    });

    const response = await registerWithPower(env, token, "laptop", {
      sleepState: "awake",
      sleepStateAt: 1_700_000_060_000,
    });

    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      sleepState: "awake",
      sleepStateAt: 1_700_000_060_000,
    }));
  });

  it("lists power alongside the machines it belongs to", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await registerWithPower(env, token, "laptop", {
      power: { batteryPercent: 12, charging: false, onExternalPower: false },
      sleepState: "asleep",
      sleepStateAt: 1_700_000_000_000,
    });

    const response = await handleRequest(request("GET", "/account/machines", token), env);
    const body = await response.json() as { machines: Array<Record<string, unknown>> };

    expect(body.machines[0]).toEqual(expect.objectContaining({
      machineKey: "laptop",
      power: { batteryPercent: 12, charging: false, onExternalPower: false },
      sleepState: "asleep",
    }));
  });
});

describe("machine update state", () => {
  const T0 = 1_800_000_000_000;

  async function registerAt(
    env: Env,
    token: string,
    machineKey: string,
    atMs: number,
    extra: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    vi.spyOn(Date, "now").mockReturnValue(atMs);
    const response = await handleRequest(
      request("POST", "/account/machines/register", token, { ...registerBody(machineKey), ...extra }),
      env,
    );
    expect(response.status).toBe(200);
    return await response.json() as Record<string, unknown>;
  }

  async function listAt(env: Env, token: string, atMs: number): Promise<Array<Record<string, unknown>>> {
    vi.spyOn(Date, "now").mockReturnValue(atMs);
    const response = await handleRequest(request("GET", "/account/machines", token), env);
    return (await response.json() as { machines: Array<Record<string, unknown>> }).machines;
  }

  const cleared = { updateState: null, updateTargetVersion: null, updateStateAt: null };

  it.each([
    ["the fake D1", () => makeEnv()],
    ["the real schema", () => ({ ...makeEnv(), DB: sqliteD1().DB })],
  ])("stamps an install with the server clock and clears it on the next beat (%s)", async (_label, build) => {
    const env = build() as Env;
    const token = await mintToken({ sub: "user_1" });

    const installing = await registerAt(env, token, "laptop", T0, {
      platform: "darwin",
      updateState: "installing",
      updateTargetVersion: " 1.2.138-beta.28 ",
      // A client clock is never trusted for the stamp.
      updateStateAt: 1,
    });
    expect(installing).toEqual(expect.objectContaining({
      updateState: "installing",
      updateTargetVersion: "1.2.138-beta.28",
      updateStateAt: T0,
    }));
    expect((await listAt(env, token, T0 + 1_000))[0]).toEqual(expect.objectContaining({
      updateState: "installing",
      updateStateAt: T0,
    }));

    const back = await registerAt(env, token, "laptop", T0 + 30_000, { platform: "darwin" });
    expect(back).toEqual(expect.objectContaining(cleared));
    expect((await listAt(env, token, T0 + 31_000))[0]).toEqual(expect.objectContaining(cleared));
  });

  it.each([
    ["darwin", 90_000],
    ["linux", 90_000],
    ["win32", 180_000],
    ["FreeBSD", 150_000],
  ])("drops a %s install after %i ms", async (platform, ttlMs) => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await registerAt(env, token, "machine", T0, { platform, updateState: "installing", updateTargetVersion: "2.0.0" });

    expect((await listAt(env, token, T0 + ttlMs - 1))[0]).toEqual(expect.objectContaining({
      updateState: "installing",
      updateTargetVersion: "2.0.0",
    }));
    expect((await listAt(env, token, T0 + ttlMs))[0]).toEqual(expect.objectContaining(cleared));
  });

  it.each([
    ["downloading"],
    ["INSTALLING"],
    [true],
    [{ state: "installing" }],
  ])("ignores an update state of %j", async (updateState) => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const body = await registerAt(env, token, "machine", T0, { updateState, updateTargetVersion: "2.0.0" });

    expect(body).toEqual(expect.objectContaining(cleared));
  });

  it("drops an install the machine slept after", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });
    await registerAt(env, token, "laptop", T0, { platform: "darwin", updateState: "installing" });
    // The stored row as a later sleep beat that still carried the install would leave it.
    const row = (env as unknown as { DB: FakeD1Database }).DB.rows[0]!;
    row.sleep_state = "asleep";
    row.sleep_state_at = T0 + 5_000;

    expect((await listAt(env, token, T0 + 10_000))[0]).toEqual(expect.objectContaining(cleared));
  });
});

/**
 * Stable and Alpha on one Mac are two machines in the account, and both
 * reported the same hostname. The rows looked like a duplicate, and a person
 * could remove the wrong one. The host now says which install it is.
 */
describe("machine install", () => {
  it("stores the channel and ADE home, lists them, and keeps them across a heartbeat without them", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const first = await handleRequest(
      request("POST", "/account/machines/register", token, {
        ...registerBody("alpha-install"),
        channel: "alpha",
        adeHome: "~/.ade-alpha\n",
      }),
      env,
    );
    expect(first.status).toBe(200);
    await expect(first.json()).resolves.toEqual(expect.objectContaining({
      channel: "alpha",
      adeHome: "~/.ade-alpha",
    }));

    // An older host, or one heartbeat that dropped the fields.
    expect((await register(env, token, "alpha-install")).status).toBe(200);
    const listed = await handleRequest(request("GET", "/account/machines", token), env);
    const body = await listed.json() as { machines: Array<Record<string, unknown>> };
    expect(body.machines.find((machine) => machine.machineKey === "alpha-install")).toEqual(
      expect.objectContaining({ channel: "alpha", adeHome: "~/.ade-alpha" }),
    );
  });

  it("drops an unknown channel and an empty home rather than refusing the heartbeat", async () => {
    const env = makeEnv();
    const token = await mintToken({ sub: "user_1" });

    const response = await handleRequest(
      request("POST", "/account/machines/register", token, {
        ...registerBody("odd-install"),
        channel: "nightly",
        adeHome: "   ",
      }),
      env,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(expect.objectContaining({
      channel: null,
      adeHome: null,
    }));
  });
});

/**
 * "Remove from account" signs the computer out; "Forget" only hides it. On
 * the real schema: the gate, the list, the kept grants and their revoke at
 * Clerk are SQL whose predicates are the contract.
 */
describe("Remove signs the computer out, Forget hides it", () => {
  const SEAL_KEY = Buffer.alloc(32, 7).toString("base64");
  const CLERK_REVOKE = "https://api.clerk.com/v1/oauth_applications/oa_daex/revoke_token";

  function signOutHarness() {
    const data = sqliteD1();
    const env = makeEnv({
      DB: data.DB as never,
      MACHINE_GRANT_SEAL_KEY: SEAL_KEY,
      CLERK_SECRET_KEY: "sk_test_daex",
      CLERK_OAUTH_APPLICATION_ID: "oa_daex",
    }) as unknown as Env;
    let relayStatus = 200;
    const relay = activityRelayStub(() => new Response(JSON.stringify({ ok: relayStatus === 200 }), { status: relayStatus }));
    // Clerk is faked at the network boundary; everything else (the JWKS
    // server) still goes out.
    const revoked: string[] = [];
    let clerkStatus = (_token: string) => 200;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://api.clerk.com/")) return realFetch(input, init);
      expect(url).toBe(CLERK_REVOKE);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk_test_daex");
      const token = (JSON.parse(String(init?.body)) as { token: string }).token;
      const status = clerkStatus(token);
      if (status === 200) revoked.push(token);
      return new Response(status === 200 ? "{}" : "nope", { status });
    });
    const send = (method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) => {
      const built = request(method, path, token, body);
      for (const [name, value] of Object.entries(headers)) built.headers.set(name, value);
      return handleRequest(built, env, relay.options);
    };
    return {
      data,
      env,
      relay,
      revoked,
      send,
      clerk: (status: (token: string) => number) => { clerkStatus = status; },
      relayAnswers: (status: number) => { relayStatus = status; },
      registerAs: (token: string, machineKey: string, extra: Record<string, unknown> = {}) =>
        send("POST", "/account/machines/register", token, { ...registerBody(machineKey), ...extra }),
      keep: (token: string, machineKey: string, refreshToken: string) =>
        send("PUT", `/account/machines/${machineKey}/grant`, token, { refreshToken }),
      machineKeys: (userId = "user_1") =>
        data.rows("select machine_key from machines where user_id = ? order by machine_key", userId).map((row) => row.machine_key),
    };
  }

  it("refuses a removed machine with signOut, and never says signOut for a revocation from before", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);
    expect((await h.registerAs(token, "machine-old")).status).toBe(200);
    // A revocation written before removals signed out (no reason, sign_out 0).
    h.data.exec("delete from machines where machine_key = 'machine-old'");
    h.data.exec("insert into revoked_machines (user_id, machine_key, revoked_at) values ('user_1', 'machine-old', 5)");

    const removed = await h.send("DELETE", "/account/machines/machine-a", token);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ ok: true, machineKey: "machine-a", grantsRevoked: 0, grantsUnknown: true });
    expect(h.relay.calls.map((call) => call.url)).toEqual([`${RELAY_URL}/attention/account/machines/machine-a?signOut=1`]);

    const heartbeat = await h.registerAs(token, "machine-a");
    expect(heartbeat.status).toBe(403);
    expect(await heartbeat.json()).toMatchObject({ code: "machine_revoked", signOut: true });
    // A caller-supplied `pairing` with no fresh sign-in is still refused, and still says signOut.
    const stalePairing = await h.registerAs(token, "machine-a", { pairing: true });
    expect(stalePairing.status).toBe(403);
    expect(await stalePairing.json()).toMatchObject({ code: "pairing_authentication_required", signOut: true });
    expect(h.machineKeys()).toEqual([]);

    const legacy = await h.registerAs(token, "machine-old");
    expect(legacy.status).toBe(403);
    const legacyBody = await legacy.json() as Record<string, unknown>;
    expect(legacyBody.code).toBe("machine_revoked");
    expect(legacyBody).not.toHaveProperty("signOut");
    const legacyPairing = await h.registerAs(token, "machine-old", { pairing: true });
    expect(await legacyPairing.json()).not.toHaveProperty("signOut");

    // A fresh sign-in still brings the removed machine back, and its sign-out mark goes with the revocation.
    const repaired = await h.registerAs(await mintFreshAuthToken("user_1"), "machine-a", { pairing: true });
    expect(repaired.status).toBe(200);
    expect(h.data.rows("select machine_key from revoked_machines where machine_key = 'machine-a'")).toEqual([]);
  });

  it("ends exactly the removed machine's kept grants at Clerk, and queues one Clerk refused", async () => {
    const h = signOutHarness();
    const mine = await mintToken({ sub: "user_1" });
    const theirs = await mintToken({ sub: "user_2" });
    for (const key of ["machine-a", "machine-b"]) expect((await h.registerAs(mine, key)).status).toBe(200);
    expect((await h.registerAs(theirs, "machine-a")).status).toBe(200);
    for (const [token, key, refresh] of [
      [mine, "machine-a", "rt-a-1"], [mine, "machine-a", "rt-a-2"], [mine, "machine-a", "rt-a-1"],
      [mine, "machine-b", "rt-b-1"], [theirs, "machine-a", "rt-theirs"],
    ] as const) {
      expect((await h.keep(token, key, refresh)).status).toBe(204);
    }
    // Sealed at rest: the token itself is never in the table. (Whole tokens: the sealed base64url text can hold "rt-" by chance.)
    const stored = h.data.rows("select sealed_refresh_token from machine_grants").map((row) => String(row.sealed_refresh_token));
    expect(stored).toHaveLength(4);
    expect(stored.filter((value) => ["rt-a-1", "rt-a-2", "rt-b-1", "rt-theirs"].some((token) => value.includes(token)))).toEqual([]);
    // An unknown key keeps nothing.
    expect((await h.keep(mine, "machine-z", "rt-z")).status).toBe(404);

    const removed = await h.send("DELETE", "/account/machines/machine-a", mine);
    expect(await removed.json()).toMatchObject({ ok: true, grantsRevoked: 2, grantsUnknown: false });
    expect([...h.revoked].sort()).toEqual(["rt-a-1", "rt-a-2"]);
    expect(h.data.rows("select user_id, machine_key from machine_grants order by user_id, machine_key")).toEqual([
      { user_id: "user_1", machine_key: "machine-b" },
      { user_id: "user_2", machine_key: "machine-a" },
    ]);
    // The removed key can hand over nothing more.
    const late = await h.keep(mine, "machine-a", "rt-a-3");
    expect(late.status).toBe(403);
    expect(await late.json()).toMatchObject({ code: "machine_signed_out" });

    // Clerk down: the removal stands, the grant stays queued, and the cron sends it later.
    h.clerk(() => 503);
    const removedB = await h.send("DELETE", "/account/machines/machine-b", mine);
    expect(await removedB.json()).toMatchObject({ ok: true, grantsRevoked: 0, grantsUnknown: false });
    const queued = h.data.rows("select revoke_next_at from machine_grants where user_id = 'user_1'");
    expect(queued).toEqual([{ revoke_next_at: expect.any(Number) }]);
    h.clerk(() => 200);
    await runMachineGrantRevokes(h.env as never, Number(queued[0]!.revoke_next_at));
    expect(h.revoked.at(-1)).toBe("rt-b-1");
    expect(h.data.rows("select user_id from machine_grants")).toEqual([{ user_id: "user_2" }]);
  });

  it("keeps a device sign-in's grant and queues only that key's older grants for revocation", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    for (const key of ["machine-a", "machine-b"]) expect((await h.registerAs(token, key)).status).toBe(200);
    expect((await h.keep(token, "machine-a", "rt-old")).status).toBe(204);
    expect((await h.keep(token, "machine-b", "rt-b")).status).toBe(204);

    await completeDeviceLogin(h.env as never, { machineKey: "machine-a", sub: "user_1" });
    // The sign-in finished a few seconds ahead (the helper's clock); the cron runs after it.
    await runMachineGrantRevokes(h.env as never, Date.now() + 60_000);
    // The old grant of the key that signed in again is ended; the new one and other keys' are kept.
    expect(h.revoked).toEqual(["rt-old"]);
    expect(h.data.rows("select machine_key, revoke_next_at from machine_grants order by machine_key")).toEqual([
      { machine_key: "machine-a", revoke_next_at: null },
      { machine_key: "machine-b", revoke_next_at: null },
    ]);
    // The kept one is the device sign-in's: a Remove now ends it.
    await h.send("DELETE", "/account/machines/machine-a", token);
    expect(h.revoked).toEqual(["rt-old", "approved-refresh-token"]);
  });

  it("lets a computer end its own grants on sign-out, and only its own", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);
    expect((await h.keep(token, "machine-a", "rt-a-1")).status).toBe(204);

    const fromElsewhere = await h.send("POST", "/account/machines/machine-a/sign-out", token, undefined, { "x-ade-machine-key": "machine-b" });
    expect(fromElsewhere.status).toBe(403);
    expect(h.revoked).toEqual([]);

    const own = await h.send("POST", "/account/machines/machine-a/sign-out", token, undefined, { "x-ade-machine-key": "machine-a" });
    expect(await own.json()).toEqual({ ok: true, grantsRevoked: 1 });
    expect(h.revoked).toEqual(["rt-a-1"]);
    // Its row stays (it shows offline); nothing is revoked on the directory.
    expect(h.machineKeys()).toEqual(["machine-a"]);
    expect(h.data.rows("select machine_key from revoked_machines")).toEqual([]);
  });

  it("refuses a signed-out key on account routes, and never a request without the header", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    for (const key of ["machine-a", "machine-b"]) expect((await h.registerAs(token, key)).status).toBe(200);
    h.data.exec("insert into revoked_machines (user_id, machine_key, revoked_at) values ('user_1', 'machine-old', 5)");
    expect((await h.send("DELETE", "/account/machines/machine-a", token)).status).toBe(200);

    const list = (key?: string) => h.send("GET", "/account/machines", token, undefined, key ? { "x-ade-machine-key": key } : {});
    const refused = await list("machine-a");
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "machine_signed_out", revokedAt: expect.any(Number) });
    for (const allowed of [undefined, "machine-b", "machine-old"]) expect((await list(allowed)).status).toBe(200);

    // The same check guards the other account routes (one shown: DAEX Cloud).
    const cloudRefused = await handleCloudRequest(new Request("https://directory.test/cloud/account", {
      headers: { authorization: `Bearer ${token}`, "x-ade-machine-key": "machine-a" },
    }), h.env as never);
    expect(cloudRefused.status).toBe(403);
    expect(await cloudRefused.json()).toMatchObject({ code: "machine_signed_out" });
  });

  // `removedAfterTokenMs`: how long after the token was issued the account removed a computer. `cloudDeletedMs`: the
  // removed key is a DAEX Cloud computer's, deleted this long after the removal (0: the delete removed it).
  it.each([
    ["a secrets route, a token from before the removal", "/cloud/sign-ins", {}, 60_000, null, null, "stale"],
    ["a secrets route, another computer's key, a token from before the removal", "/cloud/sign-ins", { "x-ade-machine-key": "machine-b" }, 60_000, null, null, "stale"],
    ["a secrets route, a token from after the removal", "/cloud/sign-ins", {}, -60_000, null, null, "allowed"],
    ["a secrets route, a token from before a DAEX Cloud computer was deleted", "/cloud/sign-ins", {}, 60_000, 0, null, "allowed"],
    ["a secrets route, a removed key that went on a cloud computer later", "/cloud/sign-ins", {}, 60_000, 60_000, null, "stale"],
    ["another route, a token from before the removal", "/cloud/account", {}, 60_000, null, null, "allowed"],
    ["a secrets route whose relay asks for a renewed token", "/cloud/sign-ins", { "x-ade-machine-key": "machine-b" }, -60_000, null, "account_token_stale", "stale"],
  ] as const)("after a computer's removal: %s", async (_label, path, headers, removedAfterTokenMs, cloudDeletedMs, relayCode, expected) => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    const removedAt = Date.now() + removedAfterTokenMs;
    h.data.exec(`insert into revoked_machines (user_id, machine_key, revoked_at, sign_out) values ('user_1', 'machine-a', ${removedAt}, 1)`);
    if (cloudDeletedMs !== null) {
      h.data.exec(`insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, machine_key, status, status_changed_at, created_at, deleted_at)
        values ('instance-1', 'user_1', 'default', 2, 4, 20, 1000, 'machine-a', 'deleted', 1, 1, ${removedAt + cloudDeletedMs})`);
    }
    const relayKeys: Array<string | null> = [];
    const env = relayCode
      ? {
          ...h.env,
          PUSH_RELAY_URL: RELAY_URL,
          ACTIVITY_RELAY: {
            fetch: async (_input: RequestInfo | URL, init?: RequestInit) => {
              relayKeys.push(new Headers(init?.headers).get("x-ade-machine-key"));
              return new Response(JSON.stringify({ ok: false, code: relayCode }), { status: 401 });
            },
          },
        }
      : h.env;
    const response = await handleCloudRequest(new Request(`https://directory.test${path}`, {
      headers: { authorization: `Bearer ${token}`, ...headers },
    }), env as never);
    if (expected === "allowed") {
      expect(response.status).not.toBe(401);
      expect(await response.text()).not.toContain("account_token_stale");
      return;
    }
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "account_token_stale" });
    // The relay calls made for the request name the caller's computer.
    if (relayCode) expect(relayKeys.length > 0 && relayKeys.every((key) => key === "machine-b")).toBe(true);
  });

  it("keeps a forgotten machine off the list until a deliberate reconnect or Show again", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);
    await h.send("PATCH", "/account/machines/machine-a", token, { customName: "Studio" });

    const forgot = await h.send("POST", "/account/machines/machine-a/forget", token);
    expect(forgot.status).toBe(200);
    expect(await forgot.json()).toMatchObject({ ok: true, machineKey: "machine-a", forgottenAt: expect.any(Number) });
    // Hidden, not removed: nothing is revoked, here or at the relay, and Clerk is never called.
    expect(h.relay.calls.map((call) => call.url)).toEqual([`${RELAY_URL}/attention/account/machines/machine-a?revoke=0`]);
    expect(h.data.rows("select machine_key from revoked_machines")).toEqual([]);
    const listed = async () => await (await h.send("GET", "/account/machines", token)).json() as { machines: unknown[]; forgotten: unknown[] };
    expect(await listed()).toMatchObject({ machines: [], forgotten: [{ machineKey: "machine-a", name: "Studio", forgottenAt: expect.any(Number) }] });

    // Its heartbeat answers but writes nothing.
    const beat = await h.registerAs(token, "machine-a");
    expect(beat.status).toBe(200);
    expect(await beat.json()).toMatchObject({ machineKey: "machine-a", forgotten: true });
    expect(h.machineKeys()).toEqual([]);

    // A deliberate reconnect from that computer needs no fresh sign-in.
    expect((await h.registerAs(token, "machine-a", { pairing: true })).status).toBe(200);
    expect(await listed()).toMatchObject({ machines: [{ machineKey: "machine-a", customName: null }], forgotten: [] });

    // "Show again" from any client.
    await h.send("POST", "/account/machines/machine-a/forget", token);
    expect((await h.send("DELETE", "/account/machines/machine-a/forget", token)).status).toBe(200);
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);
    expect(h.machineKeys()).toEqual(["machine-a"]);

    // Remove wins over Forget: the marker goes and the key is signed out.
    await h.send("POST", "/account/machines/machine-a/forget", token);
    expect((await h.send("DELETE", "/account/machines/machine-a", token)).status).toBe(200);
    expect(h.data.rows("select machine_key from forgotten_machines")).toEqual([]);
    expect(h.data.rows("select reason, sign_out from revoked_machines")).toEqual([{ reason: "removed", sign_out: 1 }]);
  });

  it("answers a Forget whose Activity purge failed with 502 until a retry purges, and lists a reconnect in one write", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);

    h.relayAnswers(503);
    const failed = await h.send("POST", "/account/machines/machine-a/forget", token);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ code: "activity_purge_failed", machineForgotten: true, activityPurged: false });
    expect(h.machineKeys()).toEqual([]);

    // The retry finds the marker and still asks the relay to purge.
    h.relayAnswers(200);
    const before = h.relay.calls.length;
    const retried = await h.send("POST", "/account/machines/machine-a/forget", token);
    expect(retried.status).toBe(200);
    expect(h.relay.calls.slice(before).map((call) => call.url)).toEqual([`${RELAY_URL}/attention/account/machines/machine-a?revoke=0`]);

    // A reconnect whose marker delete fails lists nothing: never in both tables.
    h.data.exec("create trigger keep_forgotten before delete on forgotten_machines begin select raise(abort, 'unavailable'); end");
    await h.registerAs(token, "machine-a", { pairing: true }).catch(() => null);
    expect(h.machineKeys()).toEqual([]);
    expect(h.data.rows("select machine_key from forgotten_machines")).toEqual([{ machine_key: "machine-a" }]);
    h.data.exec("drop trigger keep_forgotten");
    expect((await h.registerAs(token, "machine-a", { pairing: true })).status).toBe(200);
    expect(h.machineKeys()).toEqual(["machine-a"]);
    expect(h.data.rows("select machine_key from forgotten_machines")).toEqual([]);
  });

  it("offers neither Remove nor Forget for a DAEX Cloud computer that still exists", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-cloud")).status).toBe(200);
    h.data.exec(`insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, machine_key, status, status_changed_at, created_at)
      values ('inst-1', 'user_1', 'default', 2, 4, 4, 1000, 'machine-cloud', 'running', 1, 1)`);
    for (const [method, path] of [["DELETE", "/account/machines/machine-cloud"], ["POST", "/account/machines/machine-cloud/forget"]] as const) {
      const refused = await h.send(method, path, token);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ code: "cloud_computer" });
    }
    expect(h.machineKeys()).toEqual(["machine-cloud"]);
    // Once the computer is deleted, its leftover row can go.
    h.data.exec("update cloud_computers set deleted_at = 2 where instance_id = 'inst-1'");
    expect((await h.send("DELETE", "/account/machines/machine-cloud", token)).status).toBe(200);
  });

  it("serves GET /cloud/bootstrap and GET /account/machines with ETag / 304 conditional responses", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a")).status).toBe(200);

    const machinesRes = await h.send("GET", "/account/machines", token);
    expect(machinesRes.status).toBe(200);
    const machinesEtag = machinesRes.headers.get("etag");
    expect(machinesEtag).toMatch(/^"[0-9a-f]{24}"$/);

    const machines304 = await h.send("GET", "/account/machines", token, undefined, { "if-none-match": machinesEtag! });
    expect(machines304.status).toBe(304);
    expect(machines304.headers.get("etag")).toBe(machinesEtag);
    expect(machines304.headers.get("cache-control")).toBe("no-store");

    const sendCloud = (path: string, extraHeaders: Record<string, string> = {}) =>
      handleCloudRequest(new Request(`https://directory.test${path}`, {
        headers: { authorization: `Bearer ${token}`, ...extraHeaders },
      }), h.env as never);

    const bootRes = await sendCloud("/cloud/bootstrap?instances=0");
    expect(bootRes.status).toBe(200);
    const bootEtag = bootRes.headers.get("etag");
    expect(bootEtag).toMatch(/^"[0-9a-f]{24}"$/);
    const bootPayload = await bootRes.json() as {
      machines: { machines: Array<{ machineKey: string }> };
      account: { plan: string };
      instances: unknown;
    };
    expect(bootPayload.machines.machines.map((m) => m.machineKey)).toEqual(["machine-a"]);
    expect(bootPayload.account.plan).toBe("free");
    expect(bootPayload.instances).toBeNull();

    const boot304 = await sendCloud("/cloud/bootstrap?instances=0", { "if-none-match": bootEtag! });
    expect(boot304.status).toBe(304);
    expect(boot304.headers.get("etag")).toBe(bootEtag);
    expect(boot304.headers.get("cache-control")).toBe("no-store");

    // Registering a second machine changes the payload and invalidates the ETag.
    expect((await h.registerAs(token, "machine-b")).status).toBe(200);
    const bootAfter = await sendCloud("/cloud/bootstrap?instances=0", { "if-none-match": bootEtag! });
    expect(bootAfter.status).toBe(200);
    expect(bootAfter.headers.get("etag")).not.toBe(bootEtag);
  });

  it("reports removed machines in list and peer heartbeats, and clears them once re-added", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    expect((await h.registerAs(token, "machine-a", { deviceId: "device-a" })).status).toBe(200);
    expect((await h.registerAs(token, "machine-b", { deviceId: "device-b" })).status).toBe(200);

    expect((await h.send("DELETE", "/account/machines/machine-a", token)).status).toBe(200);

    // GET /account/machines hides machine-a and advertises it under removed.
    const listedAfterRemove = await (await h.send("GET", "/account/machines", token)).json() as {
      machines: Array<{ machineKey: string }>;
      removed?: Array<{ machineKey: string; deviceId: string | null; revokedAt: number }>;
    };
    expect(listedAfterRemove.machines.map((m) => m.machineKey)).toEqual(["machine-b"]);
    expect(listedAfterRemove.removed).toEqual([
      expect.objectContaining({ machineKey: "machine-a", deviceId: "device-a" }),
    ]);

    // Peer machine-b's heartbeat receives device-a in removedDeviceIds so it drops its DPoP pairing.
    const peerHeartbeat = await (await h.registerAs(token, "machine-b", { deviceId: "device-b" })).json() as {
      removedDeviceIds?: string[];
    };
    expect(peerHeartbeat.removedDeviceIds).toEqual(["device-a"]);

    // Deliberately re-adding machine-a restores it to machines and excludes it from removed / removedDeviceIds.
    const freshToken = await mintFreshAuthToken("user_1");
    expect((await h.registerAs(freshToken, "machine-a", { deviceId: "device-a", pairing: true })).status).toBe(200);
    const listedAfterReAdd = await (await h.send("GET", "/account/machines", token)).json() as {
      machines: Array<{ machineKey: string }>;
      removed?: Array<{ machineKey: string; deviceId: string | null }>;
    };
    expect(listedAfterReAdd.machines.map((m) => m.machineKey).sort()).toEqual(["machine-a", "machine-b"]);
    expect(listedAfterReAdd.removed ?? []).toEqual([]);

    const peerAfterReAdd = await (await h.registerAs(token, "machine-b", { deviceId: "device-b" })).json() as {
      removedDeviceIds?: string[];
    };
    expect(peerAfterReAdd.removedDeviceIds ?? []).toEqual([]);
  });

  it("verifies Ed25519 removal-status after direct or forget-then-remove, and fails closed otherwise", async () => {
    const h = signOutHarness();
    const token = await mintToken({ sub: "user_1" });
    const makeKeyPair = () => {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const spki = publicKey.export({ format: "der", type: "spki" });
      return {
        pubkey: `ed25519:${Buffer.from(spki.subarray(spki.length - 32)).toString("base64")}`,
        privateKey,
      };
    };
    const machineKeyPair = makeKeyPair();
    const attackerKeyPair = makeKeyPair();
    const postRemovalStatus = (machineKey: string, userId: string, timestamp: number, signingKey: typeof machineKeyPair.privateKey, rawSig?: string) => {
      const signature = rawSig ?? sign(
        null,
        Buffer.from(machineRemovalStatusMessage(machineKey, userId, timestamp), "utf8"),
        signingKey,
      ).toString("base64");
      return handleRequest(
        new Request(`https://directory.test/account/machines/${encodeURIComponent(machineKey)}/removal-status`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId, timestamp, signature }),
        }),
        h.env,
        h.relay.options,
      );
    };

    expect((await h.registerAs(token, "machine-offline", {
      deviceId: "device-offline",
      pubkey: machineKeyPair.pubkey,
    })).status).toBe(200);

    // Active machine fails closed.
    const now = Date.now();
    expect(await (await postRemovalStatus("machine-offline", "user_1", now, machineKeyPair.privateKey)).json()).toEqual({ removed: false });

    // Forget first, then remove: pubkey must survive through forgotten_machines into revoked_machines.
    expect((await h.send("POST", "/account/machines/machine-offline/forget", token)).status).toBe(200);
    expect((await h.send("DELETE", "/account/machines/machine-offline", token)).status).toBe(200);

    // Valid Ed25519 signature from the removed machine returns { removed: true, signOut: true, revokedAt }.
    const confirmed = await postRemovalStatus("machine-offline", "user_1", now, machineKeyPair.privateKey);
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({
      removed: true,
      signOut: true,
      revokedAt: expect.any(Number),
    });

    // Wrong signing key, tampered signature, wrong userId, stale timestamp, and unknown machine all fail closed.
    expect(await (await postRemovalStatus("machine-offline", "user_1", now, attackerKeyPair.privateKey)).json()).toEqual({ removed: false });
    expect(await (await postRemovalStatus("machine-offline", "user_1", now, machineKeyPair.privateKey, Buffer.alloc(64, 7).toString("base64"))).json()).toEqual({ removed: false });
    expect(await (await postRemovalStatus("machine-offline", "user_other", now, machineKeyPair.privateKey)).json()).toEqual({ removed: false });
    expect(await (await postRemovalStatus("machine-offline", "user_1", now - 10 * 60_000, machineKeyPair.privateKey)).json()).toEqual({ removed: false });
    expect(await (await postRemovalStatus("unknown-machine", "user_1", now, machineKeyPair.privateKey)).json()).toEqual({ removed: false });

    // Deliberately re-pairing makes removal-status fail closed again.
    const freshToken = await mintFreshAuthToken("user_1");
    expect((await h.registerAs(freshToken, "machine-offline", {
      deviceId: "device-offline",
      pubkey: machineKeyPair.pubkey,
      pairing: true,
    })).status).toBe(200);
    expect(await (await postRemovalStatus("machine-offline", "user_1", now, machineKeyPair.privateKey)).json()).toEqual({ removed: false });
  });
});
