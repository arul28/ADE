import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_ATTENTION_PREFERENCES,
  type AttentionItem,
  type ProjectInfo,
} from "../../../../shared/types";
import type {
  SyncChatEventPayload,
  SyncChatSubscribeSnapshotPayload,
  SyncFileBlob,
  SyncTerminalHistoryResponsePayload,
  SyncMobileProjectSummary,
  SyncRemoteCommandDescriptor,
  SyncTerminalDataPayload,
  SyncTerminalSnapshotPayload,
} from "../../../../shared/types/sync";
import { isSessionSnoozed } from "../../../../shared/sessionCanonicalState";
import { createAdeWebAdapter } from "../index";
import {
  SESSION_LIFECYCLE_DISCONNECTED_MESSAGE,
  SESSION_LIFECYCLE_UNSUPPORTED_MESSAGE,
} from "../sessionLifecycleSupport";
import type { AdeSyncClient, ChatHandlers, TerminalHandlers } from "../../sync";
import type { BrowserAccountClient, BrowserAccountSnapshot } from "../../account/client";
import { stableCacheKey } from "../infra/cacheKey";
import { createCoalescingReadCache } from "../infra/coalescingReadCache";
import { createProjectState } from "../infra/projectState";
import { isAdeAvailable, isAdeUnavailableError } from "../../../lib/adeAvailability";

/** The bound project on the paired machine: the one place this adapter can route a call. */
const TEST_PIN = {
  kind: "remote",
  key: "remote:env-1:project-1",
  targetId: "env-1",
  runtimeName: "Mac Studio",
  projectId: "project-1",
  rootPath: "/repo",
  displayName: "repo",
} as const;
/** The same machine's second project, after a project handoff. */
const TEST_PIN_2 = { ...TEST_PIN, key: "remote:env-1:project-2", projectId: "project-2" } as const;

import { FILE_DELETE_TIMEOUT_MS } from "../../../../shared/removeTreeTimeouts";
import { connectSentry, type SentryApi } from "../../../../shared/sentry/capture";

const project: ProjectInfo = {
  rootPath: "/repo",
  displayName: "Repo",
  baseRef: "main",
};

function chatEvent(sessionId: string, seq: number, marker: string): SyncChatEventPayload {
  return {
    sessionId,
    seq,
    timestamp: `2026-07-20T00:00:${String(seq).padStart(2, "0")}.000Z`,
    event: { type: "status", status: "started", marker } as never,
  };
}

function transcriptChatEvent(sessionId: string, sequence: number, marker: string): SyncChatEventPayload {
  return {
    sessionId,
    sequence,
    timestamp: `2026-07-20T00:01:${String(sequence).padStart(2, "0")}.000Z`,
    event: { type: "status", status: "started", marker } as never,
  };
}

