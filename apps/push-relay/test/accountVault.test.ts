import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { handleAccountVaultRoute, handleDirectoryLinearLeasePublish, MAX_ITEMS_PER_READ } from "../src/accountVault";
import { assertDirectoryProvenance } from "../src/attention";
import { WHERE_AS_BEFORE_KEY } from "../../account-directory/src/whereScope";
import type { AttentionRelayEnv } from "../src/attentionShared";

// Vitest 0.34 resolves bare specifiers through Vite, which cannot see
// `node:sqlite`. `createRequire` loads the builtin directly.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      get(...values: never[]): unknown;
      all(...values: never[]): unknown[];
      run(...values: never[]): { changes?: number | bigint };
    };
  };
};

/**
 * The vault stores credentials sealed with a key this Worker holds — platform
 * encryption, not end-to-end. So the properties worth pinning are: the value
 * round-trips, what lands in D1 is never the plaintext, a key that cannot open
 * a row says so rather than reporting the row as missing, and one account never
 * sees another's.
 */

// 32 bytes, base64. The Worker refuses anything else rather than hashing it,
// so a misconfigured secret is loud instead of silently weak.
const TEST_KEY = btoa("0123456789abcdef0123456789abcdef");

const MIGRATION = ["0009_account_vault.sql", "0016_vault_where.sql"]
  .map((name) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations", name), "utf8"))
  .join(";");

function createDatabase(): { db: D1Database; raw: InstanceType<typeof DatabaseSync> } {
  const raw = new DatabaseSync(":memory:");
  raw.exec(MIGRATION);
  const prepare = (sql: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind(...values: unknown[]) {
        bound = values;
        return statement;
      },
      async first<T>(): Promise<T | null> {
        return (raw.prepare(sql).get(...(bound as never[])) ?? null) as T | null;
      },
      async all<T>(): Promise<{ results: T[] }> {
        return { results: raw.prepare(sql).all(...(bound as never[])) as T[] };
      },
      async run() {
        const result = raw.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(result.changes ?? 0) } };
      },
    };
    return statement;
  };
  const db = {
    prepare,
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  } as unknown as D1Database;
  return { db, raw };
}

const USER = "user_ada";
const OTHER_USER = "user_grace";

