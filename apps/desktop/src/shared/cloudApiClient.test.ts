import { describe, expect, it, vi } from "vitest";
import { createCloudApiClient } from "./cloudApiClient";

function jwtWithSub(sub: string | null): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(sub ? { sub } : { aud: "test" })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("createCloudApiClient bootstrap & conditional ETag caching", () => {
  it("calls GET /cloud/bootstrap (and ?instances=0), handles 304 Not Modified, and clears cache", async () => {
    const seen: Array<{ url: string; ifNoneMatch: string | null }> = [];
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const ifNoneMatch = headers.get("if-none-match");
      seen.push({ url: input, ifNoneMatch });
      if (ifNoneMatch === "\"boot-etag-1\"") {
        return new Response(null, { status: 304 });
      }
      if (input.endsWith("/cloud/bootstrap?instances=0")) {
        return new Response(JSON.stringify({
          machines: { machines: [] },
          account: { plan: { id: "max" } },
          instances: null,
        }), { status: 200, headers: { etag: "\"boot-etag-no-inst\"" } });
      }
      return new Response(JSON.stringify({
        machines: { machines: [{ machineKey: "m-1" }] },
        account: { plan: { id: "max" } },
        instances: { data: [{ id: "inst-1", status: "running" }] },
      }), { status: 200, headers: { etag: "\"boot-etag-1\"" } });
    });

    const client = createCloudApiClient({
      baseUrl: "https://directory.example",
      accessToken: () => jwtWithSub("user_1"),
      fetch: fetchImpl,
    });

    const first = await client.bootstrap();
    expect(first?.instances?.data).toHaveLength(1);
    const second = await client.bootstrap();
    expect(second?.instances?.data).toHaveLength(1);

    const withoutInstances = await client.bootstrap({ includeInstances: false });
    expect(withoutInstances?.instances).toBeNull();

    client.clearEtagCache();
    await client.bootstrap();

    expect(seen).toEqual([
      { url: "https://directory.example/cloud/bootstrap", ifNoneMatch: null },
      { url: "https://directory.example/cloud/bootstrap", ifNoneMatch: "\"boot-etag-1\"" },
      { url: "https://directory.example/cloud/bootstrap?instances=0", ifNoneMatch: null },
      { url: "https://directory.example/cloud/bootstrap", ifNoneMatch: null },
    ]);
  });

  it("returns null on HTTP 404 from GET /cloud/bootstrap for older Workers", async () => {
    const client = createCloudApiClient({
      baseUrl: "https://directory.example",
      accessToken: () => jwtWithSub("user_1"),
      fetch: async () => new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 }),
    });
    await expect(client.bootstrap()).resolves.toBeNull();
  });

  it("uses conditional If-None-Match / 304 on GET /cloud/account", async () => {
    const seenIfNoneMatch: Array<string | null> = [];
    const client = createCloudApiClient({
      baseUrl: "https://directory.example",
      accessToken: () => jwtWithSub("user_1"),
      fetch: async (_input, init) => {
        const tag = new Headers(init?.headers).get("if-none-match");
        seenIfNoneMatch.push(tag);
        if (tag === "\"acct-1\"") return new Response(null, { status: 304 });
        return new Response(JSON.stringify({ plan: { id: "plus" } }), {
          status: 200,
          headers: { etag: "\"acct-1\"" },
        });
      },
    });

    const a = await client.account();
    const b = await client.account();
    expect(a).toEqual(b);
    expect(seenIfNoneMatch).toEqual([null, "\"acct-1\""]);
  });
});