describe("createAdeWebAdapter", () => {
  let fake: FakeAdeSyncClient;

  beforeEach(() => {
    fake = new FakeAdeSyncClient();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("boots before and after a bound project", async () => {
    const adapter = createAdeWebAdapter(fake.asClient());

    await expect(adapter.ade.app.getProject()).resolves.toBeNull();
    await expect(adapter.ade.app.getWindowSession()).resolves.toMatchObject({
      windowId: null,
      project: null,
      binding: null,
    });

    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.app.getProject()).resolves.toEqual(project);
    await expect(adapter.ade.app.getWindowSession()).resolves.toMatchObject({
      windowId: null,
      project,
      binding: null,
    });

    adapter.dispose();
  });

  it("forwards the CTO attention probe through the paired web transport", async () => {
    fake.descriptors = descriptors(["cto.getAttention"]);
    fake.commandResults.set("cto.getAttention", {
      status: "awaiting-input",
      awaitingInput: true,
      since: "2026-08-01T12:00:00.000Z",
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.cto!.getAttention(TEST_PIN)).resolves.toEqual({
      status: "awaiting-input",
      awaitingInput: true,
      since: "2026-08-01T12:00:00.000Z",
    });
    expect(fake.commandCalls).toContainEqual({
      action: "cto.getAttention",
      args: {},
      opts: { projectId: "project-1" },
    });

    adapter.dispose();
  });

  it("exposes Linear agent and inbox actions through the paired web transport", async () => {
    const actions = [
      "linear_agent.getOverview",
      "linear_agent.startInstall",
      "linear_agent.getInstallSession",
      "linear_agent.registerMember",
      "linear_agent.unregisterMember",
      "linear_agent.updateSettings",
      "linear_agent.uninstall",
      "linear_issue_tracker.listNotifications",
      "linear_issue_tracker.markNotification",
      "linear_issue_tracker.fetchIssueById",
      "linear_issue_tracker.cancelIssue",
    ];
    fake.descriptors = descriptors(actions).map((descriptor) => ({ ...descriptor, scope: "runtime" }));
    const overview = {
      available: true,
      message: null,
      status: null,
      rules: [{ id: "rule-1", name: "Delegations", enabled: true, triggerTypes: ["linear.agent_delegated"], modelId: null, laneMode: null }],
      activeSessions: [],
    };
    const notifications = [{
      id: "notification-1",
      type: "issueMention",
      createdAt: "2026-08-01T12:00:00.000Z",
      readAt: null,
      snoozedUntilAt: null,
      actorName: "Ada",
      actorAvatarUrl: null,
      issueId: "issue-1",
      issueIdentifier: "ADE-123",
      issueTitle: "Agent delegation",
      issueUrl: null,
      issueStateName: "Todo",
      issueStateType: "unstarted",
      commentId: null,
      commentBody: null,
    }];
    fake.commandResults.set("linear_agent.getOverview", overview);
    fake.commandResults.set("linear_agent.startInstall", { sessionId: "install-1" });
    fake.commandResults.set("linear_agent.getInstallSession", { status: "pending" });
    fake.commandResults.set("linear_agent.registerMember", overview);
    fake.commandResults.set("linear_agent.unregisterMember", overview);
    fake.commandResults.set("linear_agent.updateSettings", overview);
    fake.commandResults.set("linear_agent.uninstall", overview);
    fake.commandResults.set("linear_issue_tracker.listNotifications", notifications);
    fake.commandResults.set("linear_issue_tracker.markNotification", undefined);
    fake.commandResults.set("linear_issue_tracker.fetchIssueById", { id: "issue-1", identifier: "ADE-123" });
    fake.commandResults.set("linear_issue_tracker.cancelIssue", { canceled: true, issue: null });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.cto!.getLinearAgentOverview(TEST_PIN)).resolves.toEqual(overview);
    await expect(adapter.ade.cto!.startLinearAgentInstall(TEST_PIN)).resolves.toEqual({ sessionId: "install-1" });
    await expect(adapter.ade.cto!.getLinearAgentInstallSession("install-1", TEST_PIN)).resolves.toEqual({ status: "pending" });
    await expect(adapter.ade.cto!.registerLinearAgentMember({ replace: true }, TEST_PIN)).resolves.toEqual(overview);
    await expect(adapter.ade.cto!.unregisterLinearAgentMember(TEST_PIN)).resolves.toEqual(overview);
    await expect(adapter.ade.cto!.updateLinearAgentSettings({ fallbackMode: "runner", runner: "self" }, TEST_PIN)).resolves.toEqual(overview);
    await expect(adapter.ade.cto!.uninstallLinearAgent(TEST_PIN)).resolves.toEqual(overview);
    await expect(adapter.ade.cto!.getLinearInbox({ first: 20, includeRead: true }, TEST_PIN)).resolves.toEqual(notifications);
    await expect(adapter.ade.cto!.markLinearNotification({ notificationId: "notification-1", action: "archive" }, TEST_PIN)).resolves.toBeUndefined();
    await expect(adapter.ade.cto!.getLinearIssueRelationsIssue("issue-1", TEST_PIN)).resolves.toMatchObject({ identifier: "ADE-123" });
    await expect(adapter.ade.cto!.cancelLinearIssue("issue-1", TEST_PIN)).resolves.toEqual({ canceled: true, issue: null });

    expect(fake.commandCalls.map(({ action }) => action)).toEqual(actions);
    expect(fake.commandCalls.find(({ action }) => action === "linear_agent.updateSettings")?.args).toEqual({
      args: { fallbackMode: "runner", runner: "self" },
    });
    expect(fake.commandCalls.find(({ action }) => action === "linear_issue_tracker.cancelIssue")?.args).toEqual({
      argsList: ["issue-1"],
    });

    adapter.dispose();
  });

  it("keeps distinct argument values in distinct stable cache keys", () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    const distinct = [
      undefined,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -0,
      {},
      { value: undefined },
      [],
      [undefined],
      sparse,
    ].map(stableCacheKey);

    expect(new Set(distinct).size).toBe(distinct.length);
    expect(stableCacheKey({ second: 2, first: 1 })).toBe(
      stableCacheKey({ first: 1, second: 2 }),
    );
  });

  it("evicts resolved read-cache entries at TTL without deleting replacements", async () => {
    vi.useFakeTimers();
    const cache = createCoalescingReadCache(10);
    const first = Promise.resolve("first");
    cache.set("expired", first);
    await first;

    await vi.advanceTimersByTimeAsync(11);
    const remainingKeys: string[] = [];
    cache.invalidate((key) => {
      remainingKeys.push(key);
      return false;
    });
    expect(remainingKeys).toEqual([]);

    const old = Promise.resolve("old");
    cache.set("replaced", old, { ttlMs: 10 });
    await old;
    await vi.advanceTimersByTimeAsync(5);
    const replacement = Promise.resolve("replacement");
    cache.set("replaced", replacement, { ttlMs: 100 });
    await replacement;
    await vi.advanceTimersByTimeAsync(6);
    expect(cache.get("replaced")).toBe(replacement);
  });

  it("does not fall back to a stale active project while a bound project is unresolved", () => {
    fake.activeProjectId = "project-old";
    const state = createProjectState(fake.asClient());
    const nextProject = { rootPath: "/repo-next", displayName: "Repo Next", baseRef: "main" };

    state.bindProject(nextProject);
    expect(state.getProjectId()).toBeNull();

    state.updateCatalog([{ ...fake.projects[0]!, id: "project-next", rootPath: "/repo-next" }]);
    expect(state.getProjectId()).toBe("project-next");

    state.bindProject(null);
    expect(state.getProjectId()).toBe("project-old");
    state.dispose();
  });

  it("keeps the routed host status distinct from ADE Web local status", async () => {
    const adapter = createAdeWebAdapter(fake.asClient());

    const routed = await adapter.ade.sync.getStatus();
    const local = await adapter.ade.sync.getLocalStatus();

    expect(routed.localDevice.deviceId).toBe("env-1");
    expect(local.localDevice).toMatchObject({
      deviceId: "ade-web",
      deviceType: "browser",
    });
    expect(local.localDevice.deviceId).not.toBe(routed.localDevice.deviceId);
    expect(local.currentBrain).toBeNull();
    expect(local.client.state).toBe("disconnected");
    adapter.dispose();
  });

  it("exposes a complete account status surface backed by the browser account client", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "user_3GYkAdapter",
      email: "adapter@example.test",
      name: "Adapter Owner",
      imageUrl: "https://images.example.test/adapter.png",
      expiresAt: "2026-07-18T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    let currentSnapshot: BrowserAccountSnapshot = snapshot;
    const accountClient = {
      getSnapshot: () => currentSnapshot,
      startSignIn: vi.fn(async () => "https://clerk.example/oauth/authorize"),
      signOut: vi.fn(async () => ({ ...snapshot, state: "signed_out" as const })),
      loadMachines: vi.fn(async () => snapshot),
      removeMachine: vi.fn(async (machineKey: string) => ({ ok: true as const, machineKey })),
    } as unknown as BrowserAccountClient;
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    expect(Object.keys(adapter.ade.account).sort()).toEqual([
      "cancelDeviceLogin",
      "cancelLogin",
      "deleteAccount",
      "getLocalMachineIdentity",
      "listMachines",
      "onPairMachineProgress",
      "pairMachine",
      "pollDeviceLogin",
      "pollLogin",
      "removeMachine",
      "renameMachine",
      "repairMachinePairing",
      "signOut",
      "startDeviceLogin",
      "startLogin",
      "status",
      "wipeMachine",
    ]);

    // Present on the surface, deliberately not functional: re-pairing has to run
    // on the machine being repaired (only its brain holds the live push gate),
    // and the sync command channel exposes no `account.*` action for a browser
    // to reach one. So it fails loudly with copy that names the real next step
    // instead of resolving into a no-op that would look like a repair.
    await expect(adapter.ade.account.repairMachinePairing()).rejects.toThrow(
      "Open DAEX on the computer you want to reconnect, then try again there.",
    );

    await expect(adapter.ade.account.status()).resolves.toEqual({
      signedIn: true,
      userId: "user_3GYkAdapter",
      email: "adapter@example.test",
      name: "Adapter Owner",
      imageUrl: "https://images.example.test/adapter.png",
      expiresAt: "2026-07-18T00:00:00.000Z",
      provider: null,
      configured: true,
    });
    await expect(adapter.ade.account.listMachines()).resolves.toEqual({
      state: "ok",
      machines: [],
      message: null,
    });
    await expect(adapter.ade.account.getLocalMachineIdentity()).resolves.toEqual({
      machineKey: "",
      deviceId: "",
    });

    adapter.dispose();
  });

  it("reads account Activity directly and refreshes one rejected browser token", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    let currentSnapshot: BrowserAccountSnapshot = snapshot;
    const getAccessToken = vi.fn(async (options?: { forceRefresh?: boolean }) =>
      options?.forceRefresh ? "fresh-token" : "cached-token");
    const accountClient = {
      getSnapshot: () => currentSnapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken,
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: false,
        error: "account token rejected",
      }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        contractVersion: 1,
        streamId: "account-stream",
        revision: 4,
        generatedAt: "2026-07-29T12:00:00.000Z",
        items: [],
        tombstones: [],
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getSnapshot(3, "account-stream"))
      .resolves.toMatchObject({
        scope: "account",
        streamId: "account-stream",
        revision: 4,
        availability: { state: "ready" },
      });
    expect(getAccessToken).toHaveBeenNthCalledWith(1, { forceRefresh: false });
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(fetchMock.mock.calls.map(([, init]) =>
      (init as RequestInit).headers)).toEqual([
      expect.objectContaining({ authorization: "Bearer cached-token" }),
      expect.objectContaining({ authorization: "Bearer fresh-token" }),
    ]);
    currentSnapshot = { ...snapshot, userId: "account-b" };
    await expect(adapter.ade.attention.acknowledge({
      itemIds: ["stale-account-a-item"],
      seenAt: "2026-07-29T12:01:00.000Z",
    })).rejects.toThrow(/account changed/i);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    adapter.dispose();
  });

  it("chunks a browser Clear all past the relay's 64-id ceiling", async () => {
    // The relay answers 400 for `itemIds.length > 64` before parsing anything
    // else, and this shell used to send the whole list — so a "Clear all" over
    // a large inbox dismissed NOTHING and surfaced a generic invalid-
    // acknowledgment error.
    const itemIds = Array.from({ length: 65 }, (_, index) => `item-${index}`);
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "token"),
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        contractVersion: 1,
        streamId: "account-stream",
        revision: 4,
        generatedAt: "2026-07-29T12:00:00.000Z",
        items: [],
        tombstones: [],
      }), { status: 200 }))
      // First chunk applies cleanly; the one item in the second chunk is
      // refused by its alert fence.
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true, applied: [], stale: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true, applied: [], stale: ["item-64"],
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await adapter.ade.attention.getSnapshot(0, "account-stream");
    const outcome = await adapter.ade.attention.acknowledge({
      itemIds,
      sourceRevisions: Object.fromEntries(itemIds.map((id, index) => [id, index])),
      alertFingerprints: Object.fromEntries(itemIds.map((id) => [id, `alert-${id}`])),
      expectedAccountOwnerId: "account-a",
      dismissedAt: "2026-07-29T12:01:00.000Z",
    });

    const ackBodies = fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/attention/account/ack"))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(ackBodies).toHaveLength(2);
    expect(ackBodies[0].itemIds).toHaveLength(64);
    expect(ackBodies[1].itemIds).toEqual(["item-64"]);
    for (const body of ackBodies) {
      // Every per-item map is rebuilt per chunk — a fence naming an id outside
      // the batch is a 400 for that whole call.
      expect(Object.keys(body.alertFingerprints)).toEqual(body.itemIds);
      expect(Object.keys(body.sourceRevisions)).toEqual(body.itemIds);
      // The owner fence rides on every chunk, not just the first.
      expect(body.expectedAccountOwnerId).toBe("account-a");
      expect(body.dismissedAt).toBe("2026-07-29T12:01:00.000Z");
    }
    // Per-item staleness merges across chunks.
    expect(outcome).toEqual({
      acknowledged: itemIds.filter((id) => id !== "item-64"),
      stale: ["item-64"],
    });
    adapter.dispose();
  });

  it("clears a 200-row browser Clear all and aborts at a failing chunk", async () => {
    const itemIds = Array.from({ length: 200 }, (_, index) => `item-${index}`);
    // A distinct account identity per test: the relay push backoff is module
    // state keyed by `userId:generation`, so a shared key would carry this
    // test's deliberate transport failure into the next one.
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-chunked",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-chunked", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "token"),
    } as unknown as BrowserAccountClient;
    const okAck = () => new Response(JSON.stringify({
      ok: true, applied: [], stale: [],
    }), { status: 200 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        contractVersion: 1,
        streamId: "account-stream",
        revision: 4,
        generatedAt: "2026-07-29T12:00:00.000Z",
        items: [],
        tombstones: [],
      }), { status: 200 }))
      // Four chunks: 64 + 64 + 64 + 8, all applying cleanly.
      .mockResolvedValueOnce(okAck())
      .mockResolvedValueOnce(okAck())
      .mockResolvedValueOnce(okAck())
      .mockResolvedValueOnce(okAck())
      // Second run: chunk 1 lands, chunk 2 fails at the transport.
      .mockResolvedValueOnce(okAck())
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await adapter.ade.attention.getSnapshot(0, "account-stream");
    expect(await adapter.ade.attention.acknowledge({
      itemIds,
      expectedAccountOwnerId: "account-chunked",
    })).toEqual({ acknowledged: itemIds, stale: [] });
    const firstRun = fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/attention/account/ack"))
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    expect(firstRun).toHaveLength(4);
    expect(firstRun.flatMap((body) => body.itemIds)).toEqual(itemIds);

    fetchMock.mockClear();
    // Abort policy: chunk 1 committed at the relay, so it must NOT be rolled
    // back — the renderer rolls back exactly what the two failure lists name,
    // and rolling back a committed chunk is what makes cleared rows reappear.
    //
    // And the failed plus unsent chunks are `unreached`, not `stale`: the relay
    // never answered for them, so nothing about them changed underneath the
    // user, and only `unreached` earns the retry copy.
    expect(await adapter.ade.attention.acknowledge({
      itemIds,
      expectedAccountOwnerId: "account-chunked",
    })).toEqual({
      acknowledged: itemIds.slice(0, 64),
      stale: [],
      unreached: itemIds.slice(64),
      unreachedReason: "Failed to fetch",
    });
    // Aborted, not continued: chunks 3 and 4 were never attempted.
    expect(fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/attention/account/ack"))).toHaveLength(2);
    adapter.dispose();
  });

  it("sends a browser acknowledgment that fits in one request as exactly one request", async () => {
    // Chunking is a ceiling, not a new default of splitting work up — the
    // single-call behaviour this branch restored must not regress.
    const itemIds = Array.from({ length: 64 }, (_, index) => `item-${index}`);
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-single-batch",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-single-batch", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "token"),
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        contractVersion: 1,
        streamId: "account-stream",
        revision: 4,
        generatedAt: "2026-07-29T12:00:00.000Z",
        items: [],
        tombstones: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true, applied: [], stale: [],
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await adapter.ade.attention.getSnapshot(0, "account-stream");
    expect(await adapter.ade.attention.acknowledge({
      itemIds,
      expectedAccountOwnerId: "account-single-batch",
    })).toEqual({ acknowledged: itemIds, stale: [] });
    expect(fetchMock.mock.calls
      .filter(([url]) => String(url).includes("/attention/account/ack"))).toHaveLength(1);
    adapter.dispose();
  });

  it("rejects malformed account Activity responses at the relay boundary", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    let currentSnapshot: BrowserAccountSnapshot = snapshot;
    const accountClient = {
      getSnapshot: () => currentSnapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
    } as unknown as BrowserAccountClient;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      contractVersion: 1,
      streamId: "account-stream",
      revision: 4,
      generatedAt: "2026-07-29T12:00:00.000Z",
      items: [{ id: "missing-required-item-fields" }],
      tombstones: [],
    }), { status: 200 })));
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getSnapshot()).rejects.toThrow(
      "DAEX Activity returned an incompatible response. Update DAEX and retry.",
    );
    adapter.dispose();
  });

  it("validates account Activity preferences before exposing them to the renderer", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    let currentSnapshot: BrowserAccountSnapshot = snapshot;
    const accountClient = {
      getSnapshot: () => currentSnapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
    } as unknown as BrowserAccountClient;
    const {
      dockBadgeScope: _legacyDockBadgeScope,
      ...legacyAccount
    } = DEFAULT_ATTENTION_PREFERENCES.account;
    const {
      machines: _legacyMachines,
      ...legacyPreferences
    } = DEFAULT_ATTENTION_PREFERENCES;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        preferences: DEFAULT_ATTENTION_PREFERENCES,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        preferences: {
          ...legacyPreferences,
          account: legacyAccount,
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        preferences: {
          ...DEFAULT_ATTENTION_PREFERENCES,
          account: { notificationsEnabled: "yes" },
        },
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getPreferences("account-a"))
      .resolves.toEqual(DEFAULT_ATTENTION_PREFERENCES);
    await expect(adapter.ade.attention.getPreferences("account-a"))
      .resolves.toEqual(DEFAULT_ATTENTION_PREFERENCES);
    await expect(adapter.ade.attention.getPreferences("account-a"))
      .rejects.toThrow(
        "Activity preferences were incompatible. Update DAEX and retry.",
      );
    adapter.dispose();
  });

  it("strips device, machine and project overrides from account preference saves", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await adapter.ade.attention.putPreferences("account-a", {
      ...DEFAULT_ATTENTION_PREFERENCES,
      devices: { browser: { notificationsEnabled: false } },
      machines: { studio: { notificationsEnabled: false } },
      projects: { project_a: { notificationsEnabled: false } },
      relayFeatures: ["scope-event-policies"],
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      account: DEFAULT_ATTENTION_PREFERENCES.account,
      mutedSessionIds: DEFAULT_ATTENTION_PREFERENCES.mutedSessionIds,
    });
    adapter.dispose();
  });

  it("patches one machine's notification mute without rewriting the account document", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
    }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.putMachinePreferences!(
      "account-a",
      "studio mac/1",
      { notificationsEnabled: false },
    )).resolves.toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    // The machine key goes in the path, so it has to survive a space and a slash.
    expect(url).toContain("/attention/account/preferences/machines/studio%20mac%2F1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ notificationsEnabled: false });
    expect(init.headers).toMatchObject({ authorization: "Bearer account-token" });

    // A machine mute written after an account switch would land on the wrong
    // account's preferences entirely.
    await expect(adapter.ade.attention.putMachinePreferences!(
      "account-b",
      "studio",
      { notificationsEnabled: false },
    )).rejects.toThrow(/account changed/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    adapter.dispose();
  });

  it("loads real machine Activity from the paired host while signed out", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_out",
      userId: null,
      email: null,
      name: null,
      imageUrl: null,
      expiresAt: null,
      machines: [],
      relayBaseUrls: [],
      message: null,
    };
    let currentSnapshot: BrowserAccountSnapshot = snapshot;
    const accountClient = {
      getSnapshot: () => currentSnapshot,
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    fake.activeProjectId = null;
    fake.descriptors = [
      {
        action: "attention.getMachineSnapshot",
        scope: "runtime",
        policy: { viewerAllowed: true },
      },
      {
        action: "attention.acknowledgeMachine",
        scope: "runtime",
        policy: { viewerAllowed: true, queueable: false },
      },
    ];
    fake.commandResults.set("attention.getMachineSnapshot", {
      contractVersion: 1,
      scope: "machine",
      accountOwnerId: null,
      streamId: "machine:host-1",
      revision: 5,
      generatedAt: "2026-07-29T12:00:00.000Z",
      machines: [{
        machineKey: "host-1",
        name: "Host",
        online: true,
        lastSeenAt: null,
      }],
      items: [{
        contractVersion: 1,
        id: "machine-agent-1",
        revision: 5,
        fingerprint: "machine-agent-1",
        kind: "agent",
        eventKind: "agent_running",
        phase: "running",
        machine: {
          machineKey: "host-1",
          name: "Host",
          online: true,
          lastSeenAt: null,
        },
        project: { projectId: "project-host", name: "Host Project" },
        title: "Agent is working",
        preview: "Implementing account Activity",
        privacyPreview: "Agent is working",
        destination: { kind: "session", sessionId: "session-host" },
        actions: [],
        occurredAt: "2026-07-29T11:59:00.000Z",
        updatedAt: "2026-07-29T12:00:00.000Z",
        seenAt: null,
        dismissedAt: null,
        expiresAt: null,
      }],
      tombstones: [],
    });
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getSnapshot()).resolves.toMatchObject({
      scope: "machine",
      availability: { state: "signed_out", recovery: "sign_in" },
      streamId: "machine:host-1",
      revision: 5,
      items: [{ id: "machine-agent-1" }],
    });
    await adapter.ade.attention.acknowledge({
      itemIds: ["machine-agent-1"],
      sourceRevisions: { "machine-agent-1": 5 },
      expectedAccountOwnerId: null,
      seenAt: "2026-07-29T12:01:00.000Z",
    });
    currentSnapshot = {
      ...snapshot,
      state: "signed_in",
      userId: "account-b",
      email: "b@example.test",
    };
    await expect(adapter.ade.attention.acknowledge({
      itemIds: ["machine-agent-1"],
      sourceRevisions: { "machine-agent-1": 5 },
      expectedAccountOwnerId: null,
      seenAt: "2026-07-29T12:02:00.000Z",
    })).rejects.toThrow(/account changed/i);
    expect(fake.commandCalls).toEqual([
      {
        action: "attention.getMachineSnapshot",
        args: {},
        opts: { projectId: null, timeoutMs: undefined },
      },
      {
        action: "attention.acknowledgeMachine",
        args: {
          itemIds: ["machine-agent-1"],
          sourceRevisions: { "machine-agent-1": 5 },
          expectedAccountOwnerId: null,
          seenAt: "2026-07-29T12:01:00.000Z",
        },
        opts: { projectId: null, timeoutMs: undefined },
      },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    adapter.dispose();
  });

  it("requires a host update instead of fabricating empty signed-out machine data", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_out",
      userId: null,
      email: null,
      name: null,
      imageUrl: null,
      expiresAt: null,
      machines: [],
      relayBaseUrls: [],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
    } as unknown as BrowserAccountClient;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getSnapshot()).resolves.toMatchObject({
      scope: "machine",
      availability: {
        state: "incompatible",
        recovery: "update_host",
        hostName: "Host",
      },
      items: [],
    });
    expect(fake.commandCalls).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    adapter.dispose();
  });

  it("rejects malformed signed-out machine Activity from the paired host", async () => {
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_out",
      userId: null,
      email: null,
      name: null,
      imageUrl: null,
      expiresAt: null,
      machines: [],
      relayBaseUrls: [],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
    } as unknown as BrowserAccountClient;
    fake.descriptors = [{
      action: "attention.getMachineSnapshot",
      scope: "runtime",
      policy: { viewerAllowed: true },
    }];
    fake.commandResults.set("attention.getMachineSnapshot", {
      contractVersion: 1,
      revision: 1,
      generatedAt: "2026-07-29T12:00:00.000Z",
      items: [{ id: "missing-required-item-fields" }],
      tombstones: [],
    });
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);

    await expect(adapter.ade.attention.getSnapshot()).rejects.toThrow(
      "DAEX Activity returned an incompatible response. Update DAEX and retry.",
    );
    adapter.dispose();
  });

  it("connects the owning account machine before opening an Activity destination", async () => {
    const ownerMachine = {
      machineKey: "account-machine-studio",
      deviceId: "host-studio",
      name: "Mac Studio",
      platform: "macOS",
      deviceType: "desktop",
      reachableEndpoints: [],
      lastSeenAt: Date.now(),
      online: true,
    };
    const snapshot: BrowserAccountSnapshot = {
      state: "signed_in",
      userId: "account-a",
      email: "owner@example.test",
      name: "Owner",
      imageUrl: null,
      expiresAt: "2026-07-30T00:00:00.000Z",
      machines: [ownerMachine],
      relayBaseUrls: ["wss://relay.example"],
      message: null,
    };
    const accountClient = {
      getSnapshot: () => snapshot,
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
      getRelayBaseUrls: () => snapshot.relayBaseUrls,
    } as unknown as BrowserAccountClient;
    fake.projects.push({
      ...fake.projects[0],
      id: "project-studio",
      displayName: "Studio Repo",
    });
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);
    const attentionItem: AttentionItem = {
      contractVersion: 1,
      id: "remote-item",
      revision: 1,
      fingerprint: "remote-item",
      kind: "agent",
      eventKind: "agent_running",
      phase: "running",
      machine: {
        machineKey: "runtime-studio",
        accountMachineKey: ownerMachine.machineKey,
        deviceId: ownerMachine.deviceId,
        name: ownerMachine.name,
        online: true,
        lastSeenAt: null,
      },
      project: { projectId: "project-studio", name: "Studio Repo" },
      title: "Remote work",
      preview: "Working",
      privacyPreview: "Agent is working",
      destination: { kind: "session", sessionId: "session-studio" },
      actions: [],
      occurredAt: "2026-07-29T12:00:00.000Z",
      updatedAt: "2026-07-29T12:00:00.000Z",
      seenAt: null,
      dismissedAt: null,
      expiresAt: null,
    };

    await expect(adapter.ade.attention.openItem(attentionItem)).resolves.toBeUndefined();

    expect(fake.accountPairCalls).toHaveLength(1);
    expect(fake.accountPairCalls[0]).toMatchObject({
      machine: { machineKey: "account-machine-studio", deviceId: "host-studio" },
      accountSessionLease: { userId: "account-a", generation: 1 },
    });
    expect(fake.hostDeviceId).toBe("host-studio");
    adapter.dispose();
  });

  it("opens a cross-machine Activity item by root path, in a new tab", async () => {
    const ownerMachine = {
      machineKey: "account-machine-studio",
      deviceId: "host-studio",
      name: "Mac Studio",
      platform: "macOS",
      deviceType: "desktop",
      reachableEndpoints: [],
      lastSeenAt: Date.now(),
      online: true,
    };
    const accountClient = {
      getSnapshot: () => ({
        state: "signed_in",
        userId: "account-a",
        email: "owner@example.test",
        name: "Owner",
        imageUrl: null,
        expiresAt: "2026-07-30T00:00:00.000Z",
        machines: [ownerMachine],
        relayBaseUrls: ["wss://relay.example"],
        message: null,
      }),
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
      getRelayBaseUrls: () => ["wss://relay.example"],
    } as unknown as BrowserAccountClient;
    // A real browser returns null from window.open when "noopener" is in the
    // features string, so the adapter opens blank and cuts the opener itself.
    const tab = { opener: {} as unknown, location: { href: "about:blank" }, close: vi.fn() };
    const open = vi.fn(() => tab);
    vi.stubGlobal("window", {
      location: { origin: "https://app.ade-app.dev", hostname: "app.ade-app.dev" },
      open,
    });
    const navigations: unknown[] = [];
    fake.projects.push({
      ...fake.projects[0]!,
      id: "project-studio",
      displayName: "Studio Repo",
      rootPath: "/Users/arul/Projects/Studio",
    });
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);
    adapter.ade.app.onNavigate!((payload: unknown) => navigations.push(payload));

    try {
      await adapter.ade.attention.openItem({
        contractVersion: 1,
        id: "remote-item",
        revision: 1,
        fingerprint: "remote-item",
        kind: "agent",
        eventKind: "agent_running",
        phase: "running",
        machine: {
          machineKey: "runtime-studio",
          accountMachineKey: ownerMachine.machineKey,
          deviceId: ownerMachine.deviceId,
          name: ownerMachine.name,
          online: true,
          lastSeenAt: null,
        },
        // The owning machine's local uuid — the host registry has never seen it.
        project: {
          projectId: "0b3d2f61-9a44-4a1c-9c65-6a4e0a3f9a11",
          name: "Studio Repo",
          rootPath: "/Users/arul/Projects/Studio",
        },
        title: "Remote work",
        preview: "Working",
        privacyPreview: "Agent is working",
        destination: { kind: "session", sessionId: "session-studio" },
        actions: [],
        occurredAt: "2026-07-29T12:00:00.000Z",
        updatedAt: "2026-07-29T12:00:00.000Z",
        seenAt: null,
        dismissedAt: null,
        expiresAt: null,
      } as AttentionItem);

      expect(fake.projectSwitchCalls).toEqual([{
        projectId: "0b3d2f61-9a44-4a1c-9c65-6a4e0a3f9a11",
        rootPath: "/Users/arul/Projects/Studio",
      }]);
      expect(open).toHaveBeenCalledTimes(1);
      expect(tab.opener).toBeNull();
      expect(tab.location.href).toBe("https://app.ade-app.dev/work?sessionId=session-studio");
      // A new tab owns the destination, so the current one must not move.
      expect(navigations).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      adapter.dispose();
    }
  });

  it("navigates in place when the browser blocks the Activity popup", async () => {
    const ownerMachine = {
      machineKey: "account-machine-studio",
      deviceId: "host-studio",
      name: "Mac Studio",
      platform: "macOS",
      deviceType: "desktop",
      reachableEndpoints: [],
      lastSeenAt: Date.now(),
      online: true,
    };
    const accountClient = {
      getSnapshot: () => ({
        state: "signed_in",
        userId: "account-a",
        email: "owner@example.test",
        name: "Owner",
        imageUrl: null,
        expiresAt: "2026-07-30T00:00:00.000Z",
        machines: [ownerMachine],
        relayBaseUrls: ["wss://relay.example"],
        message: null,
      }),
      captureSessionLease: () => ({ userId: "account-a", generation: 1 }),
      isSessionLeaseCurrent: () => true,
      getAccessToken: vi.fn(async () => "account-token"),
      getRelayBaseUrls: () => ["wss://relay.example"],
    } as unknown as BrowserAccountClient;
    // A popup blocker that did not read this as a user gesture returns null.
    vi.stubGlobal("window", {
      location: { origin: "https://app.ade-app.dev", hostname: "app.ade-app.dev" },
      open: vi.fn(() => null),
    });
    const navigations: unknown[] = [];
    fake.projects.push({
      ...fake.projects[0]!,
      id: "project-studio",
      displayName: "Studio Repo",
      rootPath: "/Users/arul/Projects/Studio",
    });
    const adapter = createAdeWebAdapter(fake.asClient(), undefined, accountClient);
    adapter.ade.app.onNavigate!((payload: unknown) => navigations.push(payload));

    try {
      await adapter.ade.attention.openItem({
        contractVersion: 1,
        id: "remote-item",
        revision: 1,
        fingerprint: "remote-item",
        kind: "agent",
        eventKind: "agent_running",
        phase: "running",
        machine: {
          machineKey: "runtime-studio",
          accountMachineKey: ownerMachine.machineKey,
          deviceId: ownerMachine.deviceId,
          name: ownerMachine.name,
          online: true,
          lastSeenAt: null,
        },
        project: {
          projectId: "0b3d2f61-9a44-4a1c-9c65-6a4e0a3f9a11",
          name: "Studio Repo",
          rootPath: "/Users/arul/Projects/Studio",
        },
        title: "Remote work",
        preview: "Working",
        privacyPreview: "Agent is working",
        destination: { kind: "session", sessionId: "session-studio" },
        actions: [],
        occurredAt: "2026-07-29T12:00:00.000Z",
        updatedAt: "2026-07-29T12:00:00.000Z",
        seenAt: null,
        dismissedAt: null,
        expiresAt: null,
      } as AttentionItem);

      expect(navigations).toHaveLength(1);
      expect(navigations[0]).toMatchObject({ source: "attention" });
    } finally {
      vi.unstubAllGlobals();
      adapter.dispose();
    }
  });

  it("routes commands through sync with project id stamping and descriptor fallbacks", async () => {
    fake.descriptors = descriptors([
      "lanes.list",
      "work.listSessions",
      "prs.list",
      "git.getChanges",
      "chat.getChatEventHistory",
    ]);
    fake.commandResults.set("lanes.list", [{ id: "lane-1" }]);
    const activityStatus = {
      value: "testing",
      source: "agent",
      updatedAt: "2026-09-23T08:00:00.000Z",
    };
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1", activityStatus }]);
    fake.commandResults.set("prs.list", [{ id: "pr-1" }]);
    fake.commandResults.set("git.getChanges", { files: [{ path: "a.ts" }] });
    fake.commandResults.set("chat.getChatEventHistory", {
      sessionId: "chat-1",
      events: [],
      truncated: false,
      sessionFound: true,
    });
    fake.fileResults.set("deletePath", fileBlob(""));

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.lanes.list(undefined, TEST_PIN)).resolves.toEqual([{ id: "lane-1" }]);
    await expect(adapter.ade.sessions.list(undefined, TEST_PIN)).resolves.toEqual([{
      id: "session-1",
      ptyId: "pty-1",
      activityStatus,
    }]);
    await expect(adapter.ade.prs.listAll(TEST_PIN)).resolves.toEqual([{ id: "pr-1" }]);
    await expect(adapter.ade.diff.getChanges({ laneId: "lane-1" } as never, TEST_PIN)).resolves.toEqual({
      files: [{ path: "a.ts" }],
    });
    await expect(adapter.ade.agentChat.getEventHistory({ sessionId: "chat-1" }, TEST_PIN)).resolves.toMatchObject({
      sessionId: "chat-1",
      sessionFound: true,
    });
    await adapter.ade.files.delete({ workspaceId: "workspace", path: "old.txt" }, TEST_PIN);
    await expect(adapter.ade.lanes.listDeleteProgress(TEST_PIN)).resolves.toEqual([]);

    expect(fake.commandCalls.map((call) => [call.action, call.opts.projectId])).toEqual([
      ["lanes.list", "project-1"],
      ["work.listSessions", "project-1"],
      ["prs.list", "project-1"],
      ["git.getChanges", "project-1"],
      ["chat.getChatEventHistory", "project-1"],
    ]);
    expect(fake.fileCalls).toEqual([
      {
        action: "deletePath",
        args: { workspaceId: "workspace", path: "old.txt" },
        opts: { projectId: "project-1", timeoutMs: FILE_DELETE_TIMEOUT_MS },
      },
    ]);

    adapter.dispose();
  });

  it("rejects an unavailable auto-handoff rule list instead of presenting an empty rule set", async () => {
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.automations.list(TEST_PIN)).rejects.toThrow("automations.list");
    expect(fake.commandCalls.filter((call) => call.action === "automations.list")).toHaveLength(0);

    fake.descriptors = descriptors(["automations.list"]);
    fake.commandErrors.set(
      "automations.list",
      Object.assign(new Error("host unavailable"), { code: "host_unavailable" }),
    );
    await expect(adapter.ade.automations.list(TEST_PIN)).rejects.toThrow("host unavailable");
    expect(fake.commandCalls.filter((call) => call.action === "automations.list")).toHaveLength(1);

    adapter.dispose();
  });

  it("an authoritative session list reads the host, not the mirror, while a lifecycle write is pending", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "terminal-1", ptyId: "pty-1" }]);
    // The snooze is never answered, so its optimistic patch stays pending.
    const sendCommand = fake.sendCommand.bind(fake);
    fake.sendCommand = (action, args, opts) => (
      action === "session.snoozeSession" ? new Promise<never>(() => {}) : sendCommand(action, args, opts)
    );
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.sessions.list(undefined, TEST_PIN);
    void adapter.ade.sessions.snoozeSession("terminal-1", new Date(Date.now() + 60 * 60 * 1000).toISOString(), TEST_PIN);
    await flushMicrotasks();

    // The plain read answers from the mirror, and the patch is still on it.
    const pending = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(pending[0]!.snoozedUntil).toBeTruthy();

    // The host now lists a different terminal. Only the authoritative read sees it.
    fake.commandResults.set("work.listSessions", [{ id: "terminal-2", ptyId: "pty-2" }]);
    await expect(adapter.ade.sessions.list(undefined, TEST_PIN, { authoritative: true })).resolves.toEqual([
      expect.objectContaining({ id: "terminal-2" }),
    ]);

    adapter.dispose();
  });

  it("batches lane sync-status reads through git.getSyncStatuses on a capable host", async () => {
    const statuses = {
      "lane-1": {
        hasUpstream: true,
        upstreamState: "tracking",
        upstreamRef: "origin/main",
        ahead: 1,
        behind: 0,
        diverged: false,
        recommendedAction: "none",
      },
      "lane-2": null,
    };
    fake.descriptors = descriptors(["git.getSyncStatuses"]);
    fake.commandResults.set("git.getSyncStatuses", statuses);

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(
      adapter.ade.git.getSyncStatuses({ laneIds: ["lane-1", "lane-2", "lane-1", " "] }, TEST_PIN),
    ).resolves.toEqual(statuses);
    expect(fake.commandCalls.map((call) => call.action)).toEqual(["git.getSyncStatuses"]);
    expect(fake.commandCalls[0].args).toEqual({ laneIds: ["lane-1", "lane-2"] });

    adapter.dispose();
  });

  it("falls back to per-lane git.getSyncStatus when the host lacks the batch action", async () => {
    const status = {
      hasUpstream: true,
      upstreamState: "tracking",
      upstreamRef: "origin/main",
      ahead: 2,
      behind: 1,
      diverged: false,
      recommendedAction: "pull",
    };
    fake.descriptors = descriptors(["git.getSyncStatus"]);
    fake.commandResults.set("git.getSyncStatus", status);

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.git.getSyncStatuses({ laneIds: ["lane-1", "lane-2"] }, TEST_PIN)).resolves.toEqual({
      "lane-1": status,
      "lane-2": status,
    });
    expect(fake.commandCalls.map((call) => call.action)).toEqual([
      "git.getSyncStatus",
      "git.getSyncStatus",
    ]);
    expect(fake.commandCalls.map((call) => call.args)).toEqual([
      { laneId: "lane-1" },
      { laneId: "lane-2" },
    ]);

    adapter.dispose();
  });

  it("resolves an empty sync-status batch without touching the host", async () => {
    fake.descriptors = descriptors(["git.getSyncStatuses"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.git.getSyncStatuses({ laneIds: [" ", ""] }, TEST_PIN)).resolves.toEqual({});
    expect(fake.commandCalls).toEqual([]);

    adapter.dispose();
  });

  it("rejects a sync-status batch pinned to a machine this adapter cannot route", async () => {
    fake.descriptors = descriptors(["git.getSyncStatuses"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(
      adapter.ade.git.getSyncStatuses(
        { laneIds: ["lane-1"] },
        {
          kind: "remote",
          key: "remote:env-2:project-2",
          targetId: "env-2",
          projectId: "project-2",
          runtimeName: "env-2",
          rootPath: "/repo",
          displayName: "env-2",
        } as never,
      ),
    ).rejects.toThrow(/git\.getSyncStatuses/);
    expect(fake.commandCalls).toEqual([]);

    adapter.dispose();
  });

  it("emits the restored lane from a successful web unarchive", async () => {
    fake.descriptors = descriptors(["lanes.unarchive"]);
    const lane = {
      id: "lane-restored",
      name: "Restored lane",
      branchRef: "feature/restored",
      color: "#5eead4",
    };
    fake.commandResults.set("lanes.unarchive", { lane, worktreeRecreated: true });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const lifecycleEvents: unknown[] = [];
    adapter.ade.lanes.onLifecycleEvent((event) => lifecycleEvents.push(event), TEST_PIN);

    await expect(adapter.ade.lanes.unarchive({ laneId: lane.id }, TEST_PIN)).resolves.toEqual({
      lane,
      worktreeRecreated: true,
    });
    expect(lifecycleEvents).toEqual([{
      type: "lane-restored",
      laneId: lane.id,
      laneName: lane.name,
      color: lane.color,
      lane,
    }]);

    adapter.dispose();
  });

  it("emits an unarchived lane when web restore does not recreate its worktree", async () => {
    fake.descriptors = descriptors(["lanes.unarchive"]);
    const lane = {
      id: "lane-unarchived",
      name: "Unarchived lane",
      branchRef: "feature/unarchived",
      color: "#5eead4",
    };
    fake.commandResults.set("lanes.unarchive", { lane, worktreeRecreated: false });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const lifecycleEvents: unknown[] = [];
    adapter.ade.lanes.onLifecycleEvent((event) => lifecycleEvents.push(event), TEST_PIN);

    await adapter.ade.lanes.unarchive({ laneId: lane.id }, TEST_PIN);

    expect(lifecycleEvents).toEqual([{
      type: "lane-unarchived",
      laneId: lane.id,
      laneName: lane.name,
      color: lane.color,
      lane,
    }]);

    adapter.dispose();
  });

  it("bounds initial web chat hydration while preserving paged scroll-back", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistory"]);
    fake.commandResults.set("chat.getChatEventHistory", {
      sessionId: "chat-long-running",
      events: [],
      truncated: true,
      sessionFound: true,
      tailStartOffset: 4096,
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.getEventHistory({
      sessionId: "chat-long-running",
      maxEvents: 20_000,
    }, TEST_PIN)).resolves.toMatchObject({
      sessionId: "chat-long-running",
      truncated: true,
      tailStartOffset: 4096,
    });

    expect(fake.chatSubscribeCalls).toEqual([{
      sessionId: "chat-long-running",
      opts: { maxBytes: 128 * 1024 },
    }]);
    expect(fake.commandCalls).toEqual([{
      action: "chat.getChatEventHistory",
      args: {
        sessionId: "chat-long-running",
        maxEvents: 512,
        maxBytes: 128 * 1024,
      },
      opts: { projectId: "project-1", timeoutMs: undefined },
    }]);

    adapter.dispose();
  });

  it("reports history as unreachable, not missing, when the host cannot serve it", async () => {
    // The fallback fires when the command cannot be reached/dispatched. A bare
    // `sessionFound: false` reads as authoritative and makes the renderer
    // tombstone or wipe a rendered transcript, so it must carry `unavailable`.
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.getEventHistory({ sessionId: "chat-1" }, TEST_PIN)).resolves.toEqual({
      sessionId: "chat-1",
      events: [],
      truncated: false,
      sessionFound: false,
      unavailable: true,
    });

    adapter.dispose();
  });

  it("keeps an older-history cursor retryable when the host cannot page it", async () => {
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.getEventHistoryPage({
      sessionId: "chat-long-running",
      beforeOffset: 4096,
    }, TEST_PIN)).rejects.toThrow("Chat history action 'chat.getChatEventHistoryPage' is unavailable");

    adapter.dispose();
  });

  it("sends web transcript page reads at the web page size, whatever the caller asks", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistoryPage"]);
    fake.commandResults.set("chat.getChatEventHistoryPage", {
      sessionId: "chat-long-running",
      events: [],
      startOffset: 1024,
      hasMore: true,
      sessionFound: true,
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.agentChat.getEventHistoryPage({
      sessionId: "chat-long-running",
      beforeOffset: 4096,
      maxBytes: 2_000_000,
    }, TEST_PIN);

    expect(fake.commandCalls.at(-1)).toMatchObject({
      action: "chat.getChatEventHistoryPage",
      args: {
        sessionId: "chat-long-running",
        beforeOffset: 4096,
        maxBytes: 512 * 1024,
      },
    });

    adapter.dispose();
  });

  it("uses the legacy history-page alias when that is all the connected host advertises", async () => {
    fake.descriptors = descriptors(["agentChat.getEventHistoryPage"]);
    fake.commandResults.set("agentChat.getEventHistoryPage", {
      sessionId: "chat-long-running",
      events: [],
      startOffset: 1024,
      hasMore: true,
      sessionFound: true,
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.agentChat.getEventHistoryPage({
      sessionId: "chat-long-running",
      beforeOffset: 4096,
    }, TEST_PIN);

    const call = fake.commandCalls.at(-1);
    expect(call?.action).toBe("agentChat.getEventHistoryPage");
    expect(call?.args).toMatchObject({
      sessionId: "chat-long-running",
      beforeOffset: 4096,
      maxBytes: 512 * 1024,
    });
    expect(fake.commandCalls).toContainEqual(expect.objectContaining({
      action: "agentChat.getEventHistoryPage",
    }));
    adapter.dispose();
  });

  it("keeps only the eight most recently used project chat subscriptions", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistory"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    for (let index = 1; index <= 8; index += 1) {
      await adapter.ade.agentChat.getEventHistory({ sessionId: `chat-${index}` }, TEST_PIN);
    }
    // Reusing chat-1 makes it the most recent entry without opening another
    // wire subscription, so chat-2 is the oldest when chat-9 is selected.
    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-1" }, TEST_PIN);
    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-9" }, TEST_PIN);

    expect(fake.chatSubscribeCalls.map((call) => call.sessionId)).toEqual([
      "chat-1",
      "chat-2",
      "chat-3",
      "chat-4",
      "chat-5",
      "chat-6",
      "chat-7",
      "chat-8",
      "chat-9",
    ]);
    expect(fake.chatUnsubscribeCalls).toEqual(["chat-2"]);

    adapter.dispose();
    expect(new Set(fake.chatUnsubscribeCalls)).toEqual(new Set([
      "chat-1",
      "chat-2",
      "chat-3",
      "chat-4",
      "chat-5",
      "chat-6",
      "chat-7",
      "chat-8",
      "chat-9",
    ]));
    expect(fake.chatUnsubscribeCalls).toHaveLength(9);
  });

  it("pins the visible project chat while more than eight background chats touch the LRU", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistory", "chat.getSummary"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const received: SyncChatEventPayload[] = [];
    adapter.ade.agentChat.onEvent((event) => received.push(event as SyncChatEventPayload), TEST_PIN);

    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-visible-oldest" }, TEST_PIN);
    for (let index = 1; index <= 8; index += 1) {
      fake.commandResults.set("chat.getSummary", { sessionId: `chat-background-${index}` });
      await adapter.ade.agentChat.getSummary({ sessionId: `chat-background-${index}` }, TEST_PIN);
    }

    expect(fake.chatUnsubscribeCalls).toEqual(["chat-background-1"]);
    expect(fake.chatUnsubscribeCalls).not.toContain("chat-visible-oldest");

    const done = {
      sessionId: "chat-visible-oldest",
      seq: 41,
      timestamp: "2026-07-20T00:02:00.000Z",
      event: {
        type: "done",
        turnId: "turn-visible",
        status: "completed",
        model: "gpt-5.6",
        modelId: "openai/gpt-5.6",
      },
    } as SyncChatEventPayload;
    fake.emitChat(done);

    expect(received).toEqual([done]);
    adapter.dispose();
  });

  it("moves the visible pin on selection change and evicts the old selection first", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistory", "chat.getSummary"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-selection-old" }, TEST_PIN);
    for (let index = 1; index <= 7; index += 1) {
      fake.commandResults.set("chat.getSummary", { sessionId: `chat-selection-background-${index}` });
      await adapter.ade.agentChat.getSummary({ sessionId: `chat-selection-background-${index}` }, TEST_PIN);
    }
    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-selection-new" }, TEST_PIN);

    expect(fake.chatUnsubscribeCalls).toEqual(["chat-selection-old"]);

    fake.commandResults.set("chat.getSummary", { sessionId: "chat-selection-background-8" });
    await adapter.ade.agentChat.getSummary({ sessionId: "chat-selection-background-8" }, TEST_PIN);
    expect(fake.chatUnsubscribeCalls).toEqual([
      "chat-selection-old",
      "chat-selection-background-1",
    ]);
    expect(fake.chatUnsubscribeCalls).not.toContain("chat-selection-new");

    adapter.dispose();
  });

  it("drops every old-project stream and starts a fresh bounded pin after project handoff", async () => {
    fake.descriptors = descriptors(["chat.getChatEventHistory", "chat.getSummary"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-project-one-visible" }, TEST_PIN);
    for (let index = 1; index <= 7; index += 1) {
      fake.commandResults.set("chat.getSummary", { sessionId: `chat-project-one-${index}` });
      await adapter.ade.agentChat.getSummary({ sessionId: `chat-project-one-${index}` }, TEST_PIN);
    }

    const projectTwo = { ...project, rootPath: "/repo-2", displayName: "Repo Two" };
    adapter.replaceProject(projectTwo, "project-2");
    expect(new Set(fake.chatUnsubscribeCalls)).toEqual(new Set([
      "chat-project-one-visible",
      "chat-project-one-1",
      "chat-project-one-2",
      "chat-project-one-3",
      "chat-project-one-4",
      "chat-project-one-5",
      "chat-project-one-6",
      "chat-project-one-7",
    ]));

    await adapter.ade.agentChat.getEventHistory({ sessionId: "chat-project-two-visible" }, TEST_PIN_2);
    for (let index = 1; index <= 8; index += 1) {
      fake.commandResults.set("chat.getSummary", { sessionId: `chat-project-two-${index}` });
      await adapter.ade.agentChat.getSummary({ sessionId: `chat-project-two-${index}` }, TEST_PIN_2);
    }

    expect(fake.chatUnsubscribeCalls).toContain("chat-project-two-1");
    expect(fake.chatUnsubscribeCalls).not.toContain("chat-project-two-visible");
    expect(fake.chatSubscribeCalls.at(-1)?.sessionId).toBe("chat-project-two-8");
    expect(fake.commandCalls.at(-1)?.opts.projectId).toBe("project-2");

    adapter.dispose();
  });

  it("does not subscribe every chat returned by a session-list read", async () => {
    fake.descriptors = descriptors([
      "chat.listSessions",
      "chat.getSummary",
      "chat.create",
      "chat.launch",
      "chat.send",
    ]);
    fake.commandResults.set("chat.listSessions", [
      { sessionId: "chat-background-1" },
      { sessionId: "chat-background-2" },
      { sessionId: "chat-background-3" },
    ]);
    fake.commandResults.set("chat.getSummary", { sessionId: "chat-selected" });
    fake.commandResults.set("chat.create", { sessionId: "chat-created" });
    fake.commandResults.set("chat.launch", { sessionId: "chat-launched" });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.agentChat.list({ laneId: "lane-1" }, TEST_PIN);
    expect(fake.chatSubscribeCalls).toEqual([]);

    await adapter.ade.agentChat.getSummary({ sessionId: "chat-selected" }, TEST_PIN);
    await adapter.ade.agentChat.create({} as never, TEST_PIN);
    await adapter.ade.agentChat.launch({} as never, TEST_PIN);
    await adapter.ade.agentChat.send({ sessionId: "chat-sent", text: "Continue" }, TEST_PIN);

    expect(fake.chatSubscribeCalls.map((call) => call.sessionId)).toEqual([
      "chat-selected",
      "chat-created",
      "chat-launched",
      "chat-sent",
    ]);

    adapter.dispose();
  });

  it("calls chat.openBundle when advertised and throws unsupported_action when absent", async () => {
    fake.descriptors = descriptors(["chat.openBundle", "chat.getChatEventHistory"]);
    fake.commandResults.set("chat.openBundle", {
      history: { sessionId: "chat-bundle-1", events: [], truncated: false, sessionFound: true },
      aiStatus: { providers: {} },
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    const bundled = await adapter.ade.agentChat.openBundle?.(
      { sessionId: "chat-bundle-1", includeAiStatus: true },
      TEST_PIN,
    );
    expect(bundled?.history.sessionId).toBe("chat-bundle-1");
    expect(fake.chatSubscribeCalls.map((call) => call.sessionId)).toEqual(["chat-bundle-1"]);
    expect(fake.commandCalls.some((call) => call.action === "chat.openBundle")).toBe(true);

    fake.descriptors = descriptors(["chat.getChatEventHistory"]);
    await expect(
      adapter.ade.agentChat.openBundle?.({ sessionId: "chat-bundle-2" }, TEST_PIN),
    ).rejects.toMatchObject({ code: "unsupported_action" });

    // Before hello_ok delivers command descriptors, openBundle must return null
    // instead of throwing unsupported_action and poisoning the pin cache.
    fake.descriptors = [];
    await expect(
      adapter.ade.agentChat.openBundle?.({ sessionId: "chat-bundle-3" }, TEST_PIN),
    ).resolves.toBeNull();

    adapter.dispose();
  });

  it("does not subscribe background chats after chat-table invalidation", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors(["chat.listSessions"]);
    fake.commandResults.set("chat.listSessions", [
      { sessionId: "chat-background-1" },
      { sessionId: "chat-background-2" },
    ]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    fake.emitTables(["agent_chats"]);
    await vi.advanceTimersByTimeAsync(260);

    expect(fake.commandCalls).toEqual([]);
    expect(fake.chatSubscribeCalls).toEqual([]);

    adapter.dispose();
  });

  it("drains invalidations on a bounded cadence while writes stay continuous", async () => {
    vi.useFakeTimers();
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const lifecycleEvents: unknown[] = [];
    adapter.ade.lanes.onLifecycleEvent((event) => lifecycleEvents.push(event), TEST_PIN);

    for (let index = 0; index < 8; index += 1) {
      fake.emitTables(["lanes"]);
      await vi.advanceTimersByTimeAsync(100);
    }

    expect(lifecycleEvents).toHaveLength(2);
    adapter.dispose();
  });

  it("replays reconnect snapshots without duplicating already-delivered chat events", async () => {
    fake.descriptors = descriptors(["chat.getSummary"]);
    fake.commandResults.set("chat.getSummary", { sessionId: "chat-restarted" });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.agentChat.getSummary({ sessionId: "chat-restarted" }, TEST_PIN);
    fake.commandResults.set("chat.getSummary", { sessionId: "chat-unrelated" });
    await adapter.ade.agentChat.getSummary({ sessionId: "chat-unrelated" }, TEST_PIN);
    const received: SyncChatEventPayload[] = [];
    adapter.ade.agentChat.onEvent((event) => received.push(event as SyncChatEventPayload), TEST_PIN);

    const initialSnapshotEvent = transcriptChatEvent("chat-restarted", 1, "snapshot-source");
    fake.emitChatSnapshot("chat-restarted", {
      sessionId: "chat-restarted",
      capturedAt: "2026-07-20T00:00:00.000Z",
      truncated: false,
      resumed: false,
      events: [initialSnapshotEvent, { ...initialSnapshotEvent }],
    });
    fake.emitChat(chatEvent("chat-restarted", 1, "live-before-restart"));
    const unrelatedEvent = chatEvent("chat-unrelated", 1, "old-unrelated");
    fake.emitChat(unrelatedEvent);
    const liveAfterRestart = chatEvent("chat-restarted", 1, "live-after-restart");
    fake.emitChat(liveAfterRestart);
    fake.emitChat({ ...liveAfterRestart });
    fake.emitChatSnapshot("chat-restarted", {
      sessionId: "chat-restarted",
      capturedAt: "2026-07-20T00:00:01.000Z",
      truncated: false,
      resumed: false,
      events: [liveAfterRestart, transcriptChatEvent("chat-restarted", 1, "snapshot-after-restart")],
    });
    fake.emitChat({ ...unrelatedEvent });

    expect(received.map((payload) => [payload.sessionId, payload.event])).toEqual([
      ["chat-restarted", expect.objectContaining({ marker: "snapshot-source" })],
      ["chat-restarted", expect.objectContaining({ marker: "live-before-restart" })],
      ["chat-unrelated", expect.objectContaining({ marker: "old-unrelated" })],
      ["chat-restarted", expect.objectContaining({ marker: "live-after-restart" })],
      ["chat-restarted", expect.objectContaining({ marker: "snapshot-after-restart" })],
    ]);
    adapter.dispose();
  });

  it("keeps the last successful read through a transport outage without caching it as fresh", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors(["lanes.list"]);
    fake.commandResults.set("lanes.list", [{ id: "lane-before-reconnect" }]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.lanes.list(undefined, TEST_PIN)).resolves.toEqual([{ id: "lane-before-reconnect" }]);
    await vi.advanceTimersByTimeAsync(3_001);
    fake.commandErrors.set(
      "lanes.list",
      Object.assign(new Error("host unavailable"), { code: "host_unavailable" }),
    );
    await expect(adapter.ade.lanes.list(undefined, TEST_PIN)).resolves.toEqual([{ id: "lane-before-reconnect" }]);

    fake.commandErrors.delete("lanes.list");
    fake.commandResults.set("lanes.list", [{ id: "lane-after-reconnect" }]);
    await expect(adapter.ade.lanes.list(undefined, TEST_PIN)).resolves.toEqual([{ id: "lane-after-reconnect" }]);
    expect(fake.commandCalls.filter((call) => call.action === "lanes.list")).toHaveLength(3);

    adapter.dispose();
  });

  it("rejects disconnected chat mutations instead of fabricating success", async () => {
    fake.descriptors = descriptors(["chat.send"]);
    fake.commandErrors.set(
      "chat.send",
      Object.assign(new Error("connection lost"), { code: "connection_lost_outcome_unknown" }),
    );
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.send({
      sessionId: "chat-1",
      text: "keep this draft",
    }, TEST_PIN)).rejects.toMatchObject({ code: "connection_lost_outcome_unknown" });
    expect(fake.commandCalls.map((call) => call.action)).toEqual(["chat.send"]);
    expect(fake.chatSubscribeCalls).toEqual([]);

    adapter.dispose();
  });

  it("returns queue-aware interrupt results and restores cancelled queue entries", async () => {
    fake.descriptors = descriptors([
      "chat.interrupt",
      "chat.restoreCancelledQueue",
    ]);
    fake.commandResults.set("chat.interrupt", {
      mode: "stop_and_clear",
      cancelledQueuedCount: 2,
      recoveryId: "recovery-1",
      recoveryExpiresAt: "2026-07-27T12:00:08.000Z",
    });
    fake.commandResults.set("chat.restoreCancelledQueue", {
      restored: true,
      restoredCount: 2,
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.interrupt({
      sessionId: "chat-1",
      mode: "stop_and_clear",
    }, TEST_PIN)).resolves.toEqual({
      mode: "stop_and_clear",
      cancelledQueuedCount: 2,
      recoveryId: "recovery-1",
      recoveryExpiresAt: "2026-07-27T12:00:08.000Z",
    });
    await expect(adapter.ade.agentChat.restoreCancelledQueue({
      sessionId: "chat-1",
      recoveryId: "recovery-1",
    }, TEST_PIN)).resolves.toEqual({
      restored: true,
      restoredCount: 2,
    });
    expect(fake.commandCalls.map(({ action, args }) => ({ action, args }))).toEqual([
      {
        action: "chat.interrupt",
        args: { sessionId: "chat-1", mode: "stop_and_clear" },
      },
      {
        action: "chat.restoreCancelledQueue",
        args: { sessionId: "chat-1", recoveryId: "recovery-1" },
      },
    ]);

    adapter.dispose();
  });

  it("routes scheduled-work management through the web chat adapter", async () => {
    fake.descriptors = descriptors([
      "chat.createScheduledWork",
      "chat.listScheduledWork",
      "chat.cancelScheduledWork",
      "chat.setScheduledWorkPaused",
    ]);
    const scheduledItem = {
      id: "action:chat-1:job-1",
      sessionId: "chat-1",
      kind: "cron",
      status: "scheduled",
      title: "Check CI",
      prompt: "Check CI",
      createdAt: "2026-07-16T00:00:00.000Z",
      durable: true,
      cancellable: true,
    };
    fake.commandResults.set("chat.createScheduledWork", { item: scheduledItem });
    fake.commandResults.set("chat.listScheduledWork", [scheduledItem]);
    fake.commandResults.set("chat.cancelScheduledWork", {
      schedule: { ...scheduledItem, status: "cancelled" },
      providerCancellationRequested: false,
      providerCancellationConfirmed: true,
    });
    fake.commandResults.set("chat.setScheduledWorkPaused", {
      sessionId: "chat-1",
      paused: true,
      nextWakeAt: null,
    });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.createScheduledWork({
      sessionId: "chat-1",
      cron: "*/20 * * * *",
      prompt: "Check CI",
    }, TEST_PIN)).resolves.toEqual({ item: scheduledItem });
    await expect(adapter.ade.agentChat.listScheduledWork({ sessionId: "chat-1" }, TEST_PIN)).resolves.toEqual([scheduledItem]);
    await expect(adapter.ade.agentChat.cancelScheduledWork({
      sessionId: "chat-1",
      scheduleId: scheduledItem.id,
    }, TEST_PIN)).resolves.toMatchObject({ schedule: { status: "cancelled" } });
    await expect(adapter.ade.agentChat.setScheduledWorkPaused({
      sessionId: "chat-1",
      paused: true,
    }, TEST_PIN)).resolves.toEqual({ sessionId: "chat-1", paused: true, nextWakeAt: null });

    expect(fake.commandCalls.map((call) => call.action)).toEqual([
      "chat.createScheduledWork",
      "chat.listScheduledWork",
      "chat.cancelScheduledWork",
      "chat.setScheduledWorkPaused",
    ]);
    adapter.dispose();
  });

  it("routes new-lane launches through the chat launch actions and rejects on an older host", async () => {
    fake.descriptors = descriptors(["chat.startLaunch", "chat.listLaunches", "chat.cancelLaunch", "chat.queueLaunchMessage"]);
    const launch = { launchId: "launch-1", phase: "running" };
    fake.commandResults.set("chat.startLaunch", launch);
    fake.commandResults.set("chat.listLaunches", [launch]);
    fake.commandResults.set("chat.cancelLaunch", { ...launch, phase: "cancelled" });
    fake.commandResults.set("chat.queueLaunchMessage", launch);

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.chatLaunch.start({ kind: "chat", mode: "foreground", launchId: "launch-1", prompt: "Fix it" }, TEST_PIN))
      .resolves.toEqual(launch);
    await expect(adapter.ade.chatLaunch.list(TEST_PIN)).resolves.toEqual([launch]);
    await expect(adapter.ade.chatLaunch.queueMessage({ launchId: "launch-1", text: "Also this" }, TEST_PIN)).resolves.toEqual(launch);
    await expect(adapter.ade.chatLaunch.cancel({ launchId: "launch-1" }, TEST_PIN)).resolves.toMatchObject({ phase: "cancelled" });
    expect(fake.commandCalls.map((call) => call.action)).toEqual([
      "chat.startLaunch",
      "chat.listLaunches",
      "chat.queueLaunchMessage",
      "chat.cancelLaunch",
    ]);
    // A host without the action rejects the write instead of faking a launch.
    await expect(adapter.ade.chatLaunch.retry({ launchId: "launch-1" }, TEST_PIN)).rejects.toThrow(/chat\.retryLaunch/);
    adapter.dispose();
  });

  it("routes resume-usage-limit-now through the web chat adapter", async () => {
    fake.descriptors = descriptors(["chat.resumeUsageLimitNow"]);
    fake.commandResults.set("chat.resumeUsageLimitNow", { ok: true, turnId: "turn-9" });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.resumeUsageLimitNow({ sessionId: "chat-1" }, TEST_PIN))
      .resolves.toEqual({ ok: true, turnId: "turn-9" });
    expect(fake.commandCalls.map(({ action, args }) => ({ action, args }))).toEqual([
      { action: "chat.resumeUsageLimitNow", args: { sessionId: "chat-1" } },
    ]);

    adapter.dispose();
  });

  it("fails resume-usage-limit-now when the host does not expose the action", async () => {
    fake.descriptors = descriptors([]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    // It must reject rather than resolve a fake success: a pill that says a
    // resume is coming when nothing was sent is the failure that matters.
    await expect(adapter.ade.agentChat.resumeUsageLimitNow({ sessionId: "chat-1" }, TEST_PIN))
      .rejects.toThrow(/'chat.resumeUsageLimitNow' is unavailable/);

    adapter.dispose();
  });

  it("routes prompt stashes through the web chat adapter", async () => {
    fake.descriptors = descriptors([
      "chat.listDrafts",
      "chat.createDraft",
      "chat.deleteDraft",
    ]);
    const stashedPrompt = {
      id: "stash-1",
      text: "Keep this draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-07-31T12:00:00.000Z",
    };
    fake.commandResults.set("chat.listDrafts", [stashedPrompt]);
    fake.commandResults.set("chat.createDraft", stashedPrompt);
    fake.commandResults.set("chat.deleteDraft", true);

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.drafts.list(TEST_PIN)).resolves.toEqual([stashedPrompt]);
    await expect(adapter.ade.agentChat.drafts.create({
      text: stashedPrompt.text,
      provider: stashedPrompt.provider,
      modelId: stashedPrompt.modelId,
    }, TEST_PIN)).resolves.toEqual(stashedPrompt);
    await expect(adapter.ade.agentChat.drafts.delete({
      id: stashedPrompt.id,
    }, TEST_PIN)).resolves.toBe(true);

    expect(fake.commandCalls.map(({ action, args }) => ({ action, args }))).toEqual([
      { action: "chat.listDrafts", args: {} },
      {
        action: "chat.createDraft",
        args: {
          text: stashedPrompt.text,
          provider: stashedPrompt.provider,
          modelId: stashedPrompt.modelId,
        },
      },
      { action: "chat.deleteDraft", args: { id: stashedPrompt.id } },
    ]);
    adapter.dispose();
  });

  it("treats an unavailable or malformed drafts list as empty", async () => {
    const adapterWithoutAction = createAdeWebAdapter(fake.asClient());
    adapterWithoutAction.bindProject(project, "project-1");
    await expect(adapterWithoutAction.ade.agentChat.drafts.list(TEST_PIN)).resolves.toEqual([]);
    adapterWithoutAction.dispose();

    fake.descriptors = descriptors(["chat.listDrafts"]);
    fake.commandResults.set("chat.listDrafts", null);
    const adapterWithMalformedResult = createAdeWebAdapter(fake.asClient());
    adapterWithMalformedResult.bindProject(project, "project-1");
    await expect(adapterWithMalformedResult.ade.agentChat.drafts.list(TEST_PIN)).resolves.toEqual([]);
    adapterWithMalformedResult.dispose();
  });

  it("runs personal chats at machine scope and streams their subscribed events", async () => {
    fake.descriptors = [{
      action: "personalChats.list",
      scope: "runtime",
      policy: { viewerAllowed: true },
    }];
    fake.commandResults.set("personalChats.list", [{
      sessionId: "personal-1",
      provider: "codex",
      model: "gpt-5",
      status: "idle",
    }]);
    const adapter = createAdeWebAdapter(fake.asClient());

    await expect(adapter.ade.personalChats.call({
      action: "list",
      args: { includeArchived: false },
    })).resolves.toMatchObject({ action: "list", result: [{ sessionId: "personal-1" }] });
    expect(fake.commandCalls).toEqual([{
      action: "personalChats.list",
      args: { includeArchived: false },
      opts: { projectId: null, timeoutMs: undefined },
    }]);
    expect(fake.chatSubscribeCalls).toEqual([{
      sessionId: "personal-1",
      opts: { chatScope: "personal", maxBytes: 4 * 1024 * 1024 },
    }]);

    fake.emitChat({
      sessionId: "personal-1",
      seq: 1,
      timestamp: "2026-07-07T00:00:00.000Z",
      event: { type: "status", status: "started" } as never,
    });
    await expect(adapter.ade.personalChats.streamEvents({ cursor: 0 })).resolves.toMatchObject({
      nextCursor: 1,
      hasMore: false,
      events: [{ id: 1, payload: { sessionId: "personal-1", seq: 1 } }],
    });

    fake.descriptors.push({
      action: "personalChats.streamEvents",
      scope: "runtime",
      policy: { viewerAllowed: true },
    });
    fake.commandResults.set("personalChats.streamEvents", {
      events: [{
        id: 2,
        timestamp: "2026-07-07T00:00:01.000Z",
        category: "pty",
        payload: { type: "pty_data", event: { ptyId: "pty-1", data: "ready" } },
      }],
      nextCursor: 2,
      hasMore: false,
    });
    await expect(adapter.ade.personalChats.streamEvents({ cursor: 1 })).resolves.toMatchObject({
      nextCursor: 2,
      events: [{ category: "pty", payload: { type: "pty_data" } }],
    });
    expect(fake.commandCalls.at(-1)).toEqual({
      action: "personalChats.streamEvents",
      args: { cursor: 1 },
      opts: { projectId: null, timeoutMs: undefined },
    });

    adapter.dispose();
  });

  it("accepts a restarted personal-chat seq without duplicating a non-resumed snapshot replay", async () => {
    fake.descriptors = [{
      action: "personalChats.list",
      scope: "runtime",
      policy: { viewerAllowed: true },
    }];
    fake.commandResults.set("personalChats.list", [
      { sessionId: "personal-restarted" },
      { sessionId: "personal-unrelated" },
    ]);
    const adapter = createAdeWebAdapter(fake.asClient());
    await adapter.ade.personalChats.call({ action: "list", args: {} });

    const initialSnapshotEvent = transcriptChatEvent("personal-restarted", 1, "snapshot-source");
    fake.emitChatSnapshot("personal-restarted", {
      sessionId: "personal-restarted",
      capturedAt: "2026-07-20T00:00:00.000Z",
      truncated: false,
      resumed: false,
      events: [initialSnapshotEvent, { ...initialSnapshotEvent }],
    });
    fake.emitChat(chatEvent("personal-restarted", 1, "live-before-restart"));
    const unrelatedEvent = chatEvent("personal-unrelated", 1, "old-unrelated");
    fake.emitChat(unrelatedEvent);
    await expect(adapter.ade.personalChats.streamEvents({ cursor: 0 })).resolves.toMatchObject({
      nextCursor: 3,
      events: [
        { payload: { sessionId: "personal-restarted", event: { marker: "snapshot-source" } } },
        { payload: { sessionId: "personal-restarted", event: { marker: "live-before-restart" } } },
        { payload: { sessionId: "personal-unrelated", event: { marker: "old-unrelated" } } },
      ],
    });

    const liveAfterRestart = chatEvent("personal-restarted", 1, "live-after-restart");
    fake.emitChat(liveAfterRestart);
    fake.emitChat({ ...liveAfterRestart });
    fake.emitChatSnapshot("personal-restarted", {
      sessionId: "personal-restarted",
      capturedAt: "2026-07-20T00:00:01.000Z",
      truncated: false,
      resumed: false,
      events: [liveAfterRestart, transcriptChatEvent("personal-restarted", 1, "snapshot-after-restart")],
    });
    fake.emitChat({ ...unrelatedEvent });

    await expect(adapter.ade.personalChats.streamEvents({ cursor: 3 })).resolves.toMatchObject({
      nextCursor: 5,
      hasMore: false,
      events: [
        {
          payload: {
            sessionId: "personal-restarted",
            event: { marker: "live-after-restart" },
          },
        },
        {
          payload: {
            sessionId: "personal-restarted",
            event: { marker: "snapshot-after-restart" },
          },
        },
      ],
    });
    adapter.dispose();
  });

  describe("Report issue", () => {
    const CRASH = {
      surface: "page_crash",
      headline: "Couldn't open /Users/arul/Projects/photon for arul@example.com",
      technicalDetail: "'text/html' is not a valid JavaScript MIME type.",
      sentryEventId: "crash-event",
    };

    /** The web client's Sentry SDK: it answers each send later, through `afterSendEvent`. */
    function webSentry(answer: { statusCode?: number }) {
      const hooks = new Set<(event: { event_id?: string }, response: { statusCode?: number }) => void>();
      const feedback: Array<{ associatedEventId?: string; tags?: Record<string, string> }> = [];
      const api: SentryApi = {
        withScope: (callback) => callback({ setTag() {}, setExtras() {}, setFingerprint() {}, setLevel() {}, setUser() {} }),
        captureException: () => "newest-event",
        addBreadcrumb: () => undefined,
        lastEventId: () => "newest-event",
        captureFeedback: (params) => {
          feedback.push(params);
          const id = `feedback-${feedback.length}`;
          void Promise.resolve().then(() => {
            // Another event's answer first: only the note's own answer counts.
            for (const hook of [...hooks]) hook({ event_id: "newest-event" }, { statusCode: 200 });
            for (const hook of [...hooks]) hook({ event_id: id }, answer);
          });
          return id;
        },
        getClient: () => ({
          on: (_hook, callback) => {
            hooks.add(callback);
            return () => hooks.delete(callback);
          },
        }),
        logger: { warn() {}, error() {} },
      };
      connectSentry(api);
      return { feedback, hooks };
    }

    function stubBrowser() {
      const stored = new Map<string, string>();
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => stored.get(key) ?? null,
          setItem: (key: string, value: string) => stored.set(key, value),
        },
        location: { pathname: "/work" },
      });
      vi.stubGlobal("navigator", {
        userAgent: "Safari",
        clipboard: { writeText: vi.fn(async () => undefined) },
      });
      fake.descriptors = ["analytics.capture"].map((action) => ({
        action,
        scope: "runtime" as const,
        policy: { viewerAllowed: true },
      }));
      fake.commandResults.set("analytics.capture", { accepted: true, reason: "accepted" });
    }

    function recordedOutcome(outcome: string) {
      return expect.objectContaining({
        action: "analytics.capture",
        args: expect.objectContaining({
          event: "ade_feature_used",
          surface: "web",
          properties: { feature: "issue_report", action: "issue_report", outcome },
        }),
      });
    }

    function diagnosticsOf(adapter: ReturnType<typeof createAdeWebAdapter>) {
      const diagnostics = adapter.ade.diagnostics;
      if (!diagnostics) throw new Error("the web client has no diagnostics namespace");
      return diagnostics;
    }

    afterEach(() => connectSentry(null as never));

    it.each([
      ["Sentry stored the note", { statusCode: 200 }, true],
      ["the transport failed (an ad blocker, no network)", {}, false],
      ["Sentry refused the note", { statusCode: 429 }, false],
    ])("gives a reference only once %s", async (_case, answer, delivered) => {
      stubBrowser();
      const sentry = webSentry(answer);
      const adapter = createAdeWebAdapter(fake.asClient());

      const diagnostics = diagnosticsOf(adapter);
      const prepared = await diagnostics.prepareReport?.(CRASH);
      if (!prepared?.ok) throw new Error("prepareReport failed while Sentry runs");
      const sendReport = diagnostics.sendReport;
      if (!sendReport) throw new Error("sendReport is missing while Sentry runs");
      const result = await sendReport(prepared.id);

      expect(result.ok).toBe(delivered);
      // The note opens beside the crash the screen showed, not the newest event.
      expect(sentry.feedback[0]?.associatedEventId).toBe("crash-event");
      if (result.ok) {
        // The reference is what support searches for, so it is the one Sentry holds.
        expect(result.reference).toMatch(/^[0-9a-f]{8}$/);
        expect(sentry.feedback[0]?.tags?.["report.reference"]).toBe(result.reference);
      }
      expect(sentry.hooks.size).toBe(0);
      await vi.waitFor(() => expect(fake.commandCalls).toContainEqual(recordedOutcome(delivered ? "success" : "failed")));
    });

    it("sends nothing while the report is only prepared, and a discarded report cannot be sent", async () => {
      stubBrowser();
      const sentry = webSentry({ statusCode: 200 });
      const diagnostics = diagnosticsOf(createAdeWebAdapter(fake.asClient()));

      const prepared = await diagnostics.prepareReport?.(CRASH);
      if (!prepared?.ok) throw new Error("prepareReport failed while Sentry runs");
      expect(sentry.feedback).toHaveLength(0);

      await diagnostics.discardReport?.(prepared.id);
      await expect(diagnostics.sendReport?.(prepared.id)).resolves.toEqual({ ok: false, reason: "expired" });
      expect(sentry.feedback).toHaveLength(0);
    });
  });

  it("captures web analytics at runtime scope by default with a durable browser-local opt-out", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
    fake.descriptors = ["analytics.capture", "analytics.getStatus", "analytics.setClientEnabled"].map((action) => ({
      action,
      scope: "runtime" as const,
      policy: { viewerAllowed: true },
    }));
    fake.commandResults.set("analytics.capture", { accepted: true, reason: "accepted" });
    const hostStatus = {
      configured: true,
      enabled: true,
      effective: true,
      host: "https://us.i.posthog.com",
      dailyBudget: 200,
      acceptedToday: 4,
      droppedToday: 1,
      day: "2026-07-13",
    };
    fake.commandResults.set("analytics.getStatus", hostStatus);
    fake.commandResults.set("analytics.setClientEnabled", hostStatus);
    const adapter = createAdeWebAdapter(fake.asClient());

    await expect(adapter.ade.analytics.getStatus()).resolves.toMatchObject({
      configured: true,
      enabled: true,
      effective: true,
    });
    await expect(adapter.ade.analytics.capture({
      event: "ade_screen_viewed",
      properties: { screen: "work" },
    })).resolves.toEqual({ accepted: true, reason: "accepted" });
    expect(fake.commandCalls).toContainEqual({
      action: "analytics.setClientEnabled",
      args: { enabled: true },
      opts: { projectId: null, timeoutMs: 5_000 },
    });
    expect(fake.commandCalls).toContainEqual({
      action: "analytics.getStatus",
      args: {},
      opts: { projectId: null, timeoutMs: undefined },
    });
    expect(fake.commandCalls).toContainEqual({
      action: "analytics.capture",
      args: {
        event: "ade_screen_viewed",
        properties: { screen: "work" },
        surface: "web",
      },
      opts: { projectId: null, timeoutMs: undefined },
    });

    await expect(adapter.ade.analytics.setEnabled(false)).resolves.toMatchObject({
      enabled: false,
      effective: false,
    });
    await expect(adapter.ade.analytics.capture({
      event: "ade_screen_viewed",
      properties: { screen: "files" },
    })).resolves.toEqual({ accepted: false, reason: "disabled" });
    expect(fake.commandCalls).toContainEqual({
      action: "analytics.setClientEnabled",
      args: { enabled: false },
      opts: { projectId: null, timeoutMs: 5_000 },
    });
    expect(fake.commandCalls.filter((call) => call.action === "analytics.capture")).toHaveLength(1);
    adapter.dispose();

    const reloadedAdapter = createAdeWebAdapter(fake.asClient());
    await expect(reloadedAdapter.ade.analytics.getStatus()).resolves.toMatchObject({
      enabled: false,
      effective: false,
    });
    reloadedAdapter.dispose();
  });

  it("retries consent before disconnecting an opted-out browser fail-closed", async () => {
    fake.descriptors = descriptors(["analytics.setClientEnabled", "analytics.capture"]);
    fake.commandErrors.set("analytics.setClientEnabled", new Error("consent timeout"));
    const adapter = createAdeWebAdapter(fake.asClient());

    await expect(adapter.ade.analytics.setEnabled(false)).resolves.toMatchObject({
      enabled: false,
      effective: false,
    });
    expect(fake.commandCalls.filter((call) => call.action === "analytics.setClientEnabled")).toHaveLength(6);
    expect(fake.disconnectCalls).toBe(1);
    await expect(adapter.ade.analytics.capture({
      event: "ade_screen_viewed",
      properties: { screen: "work" },
    })).resolves.toEqual({ accepted: false, reason: "disabled" });
    expect(fake.commandCalls.some((call) => call.action === "analytics.capture")).toBe(false);
    adapter.dispose();
  });

  it("unwraps refreshed lane and PR envelopes to preserve renderer array contracts", async () => {
    fake.descriptors = descriptors(["lanes.refreshSnapshots", "prs.refresh"]);
    const laneSnapshot = { lane: { id: "lane-1" }, runtime: {} };
    const pr = { id: "pr-1", title: "Ship web client" };
    fake.commandResults.set("lanes.refreshSnapshots", {
      refreshedCount: 1,
      lanes: [{ id: "lane-1" }],
      snapshots: [laneSnapshot],
      signature: "sig",
    });
    fake.commandResults.set("prs.refresh", {
      refreshedCount: 1,
      prs: [pr],
      snapshots: [{ prId: "pr-1" }],
    });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.lanes.listSnapshots({ includeStatus: true }, TEST_PIN)).resolves.toEqual([laneSnapshot]);
    await expect(adapter.ade.prs.refresh({ prIds: ["pr-1"] }, TEST_PIN)).resolves.toEqual([pr]);

    expect(fake.commandCalls.map((call) => [call.action, call.args])).toEqual([
      ["lanes.refreshSnapshots", { includeStatus: true }],
      ["prs.refresh", { prIds: ["pr-1"] }],
    ]);

    adapter.dispose();
  });

  it("routes the manual lane PR sync and reconcile through their daemon actions", async () => {
    fake.descriptors = descriptors(["prs.syncLanePr", "prs.reconcileOnFocus"]);
    const pr = { id: "pr-1", laneId: "lane-1", title: "Ship web client" };
    fake.commandResults.set("prs.syncLanePr", pr);
    fake.commandResults.set("prs.reconcileOnFocus", { open: 1, healed: 0, closedSwept: false });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.prs.syncLanePr("lane-1", TEST_PIN)).resolves.toEqual(pr);
    await expect(adapter.ade.prs.reconcileNow(TEST_PIN)).resolves.toBeUndefined();

    // Single positional laneId marshals to a named `{ laneId }` record (matching
    // the `prs.getForLane` host handler); reconcile carries `{ force: true }`.
    expect(fake.commandCalls.map((call) => [call.action, call.args])).toEqual([
      ["prs.syncLanePr", { laneId: "lane-1" }],
      ["prs.reconcileOnFocus", { force: true }],
    ]);

    adapter.dispose();
  });

  it("returns the host's structured file results (not a blob-wrapped JSON string)", async () => {
    // Regression: the host answers file_request with a structured `result`
    // (workspaces array, tree array), and requestFile() resolves with it
    // directly. The adapter must return it as-is — treating every result as a
    // SyncFileBlob and JSON.parsing `.content` silently emptied the Files tab.
    const workspaces = [
      { id: "ws-1", kind: "primary", laneId: null, name: "repo", rootPath: "/repo", isReadOnlyByDefault: false },
    ];
    const tree = [
      { name: "src", path: "src", type: "directory", hasChildren: true },
      { name: "README.md", path: "README.md", type: "file" },
    ];
    fake.fileResults.set("listWorkspaces", workspaces);
    fake.fileResults.set("listTree", tree);

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.files.listWorkspaces(undefined, TEST_PIN)).resolves.toEqual(workspaces);
    await expect(adapter.ade.files.listTree({ workspaceId: "ws-1" } as never, TEST_PIN)).resolves.toEqual(tree);
    // A host that has no data for the action still yields the typed fallback.
    await expect(adapter.ade.files.searchText({ workspaceId: "ws-1", query: "x" } as never, TEST_PIN)).resolves.toEqual([]);

    adapter.dispose();
  });

  it("scopes Files reads to the bound catalog project and coalesces hot tree reads", async () => {
    vi.useFakeTimers();
    fake.activeProjectId = "project-old";
    fake.projects = [
      {
        ...fake.projects[0]!,
        id: "project-old",
        rootPath: "/old-repo",
        displayName: "Old Repo",
        isOpen: false,
      },
      {
        ...fake.projects[0]!,
        id: "project-2",
        rootPath: "/repo-2",
        displayName: "Repo Two",
      },
    ];
    const boundProject = { rootPath: "/repo-2", displayName: "Repo Two", baseRef: "main" };
    const workspaces = [
      { id: "primary", kind: "primary", laneId: null, name: "repo-2", rootPath: "/repo-2", isReadOnlyByDefault: false },
    ];
    const tree = [{ name: "README.md", path: "README.md", type: "file" }];
    fake.fileResults.set("listWorkspaces", workspaces);
    fake.fileResults.set("listTree", tree);

    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(boundProject, "project-2");

    await expect(adapter.ade.files.listWorkspaces(undefined, TEST_PIN_2)).resolves.toEqual(workspaces);
    await expect(Promise.all([
      adapter.ade.files.listTree({ workspaceId: "primary", depth: 1 } as never, TEST_PIN_2),
      adapter.ade.files.listTree({ depth: 1, workspaceId: "primary" } as never, TEST_PIN_2),
    ])).resolves.toEqual([tree, tree]);

    expect(fake.fileCalls).toEqual([
      { action: "listWorkspaces", args: {}, opts: { projectId: "project-2", timeoutMs: undefined } },
      { action: "listTree", args: { workspaceId: "primary", depth: 1 }, opts: { projectId: "project-2", timeoutMs: undefined } },
    ]);

    const fileEvents: Array<{ workspaceId: string }> = [];
    adapter.ade.files.onChange((event) => fileEvents.push(event), TEST_PIN_2);
    fake.emitTables(["files"]);
    await vi.advanceTimersByTimeAsync(260);
    expect(fileEvents).toEqual([expect.objectContaining({ workspaceId: "primary" })]);
    await adapter.ade.files.listTree({ workspaceId: "primary", depth: 1 } as never, TEST_PIN_2);
    expect(fake.fileCalls.filter((call) => call.action === "listTree")).toHaveLength(2);

    fake.fileErrors.set("listWorkspaces", new Error("wrong project scope"));
    fake.emitTables(["files"]);
    await vi.advanceTimersByTimeAsync(260);
    await expect(adapter.ade.files.listWorkspaces(undefined, TEST_PIN_2)).rejects.toThrow("wrong project scope");

    adapter.dispose();
  });

  it("rejects a failed readFile instead of answering with an empty file", async () => {
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    fake.fileErrors.set("readFile", new Error("relay dropped the request"));
    // Resolving empty content here is indistinguishable from a genuinely empty
    // file: callers cache the "" and paint a blank editor over a healthy file,
    // and a save from that state writes the blank back.
    await expect(
      adapter.ade.files.readFile({ workspaceId: "primary", path: "src/app.ts" } as never, TEST_PIN),
    ).rejects.toThrow("relay dropped the request");

    adapter.dispose();
  });

  it("atomically replaces the bound project and refreshes every mounted domain", async () => {
    fake.descriptors = descriptors(["lanes.list"]);
    fake.commandResults.set("lanes.list", [{ id: "lane-old" }]);
    const projectTwoSummary = {
      ...fake.projects[0]!,
      id: "project-2",
      rootPath: "/repo-2",
      displayName: "Repo Two",
    };
    fake.projects.push(projectTwoSummary);
    const projectTwo = { rootPath: "/repo-2", displayName: "Repo Two", baseRef: "main" };
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    const projects: Array<ProjectInfo | null> = [];
    const laneEvents: unknown[] = [];
    const sessionEvents: unknown[] = [];
    const fileEvents: unknown[] = [];
    const rebaseEvents: unknown[] = [];
    adapter.ade.app.onProjectChanged((next) => projects.push(next));
    adapter.ade.lanes.onLifecycleEvent((event) => laneEvents.push(event), TEST_PIN);
    adapter.ade.sessions.onChanged((event) => sessionEvents.push(event), TEST_PIN);
    adapter.ade.files.onChange((event) => fileEvents.push(event), TEST_PIN);
    adapter.ade.rebase.onEvent((event) => rebaseEvents.push(event), TEST_PIN);

    await adapter.ade.lanes.list(undefined, TEST_PIN);
    fake.commandResults.set("lanes.list", [{ id: "lane-new" }]);
    adapter.replaceProject(projectTwo, "project-2");
    await expect(adapter.ade.app.getProject()).resolves.toEqual(projectTwo);
    await expect(adapter.ade.lanes.list(undefined, TEST_PIN_2)).resolves.toEqual([{ id: "lane-new" }]);

    expect(projects).toEqual([projectTwo]);
    expect(fake.commandCalls.filter((call) => call.action === "lanes.list")).toEqual([
      expect.objectContaining({ opts: expect.objectContaining({ projectId: "project-1" }) }),
      expect.objectContaining({ opts: expect.objectContaining({ projectId: "project-2" }) }),
    ]);
    expect(laneEvents).toHaveLength(1);
    expect(sessionEvents).toHaveLength(1);
    expect(fileEvents).toHaveLength(1);
    expect(rebaseEvents).toHaveLength(2);

    adapter.dispose();
  });

  it("keeps the current project binding when a remote project switch is rejected", async () => {
    fake.projects.push({
      ...fake.projects[0]!,
      id: "project-2",
      rootPath: "/repo-2",
      displayName: "Repo Two",
    });
    fake.projectSwitchResult = { ok: false, message: "Project host unavailable" };
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.project.openRepo({ rootPath: "/repo-2" })).rejects.toThrow(
      "Project host unavailable",
    );
    await expect(adapter.ade.project.openRepo()).resolves.toEqual(project);

    adapter.dispose();
  });

  it("hydrates PR list reads from one cached list read and coalesces invalidations", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors([
      "prs.list",
      "prs.listWithConflicts",
      "prs.getStatus",
      "prs.getChecks",
      "prs.getGitHubSnapshot",
      "lanes.list",
      "github.getStatus",
    ]);
    const pr = {
      id: "pr-1",
      laneId: "lane-1",
      projectId: "project-1",
      repoOwner: "ade",
      repoName: "desktop",
      githubPrNumber: 42,
      githubUrl: "https://github.test/ade/desktop/pull/42",
      githubNodeId: null,
      title: "Fast hosted PRs",
      state: "open",
      baseBranch: "main",
      headBranch: "web-fast",
      checksStatus: "passing",
      reviewStatus: "approved",
      additions: 10,
      deletions: 2,
      mergeConflicts: false,
      behindBaseBy: 0,
      headSha: "abc123",
      lastSyncedAt: "2026-07-17T00:00:00.000Z",
      createdAt: "2026-07-16T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    };
    fake.commandResults.set("prs.list", [pr]);
    fake.commandResults.set("prs.listWithConflicts", [{ ...pr, conflictAnalysis: null }]);
    fake.commandResults.set("prs.getStatus", { prId: "pr-1", isMergeable: true });
    fake.commandResults.set("prs.getChecks", [{ id: "check-1", status: "completed" }]);
    fake.commandResults.set("prs.getGitHubSnapshot", { repoPullRequests: [{ linkedPrId: "pr-1" }] });
    fake.commandResults.set("lanes.list", [{ id: "lane-1" }]);

    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    const [list, lanePr, conflicts, statusA, statusB, checks, github, lanesA, lanesB] = await Promise.all([
      adapter.ade.prs.listAll(TEST_PIN),
      adapter.ade.prs.getForLane("lane-1", TEST_PIN),
      adapter.ade.prs.listWithConflicts({ includeConflictAnalysis: false }, TEST_PIN),
      adapter.ade.prs.getStatus("pr-1", TEST_PIN),
      adapter.ade.prs.getStatus("pr-1", TEST_PIN),
      adapter.ade.prs.getChecks("pr-1", TEST_PIN),
      adapter.ade.prs.getGitHubSnapshot(undefined, TEST_PIN),
      adapter.ade.lanes.list({ includeStatus: false }, TEST_PIN),
      adapter.ade.lanes.list({ includeStatus: false }, TEST_PIN),
    ]);

    expect(list).toEqual([pr]);
    expect(lanePr).toEqual(pr);
    expect(statusA).toEqual(statusB);
    expect(checks).toEqual([{ id: "check-1", status: "completed" }]);
    expect(conflicts).toEqual([{ ...pr, conflictAnalysis: null }]);
    expect(github).toMatchObject({ repoPullRequests: [{ linkedPrId: "pr-1" }] });
    expect(lanesA).toEqual(lanesB);
    // The expensive mobile aggregate (per-lane rebase git sweep) must not be
    // what a plain list read costs on web.
    expect(fake.commandCalls.filter((call) => call.action === "prs.getMobileSnapshot")).toHaveLength(0);
    expect(fake.commandCalls.filter((call) => call.action === "prs.list")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "prs.listWithConflicts")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "lanes.list")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "prs.getStatus")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "prs.getChecks")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "prs.getGitHubSnapshot")).toHaveLength(1);

    fake.emitTables(["pull_requests", "pull_request_snapshots", "github_pr_projections"]);
    fake.emitTables(["pull_requests"]);
    await vi.advanceTimersByTimeAsync(260);
    await adapter.ade.prs.listAll(TEST_PIN);

    expect(fake.commandCalls.filter((call) => call.action === "prs.list")).toHaveLength(2);
    expect(fake.commandCalls.filter((call) => call.action === "lanes.list")).toHaveLength(1);
    expect(fake.commandCalls.filter((call) => call.action === "github.getStatus")).toHaveLength(0);

    adapter.dispose();
  });

  it("routes PR detail reads through one bundled command", async () => {
    fake.descriptors = descriptors(["prs.getDetailBundle"]);
    const detail = {
      status: { prId: "pr-1", isMergeable: true },
      checks: [{ id: "check-1" }],
      reviews: [{ id: "review-1" }],
      comments: [{ id: "comment-1" }],
    };
    fake.commandResults.set("prs.getDetailBundle", detail);
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.prs.getDetailBundle("pr-1", TEST_PIN)).resolves.toEqual(detail);

    expect(fake.commandCalls).toEqual([
      expect.objectContaining({
        action: "prs.getDetailBundle",
        args: { prId: "pr-1" },
        opts: { projectId: "project-1" },
      }),
    ]);

    adapter.dispose();
  });

  it("keeps PR detail data on a legacy host with per-sidecar reads", async () => {
    fake.descriptors = descriptors([
      "prs.getStatus",
      "prs.getChecks",
      "prs.getReviews",
      "prs.getComments",
    ]);
    const detail = {
      status: { prId: "pr-1", isMergeable: true },
      checks: [{ id: "check-1" }],
      reviews: [{ id: "review-1" }],
      comments: [{ id: "comment-1" }],
    };
    fake.commandResults.set("prs.getStatus", detail.status);
    fake.commandResults.set("prs.getChecks", detail.checks);
    fake.commandResults.set("prs.getReviews", detail.reviews);
    fake.commandResults.set("prs.getComments", detail.comments);
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.prs.getDetailBundle("pr-1", TEST_PIN)).resolves.toEqual(detail);
    expect(fake.commandCalls.map((call) => call.action).sort()).toEqual([
      "prs.getChecks",
      "prs.getComments",
      "prs.getReviews",
      "prs.getStatus",
    ]);
    expect(fake.commandCalls.every((call) => call.args.prId === "pr-1")).toBe(true);

    adapter.dispose();
  });

  it("routes GitHub stack reads and mutations through the hosted command bridge", async () => {
    fake.descriptors = descriptors([
      "prs.listGithubStacks",
      "prs.addGithubStackPullRequests",
      "prs.unstackGithubStack",
    ]);
    const stack = { id: "stack-18", number: 18, entries: [] };
    fake.commandResults.set("prs.listGithubStacks", [stack]);
    fake.commandResults.set("prs.addGithubStackPullRequests", stack);
    fake.commandResults.set("prs.unstackGithubStack", null);
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.prs.listGitHubStacks(undefined, TEST_PIN)).resolves.toEqual([stack]);
    await expect(adapter.ade.prs.addGitHubStackPullRequests({
      stackNumber: 18,
      pullRequests: [43],
    }, TEST_PIN)).resolves.toEqual(stack);
    await expect(adapter.ade.prs.unstackGitHubStack({
      stackNumber: 18,
    }, TEST_PIN)).resolves.toBeNull();

    expect(fake.commandCalls.map((call) => call.action)).toEqual([
      "prs.listGithubStacks",
      "prs.addGithubStackPullRequests",
      "prs.unstackGithubStack",
    ]);
    adapter.dispose();
  });

  it("does not run GitHub authentication work as a side effect of transport connect", async () => {
    fake.descriptors = descriptors(["github.getStatus"]);
    fake.commandResults.set("github.getStatus", { connected: true });
    const adapter = createAdeWebAdapter(fake.asClient(), fake.projects);
    adapter.bindProject(project, "project-1");

    fake.emitStatus();
    await Promise.resolve();

    expect(fake.commandCalls.filter((call) => call.action === "github.getStatus")).toHaveLength(0);
    adapter.dispose();
  });

  it("fans out table, chat, and terminal events and unsubscribes listeners", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors(["work.listSessions"]);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    const laneEvents: unknown[] = [];
    const sessionEvents: unknown[] = [];
    adapter.ade.lanes.onLifecycleEvent((event) => laneEvents.push(event), TEST_PIN);
    adapter.ade.sessions.onChanged((event) => sessionEvents.push(event), TEST_PIN);

    fake.emitTables(["lanes"]);
    await vi.advanceTimersByTimeAsync(260);

    expect(laneEvents).toHaveLength(1);
    // Lane metadata does not imply session metadata changed. Keeping the
    // domains isolated prevents every lane changeset from refetching Work.
    expect(sessionEvents).toHaveLength(0);

    const chatEvents: unknown[] = [];
    const offChat = adapter.ade.agentChat.onEvent((event) => chatEvents.push(event), TEST_PIN);
    fake.emitChat({
      sessionId: "chat-1",
      timestamp: "2026-07-07T00:00:00.000Z",
      event: { type: "status", status: "started" } as never,
    });
    expect(chatEvents).toHaveLength(1);
    offChat();
    fake.emitChat({
      sessionId: "chat-1",
      timestamp: "2026-07-07T00:00:01.000Z",
      event: { type: "status", status: "completed" } as never,
    });
    expect(chatEvents).toHaveLength(1);

    await adapter.ade.sessions.list(undefined, TEST_PIN);
    await adapter.ade.pty.setDataSubscriptions({ ptyIds: ["pty-1"] }, TEST_PIN);
    const ptyData: unknown[] = [];
    const offData = adapter.ade.pty.onData((event) => ptyData.push(event), TEST_PIN);
    fake.emitTerminalData("session-1", {
      sessionId: "session-1",
      ptyId: "pty-1",
      data: "hi",
      at: "2026-07-07T00:00:02.000Z",
      offset: 2,
    });
    expect(ptyData).toEqual([
      {
        ptyId: "pty-1",
        sessionId: "session-1",
        data: "hi",
        offset: 2,
      },
    ]);
    offData();
    fake.emitTerminalData("session-1", {
      sessionId: "session-1",
      ptyId: "pty-1",
      data: "ignored",
      at: "2026-07-07T00:00:03.000Z",
    });
    expect(ptyData).toHaveLength(1);

    adapter.dispose();
  });

  it("fails loudly when a runtime pin reaches a single-host web terminal shim", async () => {
    const pin = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const unsupported = /to another machine.s connection; it was not run/;

    await expect(adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "shell",
      title: "Pinned shell",
      cols: 80,
      rows: 24,
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.resumeSession({
      sessionId: "session-1",
      cols: 80,
      rows: 24,
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.sendToSession({
      sessionId: "session-1",
      text: "hello",
      cols: 80,
      rows: 24,
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.write({
      ptyId: "pty-1",
      data: "hello",
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.resize({
      ptyId: "pty-1",
      cols: 100,
      rows: 30,
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.dispose({
      ptyId: "pty-1",
      sessionId: "session-1",
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.pty.setDataSubscriptions({ ptyIds: ["pty-1"] }, pin))
      .rejects.toThrow(unsupported);
    expect(() => adapter.ade.pty.onData(() => {}, pin)).toThrow(unsupported);
    expect(() => adapter.ade.pty.onExit(() => {}, pin)).toThrow(unsupported);
    await expect(adapter.ade.terminal.preview({ terminalId: "session-1" }, pin))
      .rejects.toThrow(unsupported);
    await expect(adapter.ade.agentChat.saveTempAttachment({
      data: "data:image/png;base64,aGVsbG8=",
      filename: "pinned.png",
    }, pin)).rejects.toThrow(unsupported);

    // The read shims on the cross-machine lane-discovery path fail the same
    // way: a pinned sessions/lanes read silently answering from the single web
    // host would be a wrong-machine read, not a degraded one.
    await expect(adapter.ade.sessions.list({}, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.sessions.get("session-1", pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.sessions.readTranscriptTail({
      sessionId: "session-1",
      maxBytes: 1024,
    }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.lanes.list({}, pin)).rejects.toThrow(unsupported);
    // Pin-capable mutations refuse the same way: declaring the parameter is
    // what stops JS from dropping the pin and running the write here.
    await expect(adapter.ade.sessions.delete({ sessionId: "session-1" }, pin))
      .rejects.toThrow(unsupported);
    await expect(adapter.ade.lanes.delete({ laneId: "lane-1" }, pin)).rejects.toThrow(unsupported);
    await expect(adapter.ade.agentChat.send({ sessionId: "session-1", text: "hi" }, pin))
      .rejects.toThrow(unsupported);

    expect(fake.commandCalls).toHaveLength(0);
    expect(fake.terminalSubscribeCalls).toHaveLength(0);
    adapter.dispose();
  });

  it("rejects an async PR call for a foreign pin and throws synchronously for its subscription", async () => {
    const pin = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.prs.reconcileNow(pin)).rejects.toThrow(/to another machine.s connection; it was not run/);
    expect(fake.commandCalls).toHaveLength(0);

    adapter.dispose();
  });

  it("does not reuse a large history page as a reconnect fallback", async () => {
    const action = "agentChat.getEventHistoryPage";
    const args = { sessionId: "chat-large-page", beforeOffset: 50, maxBytes: 1024 };
    fake.descriptors = descriptors([action]);
    fake.commandResults.set(action, { sessionId: args.sessionId, events: [], truncated: false, sessionFound: true });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.agentChat.getEventHistoryPage(args, TEST_PIN)).resolves.toMatchObject({ sessionId: args.sessionId });
    fake.commandErrors.set(action, Object.assign(new Error("host unavailable"), { code: "host_unavailable" }));
    await expect(adapter.ade.agentChat.getEventHistoryPage(args, TEST_PIN)).rejects.toThrow("host unavailable");
    expect(fake.commandCalls.filter((call) => call.action === action)).toHaveLength(2);

    adapter.dispose();
  });

  /**
   * The Chats surface keeps the window's project binding while showing a
   * projectless page, so its shell button pins pty.create to the very machine
   * and project on the other end of this socket. That is not cross-machine
   * routing — it restates where the call was already going.
   */
  it("routes a pin that names this adapter's own machine and project", async () => {
    fake.descriptors = descriptors(["work.startCliSession"]);
    fake.commandResults.set("work.startCliSession", {
      sessionId: "session-1",
      ptyId: "pty-1",
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    // targetId IS the environment id the client is connected to.
    const selfPin = {
      kind: "remote",
      key: "remote:env-1:project-1",
      targetId: "env-1",
      runtimeName: "This machine",
      projectId: "project-1",
      rootPath: "/repo",
      displayName: "Repo",
    } as const;

    await expect(adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "shell",
      title: "Pinned shell",
      cols: 80,
      rows: 24,
    }, selfPin)).resolves.toMatchObject({ sessionId: "session-1", ptyId: "pty-1" });
    expect(fake.commandCalls).toContainEqual(expect.objectContaining({
      action: "work.startCliSession",
      opts: { projectId: "project-1" },
    }));

    adapter.dispose();
  });

  /**
   * The account id travels; the config path never does. The host that owns the
   * lane resolves the id against its own machine registry, so a web client's
   * filesystem cannot name a provider config home on someone else's machine.
   */
  it("forwards the provider account id on a CLI launch", async () => {
    fake.descriptors = descriptors(["work.startCliSession"]);
    fake.commandResults.set("work.startCliSession", { sessionId: "session-1", ptyId: "pty-1" });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "claude",
      title: "Claude CLI",
      cols: 80,
      rows: 24,
      runtimeCliLaunch: { provider: "claude", permissionMode: "full-auto", instanceId: "acct-work" },
    }, TEST_PIN);
    await adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "shell",
      title: "Shell",
      cols: 80,
      rows: 24,
    }, TEST_PIN);

    expect(fake.commandCalls.map((call) => (call.args as { instanceId?: string | null }).instanceId))
      .toEqual(["acct-work", null]);

    adapter.dispose();
  });

  it("runs a chat code block through work.runShellBlock with its argv intact, and refuses on a host without it", async () => {
    const script = "cat <<'EOF'\nkeep $HOME\nEOF";
    fake.descriptors = descriptors(["work.startCliSession", "work.runShellBlock"]);
    fake.commandResults.set("work.runShellBlock", { sessionId: "run-1", ptyId: "pty-run-1", pid: 7 });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    const created = await adapter.ade.pty.create({
      laneId: "lane-1",
      chatSessionId: "chat-1",
      toolType: "shell",
      title: "cat <<'EOF'",
      cols: 100,
      rows: 28,
      command: "bash",
      args: ["-c", script],
    }, TEST_PIN);

    expect(created).toMatchObject({ sessionId: "run-1", ptyId: "pty-run-1" });
    expect(fake.commandCalls.map((call) => call.action)).toEqual(["work.runShellBlock"]);
    expect(fake.commandCalls[0]?.args).toMatchObject({
      laneId: "lane-1",
      chatSessionId: "chat-1",
      command: "bash",
      args: ["-c", script],
    });

    // Another argv launch (a Devin terminal) is not a code block run.
    fake.commandResults.set("work.startCliSession", { sessionId: "devin-1", ptyId: "pty-devin-1" });
    await adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "devin",
      title: "Devin",
      cols: 110,
      rows: 32,
      command: "devin",
      args: ["--resume", "s-1"],
    }, TEST_PIN);
    expect(fake.commandCalls.map((call) => call.action)).toEqual(["work.runShellBlock", "work.startCliSession"]);

    // A machine on an older ADE: never fall back to typing the command into a shell.
    fake.descriptors = descriptors(["work.startCliSession"]);
    await expect(adapter.ade.pty.create({
      laneId: "lane-1",
      chatSessionId: "chat-1",
      toolType: "shell",
      title: "ls",
      cols: 100,
      rows: 28,
      command: "bash",
      args: ["-c", "ls"],
    }, TEST_PIN)).rejects.toThrow(/Update DAEX/);
    expect(fake.commandCalls).toHaveLength(2);

    adapter.dispose();
  });

  it("still refuses a same-machine pin naming a different project", async () => {
    fake.descriptors = descriptors(["work.startCliSession"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    // Dropping this pin would mean "use project-1", which is a different
    // request from the one the caller made — so it is not routable either.
    const otherProjectPin = {
      kind: "remote",
      key: "remote:env-1:project-2",
      targetId: "env-1",
      runtimeName: "This machine",
      projectId: "project-2",
      rootPath: "/repo-2",
      displayName: "Repo 2",
    } as const;

    await expect(adapter.ade.pty.create({
      laneId: "lane-1",
      toolType: "shell",
      title: "Pinned shell",
      cols: 80,
      rows: 24,
    }, otherProjectPin)).rejects.toThrow(/to another machine.s connection; it was not run/);
    expect(fake.commandCalls).toHaveLength(0);

    adapter.dispose();
  });

  it("keeps the live terminal subscription during history reads and unconfirmed stops", async () => {
    fake.descriptors = descriptors(["work.listSessions", "work.stopRuntime"]);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1", status: "running" }]);
    fake.terminalHistoryResults.set("session-1", {
      sessionId: "session-1",
      data: "scrollback\n",
      startOffset: 0,
      endOffset: 11,
      atStart: true,
    });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.sessions.list(undefined, TEST_PIN);
    const ptyData: unknown[] = [];
    const offData = adapter.ade.pty.onData((event) => ptyData.push(event), TEST_PIN);
    await adapter.ade.pty.setDataSubscriptions({ ptyIds: ["pty-1"] }, TEST_PIN);

    expect(fake.terminalSubscribeCalls).toEqual([{ sessionId: "session-1", opts: { maxBytes: 2_000_000 } }]);
    fake.emitTerminalSnapshot("session-1", {
      sessionId: "session-1",
      transcript: "scrollback\n",
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "scrollback",
      capturedAt: "2026-07-07T00:00:01.000Z",
      startOffset: 0,
      endOffset: 11,
      live: true,
    });
    expect(ptyData).toEqual([
      {
        ptyId: "pty-1",
        sessionId: "session-1",
        data: "scrollback\n",
        offset: 11,
        replace: true,
      },
    ]);

    fake.emitTerminalSnapshot("session-1", {
      sessionId: "session-1",
      transcript: "recovered\n",
      status: "running",
      runtimeState: "running",
      lastOutputPreview: "recovered",
      capturedAt: "2026-07-07T00:00:01.500Z",
      startOffset: 11,
      endOffset: 21,
      delta: true,
      live: true,
    });
    expect(ptyData.at(-1)).toEqual({
      ptyId: "pty-1",
      sessionId: "session-1",
      data: "recovered\n",
      offset: 21,
    });

    await expect(adapter.ade.terminal.preview({ terminalId: "session-1", maxBytes: 4096 }, TEST_PIN)).resolves.toMatchObject({
      terminalId: "session-1",
      transcript: "scrollback\n",
      source: "transcript",
    });
    expect(ptyData).toHaveLength(2);

    await expect(adapter.ade.sessions.readTranscriptTail({ sessionId: "session-1", maxBytes: 4096, raw: true }, TEST_PIN)).resolves.toBe("scrollback\n");
    expect(fake.terminalSubscribeCalls).toHaveLength(1);
    expect(fake.terminalUnsubscribeCalls).toEqual([]);
    expect(fake.terminalHistoryCalls).toEqual([
      { sessionId: "session-1", beforeOffset: Number.MAX_SAFE_INTEGER, maxBytes: 4096 },
      { sessionId: "session-1", beforeOffset: Number.MAX_SAFE_INTEGER, maxBytes: 4096 },
    ]);

    fake.terminalHistoryErrors.set(
      "session-1",
      Object.assign(new Error("reconnecting"), { code: "not_connected" }),
    );
    await expect(adapter.ade.sessions.readTranscriptTail({
      sessionId: "session-1",
      maxBytes: 4096,
      raw: true,
    }, TEST_PIN)).rejects.toMatchObject({ code: "not_connected" });
    await expect(adapter.ade.terminal.read({
      terminalId: "session-1",
      since: 11,
    }, TEST_PIN)).rejects.toMatchObject({ code: "not_connected" });

    const stopArgs = { ptyId: "pty-1", sessionId: "session-1", confirmProcessExit: true };
    fake.commandErrors.set("work.stopRuntime", new Error("Host disconnected"));
    await expect(adapter.ade.pty.dispose(stopArgs, TEST_PIN)).rejects.toThrow("Host disconnected");
    fake.commandErrors.delete("work.stopRuntime");
    fake.commandResults.set("work.stopRuntime", { disposed: false, reason: "session-mismatch" });
    await expect(adapter.ade.pty.dispose(stopArgs, TEST_PIN)).resolves.toMatchObject({ disposed: false });
    expect(fake.terminalUnsubscribeCalls).toEqual([]);

    fake.emitTerminalData("session-1", {
      sessionId: "session-1",
      ptyId: "pty-1",
      data: "live\n",
      at: "2026-07-07T00:00:02.000Z",
      offset: 26,
    });
    expect(ptyData.at(-1)).toEqual({
      ptyId: "pty-1",
      sessionId: "session-1",
      data: "live\n",
      offset: 26,
    });

    fake.commandResults.set("work.stopRuntime", { disposed: true, processTreeExited: true });
    await adapter.ade.pty.dispose(stopArgs, TEST_PIN);
    expect(fake.terminalUnsubscribeCalls).toEqual(["session-1"]);

    offData();
    adapter.dispose();
    expect(fake.terminalUnsubscribeCalls).toEqual(["session-1"]);
  });

  it("shares one host request between identical reads, but a read after a write asks the host again", async () => {
    fake.descriptors = descriptors(["usage.getModelPriceOverrides", "usage.setModelPriceOverride"]);
    const pending: Array<(value: unknown) => void> = [];
    const sendCommand = fake.sendCommand.bind(fake);
    fake.sendCommand = (action, args, opts) => {
      if (action !== "usage.getModelPriceOverrides") return sendCommand(action, args, opts);
      fake.commandCalls.push({ action, args, opts: opts ?? {} });
      return new Promise((resolve) => pending.push(resolve));
    };
    const reads = () => fake.commandCalls.filter((call) => call.action === "usage.getModelPriceOverrides").length;
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    // Two surfaces asking at once cost one round-trip and see the same answer.
    const first = adapter.ade.usage.getModelPriceOverrides!();
    const second = adapter.ade.usage.getModelPriceOverrides!();
    await flushMicrotasks();
    expect(reads()).toBe(1);

    // A write lands while that read is still out. A read made after it must not
    // join the older request, whose answer predates the write.
    await adapter.ade.usage.setModelPriceOverride!({ modelId: "m", inputPerMillion: 1 } as never);
    const afterWrite = adapter.ade.usage.getModelPriceOverrides!();
    await flushMicrotasks();
    expect(reads()).toBe(2);

    pending[0]!({ before: true });
    pending[1]!({ after: true });
    await expect(first).resolves.toEqual({ before: true });
    await expect(second).resolves.toEqual({ before: true });
    await expect(afterWrite).resolves.toEqual({ after: true });
    adapter.dispose();
  });

  it("reports a missing member as unavailable: its calls reject, feature checks fail, subscriptions are inert", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const adapter = createAdeWebAdapter(fake.asClient());
    const mystery = (adapter.ade as never as {
      mystery: { doThing: () => Promise<unknown>; onThing: (cb: () => void) => () => void };
    }).mystery;

    // A missing member must never read as a real empty answer.
    await expect(mystery.doThing()).rejects.toSatisfy(isAdeUnavailableError);
    await expect(mystery.doThing()).rejects.toThrow("ade.mystery.doThing");
    const unsubscribe = mystery.onThing(() => undefined);
    expect(typeof unsubscribe).toBe("function");
    expect(() => unsubscribe()).not.toThrow();

    // Feature checks see the gap, the whole missing namespace included; real members pass.
    expect(isAdeAvailable(mystery)).toBe(false);
    expect(isAdeAvailable(mystery.doThing)).toBe(false);
    expect(isAdeAvailable(adapter.ade.app)).toBe(true);
    expect(isAdeAvailable(adapter.ade.app.openExternal)).toBe(true);

    expect(debug).toHaveBeenCalledTimes(2);
    expect(debug).toHaveBeenNthCalledWith(1, "[ade-web] unimplemented:", "ade.mystery.doThing");
    expect(debug).toHaveBeenNthCalledWith(2, "[ade-web] unimplemented:", "ade.mystery.onThing");

    adapter.dispose();
  });

  it("maps pty.write through the terminal subscription registry", async () => {
    fake.descriptors = descriptors(["work.listSessions"]);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await adapter.ade.sessions.list(undefined, TEST_PIN);
    await adapter.ade.pty.write({ ptyId: "pty-1", data: "echo ok\n" }, TEST_PIN);

    expect(fake.terminalInputs).toEqual([{ sessionId: "session-1", data: "echo ok\n" }]);
    adapter.dispose();
  });

  it("routes the OpenCode AI methods to their host actions and bridges the OAuth status event", async () => {
    fake.descriptors = descriptors([
      "ai.opencodeAuthMethods",
      "ai.opencodeOAuthStart",
      "ai.opencodeOAuthCancel",
      "ai.setOpencodeProviderKey",
      "ai.clearOpencodeProviderKey",
      "ai.refreshModelsDev",
    ]);
    fake.commandResults.set("ai.opencodeAuthMethods", {
      methods: { anthropic: [{ type: "oauth", label: "Claude" }] },
    });
    fake.commandResults.set("ai.opencodeOAuthStart", {
      url: "https://opencode.example/oauth",
      method: "auto",
      instructions: "Open the link to finish signing in.",
    });
    fake.commandResults.set("ai.setOpencodeProviderKey", { ok: true });
    fake.commandResults.set("ai.clearOpencodeProviderKey", { ok: true });
    fake.commandResults.set("ai.refreshModelsDev", {
      lastFetchedAt: Date.parse("2026-07-17T00:00:00.000Z"),
    });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    // The web adapter builds `ai` as a Record and casts it, so type the surface
    // locally instead of depending on the preload global contract landing first.
    const ai = adapter.ade.ai as unknown as {
      opencodeAuthMethods: () => Promise<{ methods: Record<string, Array<{ type: string; label: string }>> }>;
      opencodeOAuthStart: (args: unknown) => Promise<{ url: string; method: string; instructions: string }>;
      opencodeOAuthCancel: (args: unknown) => Promise<unknown>;
      setOpencodeProviderKey: (args: unknown) => Promise<{ ok: boolean; error?: string }>;
      clearOpencodeProviderKey: (args: unknown) => Promise<{ ok: boolean; error?: string }>;
      refreshModelsDev: () => Promise<{ lastFetchedAt: number | null }>;
      onOpencodeOAuthStatus: (cb: (status: unknown) => void) => () => void;
    };

    await expect(ai.opencodeAuthMethods()).resolves.toEqual({
      methods: { anthropic: [{ type: "oauth", label: "Claude" }] },
    });
    await expect(ai.opencodeOAuthStart({ providerId: "anthropic" })).resolves.toMatchObject({
      url: "https://opencode.example/oauth",
      method: "auto",
    });
    await ai.opencodeOAuthCancel({ providerId: "anthropic" });
    await expect(ai.setOpencodeProviderKey({ providerId: "anthropic", key: "sk-test" })).resolves.toEqual({ ok: true });
    await expect(ai.clearOpencodeProviderKey({ providerId: "anthropic" })).resolves.toEqual({ ok: true });
    await expect(ai.refreshModelsDev()).resolves.toEqual({
      lastFetchedAt: Date.parse("2026-07-17T00:00:00.000Z"),
    });

    const statusEvents: unknown[] = [];
    const unsubscribe = ai.onOpencodeOAuthStatus((status) => statusEvents.push(status));
    expect(typeof unsubscribe).toBe("function");
    unsubscribe();

    expect(fake.commandCalls.map((call) => call.action)).toEqual([
      "ai.opencodeAuthMethods",
      "ai.opencodeOAuthStart",
      "ai.opencodeOAuthCancel",
      "ai.setOpencodeProviderKey",
      "ai.clearOpencodeProviderKey",
      "ai.refreshModelsDev",
    ]);

    adapter.dispose();
  });

  it("passes custom provider and model slug config patches directly to the host action", async () => {
    fake.descriptors = descriptors(["ai.updateConfig"]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const patch = {
      customProviders: [
        {
          id: "acme",
          name: "Acme",
          baseURL: "https://acme.example/v1",
          models: ["deep-think"],
        },
      ],
      customModelSlugs: ["acme/deep-think", "openai/gpt-5"],
    };

    await adapter.ade.ai.updateConfig(patch);

    expect(fake.commandCalls).toContainEqual({
      action: "ai.updateConfig",
      args: patch,
      opts: { projectId: "project-1", timeoutMs: undefined },
    });
    adapter.dispose();
  });

  it("rejects OpenCode sign-in offline instead of resolving a fabricated result", async () => {
    // No descriptor registered = host unreachable. opencodeOAuthStart has no
    // meaningful fallback shape, so it must reject rather than resolve.
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const ai = adapter.ade.ai as unknown as {
      opencodeOAuthStart: (args: unknown) => Promise<unknown>;
      opencodeAuthMethods: () => Promise<{ methods: Record<string, unknown> }>;
    };

    await expect(ai.opencodeOAuthStart({ providerId: "anthropic" })).rejects.toThrow(/unavailable/i);
    // Reads still degrade to their typed fallback.
    await expect(ai.opencodeAuthMethods()).resolves.toEqual({ methods: {} });

    adapter.dispose();
  });

  it("rejects branch-drift resolution and branch switches the host cannot run", async () => {
    // The drift strip disarms its warning as soon as this resolves, so an
    // unreachable host must reject instead of handing back a status object.
    fake.descriptors = descriptors(["lanes.getBranchDrift"]);
    fake.commandResults.set("lanes.getBranchDrift", null);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.lanes.resolveBranchDrift({
      laneId: "lane-1",
      resolution: "switch-back",
    }, TEST_PIN)).rejects.toThrow(/unavailable/i);
    // No remote command switches a branch: "Switch back" must fail, not read
    // a null fallback as a switch that happened.
    await expect(adapter.ade.lanes.switchBranch({
      laneId: "lane-1",
      branchName: "ade/lane",
      mode: "existing",
    }, TEST_PIN)).rejects.toThrow(/not available/i);
    // Reads still degrade to their typed fallback.
    await expect(adapter.ade.lanes.getBranchDrift({ laneId: "lane-1" }, TEST_PIN)).resolves.toBeNull();

    adapter.dispose();
  });

  it("makes onOpencodeOAuthStatus live by draining OAuth status from the runtime buffer", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors(["ai.opencodeOAuthStart", "personalChats.streamEvents"]);
    fake.commandResults.set("ai.opencodeOAuthStart", {
      url: "https://opencode.example/oauth",
      method: "auto",
      instructions: "Finish signing in.",
    });
    // The web adapter pulls the shared runtime event buffer; the OAuth status
    // transition arrives as a category:"runtime" buffered event keyed by kind.
    fake.commandResults.set("personalChats.streamEvents", {
      events: [
        {
          id: 5,
          timestamp: "2026-07-17T00:00:00.000Z",
          category: "runtime",
          payload: { kind: "opencodeOAuthStatus", event: { providerId: "anthropic", state: "connected" } },
        },
      ],
      nextCursor: 5,
      hasMore: false,
    });

    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const ai = adapter.ade.ai as unknown as {
      opencodeOAuthStart: (args: unknown) => Promise<unknown>;
      onOpencodeOAuthStatus: (cb: (status: { providerId: string; state: string }) => void) => () => void;
    };

    const statusEvents: Array<{ providerId: string; state: string }> = [];
    const unsubscribe = ai.onOpencodeOAuthStatus((status) => statusEvents.push(status));

    await ai.opencodeOAuthStart({ providerId: "anthropic" });
    // The status transition is drained on the next poll tick and re-emitted onto
    // the adapter bus, reaching the live subscription.
    await vi.advanceTimersByTimeAsync(1_100);

    expect(statusEvents).toEqual([{ providerId: "anthropic", state: "connected" }]);
    // A terminal state stops the scoped drain; no further polling is scheduled.
    const streamCallsAfter = fake.commandCalls.filter((call) => call.action === "personalChats.streamEvents").length;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(
      fake.commandCalls.filter((call) => call.action === "personalChats.streamEvents").length,
    ).toBe(streamCallsAfter);

    unsubscribe();
    adapter.dispose();
  });

  it.each(["fleet", "app-control"] as const)("backs off %s reads, resets and follows visibility", async (surface) => {
    vi.useFakeTimers();
    const visibility = new EventTarget();
    let hidden = false;
    vi.stubGlobal("document", {
      get visibilityState() { return hidden ? "hidden" : "visible"; },
      addEventListener: visibility.addEventListener.bind(visibility),
      removeEventListener: visibility.removeEventListener.bind(visibility),
    });
    Object.assign(fake, {
      supportsAppControlStream: () => false,
      onAppControlStreamFrame: () => () => undefined,
      onAppControlStreamEnded: () => () => undefined,
    });
    const action = surface === "fleet" ? "ai.cursorCloudFleet" : "appControl.status";
    const baseMs = surface === "fleet" ? 2_000 : 3_000;
    fake.descriptors = descriptors([action]);
    const fleet = { items: [], relayState: "unconfigured", lastEventAt: null, fetchedAt: "" };
    fake.commandResults.set(action, surface === "fleet" ? fleet : { laneId: "lane", session: null });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    const stop = surface === "fleet"
      ? adapter.ade.ai.onCursorCloudFleetEvent(() => undefined)
      : adapter.ade.appControl.onEvent(() => undefined, TEST_PIN);
    const reads = () => fake.commandCalls.filter((call) => call.action === action).length;
    // Fleet reads immediately, App Control starts at its base delay.
    await vi.advanceTimersByTimeAsync(0);
    if (surface === "app-control") await vi.advanceTimersByTimeAsync(baseMs);
    expect(reads()).toBe(1);
    for (const delay of [baseMs, baseMs, 2 * baseMs, 4 * baseMs, 15_000]) {
      const before = reads();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(reads()).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(reads()).toBe(before + 1);
    }
    if (surface === "app-control") {
      await adapter.ade.appControl.getStatus({ laneId: "lane" }, TEST_PIN);
      const before = reads();
      await vi.advanceTimersByTimeAsync(baseMs);
      expect(reads()).toBe(before + 1);
    }
    hidden = true;
    visibility.dispatchEvent(new Event("visibilitychange"));
    const paused = reads();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(paused);
    hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(paused + 1);
    // A changed session/fleet restarts the active cadence.
    fake.commandResults.set(action, surface === "fleet"
      ? { ...fleet, items: [{ agent: { agentId: "agent", status: "RUNNING" } }] }
      : { laneId: "lane", session: { id: "session", laneId: "lane", status: "connected" } });
    await vi.advanceTimersByTimeAsync(baseMs);
    const changed = reads();
    await vi.advanceTimersByTimeAsync(baseMs);
    expect(reads()).toBe(changed + 1);
    stop();
    const stopped = reads();
    hidden = true;
    visibility.dispatchEvent(new Event("visibilitychange"));
    hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(stopped);
    adapter.dispose();
  });

  it("pauses quiet OAuth drains while hidden and resumes immediately", async () => {
    vi.useFakeTimers();
    const visibility = new EventTarget();
    let hidden = false;
    vi.stubGlobal("document", {
      get visibilityState() { return hidden ? "hidden" : "visible"; },
      addEventListener: visibility.addEventListener.bind(visibility),
      removeEventListener: visibility.removeEventListener.bind(visibility),
    });
    fake.descriptors = descriptors(["ai.opencodeOAuthStart", "personalChats.streamEvents"]);
    fake.commandResults.set("ai.opencodeOAuthStart", { url: "https://example.test/auth", method: "auto", instructions: "" });
    fake.commandResults.set("personalChats.streamEvents", { events: [], nextCursor: 0, hasMore: false });
    const adapter = createAdeWebAdapter(fake.asClient());
    await adapter.ade.ai.opencodeOAuthStart({ providerId: "anthropic", methodIndex: 0 });
    const reads = () => fake.commandCalls.filter((call) => call.action === "personalChats.streamEvents").length;
    const initial = reads();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads()).toBe(initial + 1);
    await vi.advanceTimersByTimeAsync(60_000);
    const quiet = reads();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(reads()).toBe(quiet);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(quiet + 1);
    hidden = true;
    visibility.dispatchEvent(new Event("visibilitychange"));
    const paused = reads();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(paused);
    hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(paused + 1);
    adapter.dispose();
    const stopped = reads();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(stopped);
  });

  it("delivers cancellation when OAuth is cancelled during an in-flight drain", async () => {
    vi.useFakeTimers();
    fake.descriptors = descriptors(["ai.opencodeOAuthStart", "ai.opencodeOAuthCancel", "personalChats.streamEvents"]);
    fake.commandResults.set("ai.opencodeOAuthStart", { url: "https://example.test/auth", method: "auto", instructions: "" });
    fake.commandResults.set("personalChats.streamEvents", { events: [], nextCursor: 0, hasMore: false });
    const adapter = createAdeWebAdapter(fake.asClient());
    const statuses: unknown[] = [];
    const stop = adapter.ade.ai.onOpencodeOAuthStatus((status) => statuses.push(status));
    await adapter.ade.ai.opencodeOAuthStart({ providerId: "anthropic", methodIndex: 0 });
    let finish!: (value: unknown) => void;
    fake.commandResults.set("personalChats.streamEvents", new Promise((resolve) => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(1_000);
    await adapter.ade.ai.opencodeOAuthCancel({ providerId: "anthropic" });
    fake.commandResults.set("personalChats.streamEvents", {
      events: [{ id: 1, timestamp: "2026-10-09T00:00:00.000Z", category: "runtime",
        payload: { kind: "opencodeOAuthStatus", event: { providerId: "anthropic", state: "cancelled" } } }],
      nextCursor: 1, hasMore: false,
    });
    finish({ events: [], nextCursor: 0, hasMore: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses).toEqual([{ providerId: "anthropic", state: "cancelled" }]);
    const count = fake.commandCalls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.commandCalls).toHaveLength(count);
    stop();
    adapter.dispose();
  });

  // --- Session lifecycle ----------------------------------------------------
  // ADE Web keeps no local database, so every settle/snooze is a sync
  // round-trip. These cover the three things that behaviour has to get right:
  // paint at once, reconcile against the machine, roll back when it says no.

  it("paints a snooze at once and files the row as snoozed before the host catches up", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    fake.commandResults.set("session.snoozeSession", true);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    const before = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(isSessionSnoozed(before[0]!)).toBe(false);

    const untilIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await expect(adapter.ade.sessions.snoozeSession("session-1", untilIso, TEST_PIN)).resolves.toBe(true);

    // The host row is deliberately still un-snoozed here: the optimistic patch
    // is the only reason the row reads as snoozed, which is what puts it in the
    // shared "Snoozed" group without waiting for the changeset pump.
    const optimistic = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(optimistic[0]!.snoozedUntil).toBe(untilIso);
    expect(optimistic[0]!.snoozedAt).toEqual(expect.any(String));
    expect(isSessionSnoozed(optimistic[0]!)).toBe(true);

    adapter.dispose();
  });

  it("retires the optimistic patch once the machine's own row agrees", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    fake.commandResults.set("session.snoozeSession", true);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.sessions.list(undefined, TEST_PIN);

    const hostUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await adapter.ade.sessions.snoozeSession("session-1", hostUntil, TEST_PIN);

    // The machine echoes back the deadline we sent but stamps its OWN
    // `snoozed_at`. That instant is reconciled by presence, so the host's row
    // must win outright as soon as it lands.
    fake.commandResults.set("work.listSessions", [
      { id: "session-1", ptyId: "pty-1", snoozedUntil: hostUntil, snoozedAt: "2026-07-20T00:00:00.000Z" },
    ]);

    await adapter.ade.sessions.list(undefined, TEST_PIN);
    await flushMicrotasks();
    const reconciled = await adapter.ade.sessions.list(undefined, TEST_PIN);

    expect(reconciled[0]!.snoozedUntil).toBe(hostUntil);
    expect(reconciled[0]!.snoozedAt).toBe("2026-07-20T00:00:00.000Z");

    adapter.dispose();
  });

  it("rolls the row back and rethrows when the host rejects a lifecycle write", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    fake.commandErrors.set("session.snoozeSession", new Error("session is gone"));
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.sessions.list(undefined, TEST_PIN);

    const changes: unknown[] = [];
    adapter.ade.sessions.onChanged((event) => changes.push(event), TEST_PIN);

    await expect(
      adapter.ade.sessions.snoozeSession("session-1", new Date(Date.now() + 60 * 60 * 1000).toISOString(), TEST_PIN),
    ).rejects.toThrow("session is gone");

    // Painted, then rolled back — both need a notification or the row would sit
    // showing a snooze the machine never took.
    expect(changes).toHaveLength(2);
    const after = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(after[0]!.snoozedUntil ?? null).toBeNull();
    expect(isSessionSnoozed(after[0]!)).toBe(false);

    adapter.dispose();
  });

  it("drops the patch when the host reports the row was not snoozed", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    // wakeSession returns false for a row that was never snoozed.
    fake.commandResults.set("session.wakeSession", false);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.sessions.list(undefined, TEST_PIN);

    await expect(adapter.ade.sessions.wakeSession("session-1", "manual", TEST_PIN)).resolves.toBe(false);

    const after = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(after[0]!.wokeAt ?? null).toBeNull();
    expect(after[0]!.wokeReason ?? null).toBeNull();

    adapter.dispose();
  });

  // The machine actually answers these commands with an `{ ok, sessionId, … }`
  // envelope, not the bare boolean the desktop's local IPC path returns.
  // Reading the envelope as "not applied" would return false to the caller AND
  // roll the optimistic patch back on a write the machine did take.
  it("reads the host's `{ ok, … }` lifecycle envelope as the local path's boolean", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    const untilIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    fake.commandResults.set("session.snoozeSession", { ok: true, sessionId: "session-1", snoozedUntil: untilIso });
    fake.commandResults.set("session.wakeSession", { ok: false, sessionId: "session-1", reason: "manual" });
    fake.commandResults.set("session.setSettleOverride", { ok: true, sessionId: "session-1", settleOverride: "active" });
    fake.commandResults.set("session.clearWokeMarker", { ok: true, sessionId: "session-1" });
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    await adapter.ade.sessions.list(undefined, TEST_PIN);

    await expect(adapter.ade.sessions.snoozeSession("session-1", untilIso, TEST_PIN)).resolves.toBe(true);
    // Applied, so the optimistic patch has to survive until the host row lands.
    const optimistic = await adapter.ade.sessions.list(undefined, TEST_PIN);
    expect(optimistic[0]!.snoozedUntil).toBe(untilIso);
    expect(isSessionSnoozed(optimistic[0]!)).toBe(true);

    await expect(adapter.ade.sessions.setSettleOverride("session-1", "active", TEST_PIN)).resolves.toBe(true);
    await expect(adapter.ade.sessions.clearWokeMarker("session-1", TEST_PIN)).resolves.toBe(true);
    // `ok: false` still means no-op, exactly like a bare `false`.
    await expect(adapter.ade.sessions.wakeSession("session-1", "manual", TEST_PIN)).resolves.toBe(false);

    adapter.dispose();
  });

  it("refuses lifecycle writes while the socket is down rather than silently no-op'ing", async () => {
    fake.descriptors = descriptors(LIFECYCLE_DESCRIPTORS);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");
    fake.connectionState = "reconnecting";

    await expect(adapter.ade.sessions.snoozeSession("session-1", new Date().toISOString(), TEST_PIN))
      .rejects.toThrow(SESSION_LIFECYCLE_DISCONNECTED_MESSAGE);
    await expect(adapter.ade.sessions.settle("session-1", undefined, TEST_PIN)).rejects.toThrow(SESSION_LIFECYCLE_DISCONNECTED_MESSAGE);
    expect(fake.commandCalls.filter((call) => call.action.startsWith("session."))).toEqual([]);

    adapter.dispose();
  });

  it("refuses lifecycle writes a host does not advertise", async () => {
    // An older ADE registers no `session.*` commands at all. Without the gate
    // `commands.call` would resolve to its fallback and the tap would do
    // nothing at all.
    fake.descriptors = descriptors(["work.listSessions"]);
    fake.commandResults.set("work.listSessions", [{ id: "session-1", ptyId: "pty-1" }]);
    const adapter = createAdeWebAdapter(fake.asClient());
    adapter.bindProject(project, "project-1");

    await expect(adapter.ade.sessions.snoozeSession("session-1", new Date().toISOString(), TEST_PIN))
      .rejects.toThrow(SESSION_LIFECYCLE_UNSUPPORTED_MESSAGE);
    expect(fake.commandCalls.filter((call) => call.action.startsWith("session."))).toEqual([]);

    adapter.dispose();
  });
});

