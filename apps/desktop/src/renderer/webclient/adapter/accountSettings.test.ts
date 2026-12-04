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
});
