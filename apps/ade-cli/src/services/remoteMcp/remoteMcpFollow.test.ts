import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteMcpConnectionSummary } from "../../../../desktop/src/shared/types/remoteMcp";
import type { MachineRead, McpOccurrence } from "./remoteMcpEventCatalog";
import { createMcpWebhooks } from "./remoteMcpEventWebhooks";
import { createMcpFollows } from "./remoteMcpFollow";
import type { RemoteMcpVault } from "./remoteMcpStore";

/**
 * `follow` through its own seams: the tool and the poll read (remoteMcpFollow.ts)
 * and the pass that ends a follow whose address is dead (remoteMcpEventWebhooks.ts).
 * The account vault is a map here and the network is the POST function; both
 * are what every machine of the account shares or talks to.
 */

const posts = vi.hoisted(() => [] as Array<{ url: string; body: Record<string, unknown> }>);

vi.mock("../../../../desktop/src/main/services/net/publicHttpsPost", async (original) => ({
  ...(await original<typeof import("../../../../desktop/src/main/services/net/publicHttpsPost")>()),
  postToPublicHttps: async (url: string, _headers: Record<string, string>, body: string) => {
    posts.push({ url, body: JSON.parse(body) as Record<string, unknown> });
    return { status: 200 };
  },
}));

const SELF = "machine-self";
const OTHER = "machine-other";
const DAY = 24 * 60 * 60_000;
const CONNECTION = {
  id: "conn-1",
  kind: "oauth",
  label: "Bot",
  scope: "write",
  tokenHint: "abcd",
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
  redirectHost: null,
  onlyMachine: null,
  app: null,
} as unknown as RemoteMcpConnectionSummary;

/** The account vault as one machine sees it: rows by key, each with the time it last changed. */
function memoryVault() {
  const rows = new Map<string, { value: string; updatedAt: string }>();
  let writes = 0;
  const vault = {
    list: () => [...rows].map(([key, row]) => ({ kind: "ade_mcp", key, deleted: false, readable: true, updatedAt: row.updatedAt })),
    get: (_scope: string, _kind: string, key: string) => rows.get(key)?.value ?? null,
    set: (_scope: string, _kind: string, key: string, value: string) => {
      rows.set(key, { value, updatedAt: String(writes += 1) });
      return true;
    },
    remove: (_scope: string, _kind: string, key: string) => rows.delete(key),
  } as unknown as RemoteMcpVault;
  return { vault, keys: () => [...rows.keys()].sort() };
}

function webhooksOn(vault: RemoteMcpVault, connectionLive: boolean) {
  const emptyRead: MachineRead = { events: [], part: "", truncated: false, hasMore: false };
  return createMcpWebhooks({
    vault,
    connection: () => (connectionLive ? CONNECTION : null),
    servingHere: () => true,
    syncSoon: () => {},
    warn: () => {},
    now: () => Date.now(),
    selfKey: () => SELF,
    readHere: async () => emptyRead,
    machineKeyNamed: async () => SELF,
  });
}

function followsOn(webhooks: ReturnType<typeof createMcpWebhooks>) {
  return createMcpFollows({
    webhooks: webhooks.follows,
    now: () => Date.now(),
    selfKey: () => SELF,
    listProjects: () => [],
    machineKeyNamed: async () => SELF,
    // This machine sees only the child chat, on lane-a of proj-1.
    chatLane: async (sessionId) => (sessionId === "child-1" ? { laneId: "lane-a", project: "proj-1" } : null),
    accountProjectIdOf: () => null,
    warn: () => {},
  });
}

const event = (eventId: string, name: McpOccurrence["name"], data: Record<string, unknown>): McpOccurrence =>
  ({ eventId, name, timestamp: "2026-06-01T00:00:00.000Z", data });

afterEach(() => {
  vi.useRealTimers();
  posts.length = 0;
});