const LIFECYCLE_DESCRIPTORS = [
  "work.listSessions",
  "session.settleSession",
  "session.unsettleSession",
  "session.snoozeSession",
  "session.wakeSession",
  "session.setSettleOverride",
  "session.clearWokeMarker",
];

/** Let a fire-and-forget background reconcile settle before asserting. */
async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function descriptors(actions: string[]): SyncRemoteCommandDescriptor[] {
  return actions.map((action) => ({
    action,
    scope: "project",
    policy: { viewerAllowed: true },
  }));
}

function fileBlob(content: string): SyncFileBlob {
  return {
    path: "",
    size: content.length,
    mimeType: "application/json",
    encoding: "utf-8",
    isBinary: false,
    content,
  };
}

type CommandCall = {
  action: string;
  args: Record<string, unknown>;
  opts: { projectId?: string | null; timeoutMs?: number };
};

type TerminalHistoryCall = {
  sessionId: string;
  beforeOffset: number;
  maxBytes?: number;
};

class FakeAdeSyncClient {
  descriptors: SyncRemoteCommandDescriptor[] = [];
  commandResults = new Map<string, unknown>();
  commandErrors = new Map<string, Error>();
  // The real sync client resolves requestFile() with the host's structured
  // `result` — a SyncFileBlob only for readFile/readArtifact, but an array/object
  // for listWorkspaces/listTree/etc. Model that faithfully (unknown), not "always
  // a blob", so adapter mis-parsing is caught.
  fileResults = new Map<string, unknown>();
  fileErrors = new Map<string, Error>();
  commandCalls: CommandCall[] = [];
  disconnectCalls = 0;
  accountPairCalls: Array<Record<string, unknown>> = [];
  hostDeviceId = "host-1";
  fileCalls: Array<{ action: string; args: Record<string, unknown>; opts: { projectId?: string | null; timeoutMs?: number } }> = [];
  terminalInputs: Array<{ sessionId: string; data: string }> = [];
  terminalResizes: Array<{ sessionId: string; cols: number; rows: number }> = [];
  terminalSubscribeCalls: Array<{ sessionId: string; opts: { maxBytes?: number } }> = [];
  chatSubscribeCalls: Array<{ sessionId: string; opts: Record<string, unknown> }> = [];
  chatUnsubscribeCalls: string[] = [];
  terminalUnsubscribeCalls: string[] = [];
  terminalHistoryCalls: TerminalHistoryCall[] = [];
  terminalHistoryResults = new Map<string, SyncTerminalHistoryResponsePayload>();
  terminalHistoryErrors = new Map<string, Error>();
  projects: SyncMobileProjectSummary[] = [
    {
      id: "project-1",
      displayName: "Repo",
      rootPath: "/repo",
      defaultBaseRef: "main",
      lastOpenedAt: "2026-07-07T00:00:00.000Z",
      iconDataUrl: null,
      laneCount: 1,
      isAvailable: true,
      isCached: true,
      isOpen: true,
    },
  ];
  activeProjectId: string | null = "project-1";
  projectSwitchResult: unknown = null;
  projectSwitchCalls: { projectId: string; rootPath: string | null }[] = [];
  /** Transport state, so tests can exercise "the socket is down" paths. */
  connectionState: "connected" | "reconnecting" | "disconnected" = "connected";

