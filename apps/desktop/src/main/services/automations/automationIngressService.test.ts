import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, type ClientOptions } from "ws";
import type { AutomationIngressEventRecord } from "../../../shared/types";
import {
  createAutomationIngressService,
  GITHUB_RELAY_CONNECTED_SAFETY_POLL_MS,
  GITHUB_RELAY_IDLE_DECAY_AFTER_MS,
  GITHUB_RELAY_IDLE_POLL_INTERVAL_MS,
  GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
  type AutomationIngressService,
} from "./automationIngressService";

const receivedAt = "2026-06-02T00:00:00.000Z";

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
}

class MockRelayWebSocket extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;
  close = vi.fn(() => {
    this.readyState = WebSocket.CLOSED;
    this.emit("close", 1000, Buffer.alloc(0));
  });
  terminate = vi.fn(() => {
    this.readyState = WebSocket.CLOSED;
    this.emit("close", 1006, Buffer.alloc(0));
  });

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.emit("open");
  }

  receive(frame: unknown): void {
    this.emit("message", Buffer.from(JSON.stringify(frame)));
  }

  serverClose(code = 4401): void {
    this.readyState = WebSocket.CLOSED;
    this.emit("close", code, Buffer.from("subscription expired"));
  }
}

function makeWebSocketHarness() {
  const sockets: MockRelayWebSocket[] = [];
  const factory = vi.fn((_: string, _options: ClientOptions) => {
    const socket = new MockRelayWebSocket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  });
  return { sockets, factory };
}


/**
 * A project that has drained the relay before: these tests are about later
 * drains. A first drain's history skip is the subject of the test "starts a
 * project's first drain at the newest event and still ingests …".
 */
const DRAINED_BEFORE = { get: () => "seq:1", set: () => {} };