describe("DAEX MCP follow", () => {
  it("reads one cursor for every follow, a followed child chat, and the PR events of its lane", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-06-01T00:00:00.000Z") });
    const follows = followsOn(webhooksOn(memoryVault().vault, true));

    const first = await follows.call(CONNECTION, { session: "child-1" });
    const firstCursor = (first.structuredContent as { cursor?: string }).cursor;
    expect(firstCursor, "a follow read by poll gives a cursor").toBeTruthy();
    // The app follows a second thing later: its updates of the first must not be skipped.
    vi.setSystemTime(Date.now() + 60_000);
    const second = await follows.call(CONNECTION, { project: "proj-1" });
    expect((second.structuredContent as { cursor?: string }).cursor).toBe(firstCursor);

    const reads: Array<Record<string, unknown>> = [];
    const page = await follows.pollFollowed(CONNECTION, {}, async (_names, args) => {
      reads.push(args);
      return {
        events: [
          // The followed chat, though another chat started it.
          event("followed-child", "chat.turn_ended", { sessionId: "child-1", parentSessionId: "parent-1", projectId: "proj-9" }),
          // Another child chat of the followed project: the project follow leaves it out.
          event("other-child", "chat.turn_ended", { sessionId: "child-2", parentSessionId: "parent-1", projectId: "proj-1" }),
          event("project-chat", "chat.turn_ended", { sessionId: "top-1", parentSessionId: null, projectId: "proj-1" }),
          // A PR names no chat: the chat follow takes it by the chat's lane.
          event("lane-pr", "pr.changed", { laneId: "lane-a", projectId: "proj-1" }),
          event("same-lane-id-other-project", "pr.changed", { laneId: "lane-a", projectId: "proj-2" }),
          event("other-project-pr", "pr.changed", { laneId: "lane-b", projectId: "proj-2" }),
        ],
        cursor: "next",
        truncated: false,
        hasMore: false,
        unread: [],
      };
    });

    expect(reads).toEqual([{ include_subagents: true }]);
    expect(page?.events.map((entry) => entry.eventId)).toEqual(["followed-child", "project-chat", "lane-pr"]);
    expect(page?.following).toBe(2);
  });

  // The address and its signing secret live in the account vault. They go when
  // the app is removed or its address stays dead, and never for one failure.
  it.each<{
    label: string;
    connectionLive: boolean;
    savedBy: string;
    savedAgo: number;
    failingSinceAgo?: number;
    lastFailureAgo?: number;
    ended: string | null;
  }>([
    { label: "a removed app, a day after another machine saved the address", connectionLive: false, savedBy: OTHER, savedAgo: 2 * DAY, ended: "connection_removed" },
    { label: "a removed app, within the day its own machine has to end it", connectionLive: false, savedBy: OTHER, savedAgo: 60 * 60_000, ended: null },
    { label: "one failure 15 days ago and no event since", connectionLive: true, savedBy: SELF, savedAgo: 30 * DAY, failingSinceAgo: 15 * DAY, ended: null },
    { label: "failures from 15 days ago until yesterday", connectionLive: true, savedBy: SELF, savedAgo: 30 * DAY, failingSinceAgo: 15 * DAY, lastFailureAgo: DAY, ended: "delivery_failed" },
  ])("ends a follow and drops its address only when the address is dead: $label", async (row) => {
    vi.useFakeTimers({ now: Date.parse("2026-06-01T00:00:00.000Z") });
    const now = Date.now();
    const { vault, keys } = memoryVault();
    const set = (key: string, value: Record<string, unknown>) => vault.set("all", "ade_mcp", key, JSON.stringify(value));
    set("event-callback:conn-1", {
      v: 1,
      connectionId: "conn-1",
      url: "https://hooks.example.com/daex",
      secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
      savedAt: now - row.savedAgo,
      savedBy: row.savedBy,
      ...(row.failingSinceAgo === undefined ? {} : { failingSince: now - row.failingSinceAgo }),
      ...(row.lastFailureAgo === undefined ? {} : { lastFailureAt: now - row.lastFailureAgo }),
    });
    set("event-sub:follow-1", {
      v: 2,
      id: "follow-1",
      connectionId: "conn-1",
      name: "chat.turn_ended",
      names: ["chat.turn_ended", "chat.deleted"],
      arguments: { session: "chat-1" },
      url: "",
      secret: "",
      createdAt: now - row.savedAgo,
      startAt: now - row.savedAgo,
      refreshBefore: Number.MAX_SAFE_INTEGER,
      cursor: null,
      machineKey: null,
      servedBy: OTHER,
    });

    webhooksOn(vault, row.connectionLive).refresh();
    // The pass, the end's POST, and the pass after it that drops the address.
    for (let pass = 0; pass < 4; pass += 1) await vi.advanceTimersByTimeAsync(300);

    const ends = posts.filter((post) => post.body.type === "ended");
    if (row.ended) {
      expect(ends.map((post) => [post.url, post.body.reason])).toEqual([["https://hooks.example.com/daex", row.ended]]);
      expect(keys()).toEqual([]);
    } else {
      expect(ends).toEqual([]);
      expect(keys()).toEqual(["event-callback:conn-1", "event-sub:follow-1"]);
    }
  });
});