  private readonly tableListeners = new Set<(tables: Set<string>) => void>();
  private readonly chatListeners = new Set<(payload: SyncChatEventPayload) => void>();
  private readonly catalogListeners = new Set<(payload: { projects: SyncMobileProjectSummary[] }) => void>();
  private readonly brainListeners = new Set<(payload: never) => void>();
  private readonly statusListeners = new Set<(payload: ReturnType<FakeAdeSyncClient["getStatus"]>) => void>();
  private readonly chatHandlers = new Map<string, ChatHandlers>();
  private readonly terminalHandlers = new Map<string, TerminalHandlers>();

  asClient(): AdeSyncClient {
    return this as never as AdeSyncClient;
  }

  getStatus() {
    return {
      state: this.connectionState,
      endpoint: "ws://localhost:8787",
      envId: "env-1",
      hostDeviceId: this.hostDeviceId,
      hostName: "Host",
      connectedAt: "2026-07-07T00:00:00.000Z",
      lastSeenAt: "2026-07-07T00:00:00.000Z",
      error: null,
      activeProjectId: this.activeProjectId,
      selectedEnvId: "env-1",
    };
  }

  subscribe(listener: (payload: ReturnType<FakeAdeSyncClient["getStatus"]>) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async pairWithAccountMachine(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.accountPairCalls.push(args);
    const machine = args.machine as { deviceId?: string } | undefined;
    if (machine?.deviceId) this.hostDeviceId = machine.deviceId;
    return { envId: "account-env", activeProjectId: null };
  }

  emitStatus(): void {
    const status = this.getStatus();
    for (const listener of this.statusListeners) listener(status);
  }

  getCommandDescriptors(): SyncRemoteCommandDescriptor[] {
    return this.descriptors;
  }

  async sendCommand(action: string, args: Record<string, unknown>, opts: { projectId?: string | null; timeoutMs?: number } = {}): Promise<unknown> {
    this.commandCalls.push({ action, args, opts });
    const error = this.commandErrors.get(action);
    if (error) throw error;
    return this.commandResults.has(action) ? this.commandResults.get(action) : null;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
  }

  async requestFile(action: string, args: Record<string, unknown>, opts: { projectId?: string | null; timeoutMs?: number } = {}): Promise<unknown> {
    this.fileCalls.push({ action, args, opts });
    const error = this.fileErrors.get(action);
    if (error) throw error;
    return this.fileResults.has(action) ? this.fileResults.get(action) : null;
  }

  subscribeChat(sessionId: string, opts: unknown, handlers: ChatHandlers): () => void {
    this.chatSubscribeCalls.push({
      sessionId,
      opts: opts && typeof opts === "object" ? { ...(opts as Record<string, unknown>) } : {},
    });
    this.chatHandlers.set(sessionId, handlers);
    return () => {
      this.chatUnsubscribeCalls.push(sessionId);
      if (this.chatHandlers.get(sessionId) === handlers) this.chatHandlers.delete(sessionId);
    };
  }

  subscribeTerminal(sessionId: string, opts: unknown, handlers: TerminalHandlers): () => void {
    const normalizedOpts = opts && typeof opts === "object" ? { ...(opts as { maxBytes?: number }) } : {};
    this.terminalSubscribeCalls.push({ sessionId, opts: normalizedOpts });
    this.terminalHandlers.set(sessionId, handlers);
    return () => {
      this.terminalUnsubscribeCalls.push(sessionId);
      if (this.terminalHandlers.get(sessionId) === handlers) this.terminalHandlers.delete(sessionId);
    };
  }

  sendTerminalInput(sessionId: string, data: string): void {
    this.terminalInputs.push({ sessionId, data });
  }

  sendTerminalResize(sessionId: string, cols: number, rows: number): void {
    this.terminalResizes.push({ sessionId, cols, rows });
  }

  async requestTerminalHistory(args: { sessionId: string; beforeOffset: number; maxBytes?: number }): Promise<{ sessionId: string; data: string; startOffset: number; endOffset: number; atStart: boolean }> {
    this.terminalHistoryCalls.push(args);
    const error = this.terminalHistoryErrors.get(args.sessionId);
    if (error) throw error;
    const result = this.terminalHistoryResults.get(args.sessionId);
    if (result) return result;
    return {
      sessionId: args.sessionId,
      data: "",
      startOffset: 0,
      endOffset: 0,
      atStart: true,
    };
  }

  async getProjectCatalog(): Promise<{ projects: SyncMobileProjectSummary[] }> {
    return { projects: this.projects };
  }

  async switchProject(projectId: string, rootPath: string | null = null): Promise<unknown> {
    this.projectSwitchCalls.push({ projectId, rootPath });
    if (this.projectSwitchResult) return this.projectSwitchResult;
    // Mirrors the host resolver: id first, then root path — the only identity
    // an Activity item from another machine shares with this registry.
    const project = this.projects.find((entry) => entry.id === projectId)
      ?? (rootPath
        ? this.projects.find((entry) => entry.rootPath === rootPath)
        : undefined);
    return { ok: Boolean(project), project };
  }

  onBrainStatus(listener: (payload: never) => void): () => void {
    this.brainListeners.add(listener);
    return () => this.brainListeners.delete(listener);
  }

  onTablesChanged(listener: (tables: Set<string>) => void): () => void {
    this.tableListeners.add(listener);
    return () => this.tableListeners.delete(listener);
  }

  onChatEvent(listener: (payload: SyncChatEventPayload) => void): () => void {
    this.chatListeners.add(listener);
    return () => this.chatListeners.delete(listener);
  }

  onProjectCatalog(listener: (payload: { projects: SyncMobileProjectSummary[] }) => void): () => void {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  emitTables(tables: string[]): void {
    const payload = new Set(tables);
    for (const listener of this.tableListeners) listener(payload);
  }

  emitChat(payload: SyncChatEventPayload): void {
    for (const listener of this.chatListeners) listener(payload);
    this.chatHandlers.get(payload.sessionId)?.event?.(payload);
  }

  emitChatSnapshot(sessionId: string, payload: SyncChatSubscribeSnapshotPayload): void {
    this.chatHandlers.get(sessionId)?.snapshot?.(payload);
  }

  emitTerminalData(sessionId: string, payload: SyncTerminalDataPayload): void {
    this.terminalHandlers.get(sessionId)?.data?.(payload);
  }

  emitTerminalSnapshot(sessionId: string, payload: SyncTerminalSnapshotPayload): void {
    this.terminalHandlers.get(sessionId)?.snapshot?.(payload);
  }
}