describe("account vault", () => {
  let env: AttentionRelayEnv & { VAULT_ENCRYPTION_KEY?: string };
  let raw: InstanceType<typeof DatabaseSync>;

  beforeEach(() => {
    const made = createDatabase();
    raw = made.raw;
    env = { DB: made.db, VAULT_ENCRYPTION_KEY: TEST_KEY } as never;
  });

  async function call(
    method: string,
    pathname: string,
    body?: unknown,
    userId = USER,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const url = new URL(`https://relay.test${pathname}`);
    const request = new Request(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const route = url.pathname.split("/").filter(Boolean).slice(2);
    const response = await handleAccountVaultRoute(request, env, url, userId, route);
    if (!response) return { status: 404, body: {} };
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  const put = (items: unknown[], userId = USER) =>
    call("PUT", "/attention/account/vault", { items, deviceId: "device-1" }, userId);

  const sealed = (over: Record<string, unknown> = {}) => ({
    scope: "all",
    kind: "provider_key",
    key: "anthropic",
    value: "sk-live-abc123",
    ...over,
  });

  it("round-trips a credential", async () => {
    expect((await put([sealed()])).body).toMatchObject({ ok: true, written: 1 });

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toMatchObject([
      { scope: "all", kind: "provider_key", key: "anthropic", value: "sk-live-abc123" },
    ]);
  });

  // The property the whole design exists for: a database dump alone reveals
  // nothing. If this ever fails, the vault is a plaintext table.
  it("never stores the plaintext", async () => {
    await put([sealed({ value: "sk-live-UNIQUEMARKER" })]);

    const stored = raw
      .prepare("select ciphertext from account_vault_items")
      .all() as Array<{ ciphertext: string }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]!.ciphertext).not.toContain("UNIQUEMARKER");
    expect(stored[0]!.ciphertext.startsWith("v1.")).toBe(true);
  });

  it("gives two identical values different stored bytes", async () => {
    await put([sealed({ key: "a" }), sealed({ key: "b" })]);

    const stored = raw
      .prepare("select ciphertext from account_vault_items")
      .all() as Array<{ ciphertext: string }>;
    expect(stored[0]!.ciphertext).not.toBe(stored[1]!.ciphertext);
  });

  // A caller offering pre-sealed bytes assumes an encryption model this Worker
  // does not implement, and storing them would produce a row nothing can open.
  it("refuses an item that supplies its own ciphertext", async () => {
    const result = await put([{ ...sealed(), ciphertext: "v1.AAAA.BBBB" }]);
    expect(result.status).toBe(400);
  });

  // A rotated or wrong key must look like "ADE cannot read this", never like
  // "you never saved it" — otherwise a client overwrites a credential that is
  // still perfectly good on another machine.
  it("reports an unopenable row rather than hiding it", async () => {
    await put([sealed()]);
    env.VAULT_ENCRYPTION_KEY = btoa("ffffffffffffffffffffffffffffffff");

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toMatchObject([{ key: "anthropic", value: null }]);
  });

  // A vault that silently stored plaintext because a secret was missing is
  // worse than one that refuses, because nobody finds out until it matters.
  it("refuses to work at all when no key is configured", async () => {
    delete env.VAULT_ENCRYPTION_KEY;

    expect((await put([sealed()])).status).toBe(503);
    expect((await call("GET", "/attention/account/vault")).status).toBe(503);
  });

  it("refuses a key that is not 32 bytes", async () => {
    env.VAULT_ENCRYPTION_KEY = btoa("too-short");
    expect((await put([sealed()])).status).toBe(503);
  });

  it("refuses a credential kind it does not know how to own", async () => {
    expect((await put([sealed({ kind: "ssh_key" })])).status).toBe(400);
    expect((await put([sealed({ kind: "" })])).status).toBe(400);
  });

  it("accepts the account credential kinds ADE actually stores", async () => {
    for (const kind of ["secret", "provider_key", "integration", "provider_api_key", "linear_refresh_token", "project_secret", "provider_login"]) {
      expect((await put([sealed({ kind, key: `k-${kind}` })])).status, kind).toBe(200);
    }
    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toHaveLength(7);
  });

  it("round-trips a project secret kind", async () => {
    expect((await put([sealed({ kind: "project_secret", key: "DATABASE_URL", value: "postgres://local" })])).body)
      .toMatchObject({ ok: true, written: 1 });

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toMatchObject([
      { scope: "all", kind: "project_secret", key: "DATABASE_URL", value: "postgres://local" },
    ]);
  });

  it("never returns another account's credentials", async () => {
    await put([sealed({ value: "mine" })], USER);
    await put([sealed({ value: "theirs" })], OTHER_USER);

    const mine = await call("GET", "/attention/account/vault", undefined, USER);
    expect(mine.body.items).toMatchObject([{ value: "mine" }]);
  });

  // Same kind, same key, different scope: a repo-scoped Linear token and an
  // account-wide one are two credentials, not one.
  it("keeps the same key in two scopes apart", async () => {
    await put([
      sealed({ kind: "integration", key: "linear", scope: "all", value: "account-wide" }),
      sealed({
        kind: "integration",
        key: "linear",
        scope: "repo:github.com/arul28/ade",
        value: "repo-scoped",
      }),
    ]);

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toHaveLength(2);
  });

  it("keeps the same key under two kinds apart", async () => {
    await put([
      sealed({ kind: "secret", key: "shared-name", value: "a-secret" }),
      sealed({ kind: "provider_key", key: "shared-name", value: "a-key" }),
    ]);

    expect((await call("GET", "/attention/account/vault")).body.items).toHaveLength(2);
  });

  it("replaces a credential in place rather than accumulating versions", async () => {
    await put([sealed({ value: "old" })]);
    await put([sealed({ value: "new" })]);

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toMatchObject([{ value: "new" }]);
  });

  // Revoking has to work from anywhere, including a machine the user no longer
  // has. A vault you can only add to is not a vault.
  it("deletes a credential and stays idempotent", async () => {
    await put([sealed()]);

    const first = await call("DELETE", "/attention/account/vault/all/provider_key/anthropic");
    expect(first.body).toMatchObject({ ok: true, deleted: true });
    const again = await call("DELETE", "/attention/account/vault/all/provider_key/anthropic");
    expect(again.body).toMatchObject({ ok: true, deleted: false });
    expect((await call("GET", "/attention/account/vault")).body.items).toEqual([
      expect.objectContaining({ key: "anthropic", deleted: true, value: null }),
    ]);
  });

  it("rejects the whole batch when one item is bad, writing nothing", async () => {
    const result = await put([sealed(), sealed({ kind: "ssh_key", key: "other" })]);
    expect(result.status).toBe(400);
    expect((await call("GET", "/attention/account/vault")).body.items).toHaveLength(0);
  });

  // The MCP servers registry keeps a server's secrets under
  // `mcp/<server>/<env|header|oauth>/<name>`. One such key used to fail every
  // batch it rode in, which stopped a machine's whole vault from syncing.
  it("stores, reads and deletes the MCP registry's slash-separated keys", async () => {
    const keys = ["mcp/openrouter/oauth/token", "mcp/my-server_2/env/-API_KEY", "mcp/x/header/Authorization"];
    expect((await put(keys.map((key) => sealed({ kind: "secret", key })))).body)
      .toMatchObject({ ok: true, written: 3 });
    const read = await call("GET", "/attention/account/vault");
    expect((read.body.items as Array<{ key: string }>).map((item) => item.key).sort()).toEqual([...keys].sort());

    const removed = await call("DELETE", `/attention/account/vault/all/secret/${encodeURIComponent(keys[0]!)}`);
    expect(removed.body).toMatchObject({ ok: true, deleted: true });
    // A proxy that decoded the `%2F` on the way still names the same key.
    const decoded = await call("DELETE", `/attention/account/vault/all/secret/${keys[1]}`);
    expect(decoded.body).toMatchObject({ ok: true, deleted: true });
  });

  it.each([
    ["a parent segment", "mcp/../token"],
    ["a dot segment", "mcp/./token"],
    ["an empty segment", "mcp//token"],
    ["a leading slash", "/mcp/token"],
    ["a trailing slash", "mcp/token/"],
    ["a control character", "mcp/to\u0001ken"],
    ["a space", "mcp/my token"],
  ])("refuses a key with %s", async (_label, key) => {
    expect((await put([sealed({ kind: "secret", key })])).status).toBe(400);
    expect((await call("DELETE", `/attention/account/vault/all/secret/${encodeURIComponent(key)}`)).status).toBe(400);
  });

  // A client that asks for per-item answers gets them: one refused or stale
  // item no longer holds back the rest, and it learns which one and why. A
  // write older than the stored row (an eight-day-old queued Linear token
  // after another machine rotated it) comes back with that row to adopt.
  it("answers each item on its own when asked, writing the good ones", async () => {
    await put([sealed({ kind: "linear_refresh_token", key: "default", value: "rotated", refreshOwner: "device-1" })]);
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
    const result = await call("PUT", "/attention/account/vault", {
      itemResults: true,
      sentAt: new Date().toISOString(),
      deviceId: "device-old",
      items: [
        sealed(),
        sealed({ kind: "ssh_key", key: "other" }),
        sealed({ key: "big", value: "x".repeat(10_000) }),
        sealed({ kind: "linear_refresh_token", key: "default", value: "eight-days-old", writtenAt: eightDaysAgo }),
        // A provider sign-in is a whole login file, so its kind alone has room for 16,000.
        sealed({ kind: "provider_login", key: "codex", value: "y".repeat(16_000) }),
        sealed({ kind: "provider_login", key: "too-big", value: "y".repeat(16_001) }),
      ],
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      written: 2,
      results: [
        { status: "written" },
        { status: "rejected", reason: "unknown kind" },
        { status: "rejected", reason: "value too large" },
        { status: "stale", current: { key: "default", value: "rotated", refreshOwner: "device-1" } },
        { status: "written" },
        { status: "rejected", reason: "value too large" },
      ],
    });
    const items = (await call("GET", "/attention/account/vault")).body.items as Array<{ key: string; value: string }>;
    expect(items.map((item) => [item.key, item.value.length]).sort()).toEqual([["anthropic", expect.any(Number)], ["codex", 16_000], ["default", "rotated".length]]);
  });

  describe("a write made before the stored row", () => {
    const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
    const DAY = 24 * 60 * 60_000;

    // Wins: made after the stored row; made just now on a machine whose clock
    // runs a day slow (corrected by its own `sentAt`); or made while this same
    // device's earlier write was still in flight.
    it.each([
      { label: "made after the stored row", writtenAt: () => at(60_000), sentAt: () => at(60_000), deviceId: "device-old" },
      { label: "made just now on a day-slow clock", writtenAt: () => at(-DAY), sentAt: () => at(-DAY), deviceId: "device-old" },
      { label: "made by the device that wrote the stored row", writtenAt: () => at(-DAY), sentAt: () => at(0), deviceId: "device-1" },
      {
        label: "made by the device that deleted the stored row",
        writtenAt: () => at(-DAY),
        sentAt: () => at(0),
        deviceId: "device-1",
        deletedFirst: true,
      },
    ])("is written when $label", async ({ writtenAt, sentAt, deviceId, deletedFirst }) => {
      await put([sealed({ value: "stored" })]);
      if (deletedFirst) await call("DELETE", "/attention/account/vault/all/provider_key/anthropic?deviceId=device-1");
      raw.exec(`update account_vault_items set updated_at = '${at(-60_000)}'`);
      const result = await call("PUT", "/attention/account/vault", {
        itemResults: true, sentAt: sentAt(), deviceId, items: [sealed({ value: "mine", writtenAt: writtenAt() })],
      });
      expect(result.body).toMatchObject({ ok: true, written: 1, results: [{ status: "written" }] });
      expect((await call("GET", "/attention/account/vault")).body.items).toMatchObject([{ value: "mine" }]);
    });

    it.each([
      { label: "an older delete from another device", writtenAt: -DAY, deviceId: "device-old", deleted: false },
      { label: "a newer delete", writtenAt: 1_000, deviceId: "device-old", deleted: true },
      { label: "an older delete from the device that wrote it", writtenAt: -DAY, deviceId: "device-1", deleted: true },
    ])("answers $label against the stored row", async ({ writtenAt, deviceId, deleted }) => {
      await put([sealed({ value: "kept" })]);
      const result = await call(
        "DELETE",
        `/attention/account/vault/all/provider_key/anthropic?writtenAt=${encodeURIComponent(at(writtenAt))}`
          + `&sentAt=${encodeURIComponent(at(0))}&deviceId=${deviceId}`,
      );
      if (deleted) {
        expect(result.body).toMatchObject({ ok: true, deleted: true });
      } else {
        expect(result.status).toBe(409);
        expect(result.body).toMatchObject({ code: "stale", current: { key: "anthropic", value: "kept" } });
      }
      expect((await call("GET", "/attention/account/vault")).body.items)
        .toMatchObject([deleted ? { deleted: true, value: null } : { value: "kept" }]);
    });
  });

  it("bounds the value", async () => {
    expect((await put([sealed({ value: "x".repeat(10_000) })])).status).toBe(400);
    expect((await put([sealed({ value: "" })])).status).toBe(400);
  });

  // Nothing rotating is stored yet, but the column is what lets one join later
  // without repeating the two-machines-one-refresh-token bug.
  it("records which machine may refresh a rotating credential", async () => {
    await put([sealed({ kind: "integration", key: "linear", refreshOwner: "machine-abc" })]);

    const read = await call("GET", "/attention/account/vault");
    expect(read.body.items).toMatchObject([{ refreshOwner: "machine-abc" }]);
  });

  it("leaves refreshOwner null for a credential that never rotates", async () => {
    await put([sealed()]);
    expect((await call("GET", "/attention/account/vault")).body.items)
      .toMatchObject([{ refreshOwner: null }]);
  });

  // Same page-boundary bug as settings, one column wider: the vault's tiebreak
  // has to include `item_kind` because the primary key does.
  it("walks every item exactly once when a whole page shares one updated_at", async () => {
    const stamp = "2031-05-05T05:05:05.000Z";
    const total = MAX_ITEMS_PER_READ + 5;
    const insert = raw.prepare(`
      insert into account_vault_items(
        user_id, scope_key, item_kind, item_key, ciphertext, updated_at,
        writer_device_id, refresh_owner
      ) values (?, 'all', 'secret', ?, 'v1.unreadable.unreadable', ?, 'device-1', null)
    `);
    for (let index = 0; index < total; index += 1) {
      insert.run(...([USER, `bulk.${String(index).padStart(5, "0")}`, stamp] as never[]));
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const suffix: string = cursor ? `?since=${cursor}` : "";
      const read = await call("GET", `/attention/account/vault${suffix}`);
      for (const item of read.body.items as Array<Record<string, unknown>>) {
        seen.push(item.key as string);
      }
      cursor = read.body.cursor as string | null;
      if (!read.body.truncated) break;
    }

    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total);
  });

  it("still accepts a legacy bare-timestamp cursor", async () => {
    await put([sealed()]);
    const legacy = new Date().toISOString();
    raw.exec("update account_vault_items set updated_at = '2000-01-01T00:00:00.000Z'");
    const read = await call(
      "GET",
      `/attention/account/vault?since=${encodeURIComponent(legacy)}`,
    );
    expect(read.body.items).toHaveLength(0);
  });

  // The keys list exists so status views never open a credential: no value
  // may ride on it, and it shows only the caller's live rows of one scope.
  it("lists keys without values, and reads one named item", async () => {
    await put([
      sealed(),
      sealed({ kind: "provider_login", key: "antigravity/default", value: "login-blob" }),
      sealed({ key: "openai", value: "sk-gone" }),
      sealed({ scope: "repo:github.com/o/r", key: "repo-only", value: "sk-repo" }),
    ]);
    await put([sealed({ key: "other-account", value: "sk-other" })], OTHER_USER);
    await call("DELETE", "/attention/account/vault/all/provider_key/openai?deviceId=device-1");

    const keys = await call("GET", "/attention/account/vault/keys?scope=all");
    expect(keys.body.items).toEqual([
      { scope: "all", kind: "provider_key", key: "anthropic", updatedAt: expect.any(String) },
      { scope: "all", kind: "provider_login", key: "antigravity/default", updatedAt: expect.any(String) },
    ]);
    expect(JSON.stringify(keys.body)).not.toMatch(/sk-|login-blob/);
    const logins = await call("GET", "/attention/account/vault/keys?scope=all&kind=provider_login");
    expect(logins.body.items).toEqual([expect.objectContaining({ key: "antigravity/default" })]);

    const one = await call("GET", "/attention/account/vault/item?scope=all&kind=provider_key&key=anthropic");
    expect(one.body.item).toMatchObject({ key: "anthropic", value: "sk-live-abc123" });
    const missing = await call("GET", "/attention/account/vault/item?scope=all&kind=provider_key&key=other-account");
    expect(missing).toEqual({ status: 200, body: { ok: true, item: null } });
  });

  // The account directory's cron publishes a Linear grant it renewed, with the
  // directory secret and no account token. It may only replace the item that
  // still holds the refresh token the directory spent (linearRenewal.ts).
  it("replaces a Linear item over the directory lease route only while it holds the spent refresh token", async () => {
    const scope = "repo:github.com/o/r";
    const linear = (refreshToken: string) => JSON.stringify({ v: 1, authMode: "oauth", token: `a-${refreshToken}`, refreshToken, expiresAt: null, clientId: "c" });
    const lease = async (body: Record<string, unknown>, headers: Record<string, string> = { "x-ade-directory-auth": "directory-secret" }, userId = USER) => {
      const url = new URL(`https://relay.test/directory/accounts/${userId}/vault/linear-lease`);
      const response = await handleDirectoryLinearLeasePublish(
        new Request(url, { method: "PUT", headers, body: JSON.stringify({ scope, refreshOwner: "ade-cloud-directory", ...body }) }),
        { ...env, DIRECTORY_AUTH_SECRET: "directory-secret" } as never,
        url,
        assertDirectoryProvenance as never,
        async (_env, clerkUserId) => [clerkUserId],
      );
      return { status: response!.status, body: await response!.json() as Record<string, unknown> };
    };
    const value = async (userId = USER) =>
      ((await call("GET", `/attention/account/vault/item?scope=${scope}&kind=integration&key=linear`, undefined, userId)).body.item as { value: string; refreshOwner: string | null } | null);

    await put([sealed({ scope, kind: "integration", key: "linear", value: linear("r0") })]);
    await put([sealed({ scope, kind: "integration", key: "linear", value: linear("r0") })], OTHER_USER);

    expect((await lease({ spentRefreshToken: "r0", value: linear("r1") }, {})).status).toBe(403);
    expect((await lease({ spentRefreshToken: "r0", value: linear("r1") }, { "x-ade-directory-auth": "directory-secret", origin: "https://app.ade-app.dev" })).status).toBe(403);
    expect((await lease({ spentRefreshToken: "r0", value: linear("r1"), scope: "all" })).status).toBe(400);
    // Not the spent token: a new sign-in is never overwritten.
    expect((await lease({ spentRefreshToken: "r-other", value: linear("r1") })).body).toEqual({ ok: true, written: 0 });
    expect(JSON.parse((await value())!.value).refreshToken).toBe("r0");

    expect((await lease({ spentRefreshToken: "r0", value: linear("r1") })).body).toEqual({ ok: true, written: 1 });
    expect(await value()).toMatchObject({ refreshOwner: "ade-cloud-directory" });
    expect(JSON.parse((await value())!.value).refreshToken).toBe("r1");
    expect(JSON.parse((await value(OTHER_USER))!.value).refreshToken).toBe("r0");
    // Once replaced, the same publish finds nothing to replace.
    expect((await lease({ spentRefreshToken: "r0", value: linear("r2") })).body).toEqual({ ok: true, written: 0 });
    await call("DELETE", `/attention/account/vault/${encodeURIComponent(scope)}/integration/linear?deviceId=device-1`);
    expect((await lease({ spentRefreshToken: "r1", value: linear("r3") })).body).toEqual({ ok: true, written: 0 });
  });

  it("refuses the item and keys reads from a browser", async () => {
    await put([sealed()]);
    for (const pathname of [
      "/attention/account/vault/item?scope=all&kind=provider_key&key=anthropic",
      "/attention/account/vault/keys?scope=all",
    ]) {
      const url = new URL(`https://relay.test${pathname}`);
      const response = await handleAccountVaultRoute(
        new Request(url, { headers: { origin: "https://app.ade-app.dev" } }),
        env,
        url,
        USER,
        url.pathname.split("/").filter(Boolean).slice(2),
      );
      expect(response?.status).toBe(403);
      expect(await response?.text()).not.toContain("sk-live");
    }
  });

  it("hands a sign-in's value only to the computers it is for, on every route that answers a value", async () => {
    const login = { scope: "all", kind: "provider_login", key: "codex/aaaaaaaaaaaa.base", value: "login-UNIQUEMARKER" };
    const ref = { scope: login.scope, kind: login.kind, key: login.key };
    const from = (machine: string, headers: Record<string, string> = {}) => ({ "x-ade-machine-key": machine, "x-ade-vault-where": "1", ...headers });
    const path = `/attention/account/vault/all/provider_login/${encodeURIComponent(login.key)}`;
    /** Every answer that can hold the value, as `headers` gets it. */
    const answers = async (headers: Record<string, string>): Promise<string[]> => {
      const stale = { ...login, value: "other", ifRevision: "absent" };
      return (await Promise.all([
        call("GET", "/attention/account/vault", undefined, USER, headers),
        call("GET", `/attention/account/vault/item?scope=all&kind=provider_login&key=${encodeURIComponent(login.key)}`, undefined, USER, headers),
        call("PUT", "/attention/account/vault", { items: [stale], itemResults: true, deviceId: "other-device" }, USER, headers),
        call("DELETE", `${path}?ifRevision=absent`, undefined, USER, headers),
      ])).map((answer) => JSON.stringify(answer.body));
    };
    const gets = async (headers: Record<string, string>): Promise<boolean> => {
      const found = (await answers(headers)).map((answer) => answer.includes("UNIQUEMARKER"));
      expect(new Set(found).size).toBe(1);
      return found[0]!;
    };
    const set = (body: Record<string, unknown>) => call("PUT", "/attention/account/vault/where", { items: [ref], ...body });

    await put([login]);
    expect([await gets(from("laptop")), await gets({})]).toEqual([true, true]);

    await set({ machine: "laptop", on: false });
    expect([await gets(from("laptop")), await gets(from("desktop")), await gets(from("new-computer"))]).toEqual([false, true, true]);
    // The app that knows the where hears "not for you"; one that does not hears a removal, never a damaged value.
    expect((await call("GET", "/attention/account/vault", undefined, USER, from("laptop"))).body.items)
      .toMatchObject([{ value: null, withheld: true, where: { mode: "except", machines: [WHERE_AS_BEFORE_KEY, "laptop"] } }]);
    expect((await call("GET", "/attention/account/vault", undefined, USER, { "x-ade-machine-key": "laptop" })).body.items)
      .toMatchObject([{ value: null, deleted: true }]);

    // The owner's next renewal (an ordinary write) does not widen it, from an older app either.
    await put([{ ...login, value: "renewed-UNIQUEMARKER" }]);
    expect(await gets(from("laptop"))).toBe(false);

    // DAEX Cloud is one place, whatever computer of it asks.
    await set({ machine: "__ade_cloud__", on: false });
    expect([await gets(from("cloud-1", { "x-ade-machine-kind": "cloud" })), await gets(from("desktop"))]).toEqual([false, true]);

    await set({ machine: "laptop", on: true });
    expect(await gets(from("laptop"))).toBe(true);

    // Signed out everywhere: nothing left to hand out, and every computer that returns hears why.
    await set({ end: true });
    expect((await call("GET", "/attention/account/vault", undefined, USER, from("desktop"))).body.items)
      .toMatchObject([{ value: null, deleted: true, where: { mode: "only", machines: [] } }]);
    expect(raw.prepare("select ciphertext from account_vault_items").all()).toEqual([{ ciphertext: "" }]);

    // A sign-in made again at the same key starts over, whoever writes it.
    await put([login]);
    expect(await gets(from("laptop"))).toBe(true);
  });

  it("changes every copy of an account together, or none while another writer keeps winning one of them", async () => {
    const copies = ["aaaaaaaaaaaa", "bbbbbbbbbbbb"].map((origin) => ({ scope: "all", kind: "provider_login", key: `codex/${origin}.base`, value: origin }));
    await put(copies);
    const real = env.DB;
    const turnOff = async (races: number) => {
      env.DB = {
        prepare: (sql: string) => {
          if (sql.includes("set where_scope") && races-- > 0) {
            raw.prepare("update account_vault_items set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') where item_key = 'codex/bbbbbbbbbbbb.base'").run();
          }
          return real.prepare(sql);
        },
      } as unknown as typeof real;
      const answer = await call("PUT", "/attention/account/vault/where", {
        items: copies.map(({ scope, kind, key }) => ({ scope, kind, key })), machine: "laptop", on: false,
      });
      env.DB = real;
      const changed = raw.prepare("select where_scope from account_vault_items").all().filter((row) => (row as { where_scope: unknown }).where_scope != null);
      return [answer.status, changed.length];
    };
    expect(await turnOff(99)).toEqual([409, 0]);
    expect(await turnOff(1)).toEqual([200, 2]);
  });

  it("does not answer routes that are not its own", async () => {
    const url = new URL("https://relay.test/attention/account/settings");
    const response = await handleAccountVaultRoute(
      new Request(url),
      env,
      url,
      USER,
      ["settings"],
    );
    expect(response).toBeNull();
  });
});
