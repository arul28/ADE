import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAccountDirectoryEtagCache,
  fetchAccountMachines,
  parseAccountMachine,
} from "./accountDirectory";

const base = {
  machineKey: "machine-1",
  deviceId: "device-1",
  name: "windows",
  platform: "win32",
  deviceType: "desktop",
  reachableEndpoints: [],
  lastSeenAt: 1_800_000_000_000,
  online: false,
};

describe("parseAccountMachine update state", () => {
  it.each([
    [
      "an install",
      { updateState: "installing", updateTargetVersion: " 1.2.138-beta.28 ", updateStateAt: 1_800_000_000_000 },
      { updateState: "installing", updateTargetVersion: "1.2.138-beta.28", updateStateAt: 1_800_000_000_000 },
    ],
    [
      "an install with a malformed version and time",
      { updateState: "installing", updateTargetVersion: "x".repeat(65), updateStateAt: -5 },
      { updateState: "installing" },
    ],
    ["a download", { updateState: "downloading", updateTargetVersion: "2.0.0", updateStateAt: 1 }, {}],
    ["an unknown state", { updateState: "INSTALLING", updateStateAt: 1 }, {}],
    ["nothing (an older directory)", {}, {}],
  ])("reads %s", (_label, fields, expected) => {
    const machine = parseAccountMachine({ ...base, ...fields });
    expect(machine).not.toBeNull();
    expect({
      updateState: machine?.updateState,
      updateTargetVersion: machine?.updateTargetVersion,
      updateStateAt: machine?.updateStateAt,
    }).toEqual({ updateState: undefined, updateTargetVersion: undefined, updateStateAt: undefined, ...expected });
  });
});

function jwtWithSub(sub: string | null): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(sub ? { sub } : { aud: "test" })).toString("base64url");
  return `${header}.${payload}.sig`;
}

describe("fetchAccountMachines conditional ETag caching", () => {
  afterEach(() => {
    clearAccountDirectoryEtagCache();
  });

  it("sends If-None-Match on repeat reads, serves cached machines on 304, and isolates by JWT sub", async () => {
    const seenHeaders: Array<string | null> = [];
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const ifNoneMatch = headers.get("if-none-match");
      seenHeaders.push(ifNoneMatch);
      if (ifNoneMatch === "\"etag-a1\"") {
        return new Response(null, { status: 304 });
      }
      const auth = headers.get("authorization") ?? "";
      const isUserB = auth.includes(jwtWithSub("user_b"));
      return new Response(
        JSON.stringify({
          machines: [{ ...base, machineKey: isUserB ? "machine-b" : "machine-a" }],
        }),
        {
          status: 200,
          headers: { etag: isUserB ? "\"etag-b1\"" : "\"etag-a1\"" },
        },
      );
    }) as typeof fetch;

    const first = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_a"),
      fetchImpl,
    });
    expect(first.state).toBe("ok");
    expect(first.machines.map((m) => m.machineKey)).toEqual(["machine-a"]);

    const second = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_a"),
      fetchImpl,
    });
    expect(second.state).toBe("ok");
    expect(second.machines.map((m) => m.machineKey)).toEqual(["machine-a"]);

    // Different account must never send user_a's ETag.
    const otherUser = await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_b"),
      fetchImpl,
    });
    expect(otherUser.machines.map((m) => m.machineKey)).toEqual(["machine-b"]);

    // Token without sub claim must skip conditional caching completely.
    await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub(null),
      fetchImpl,
    });
    await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub(null),
      fetchImpl,
    });

    // Clearing cache drops cached ETag for user_a.
    clearAccountDirectoryEtagCache();
    await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_a"),
      fetchImpl,
    });

    // Clearing cache while a request is in flight must prevent resurrecting the cleared entry.
    clearAccountDirectoryEtagCache();
    let releaseInFlight!: () => void;
    const inFlightGate = new Promise<void>((resolve) => { releaseInFlight = resolve; });
    const delayedFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      seenHeaders.push(new Headers(init?.headers).get("if-none-match"));
      await inFlightGate;
      return new Response(
        JSON.stringify({ machines: [{ ...base, machineKey: "machine-a" }] }),
        { status: 200, headers: { etag: "\"etag-a-inflight\"" } },
      );
    }) as typeof fetch;
    const inFlight = fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_a"),
      fetchImpl: delayedFetch,
    });
    clearAccountDirectoryEtagCache();
    releaseInFlight();
    await inFlight;
    await fetchAccountMachines({
      baseUrl: "https://directory.example",
      accessToken: jwtWithSub("user_a"),
      fetchImpl,
    });

    expect(seenHeaders).toEqual([null, "\"etag-a1\"", null, null, null, null, null, null]);
  });
});
