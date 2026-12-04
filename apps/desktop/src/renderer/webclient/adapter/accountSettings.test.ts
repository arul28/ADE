/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_SCOPE_ALL } from "../../../shared/accountSettingsScope";
import { BOTS_LIMIT_CODE, BOTS_LIMIT_SENTENCE } from "../../../main/services/bots/botRegistryWrites";
import type { BrowserAccountClient } from "../account/client";
import { createAccountSettingsNamespace } from "./accountSettings";

function makeAccountClient(initialLease = 1) {
  let currentLease = initialLease;
  const client = {
    captureSessionLease: vi.fn(() => ({ generation: currentLease, userId: `user_${currentLease}` })),
    isSessionLeaseCurrent: vi.fn((lease: { generation: number; userId: string } | null) => (
      lease != null && lease.generation === currentLease
    )),
    getAccessToken: vi.fn(async () => `tok_${currentLease}`),
    advanceLease() {
      currentLease += 1;
    },
  };
  return client as unknown as BrowserAccountClient & { advanceLease: () => void };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("webclient accountSettings adapter", () => {
  const fetchMock = vi.fn<Parameters<typeof fetch>, ReturnType<typeof fetch>>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("coalesces concurrent list() calls and serves repeated reads from the session-fenced cache", async () => {
    const client = makeAccountClient(1);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        settings: [
          { scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "dark", updatedAt: "2026-12-03T00:00:00Z" },
        ],
        truncated: false,
      }),
    );

    const ns = createAccountSettingsNamespace(undefined, client);
    const [a, b] = await Promise.all([
      ns.list({ scope: ACCOUNT_SCOPE_ALL }),
      ns.list({ scope: ACCOUNT_SCOPE_ALL }),
    ]);
    const c = await ns.list({ scope: ACCOUNT_SCOPE_ALL });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.ok && a.value.length).toBe(1);
    expect(b.ok && b.value.length).toBe(1);
    expect(c.ok && c.value[0]?.value).toBe("dark");

    // Advancing the session lease invalidates the cached read (account-owned cache fence).
    client.advanceLease();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        settings: [
          { scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "light", updatedAt: "2026-12-03T01:00:00Z" },
        ],
        truncated: false,
      }),
    );

    const d = await ns.list({ scope: ACCOUNT_SCOPE_ALL });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(d.ok && d.value[0]?.value).toBe("light");
  });

  it("batches same-tick set() writes into one PUT with itemResults and preserves per-item 409 limit rejections", async () => {
    const client = makeAccountClient(1);
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        updatedAt: "2026-12-03T02:00:00Z",
        results: [
          { status: "ok", row: { scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "dark", updatedAt: "2026-12-03T02:00:00Z" } },
          { status: "rejected", reason: BOTS_LIMIT_CODE },
        ],
      }),
    );

    const ns = createAccountSettingsNamespace(undefined, client);
    const onChanged = vi.fn();
    const unsub = ns.onChanged?.(onChanged);

    const [first, second] = await Promise.all([
      ns.set({ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "dark" }),
      ns.set({ scope: ACCOUNT_SCOPE_ALL, key: "bots.bot_extra", value: { name: "Extra" } }),
    ]);

    unsub?.();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.method).toBe("PUT");
    const sent = JSON.parse(String(init?.body)) as { itemResults?: boolean; settings?: unknown[] };
    expect(sent.itemResults).toBe(true);
    expect(sent.settings).toHaveLength(2);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect("rejected" in second && second.rejected).toBe(true);
      expect(second.message).toBe(BOTS_LIMIT_SENTENCE);
    }
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("does not extend cache TTL on local writes so remote changes still refresh after the TTL", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-03T02:00:00Z"));
      const client = makeAccountClient(1);
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse(200, {
            settings: [{ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "dark", updatedAt: "2026-12-03T02:00:00Z" }],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse(200, {
            ok: true,
            updatedAt: "2026-12-03T02:00:10Z",
            results: [{ status: "ok", row: { scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "light", updatedAt: "2026-12-03T02:00:10Z" } }],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse(200, {
            settings: [{ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "remote", updatedAt: "2026-12-03T02:00:16Z" }],
          }),
        );

      const ns = createAccountSettingsNamespace(undefined, client);
      await ns.list({ scope: ACCOUNT_SCOPE_ALL });

      // Local write 10 s later patches the row in place without resetting fetchedAtMs.
      vi.advanceTimersByTime(10_000);
      await ns.set({ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "light" });

      // Another 6 s later (16 s since initial GET, past the 15 s TTL), list() must re-fetch.
      vi.advanceTimersByTime(6_000);
      const refreshed = await ns.list({ scope: ACCOUNT_SCOPE_ALL });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(refreshed.ok && refreshed.value[0]?.value).toBe("remote");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let an overlapping GET started during an in-flight PUT overwrite the newly saved cache", async () => {
    const client = makeAccountClient(1);
    let resolvePut!: (res: Response) => void;
    let resolveStaleGet!: (res: Response) => void;

    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          settings: [{ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "dark", updatedAt: "2026-12-03T02:00:00Z" }],
        }),
      )
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePut = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveStaleGet = resolve; }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          settings: [{ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "light", updatedAt: "2026-12-03T02:00:01Z" }],
        }),
      );

    const ns = createAccountSettingsNamespace(undefined, client);
    // Initial read seeds the cache with "dark".
    await ns.list({ scope: ACCOUNT_SCOPE_ALL });

    // Start PUT ("light") and wait until fetch #2 is actually in flight.
    const writePromise = ns.set({ scope: ACCOUNT_SCOPE_ALL, key: "theme", value: "light" });
    await vi.waitFor(() => {
      expect(typeof resolvePut).toBe("function");
    });

    // Start an overlapping GET for an uncached scope while PUT is still in flight.
    const overlappingGet = ns.list({ scope: "other" });
    await vi.waitFor(() => {
      expect(typeof resolveStaleGet).toBe("function");
    });

    // Finish PUT first (patches cache), then finish the stale GET afterwards.
    resolvePut(
      jsonResponse(200, {
        ok: true,
        updatedAt: "2026-12-03T02:00:01Z",
      }),
    );
    await writePromise;

    resolveStaleGet(
      jsonResponse(200, {
        settings: [{ scope: "other", key: "stale", value: "old", updatedAt: "2026-12-03T02:00:00Z" }],
      }),
    );
    await overlappingGet;

    // A subsequent read of "other" must NOT reuse the stale response that overlapped the in-flight PUT.
    const after = await ns.list({ scope: "other" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(after.ok).toBe(true);
    // And the patched "theme" row in ACCOUNT_SCOPE_ALL is intact.
    const allAfter = await ns.list({ scope: ACCOUNT_SCOPE_ALL });
    expect(allAfter.ok && allAfter.value.find((r) => r.key === "theme")?.value).toBe("light");
  });
});