describe("automationIngressService", () => {
  let service: AutomationIngressService | null = null;

  afterEach(() => {
    service?.dispose();
    service = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("accepts signed GitHub issue label webhooks and dispatches canonical issue triggers", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const ingestGithubWebhook = vi.fn(async () => ({
      processed: true,
      duplicate: false,
      repoOwner: "arul28",
      repoName: "ADE",
      githubPrNumber: null,
      linkedPrIds: [],
      reason: null,
    }));
    const dispatchIngressTrigger = vi.fn(async (args: Record<string, unknown>): Promise<AutomationIngressEventRecord> => ({
      id: "ingress-event-1",
      source: "local-webhook",
      eventKey: String(args.eventKey),
      automationIds: ["smoke-github-label-webhook-gate"],
      triggerType: "github.issue_labeled",
      eventName: "issues",
      status: "dispatched",
      summary: typeof args.summary === "string" ? args.summary : null,
      errorMessage: null,
      cursor: null,
      receivedAt,
    }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger,
        getIngressStatus: () => ({}),
      } as never,
      prService: { ingestGithubWebhook } as never,
      secretService: {
        getSecret: (ref: string) => ref === "automations.githubWebhook.secret" ? "github-secret" : null,
      } as never,
      listRules: () => [],
    });

    await service.start();
    const localStatus = updates
      .map((entry) => entry.localWebhook)
      .find((entry): entry is { port: number } => Boolean(entry && typeof (entry as { port?: unknown }).port === "number"));
    expect(localStatus?.port).toBeGreaterThan(0);

    const body = JSON.stringify({
      action: "labeled",
      repository: { full_name: "arul28/ADE" },
      sender: { login: "octocat" },
      label: { name: "ade-webhook-smoke" },
      issue: {
        number: 75,
        title: "Smoke webhook issue",
        body: "Webhook body",
        html_url: "https://github.com/arul28/ADE/issues/75",
        user: { login: "octocat" },
        labels: [{ name: "ade-webhook-smoke" }],
      },
    });
    const signature = `sha256=${createHmac("sha256", "github-secret").update(Buffer.from(body)).digest("hex")}`;

    const response = await fetch(`http://127.0.0.1:${localStatus!.port}/github-webhooks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "delivery-1",
        "x-hub-signature-256": signature,
      },
      body,
    });

    expect(response.status).toBe(202);
    expect(ingestGithubWebhook).toHaveBeenCalledWith(expect.objectContaining({
      eventName: "issues",
      deliveryId: "delivery-1",
      payload: expect.objectContaining({
        repository: expect.objectContaining({ full_name: "arul28/ADE" }),
      }),
    }));
    expect(dispatchIngressTrigger).toHaveBeenCalledWith(expect.objectContaining({
      source: "local-webhook",
      eventKey: "github:delivery-1:github.issue_labeled",
      triggerType: "github.issue_labeled",
      eventName: "issues",
      repo: "arul28/ADE",
      labels: ["ade-webhook-smoke"],
      author: "octocat",
      issue: expect.objectContaining({
        number: 75,
        title: "Smoke webhook issue",
        repo: "arul28/ADE",
        labels: ["ade-webhook-smoke"],
      }),
    }));
  });

  it.each([
    ["only the raw event where a GitHub poller runs beside it", false, false],
    ["the typed event too where no poller runs (the brain)", true, false],
    ["the typed event even when the raw dispatch fails", true, true],
  ] as const)("polls GitHub relay events with the stored cursor, fills the PR cache, and dispatches %s", async (_label, typed, rawFails) => {
    const updates: Array<Record<string, unknown>> = [];
    const cursors = new Map<string, string | null>([["github-relay", "delivery-1"]]);
    const ingestGithubWebhook = vi.fn(async () => ({
      processed: true,
      duplicate: false,
      repoOwner: "arul28",
      repoName: "ADE",
      githubPrNumber: 42,
      linkedPrIds: [],
      reason: null,
    }));
    const dispatchIngressTrigger = vi.fn(async (args: Record<string, unknown>): Promise<AutomationIngressEventRecord> => {
      // A failed raw dispatch must not drop the typed one, nor stall the drain.
      if (rawFails && args.triggerType === "github-webhook") throw new Error("raw dispatch failed");
      return {
      id: "ingress-event-2",
      source: "github-relay",
      eventKey: String(args.eventKey),
      automationIds: [],
      triggerType: "github-webhook",
      eventName: "pull_request",
      status: "dispatched",
      summary: typeof args.summary === "string" ? args.summary : null,
      errorMessage: null,
      cursor: typeof args.cursor === "string" ? args.cursor : null,
      receivedAt,
      };
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [
        {
          cursor: "seq:2",
          eventId: "delivery-2",
          githubEvent: "pull_request",
          summary: "GitHub pull_request · synchronize · arul28/ADE · #42",
          createdAt: receivedAt,
          payload: {
            action: "synchronize",
            repository: { full_name: "arul28/ADE" },
            pull_request: {
              number: 42,
              title: "Wire webhook relay",
              html_url: "https://github.com/arul28/ADE/pull/42",
              head: { ref: "feature/webhooks" },
              base: { ref: "main" },
            },
          },
        },
        {
          cursor: "seq:2",
          eventId: "delivery-2c",
          githubEvent: "issue_comment",
          summary: "GitHub issue_comment · created · arul28/ADE · #42",
          createdAt: receivedAt,
          payload: {
            action: "created",
            repository: { full_name: "arul28/ADE" },
            sender: { login: "dependabot[bot]" },
            issue: {
              number: 42,
              title: "Wire webhook relay",
              body: "The PR description",
              pull_request: { url: "https://api.github.com/repos/arul28/ADE/pulls/42" },
            },
            comment: { body: "@dependabot rebase", user: { login: "dependabot[bot]" } },
          },
        },
        {
          cursor: "seq:2",
          eventId: "delivery-2r",
          githubEvent: "pull_request_review",
          summary: "GitHub pull_request_review · submitted · arul28/ADE · #42",
          createdAt: receivedAt,
          payload: {
            action: "submitted",
            repository: { full_name: "arul28/ADE" },
            sender: { login: "octocat" },
            review: { body: "Looks good, ship it", user: { login: "octocat" } },
            pull_request: {
              number: 42,
              title: "Wire webhook relay",
              body: "The PR description",
              html_url: "https://github.com/arul28/ADE/pull/42",
              head: { ref: "feature/webhooks" },
              base: { ref: "main" },
            },
          },
        },
      ],
      nextCursor: "seq:2",
    }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger,
        getIngressCursor: (source: string) => cursors.get(source) ?? null,
        setIngressCursor: ({ source, cursor }: { source: string; cursor: string | null }) => {
          cursors.set(source, cursor);
        },
        getIngressStatus: () => ({}),
      } as never,
      // The comment's PR is tracked, so its branches come from the local row.
      prService: {
        ingestGithubWebhook,
        listAll: () => [{ githubPrNumber: 42, repoOwner: "arul28", repoName: "ADE", headBranch: "feature/webhooks", baseBranch: "main" }],
      } as never,
      secretService: {
        getSecret: (ref: string) => {
          if (ref === "automations.githubRelay.apiBaseUrl") return "https://relay.example.com/";
          if (ref === "automations.githubRelay.remoteProjectId") return "project 1";
          if (ref === "automations.githubRelay.accessToken") return "relay-token";
          return null;
        },
      } as never,
      getAccountAccessToken: vi.fn(async () => "clerk-account-token"),
      listRules: () => [],
      ...(typed ? { relayDispatchesTypedGithubEvents: true } : {}),
    });

    await service.pollNow();

    // `github.pr_*` rules match only the typed event. Sending it where a poller
    // also does would start one rule twice for one PR.
    const typedCalls = dispatchIngressTrigger.mock.calls.filter(([args]) => args.triggerType !== "github-webhook");
    if (typed) {
      expect(typedCalls).toHaveLength(3);
      // A review rule's bodyRegex reads the review, not the PR description.
      expect(typedCalls.find(([args]) => args.triggerType === "github.pr_review_submitted")?.[0]).toMatchObject({
        pr: expect.objectContaining({ number: 42, body: "Looks good, ship it" }),
      });
      // A comment rule's bodyRegex reads the new comment, not the PR description.
      expect(typedCalls.find(([args]) => args.triggerType === "github.pr_commented")?.[0]).toMatchObject({
        author: "dependabot[bot]",
        // A comment webhook names no branch; a branch-filtered comment rule
        // needs the tracked PR's branches to match at all.
        branch: "feature/webhooks",
        targetBranch: "main",
        pr: expect.objectContaining({ number: 42, body: "@dependabot rebase", headBranch: "feature/webhooks" }),
      });
      expect(typedCalls.find(([args]) => args.triggerType === "github.pr_updated")?.[0]).toMatchObject({
        source: "github-relay",
        eventKey: "delivery-2:github.pr_updated",
        triggerType: "github.pr_updated",
        cursor: "seq:2",
        repo: "arul28/ADE",
        draftState: "ready",
        pr: expect.objectContaining({ number: 42, headBranch: "feature/webhooks", baseBranch: "main" }),
      });
    } else {
      expect(typedCalls).toHaveLength(0);
    }

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://relay.example.com/projects/project%201/github/events?after=delivery-1",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: expect.stringMatching(/^Bearer ade_proj_[0-9a-f]{64}$/),
        }),
      }),
    );
    const headers = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-ade-account-token")).toBeNull();
    expect(ingestGithubWebhook).toHaveBeenCalledWith(expect.objectContaining({
      eventName: "pull_request",
      deliveryId: "delivery-2",
      payload: expect.objectContaining({
        repository: expect.objectContaining({ full_name: "arul28/ADE" }),
      }),
    }));
    expect(dispatchIngressTrigger).toHaveBeenCalledWith(expect.objectContaining({
      source: "github-relay",
      eventKey: "delivery-2",
      triggerType: "github-webhook",
      cursor: "seq:2",
      rawPayload: expect.objectContaining({
        pull_request: expect.objectContaining({ number: 42 }),
      }),
    }));
    expect(cursors.get("github-relay")).toBe("seq:2");
    expect(updates).toContainEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({
        healthy: true,
        status: "ready",
        lastCursor: "seq:2",
      }),
    }));
  });

  it("starts a project's first drain at the newest event and still ingests relay PR webhooks when the automations feature is unavailable", async () => {
    // A new machine (no cursor saved): the relay's history is skipped. The
    // newest event's cursor is read first (newest first, one row), stacks are
    // repaired as a cursor expiry would, and only events after it are ingested.
    const webSockets = makeWebSocketHarness();
    const cursors = new Map<string, string | null>();
    const onPrStateIngested = vi.fn();
    const reconcileGithubStacks = vi.fn(async () => undefined);
    const ingestGithubWebhook = vi.fn(async () => ({
      processed: true,
      duplicate: false,
      repoOwner: "arul28",
      repoName: "ADE",
      githubPrNumber: 687,
      linkedPrIds: ["pr-687"],
      reason: null,
    }));
    const history = {
      cursor: "seq:2",
      eventId: "delivery-2",
      githubEvent: "pull_request",
      summary: "GitHub pull_request · opened · arul28/ADE · #686",
      createdAt: new Date().toISOString(),
      payload: { action: "opened", repository: { full_name: "arul28/ADE" }, pull_request: { number: 686 } },
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => new Response(JSON.stringify(
      String(input).includes("order=") ? newerEvents : { events: [history], nextCursor: "seq:2" },
    ), { headers: { "content-type": "application/json" } }));
    const newerEvents = {
      events: [
        {
          cursor: "seq:3",
          eventId: "delivery-3",
          githubEvent: "pull_request",
          summary: "GitHub pull_request · closed · arul28/ADE · #687",
          createdAt: new Date().toISOString(),
          payload: {
            action: "closed",
            repository: { full_name: "arul28/ADE" },
            pull_request: { number: 687, title: "Github Auth Checks Failed", merged: true },
          },
        },
        {
          cursor: "seq:4",
          eventId: "delivery-4",
          githubEvent: "check_run",
          summary: "GitHub check_run · completed · arul28/ADE · #687",
          createdAt: new Date().toISOString(),
          payload: {
            action: "completed",
            repository: { full_name: "arul28/ADE" },
            check_run: { pull_requests: [{ number: 687 }] },
          },
        },
      ],
      nextCursor: "seq:4",
    };

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      prService: { ingestGithubWebhook, reconcileGithubStacks } as never,
      secretService: {
        getSecret: () => null,
      } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      onPrStateIngested,
      listRules: () => [],
      ingressCursorStore: {
        get: (source) => cursors.get(source) ?? null,
        set: ({ source, cursor }) => {
          cursors.set(source, cursor);
        },
      },
      webSocketFactory: webSockets.factory,
    });

    // start() must not bind the local automation webhook server in this mode.
    await service.start();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?limit=1",
      expect.anything(),
    );
    expect(reconcileGithubStacks).toHaveBeenCalledWith({ owner: "arul28", name: "ADE" });
    expect(ingestGithubWebhook).not.toHaveBeenCalledWith(expect.objectContaining({ deliveryId: "delivery-2" }));
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?order=asc&limit=100&after=seq%3A2",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "Bearer ghu_app_user_token",
        }),
      }),
    );
    expect(ingestGithubWebhook).toHaveBeenCalledWith(expect.objectContaining({
      eventName: "pull_request",
      deliveryId: "delivery-3",
      payload: expect.objectContaining({
        pull_request: expect.objectContaining({ number: 687 }),
      }),
    }));
    expect(ingestGithubWebhook).toHaveBeenCalledTimes(2);
    expect(onPrStateIngested).toHaveBeenCalledWith(["pr-687"]);
    expect(onPrStateIngested).toHaveBeenCalledTimes(1);
    expect(webSockets.factory).toHaveBeenCalledWith(
      "wss://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/subscribe",
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: "Bearer ghu_app_user_token" }),
      }),
    );
    expect(cursors.get("github-relay")).toBe("seq:4");
    expect(service.getStatus()).toBeNull();
    expect(service.listRecentEvents()).toEqual([]);
  });

  it("refuses construction without cursor persistence when automations are unavailable", () => {
    expect(() => createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      prService: { ingestGithubWebhook: vi.fn() } as never,
      secretService: { getSecret: () => null } as never,
      listRules: () => [],
    })).toThrowError(/ingressCursorStore/);
  });

  it("treats missing GitHub App authorization as quiet auth-pending, not a per-tick error", async () => {
    vi.useFakeTimers();
    const logger = makeLogger();
    const webSockets = makeWebSocketHarness();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const getAppUserTokenForRelay = vi.fn(async () => {
      throw new Error("Authorize the ADE GitHub App with GitHub before using the hosted relay.");
    });

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      prService: { ingestGithubWebhook: vi.fn() } as never,
      secretService: {
        getSecret: () => null,
      } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay,
      },
      listRules: () => [],
      ingressCursorStore: {
        get: () => null,
        set: () => {},
      },
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("automations.github_relay_auth_pending", expect.objectContaining({
      error: expect.stringContaining("Authorize the ADE GitHub App"),
    }));
    expect(logger.warn).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(webSockets.factory).not.toHaveBeenCalled();

    // Scheduled re-entry inside the cooldown window skips the token attempt.
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(1);

    // Explicit pollNow (e.g. right after authorizing) bypasses the cooldown.
    // The repair did not take, and that is a new fact: the transition log says
    // so again rather than staying latched on the failure it replaced.
    await service.pollNow();
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(2);
    const authPendingLogs = (logger.info.mock.calls as unknown[][])
      .filter((call) => call[0] === "automations.github_relay_auth_pending");
    expect(authPendingLogs).toHaveLength(2);
    expect(logger.warn).not.toHaveBeenCalled();

    // The timer-driven poll inside the fresh cooldown window stays quiet, so
    // the log follows repairs rather than ticks.
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(2);
    expect((logger.info.mock.calls as unknown[][])
      .filter((call) => call[0] === "automations.github_relay_auth_pending")).toHaveLength(2);
  });

  it("cools down a broken GitHub App credential even while signed in", async () => {
    vi.useFakeTimers();
    const logger = makeLogger();
    const webSockets = makeWebSocketHarness();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ ok: true, events: [] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ));
    const getAppUserTokenForRelay = vi.fn(async () => {
      throw new Error("GitHub paused ADE's authorization renewal until 2026-08-20T13:00:00.000Z.");
    });

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      prService: { ingestGithubWebhook: vi.fn() } as never,
      secretService: {
        getSecret: () => null,
      } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay,
      },
      getAccountAccessToken: async () => "clerk-account-token",
      listRules: () => [],
      ingressCursorStore: {
        get: () => null,
        set: () => {},
      },
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
      webSocketFactory: webSockets.factory,
    });

    await service.start();

    // The account token still carries the poll, so the relay is not disabled...
    expect(fetchSpy).toHaveBeenCalled();
    // ...but the broken GitHub credential is recorded, which is what starts the
    // cooldown the signed-in path never had.
    expect(logger.info).toHaveBeenCalledWith("automations.github_relay_auth_pending", expect.objectContaining({
      error: expect.stringContaining("paused ADE's authorization renewal"),
    }));
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(1);

    // The cooldown has to gate the LOOKUP as well. Every later poll runs on the
    // account token alone until the window expires, so one broken credential
    // costs one request rather than one every thirty seconds.
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(1);
  });

  it("can read GitHub relay config from runtime environment variables", async () => {
    const previousApiBase = process.env.ADE_GITHUB_RELAY_API_BASE_URL;
    const previousProjectId = process.env.ADE_GITHUB_RELAY_REMOTE_PROJECT_ID;
    const previousToken = process.env.ADE_GITHUB_RELAY_ACCESS_TOKEN;
    process.env.ADE_GITHUB_RELAY_API_BASE_URL = "https://relay-env.example.com/";
    process.env.ADE_GITHUB_RELAY_REMOTE_PROJECT_ID = "project-env";
    process.env.ADE_GITHUB_RELAY_ACCESS_TOKEN = "relay-token-env";

    try {
      const updates: Array<Record<string, unknown>> = [];
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
        events: [],
      }), { headers: { "content-type": "application/json" } }));

      service = createAutomationIngressService({
        logger: makeLogger() as never,
        automationService: {
          updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
          dispatchIngressTrigger: vi.fn(),
          getIngressCursor: () => null,
          setIngressCursor: vi.fn(),
          getIngressStatus: () => ({}),
        } as never,
        secretService: {
          getSecret: () => null,
        } as never,
        listRules: () => [],
      });

      await service.pollNow();

      expect(fetchSpy).toHaveBeenCalledWith(
        "https://relay-env.example.com/projects/project-env/github/events",
        expect.objectContaining({
          headers: expect.objectContaining({
            authorization: expect.stringMatching(/^Bearer ade_proj_[0-9a-f]{64}$/),
          }),
        }),
      );
      expect(updates).toContainEqual(expect.objectContaining({
        githubRelay: expect.objectContaining({
          configured: true,
          apiBaseUrl: "https://relay-env.example.com/",
          remoteProjectId: "project-env",
          status: "polling",
        }),
      }));
    } finally {
      if (previousApiBase === undefined) delete process.env.ADE_GITHUB_RELAY_API_BASE_URL;
      else process.env.ADE_GITHUB_RELAY_API_BASE_URL = previousApiBase;
      if (previousProjectId === undefined) delete process.env.ADE_GITHUB_RELAY_REMOTE_PROJECT_ID;
      else process.env.ADE_GITHUB_RELAY_REMOTE_PROJECT_ID = previousProjectId;
      if (previousToken === undefined) delete process.env.ADE_GITHUB_RELAY_ACCESS_TOKEN;
      else process.env.ADE_GITHUB_RELAY_ACCESS_TOKEN = previousToken;
    }
  });

  it("refuses to poll the hosted repo relay without GitHub App user authorization", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [],
      nextCursor: null,
    }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => null,
        setIngressCursor: vi.fn(),
        getIngressStatus: () => ({}),
      } as never,
      secretService: {
        getSecret: () => null,
      } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => {
          throw new Error("Authorize the ADE GitHub App with GitHub before using the hosted relay.");
        }),
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(fetchSpy).not.toHaveBeenCalled();
    // Missing authorization is an idle "disabled" state (quiet auth-pending
    // cooldown), not a recurring error.
    expect(updates).toContainEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({
        healthy: false,
        status: "disabled",
        lastError: "Authorize the ADE GitHub App with GitHub before using the hosted relay.",
      }),
    }));
  });

  it("polls the hosted repo relay with only the signed-in account credential", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [],
      nextCursor: null,
    }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => null,
        setIngressCursor: vi.fn(),
        getIngressStatus: () => ({}),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => {
          throw new Error("GitHub App user auth is absent on this machine.");
        }),
      },
      getAccountAccessToken: vi.fn(async () => "clerk-account-token"),
      listRules: () => [],
    });

    await service.pollNow();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?order=asc&limit=100",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-ade-account-token": "clerk-account-token",
        }),
      }),
    );
    const headers = (fetchSpy.mock.calls[0]?.[1]?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
  });

  it("polls the hosted repo relay with a GitHub App user token", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [],
      nextCursor: null,
    }), { headers: { "content-type": "application/json" } }));
    const getAppUserTokenForRelay = vi.fn(async () => "ghu_app_user_token");

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => null,
        setIngressCursor: vi.fn(),
        getIngressStatus: () => ({}),
      } as never,
      secretService: {
        getSecret: () => null,
      } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay,
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?order=asc&limit=100",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "Bearer ghu_app_user_token",
        }),
      }),
    );
    expect(getAppUserTokenForRelay).toHaveBeenCalledTimes(1);
    expect(updates).toContainEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({
        configured: true,
        apiBaseUrl: "https://ade-github-webhook-relay.arulsharma1028.workers.dev",
        remoteProjectId: "arul28/ADE",
        status: "polling",
      }),
    }));
  });

  it("queues one rerun when a GitHub relay poll is requested in flight", async () => {
    const fetchResolvers: Array<(response: Response) => void> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => {
      fetchResolvers.push(resolve);
    }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => "seq:2",
        setIngressCursor: vi.fn(),
        getIngressStatus: () => ({}),
      } as never,
      secretService: {
        getSecret: (ref: string) => {
          if (ref === "automations.githubRelay.apiBaseUrl") return "https://relay.example.com/";
          if (ref === "automations.githubRelay.remoteProjectId") return "project 1";
          if (ref === "automations.githubRelay.accessToken") return "relay-token";
          return null;
        },
      } as never,
      listRules: () => [],
    });

    const firstPoll = service.pollNow();
    const secondPoll = service.pollNow();
    const thirdPoll = service.pollNow();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fetchResolvers[0]!(new Response(JSON.stringify({
      events: [],
      nextCursor: "seq:2",
    }), { headers: { "content-type": "application/json" } }));
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    fetchResolvers[1]!(new Response(JSON.stringify({
      events: [],
      nextCursor: "seq:2",
    }), { headers: { "content-type": "application/json" } }));
    await Promise.all([firstPoll, secondPoll, thirdPoll]);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  function createRefusedRelayService(fetchSpy: { mock: { calls: unknown[] } }) {
    const signInListeners = new Set<() => void>();
    const created = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      webSocketFactory: makeWebSocketHarness().factory,
      subscribeToSignIn: (listener) => {
        signInListeners.add(listener);
        return () => signInListeners.delete(listener);
      },
    });
    expect(fetchSpy.mock.calls, "setup precondition").toHaveLength(0);
    return {
      service: created,
      signInListeners,
      signIn: () => {
        for (const listener of signInListeners) listener();
      },
    };
  }

  it("pauses the GitHub relay after a second refused poll until the person signs in, and stops listening when stopped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("refused", { status: 401 }));
    const relay = createRefusedRelayService(fetchSpy);
    service = relay.service;

    await service.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Paused: an hour of poll ticks sends nothing.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    relay.signIn();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));

    service.stop();
    expect(relay.signInListeners.size).toBe(0);
  });

  it("reruns a repair that arrives while the refusing poll is still in flight", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const pending: Array<(response: Response) => void> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>((resolve) => {
      pending.push(resolve);
    }));
    const relay = createRefusedRelayService(fetchSpy);
    service = relay.service;

    const firstPoll = service.start();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending[0]!(new Response("refused", { status: 401 }));
    await firstPoll;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pending).toHaveLength(2);

    // The second refusal starts the pause, but the sign-in came while it ran.
    relay.signIn();
    pending[1]!(new Response("refused", { status: 401 }));
    await vi.waitFor(() => expect(pending).toHaveLength(3));
    pending[2]!(new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
      headers: { "content-type": "application/json" },
    }));
    await vi.waitFor(() => expect(service?.isGithubRelayHealthy()).toBe(true));
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("drains hosted repo pages oldest-first and persists each completed page cursor", async () => {
    const cursors = new Map<string, string | null>([["github-relay", "seq:2"]]);
    const setIngressCursor = vi.fn(({ source, cursor }: { source: string; cursor: string | null }) => {
      cursors.set(source, cursor);
    });
    const dispatchOrder: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        events: [
          { cursor: "seq:3", eventId: "delivery-3", githubEvent: "pull_request", payload: {} },
          { cursor: "seq:4", eventId: "delivery-4", githubEvent: "pull_request", payload: {} },
        ],
        nextCursor: "seq:4",
        hasMore: true,
      }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        events: [
          { cursor: "seq:5", eventId: "delivery-5", githubEvent: "pull_request", payload: {} },
        ],
        nextCursor: "seq:5",
        hasMore: false,
      }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(async ({ eventKey }: { eventKey: string }) => {
          dispatchOrder.push(eventKey);
        }),
        getIngressCursor: (source: string) => cursors.get(source) ?? null,
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?order=asc&limit=100&after=seq%3A2",
      expect.any(Object),
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      "https://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/events?order=asc&limit=100&after=seq%3A4",
      expect.any(Object),
    );
    expect(dispatchOrder).toEqual(["delivery-3", "delivery-4", "delivery-5"]);
    expect(setIngressCursor.mock.calls.map(([entry]) => entry.cursor)).toEqual(["seq:4", "seq:5"]);
    expect(cursors.get("github-relay")).toBe("seq:5");
  });

  it("reconciles PRs from committed pages when a later relay page fails", async () => {
    const logger = makeLogger();
    const cursors = new Map<string, string | null>([["github-relay", "seq:2"]]);
    const onPrStateIngested = vi.fn();
    const ingestGithubWebhook = vi.fn(async () => ({
      processed: true,
      duplicate: false,
      repoOwner: "arul28",
      repoName: "ADE",
      githubPrNumber: 3,
      linkedPrIds: ["pr-3"],
      reason: null,
    }));
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        events: [
          { cursor: "seq:3", eventId: "delivery-3", githubEvent: "pull_request", payload: {} },
        ],
        nextCursor: "seq:3",
        hasMore: true,
      }), { headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response("upstream error", { status: 500 }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: (source: string) => cursors.get(source) ?? null,
        setIngressCursor: ({ source, cursor }: { source: string; cursor: string | null }) => {
          cursors.set(source, cursor);
        },
        getIngressStatus: () => ({}),
      } as never,
      prService: { ingestGithubWebhook } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      onPrStateIngested,
      listRules: () => [],
    });

    await service.pollNow();

    expect(cursors.get("github-relay")).toBe("seq:3");
    expect(onPrStateIngested).toHaveBeenCalledOnce();
    expect(onPrStateIngested).toHaveBeenCalledWith(["pr-3"]);
    expect(logger.warn).toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      expect.objectContaining({ error: "GitHub relay poll failed (500): upstream error" }),
    );
  });

  it("repairs repository stack state after an expired relay cursor is committed", async () => {
    const setIngressCursor = vi.fn();
    const reconcileGithubStacks = vi.fn(async () => []);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [],
      nextCursor: "seq:9",
      cursorExpired: true,
      hasMore: false,
    }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => "seq:2",
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      prService: {
        ingestGithubWebhook: vi.fn(),
        reconcileGithubStacks,
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(setIngressCursor).toHaveBeenCalledWith({
      source: "github-relay",
      cursor: "seq:9",
    });
    expect(reconcileGithubStacks).toHaveBeenCalledWith({
      owner: "arul28",
      name: "ADE",
    });
    expect(reconcileGithubStacks.mock.invocationCallOrder[0]).toBeLessThan(
      setIngressCursor.mock.invocationCallOrder[0]!,
    );
  });

  it("retries cursor-expiry stack repair before committing the replacement cursor", async () => {
    const cursors = new Map<string, string | null>([["github-relay", "seq:2"]]);
    const setIngressCursor = vi.fn(({ source, cursor }: { source: string; cursor: string | null }) => {
      cursors.set(source, cursor);
    });
    const reconcileGithubStacks = vi.fn()
      .mockRejectedValueOnce(new Error("stack list timed out"))
      .mockResolvedValueOnce([]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
      events: [],
      nextCursor: "seq:9",
      cursorExpired: true,
      hasMore: false,
    }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: (source: string) => cursors.get(source) ?? null,
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      prService: {
        ingestGithubWebhook: vi.fn(),
        reconcileGithubStacks,
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();
    expect(cursors.get("github-relay")).toBe("seq:2");
    expect(setIngressCursor).not.toHaveBeenCalled();

    await service.pollNow();
    expect(reconcileGithubStacks).toHaveBeenCalledTimes(2);
    expect(cursors.get("github-relay")).toBe("seq:9");
    expect(setIngressCursor).toHaveBeenCalledWith({
      source: "github-relay",
      cursor: "seq:9",
    });
  });

  it("skips a failing event and still advances the relay cursor (poison-event guard)", async () => {
    const logger = makeLogger();
    const setIngressCursor = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [
        { cursor: "seq:3", eventId: "delivery-3", githubEvent: "pull_request", payload: {} },
        { cursor: "seq:4", eventId: "delivery-4", githubEvent: "pull_request", payload: {} },
      ],
      nextCursor: "seq:4",
      hasMore: false,
    }), { headers: { "content-type": "application/json" } }));
    const dispatchIngressTrigger = vi.fn(async ({ eventKey }: { eventKey: string }) => {
      if (eventKey === "delivery-4") throw new Error("dispatch failed");
    });

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger,
        getIngressCursor: () => "seq:2",
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    // A deterministically-failing event must not stall ingest for the repo:
    // it is logged and skipped, and the durable cursor moves past it so the
    // next drain does not replay the same poisoned page forever.
    expect(dispatchIngressTrigger).toHaveBeenCalledTimes(2);
    expect(setIngressCursor).toHaveBeenCalledWith({ source: "github-relay", cursor: "seq:4" });
    expect(logger.warn).toHaveBeenCalledWith("automations.github_relay_dispatch_failed", expect.objectContaining({
      eventId: "delivery-4",
      error: "dispatch failed",
    }));
  });

  it("skips a failing PR ingest and still advances the relay cursor", async () => {
    const logger = makeLogger();
    const setIngressCursor = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      events: [
        { cursor: "seq:3", eventId: "delivery-3", githubEvent: "pull_request", payload: {} },
        { cursor: "seq:4", eventId: "delivery-4", githubEvent: "pull_request", payload: {} },
      ],
      nextCursor: "seq:4",
      hasMore: false,
    }), { headers: { "content-type": "application/json" } }));
    const ingestGithubWebhook = vi.fn(async ({ deliveryId }: { deliveryId: string }) => {
      if (deliveryId === "delivery-3") throw new Error("ingest failed");
      return { processed: true, duplicate: false, linkedPrIds: [] };
    });

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(async () => {}),
        getIngressCursor: () => "seq:2",
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      prService: { ingestGithubWebhook } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(ingestGithubWebhook).toHaveBeenCalledTimes(2);
    expect(setIngressCursor).toHaveBeenCalledWith({ source: "github-relay", cursor: "seq:4" });
    expect(logger.warn).toHaveBeenCalledWith("automations.github_relay_pr_ingest_failed", expect.objectContaining({
      eventId: "delivery-3",
      error: "ingest failed",
    }));
  });

  it("does not advance the relay cursor when the page fetch fails", async () => {
    const logger = makeLogger();
    const setIngressCursor = vi.fn();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("upstream unavailable", { status: 503 }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: vi.fn(),
        dispatchIngressTrigger: vi.fn(async () => {}),
        getIngressCursor: () => "seq:2",
        setIngressCursor,
        getIngressStatus: () => ({}),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    // Transport/page failures must abort the drain without moving the durable
    // cursor — only per-event processing failures are skip-and-advance.
    expect(setIngressCursor).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith("automations.github_relay_poll_failed", expect.objectContaining({
      error: expect.stringContaining("503"),
    }));
  });

  it.each([
    ["plain text", (message: string) => message, {}],
    ["a parsed JSON error", (message: string) => JSON.stringify({ error: message }), { "content-type": "application/json" }],
  ])("bounds %s from a failed relay response before logging or publishing status", async (_, bodyFor, headers) => {
    const responseMessage = "relay failure ".repeat(80);
    const expectedError = `GitHub relay poll failed (502): ${responseMessage.slice(0, 500)}`;
    const logger = makeLogger();
    const updates: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(bodyFor(responseMessage), {
      status: 502,
      headers,
    }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: () => null,
        setIngressCursor: vi.fn(),
        getIngressStatus: () => ({}),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
    });

    await service.pollNow();

    expect(logger.warn).toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      expect.objectContaining({ error: expectedError }),
    );
    expect(updates).toContainEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({ lastError: expectedError }),
    }));
  });

  it("retries a failed connected relay drain when its cooldown expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const webSockets = makeWebSocketHarness();
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("upstream unavailable", { status: 503 }))
      .mockResolvedValue(new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    webSockets.sockets[0]!.open();
    webSockets.sockets[0]!.receive({ t: "github_delivery" });

    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS - 1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("bounds an implausible rate-limit reset by the safety ceiling and clears it on restart", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const logger = makeLogger();
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("slow down", {
        status: 429,
        headers: { "retry-after": "86400" },
      }))
      .mockResolvedValue(new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      random: () => 0,
    });

    await service.pollNow();

    expect(logger.warn).toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      expect.objectContaining({ retryAt: "2026-08-01T13:30:00.000Z", rateLimited: true }),
    );

    service.stop();
    await service.start();

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("honors a rate-limit reset well past the generic backoff cap", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const logger = makeLogger();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ error: "GitHub API rate limit exceeded" }),
      {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-ratelimit-remaining": "0",
          // Forty minutes out — the old code clamped this to fifteen and then
          // knocked on a spent quota for the remaining twenty-five.
          "x-ratelimit-reset": String(Math.floor(Date.parse("2026-08-01T12:40:00.000Z") / 1000)),
        },
      },
    ));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      random: () => 0,
    });

    await service.pollNow();

    expect(logger.warn).toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      // The reset plus the one-second jitter floor, not the 12:15 cap.
      expect.objectContaining({ retryAt: "2026-08-01T12:40:01.000Z", rateLimited: true }),
    );
  });

  it("keeps the generic backoff cap for failures that are not rate limits", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const logger = makeLogger();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("relay is down", {
      status: 503,
      headers: { "retry-after": "86400" },
    }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      random: () => 0,
    });

    await service.pollNow();

    expect(logger.warn).toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      expect.objectContaining({ retryAt: "2026-08-01T12:15:00.000Z", rateLimited: false }),
    );
  });

  it("decays the relay poll interval when nothing has been delivered for hours", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    let nextEvents: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: nextEvents, nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: { get: () => null, set: () => {} },
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
    });

    await service.start();
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);

    // Two quiet hours, then one ordinary poll tick to re-evaluate the cadence.
    vi.setSystemTime(new Date(Date.now() + GITHUB_RELAY_IDLE_DECAY_AFTER_MS + 1_000));
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_IDLE_POLL_INTERVAL_MS);

    // One delivered event restores the fast cadence immediately.
    nextEvents = [{ cursor: "seq:1", eventId: "delivery-1", githubEvent: "pull_request", payload: {} }];
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_IDLE_POLL_INTERVAL_MS);
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
  });

  it("keeps the fast relay cadence while an open pull request exists", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-01T12:00:00.000Z"));
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      prService: { listAll: () => [{ state: "open" }] } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
    });

    await service.start();
    vi.setSystemTime(new Date(Date.now() + GITHUB_RELAY_IDLE_DECAY_AFTER_MS + 1_000));
    await vi.advanceTimersByTimeAsync(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);

    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
  });

  it("preserves committed reconciliation when a later relay page is superseded", async () => {
    const updates: Array<Record<string, unknown>> = [];
    const logger = makeLogger();
    const cursors = new Map<string, string | null>([["github-relay", "seq:2"]]);
    const onPrStateIngested = vi.fn();
    let resolveOldSecondPage: ((response: Response) => void) | null = null;
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        events: [
          { cursor: "seq:3", eventId: "delivery-3", githubEvent: "pull_request", payload: {} },
        ],
        nextCursor: "seq:3",
        hasMore: true,
      }), { headers: { "content-type": "application/json" } }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        resolveOldSecondPage = resolve;
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        events: [],
        nextCursor: "seq:3",
        hasMore: false,
      }), { headers: { "content-type": "application/json" } }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: {
        updateIngressStatus: (patch: Record<string, unknown>) => updates.push(patch),
        dispatchIngressTrigger: vi.fn(),
        getIngressCursor: (source: string) => cursors.get(source) ?? null,
        setIngressCursor: ({ source, cursor }: { source: string; cursor: string | null }) => {
          cursors.set(source, cursor);
        },
        getIngressStatus: () => ({}),
      } as never,
      prService: {
        ingestGithubWebhook: vi.fn(async () => ({
          processed: true,
          duplicate: false,
          repoOwner: "arul28",
          repoName: "ADE",
          githubPrNumber: 3,
          linkedPrIds: ["pr-3"],
          reason: null,
        })),
      } as never,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      onPrStateIngested,
      listRules: () => [],
    });

    const firstStart = service.start();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(cursors.get("github-relay")).toBe("seq:3");
    expect(onPrStateIngested).toHaveBeenCalledOnce();
    expect(onPrStateIngested).toHaveBeenCalledWith(["pr-3"]);

    service.stop();
    const secondStart = service.start();
    const resolveStalePage = resolveOldSecondPage as ((response: Response) => void) | null;
    if (!resolveStalePage) throw new Error("Expected the old second page to be in flight");
    resolveStalePage(new Response("stale failure", { status: 500 }));
    await Promise.all([firstStart, secondStart]);

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(onPrStateIngested).toHaveBeenCalledOnce();
    expect(logger.warn).not.toHaveBeenCalledWith(
      "automations.github_relay_poll_failed",
      expect.anything(),
    );
    expect(updates).not.toContainEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({ status: "error" }),
    }));
    expect(updates.at(-1)).toEqual(expect.objectContaining({
      githubRelay: expect.objectContaining({ healthy: true, status: "ready" }),
    }));
  });

  it("swallows a superseded account-auth lookup and runs the queued lifecycle poll", async () => {
    let resolveFirstAccountLookup!: (token: string | null) => void;
    const getAccountAccessToken = vi.fn()
      .mockImplementationOnce(() => new Promise<string | null>((resolve) => {
        resolveFirstAccountLookup = resolve;
      }))
      .mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }),
    );
    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      getAccountAccessToken,
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
    });

    const firstStart = service.start();
    await vi.waitFor(() => expect(getAccountAccessToken).toHaveBeenCalledOnce());
    service.stop();
    const secondStart = service.start();
    resolveFirstAccountLookup(null);

    await expect(Promise.all([firstStart, secondStart])).resolves.toEqual([undefined, undefined]);
    expect(getAccountAccessToken).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("propagates non-supersession errors raised before relay polling starts", async () => {
    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      getAccountAccessToken: () => {
        throw new Error("account lookup exploded");
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
    });

    await expect(service.pollNow()).rejects.toThrow("account lookup exploded");
  });

  it("polls immediately for subscription wake-up frames", async () => {
    const webSockets = makeWebSocketHarness();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    expect(webSockets.sockets).toHaveLength(1);
    webSockets.sockets[0]!.open();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    webSockets.sockets[0]!.receive({ t: "github_delivery", repo: "arul28/ADE" });
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
  });

  it("opens the repo subscription with the signed-in account credential", async () => {
    const webSockets = makeWebSocketHarness();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => {
          throw new Error("GitHub App user auth is absent on this machine.");
        }),
      },
      getAccountAccessToken: vi.fn(async () => "clerk-account-token"),
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      webSocketFactory: webSockets.factory,
    });

    await service.start();

    expect(webSockets.sockets).toHaveLength(1);
    expect(webSockets.factory).toHaveBeenCalledWith(
      "wss://ade-github-webhook-relay.arulsharma1028.workers.dev/github/repos/arul28/ADE/subscribe",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-ade-account-token": "clerk-account-token" }),
      }),
    );
    const options = webSockets.factory.mock.calls[0]?.[1];
    expect(options?.headers).not.toHaveProperty("authorization");
  });

  it("reconnects with fresh auth and catch-up polls after each socket opens", async () => {
    const logger = makeLogger();
    const webSockets = makeWebSocketHarness();
    let tokenNumber = 0;
    const getAppUserTokenForRelay = vi.fn(async () => `ghu_token_${++tokenNumber}`);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: logger as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay,
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      webSocketFactory: webSockets.factory,
      random: () => 0,
    });

    await service.start();
    webSockets.sockets[0]!.open();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));

    webSockets.sockets[0]!.serverClose();
    await vi.waitFor(() => expect(webSockets.sockets).toHaveLength(2));
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3));
    webSockets.sockets[1]!.open();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(4));

    expect(getAppUserTokenForRelay.mock.calls.length).toBeGreaterThanOrEqual(4);
    const subscriptionStates = logger.info.mock.calls
      .filter(([event]) => event === "automations.github_relay_subscription_state")
      .map(([, data]) => data?.state);
    expect(subscriptionStates).toEqual(["connected", "disconnected", "connected"]);
  });

  it("stretches polling while connected and restores the configured interval on close", async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const webSockets = makeWebSocketHarness();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
    webSockets.sockets[0]!.open();
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_CONNECTED_SAFETY_POLL_MS);
    webSockets.sockets[0]!.serverClose();
    expect(setIntervalSpy.mock.calls.at(-1)?.[1]).toBe(GITHUB_RELAY_MIN_POLL_INTERVAL_MS);
  });

  it("closes the subscription and clears all timers on stop", async () => {
    vi.useFakeTimers();
    const webSockets = makeWebSocketHarness();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null, hasMore: false }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: () => null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
      pollIntervalMs: GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    service.stop();

    expect(webSockets.sockets[0]!.close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes the repo subscription when relay config switches to the legacy route", async () => {
    const webSockets = makeWebSocketHarness();
    const secrets = new Map<string, string>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ events: [], nextCursor: null }), {
        headers: { "content-type": "application/json" },
      }));

    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: (ref: string) => secrets.get(ref) ?? null } as never,
      githubService: {
        detectRepo: vi.fn(async () => ({ owner: "arul28", name: "ADE" })),
        getAppUserTokenForRelay: vi.fn(async () => "ghu_app_user_token"),
      },
      listRules: () => [],
      ingressCursorStore: { get: () => null, set: () => {} },
      webSocketFactory: webSockets.factory,
    });

    await service.start();
    expect(webSockets.sockets).toHaveLength(1);
    secrets.set("automations.githubRelay.apiBaseUrl", "https://relay.example.com");
    secrets.set("automations.githubRelay.remoteProjectId", "project-1");
    secrets.set("automations.githubRelay.accessToken", "relay-token");
    await service.pollNow();

    expect(webSockets.sockets[0]!.close).toHaveBeenCalledTimes(1);
    expect(webSockets.sockets).toHaveLength(1);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      "https://relay.example.com/projects/project-1/github/events",
      expect.any(Object),
    );
  });

  it("clears relay health when relay configuration is removed", async () => {
    const secrets = new Map<string, string>([
      ["automations.githubRelay.apiBaseUrl", "https://relay.example.com"],
      ["automations.githubRelay.remoteProjectId", "project-1"],
      ["automations.githubRelay.accessToken", "relay-token"],
    ]);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ events: [], nextCursor: null }), {
        headers: { "content-type": "application/json" },
      }),
    );
    service = createAutomationIngressService({
      logger: makeLogger() as never,
      automationService: null,
      secretService: { getSecret: (ref: string) => secrets.get(ref) ?? null } as never,
      listRules: () => [],
      ingressCursorStore: DRAINED_BEFORE,
    });

    await service.pollNow();
    expect(service.isGithubRelayHealthy()).toBe(true);
    secrets.clear();
    await service.pollNow();

    expect(service.isGithubRelayHealthy()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
