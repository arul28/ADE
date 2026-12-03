import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  clearGitHubRepoAuthCacheForTests,
  deriveProjectRelayAccessToken,
  handleRequest,
  signGitHubWebhookBody,
  type RelayEnv,
} from "../src/relay";
import { MAX_HELD_REQUESTS_PER_HOOK } from "../src/customHooks";
import { RepoEventsDurableObject } from "../src/repoEventsDurableObject";

type StoredEvent = {
  event_seq: number;
  project_id: string;
  event_id: string;
  github_event: string;
  github_delivery: string | null;
  repository_full_name: string | null;
  installation_id: number | null;
  summary: string;
  payload_json: string;
  received_at: string;
};

type StoredAppRepository = {
  repository_key: string;
  repository_full_name: string;
  owner: string;
  name: string;
  installation_id: number | null;
  repository_selection: string | null;
  installed: number;
  last_seen_at: string;
  removed_at: string | null;
  source_event: string;
};

class FakeD1Statement {
  private values: unknown[] = [];

  constructor(
    private readonly sql: string,
    private readonly db: FakeD1Database,
  ) {}

  bind(...values: unknown[]): this {
    this.values = values;
    return this;
  }

  async first<T>(): Promise<T | null> {
    return this.db.first<T>(this.sql, this.values);
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.all<T>(this.sql, this.values) };
  }

  async run(): Promise<{ success: boolean; meta: { changes: number } }> {
    const changes = this.db.run(this.sql, this.values);
    return { success: true, meta: { changes } };
  }
}

type StoredCustomHook = {
  hook_id: string;
  account_id: string;
  token_hash: string;
  label: string | null;
  created_at: string;
  updated_at: string;
};

type StoredCustomHookEvent = {
  event_seq: number;
  event_id: string;
  hook_id: string;
  account_id: string;
  method: string;
  query: string;
  headers_json: string;
  body: string;
  body_encoding: string;
  received_at: string;
};

type StoredRepoAuthVerdict = {
  cache_key: string;
  token_hash: string;
  repository_key: string;
  access_level: string;
  repository_id: number | null;
  verified_at: string;
  fresh_until: string;
  stale_until: string;
};

class FakeD1Database {
  events: StoredEvent[] = [];
  appRepositories: StoredAppRepository[] = [];
  repoAuthVerdicts = new Map<string, StoredRepoAuthVerdict>();
  tokenRateLimits = new Map<string, { reset_at: string; observed_at: string }>();
  customHooks: StoredCustomHook[] = [];
  customHookEvents: StoredCustomHookEvent[] = [];
  nextEventSeq = 1;
  nextHookEventSeq = 1;

  prepare(sql: string): FakeD1Statement {
    return new FakeD1Statement(sql, this);
  }

  first<T>(sql: string, values: unknown[]): T | null {
    if (sql.includes("count(*) as owned from custom_hooks")) {
      const accountId = String(values[0]);
      return { owned: this.customHooks.filter((entry) => entry.account_id === accountId).length } as T;
    }
    if (sql.includes("count(*) as held from custom_hook_events")) {
      const hookId = String(values[0]);
      return { held: this.customHookEvents.filter((entry) => entry.hook_id === hookId).length } as T;
    }
    if (sql.includes("from custom_hooks")) {
      const hookId = String(values[0]);
      const row = this.customHooks.find((entry) => entry.hook_id === hookId);
      return (row
        ? { hook_id: row.hook_id, account_id: row.account_id, token_hash: row.token_hash }
        : null) as T | null;
    }
    if (sql.includes("from github_repo_auth_cache")) {
      return (this.repoAuthVerdicts.get(String(values[0])) ?? null) as T | null;
    }
    if (sql.includes("from github_token_rate_limits")) {
      return (this.tokenRateLimits.get(String(values[0])) ?? null) as T | null;
    }
    if (sql.includes("json_extract(payload_json, '$.hook.events')")) {
      const ping = [...this.events].reverse().find((event) => event.github_event === "ping");
      if (!ping) return null;
      const payload = JSON.parse(ping.payload_json) as { hook?: { events?: unknown } };
      return {
        hook_events_json: JSON.stringify(Array.isArray(payload.hook?.events) ? payload.hook.events : []),
        received_at: ping.received_at,
      } as T;
    }
    if (sql.includes("where github_event = 'meta'")) {
      const meta = [...this.events].reverse().find((event) => event.github_event === "meta");
      return meta
        ? ({
            payload_json: meta.payload_json,
            received_at: meta.received_at,
          } as T)
        : null;
    }
    if (sql.includes("select event_id from github_events")) {
      const [projectId, eventId] = values;
      return (this.events.find((event) => event.project_id === projectId && event.event_id === eventId) ?? null) as T | null;
    }
    if (sql.includes("select rowid as event_seq, event_id from github_events")) {
      const [scope, eventId] = values;
      const scopeValue = String(scope);
      const repoScoped = sql.includes("repository_full_name") && !sql.includes("project_id = ?");
      const event = repoScoped
        ? this.events.find((entry) => entry.repository_full_name?.toLowerCase() === scopeValue && entry.event_id === eventId)
        : this.events.find((entry) => entry.project_id === scope && entry.event_id === eventId);
      return event ? ({ event_seq: event.event_seq, event_id: event.event_id } as T) : null;
    }
    if (sql.includes("from github_app_repositories")) {
      const [repositoryKey] = values;
      const row = this.appRepositories.find((entry) => entry.repository_key === repositoryKey);
      return row
        ? ({
            repository_full_name: row.repository_full_name,
            installation_id: row.installation_id,
            repository_selection: row.repository_selection,
            installed: row.installed,
            last_seen_at: row.last_seen_at,
            removed_at: row.removed_at,
          } as T)
        : null;
    }
    return null;
  }

  all<T>(sql: string, values: unknown[]): T[] {
    if (sql.includes("from custom_hook_events") && sql.includes("event_id in")) {
      const accountId = String(values[0]);
      const eventIds = values.slice(1).map(String);
      return this.customHookEvents
        .filter((entry) => entry.account_id === accountId && eventIds.includes(entry.event_id))
        .map((entry) => ({ ...entry } as T));
    }
    if (sql.includes("from custom_hook_events")) {
      const accountId = String(values[0]);
      const hookIds = values.slice(1, -1).map(String);
      const limit = Number(values.at(-1));
      return [...this.customHookEvents]
        .filter((entry) => entry.account_id === accountId && hookIds.includes(entry.hook_id))
        .sort((left, right) => left.event_seq - right.event_seq)
        .slice(0, limit)
        .map((entry) => ({
          body_bytes: new TextEncoder().encode(entry.body).length,
          event_seq: entry.event_seq,
          event_id: entry.event_id,
          hook_id: entry.hook_id,
          method: entry.method,
          query: entry.query,
          headers_json: entry.headers_json,
          body: entry.body,
          body_encoding: entry.body_encoding,
          received_at: entry.received_at,
        } as T));
    }
    if (!sql.includes("from github_events")) return [];
    const [scope] = values;
    const repoScoped = sql.includes("repository_full_name") && !sql.includes("project_id = ?");
    let rows = repoScoped
      ? this.events.filter((event) => event.repository_full_name?.toLowerCase() === String(scope))
      : this.events.filter((event) => event.project_id === scope);
    let limit = Number(values.at(-1));
    if (sql.includes("rowid >")) {
      const eventSeq = values.at(-2);
      rows = rows.filter((event) => event.event_seq > Number(eventSeq));
    }
    return [...rows]
      .sort((left, right) => sql.includes("order by rowid asc")
        ? left.event_seq - right.event_seq
        : right.event_seq - left.event_seq)
      .slice(0, limit)
      .map((event) => ({
        event_seq: event.event_seq,
        event_id: event.event_id,
        github_event: event.github_event,
        github_delivery: event.github_delivery,
        repository_full_name: event.repository_full_name,
        summary: event.summary,
        payload_json: event.payload_json,
        received_at: event.received_at,
      } as T));
  }

  run(sql: string, values: unknown[]): number {
    if (sql.includes("insert into custom_hooks")) {
      const [hookId, accountId, tokenHash, label, createdAt, updatedAt] = values;
      const existing = this.customHooks.find((entry) => entry.hook_id === hookId);
      if (existing) {
        existing.token_hash = String(tokenHash);
        existing.label = label == null ? existing.label : String(label);
        existing.updated_at = String(updatedAt);
      } else {
        this.customHooks.push({
          hook_id: String(hookId),
          account_id: String(accountId),
          token_hash: String(tokenHash),
          label: label == null ? null : String(label),
          created_at: String(createdAt),
          updated_at: String(updatedAt),
        });
      }
      return 1;
    }
    if (sql.includes("insert into custom_hook_events")) {
      const [eventId, hookId, accountId, method, query, headersJson, body, bodyEncoding, receivedAt] = values;
      this.customHookEvents.push({
        event_seq: this.nextHookEventSeq++,
        event_id: String(eventId),
        hook_id: String(hookId),
        account_id: String(accountId),
        method: String(method),
        query: String(query),
        headers_json: String(headersJson),
        body: String(body),
        body_encoding: String(bodyEncoding),
        received_at: String(receivedAt),
      });
      return 1;
    }
    if (sql.includes("delete from custom_hook_events") && sql.includes("hook_id = ? and received_at <")) {
      const [hookId, cutoff] = values.map(String);
      const before = this.customHookEvents.length;
      this.customHookEvents = this.customHookEvents.filter((entry) => entry.hook_id !== hookId || entry.received_at >= cutoff);
      return before - this.customHookEvents.length;
    }
    if (sql.includes("delete from custom_hook_events") && sql.includes("received_at <")) {
      const cutoff = String(values[0]);
      const before = this.customHookEvents.length;
      this.customHookEvents = this.customHookEvents.filter((entry) => entry.received_at >= cutoff);
      return before - this.customHookEvents.length;
    }
    if (sql.includes("delete from custom_hook_events") && sql.includes("hook_id = ? and account_id = ?")) {
      const [hookId, accountId] = values;
      const before = this.customHookEvents.length;
      this.customHookEvents = this.customHookEvents.filter(
        (entry) => !(entry.hook_id === String(hookId) && entry.account_id === String(accountId)),
      );
      return before - this.customHookEvents.length;
    }
    if (sql.includes("delete from custom_hook_events") && sql.includes("account_id = ? and event_id in")) {
      const accountId = String(values[0]);
      const eventIds = values.slice(1).map(String);
      const before = this.customHookEvents.length;
      this.customHookEvents = this.customHookEvents.filter(
        (entry) => !(entry.account_id === accountId && eventIds.includes(entry.event_id)),
      );
      return before - this.customHookEvents.length;
    }
    if (sql.includes("delete from custom_hooks")) {
      const before = this.customHooks.length;
      if (sql.includes("account_id = ?") && !sql.includes("hook_id = ?")) {
        const accountId = String(values[0]);
        this.customHooks = this.customHooks.filter((entry) => entry.account_id !== accountId);
      } else {
        const [hookId, accountId] = values;
        this.customHooks = this.customHooks.filter(
          (entry) => !(entry.hook_id === String(hookId) && entry.account_id === String(accountId)),
        );
      }
      return before - this.customHooks.length;
    }
    if (sql.includes("insert into github_repo_auth_cache")) {
      this.repoAuthVerdicts.set(String(values[0]), {
        cache_key: String(values[0]),
        token_hash: String(values[1]),
        repository_key: String(values[2]),
        access_level: String(values[3]),
        repository_id: values[4] == null ? null : Number(values[4]),
        verified_at: String(values[5]),
        fresh_until: String(values[6]),
        stale_until: String(values[7]),
      });
    }
    if (sql.includes("delete from github_repo_auth_cache where token_hash")) {
      for (const [key, row] of this.repoAuthVerdicts) {
        if (row.token_hash === String(values[0])) this.repoAuthVerdicts.delete(key);
      }
    }
    if (sql.includes("delete from github_repo_auth_cache where stale_until")) {
      for (const [key, row] of this.repoAuthVerdicts) {
        if (row.stale_until < String(values[0])) this.repoAuthVerdicts.delete(key);
      }
    }
    if (sql.includes("insert into github_token_rate_limits")) {
      this.tokenRateLimits.set(String(values[0]), {
        reset_at: String(values[1]),
        observed_at: String(values[2]),
      });
    }
    if (sql.includes("delete from github_token_rate_limits where reset_at")) {
      for (const [key, row] of this.tokenRateLimits) {
        if (row.reset_at < String(values[0])) this.tokenRateLimits.delete(key);
      }
    }
    if (sql.includes("insert into github_events")) {
      this.events.push({
        event_seq: this.nextEventSeq++,
        project_id: String(values[0]),
        event_id: String(values[1]),
        github_event: String(values[2]),
        github_delivery: values[3] == null ? null : String(values[3]),
        repository_full_name: values[4] == null ? null : String(values[4]),
        installation_id: values[5] == null ? null : Number(values[5]),
        summary: String(values[6]),
        payload_json: String(values[7]),
        received_at: String(values[8]),
      });
    }
    if (sql.includes("delete from github_events")) {
      const cutoff = String(values[0]);
      this.events = this.events.filter((event) => event.received_at >= cutoff);
    }
    if (sql.includes("insert into github_app_repositories")) {
      const row: StoredAppRepository = {
        repository_key: String(values[0]),
        repository_full_name: String(values[1]),
        owner: String(values[2]),
        name: String(values[3]),
        installation_id: values[4] == null ? null : Number(values[4]),
        repository_selection: values[5] == null ? null : String(values[5]),
        installed: sql.includes("values (?, ?, ?, ?, ?, ?, 0") ? 0 : 1,
        last_seen_at: String(values[6]),
        removed_at: sql.includes("values (?, ?, ?, ?, ?, ?, 0") ? String(values[7]) : null,
        source_event: String(sql.includes("values (?, ?, ?, ?, ?, ?, 0") ? values[8] : values[7]),
      };
      const index = this.appRepositories.findIndex((entry) => entry.repository_key === row.repository_key);
      if (index >= 0) {
        const previous = this.appRepositories[index]!;
        this.appRepositories[index] = {
          ...previous,
          ...row,
          installation_id: row.installation_id ?? previous.installation_id,
        };
      } else {
        this.appRepositories.push(row);
      }
    }
    if (sql.includes("update github_app_repositories")) {
      const [lastSeenAt, removedAt, sourceEvent, installationId] = values;
      this.appRepositories = this.appRepositories.map((entry) =>
        entry.installation_id === Number(installationId)
          ? {
              ...entry,
              installed: 0,
              last_seen_at: String(lastSeenAt),
              removed_at: String(removedAt),
              source_event: String(sourceEvent),
            }
          : entry
      );
    }
    return 0;
  }
}

async function projectAuthHeaders(projectId = "project-1"): Promise<Record<string, string>> {
  return {
    authorization: `Bearer ${await deriveProjectRelayAccessToken("relay-token", projectId)}`,
  };
}

function githubAuthHeaders(token = "ghp_repo_token"): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
  };
}

function makeEnv(): RelayEnv & { DB: FakeD1Database } {
  return {
    DB: new FakeD1Database(),
    REPO_EVENTS: {
      idFromName: (name: string) => ({ name }) as unknown as DurableObjectId,
      get: () => ({
        fetch: async () => new Response(null, { status: 202 }),
      }) as unknown as DurableObjectStub,
    } as unknown as DurableObjectNamespace,
    GITHUB_WEBHOOK_SECRET: "github-secret",
    RELAY_ACCESS_TOKEN: "relay-token",
  } as unknown as RelayEnv & { DB: FakeD1Database };
}

afterEach(() => {
  vi.useRealTimers();
  clearGitHubRepoAuthCacheForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function generateTestPrivateKeyPem(): Promise<string> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const der = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  const base64 = Buffer.from(der).toString("base64").replace(/(.{64})/g, "$1\n").trim();
  return `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----`;
}

async function signedWebhookRequest(body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Request> {
  const raw = JSON.stringify(body);
  return new Request("https://relay.example.com/projects/project-1/github/webhook", {
    method: "POST",
    headers: {
      "x-github-event": "pull_request",
      "x-github-delivery": "delivery-1",
      "x-hub-signature-256": await signGitHubWebhookBody("github-secret", raw),
      ...headers,
    },
    body: raw,
  });
}

describe("webhook relay", () => {
  function stubRepoAccess(token = "ghp_repo_token") {
    return stubRepoAccessWithPermissions({ admin: false, push: true, pull: true }, token);
  }

  function stubRepoAccessWithPermissions(permissions: Record<string, boolean>, token = "ghp_repo_token") {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.github.com/repos/owner/repo");
      expect(init?.headers).toEqual(expect.objectContaining({
        authorization: `Bearer ${token}`,
        "user-agent": "DAEX GitHub Webhook Relay",
        "x-github-api-version": "2026-03-10",
      }));
      return new Response(JSON.stringify({ full_name: "owner/repo", permissions }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  }

  // A valid GitHub token whose access to the repo is denied by GitHub
  // (403 forbidden / 404 not-found-to-this-token). The relay must refuse
  // and must not leak stored webhook events.
  function stubRepoAccessDenied(githubStatus: 403 | 404 = 403) {
    return vi.fn(async () => new Response(
      JSON.stringify({ message: "Not Found" }),
      { status: githubStatus, headers: { "content-type": "application/json" } },
    ));
  }

  it("rejects unsigned GitHub webhook deliveries", async () => {
    const env = makeEnv();
    const response = await handleRequest(
      await signedWebhookRequest({ repository: { full_name: "owner/repo" } }, {
        "x-hub-signature-256": "sha256=wrong",
      }),
      env,
    );

    expect(response.status).toBe(401);
    expect(env.DB.events).toHaveLength(0);
  });

  it("rejects malformed GitHub webhook signatures before storing events", async () => {
    const env = makeEnv();
    const response = await handleRequest(
      await signedWebhookRequest({ repository: { full_name: "owner/repo" } }, {
        "x-hub-signature-256": "not-a-github-signature",
      }),
      env,
    );

    expect(response.status).toBe(401);
    expect(env.DB.events).toHaveLength(0);
  });

  it("rejects oversized GitHub webhook deliveries before storing events", async () => {
    const env = makeEnv();
    const response = await handleRequest(
      await signedWebhookRequest({ repository: { full_name: "owner/repo" } }, {
        "content-length": String(25 * 1024 * 1024 + 1),
      }),
      env,
    );

    expect(response.status).toBe(413);
    expect(env.DB.events).toHaveLength(0);
  });

  it("rejects oversized GitHub webhook content-length values that exceed safe integers", async () => {
    const env = makeEnv();
    const response = await handleRequest(
      await signedWebhookRequest({ repository: { full_name: "owner/repo" } }, {
        "content-length": "999999999999999999999999",
      }),
      env,
    );

    expect(response.status).toBe(413);
    expect(env.DB.events).toHaveLength(0);
  });

  it("stores signed GitHub deliveries and deduplicates delivery ids", async () => {
    const env = makeEnv();
    const body = {
      action: "opened",
      repository: { full_name: "owner/repo" },
      pull_request: { number: 42, title: "Wire webhook relay" },
    };

    const first = await handleRequest(await signedWebhookRequest(body), env);
    const duplicate = await handleRequest(await signedWebhookRequest(body), env);

    expect(first.status).toBe(202);
    expect(await first.json()).toEqual(expect.objectContaining({ ok: true, duplicate: false, eventId: "delivery-1" }));
    expect(await duplicate.json()).toEqual(expect.objectContaining({ ok: true, duplicate: true, eventId: "delivery-1" }));
    expect(env.DB.events).toHaveLength(1);
    expect(env.DB.events[0]).toEqual(expect.objectContaining({
      github_event: "pull_request",
      github_delivery: "delivery-1",
      repository_full_name: "owner/repo",
      summary: expect.stringContaining("#42"),
    }));
  });

  it("keeps the committed webhook successful when the repo wake-up fails", async () => {
    const env = makeEnv();
    const notifyFetch = vi.fn(async () => new Response("unavailable", { status: 503 }));
    const idFromName = vi.fn((name: string) => ({ name }) as unknown as DurableObjectId);
    env.REPO_EVENTS = {
      idFromName,
      get: vi.fn(() => ({ fetch: notifyFetch }) as unknown as DurableObjectStub),
    } as unknown as DurableObjectNamespace;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await handleRequest(
      await signedWebhookRequest({ repository: { full_name: "Owner/Repo" } }),
      env,
    );

    expect(response.status).toBe(202);
    expect(env.DB.events).toHaveLength(1);
    expect(idFromName).toHaveBeenCalledWith("owner/repo");
    expect(notifyFetch).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("github_repo_notify_failed"));
  });

  it("slims check_run reports while preserving every field ADE consumes", async () => {
    const env = makeEnv();
    const body = {
      action: "completed",
      repository: {
        full_name: "owner/repo",
        name: "repo",
        owner: { login: "owner", avatar_url: "https://avatars.example/owner" },
      },
      installation: { id: 123, repository_selection: "selected" },
      organization: { login: "acme", avatar_url: "https://avatars.example/org" },
      enterprise: { slug: "acme-enterprise", avatar_url: "https://avatars.example/enterprise" },
      sender: { login: "octocat", avatar_url: "https://avatars.example/sender" },
      check_run: {
        id: 987,
        name: "build",
        head_sha: "abc123",
        status: "completed",
        conclusion: "success",
        details_url: "https://github.example/checks/987",
        pull_requests: [{ number: 42, base: { repo: { full_name: "owner/repo" } } }],
        output: {
          title: "Build output",
          summary: "A long markdown summary",
          text: "A very long log body",
          annotations: [{ path: "src/index.ts", message: "warning" }],
        },
      },
    };

    const response = await handleRequest(
      await signedWebhookRequest(body, {
        "x-github-event": "check_run",
        "x-github-delivery": "check-run-1",
      }),
      env,
    );

    expect(response.status).toBe(202);
    const stored = JSON.parse(env.DB.events[0]!.payload_json) as Record<string, any>;
    expect(stored).toEqual(expect.objectContaining({
      action: "completed",
      repository: body.repository,
      installation: body.installation,
      check_run: expect.objectContaining({
        id: 987,
        name: "build",
        head_sha: "abc123",
        status: "completed",
        conclusion: "success",
        details_url: "https://github.example/checks/987",
        pull_requests: body.check_run.pull_requests,
      }),
    }));
    expect(stored.check_run.output).toBeUndefined();
    expect(stored.organization).toBeUndefined();
    expect(stored.enterprise).toBeUndefined();
    expect(stored.sender).toBeUndefined();
  });

  it("lists events after a cursor for ADE polling", async () => {
    const env = makeEnv();
    const first = await handleRequest(await signedWebhookRequest({ repository: { full_name: "owner/repo" } }), env);
    expect(first.status).toBe(202);

    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 43, title: "Second" } },
        { "x-github-delivery": "delivery-2" },
      ),
      env,
    );

    const response = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/events?after=delivery-1", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    const payload = await response.json() as {
      events: Array<{ eventId: string; cursor: string; payload: Record<string, unknown> }>;
      nextCursor: string;
    };
    expect(payload.events.map((event) => event.eventId)).toEqual(["delivery-2"]);
    expect(payload.nextCursor).toBe(payload.events[0]?.cursor);
    expect(payload.events[0]?.payload.pull_request).toEqual(expect.objectContaining({ number: 43 }));
  });

  it("lists repo events with the user's GitHub token", async () => {
    const env = makeEnv();
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 42, title: "First" } },
        { "x-github-delivery": "delivery-1" },
      ),
      env,
    );
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "other/repo" }, pull_request: { number: 99, title: "Other" } },
        { "x-github-delivery": "delivery-other" },
      ),
      env,
    );
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 43, title: "Second" } },
        { "x-github-delivery": "delivery-2" },
      ),
      env,
    );
    const fetchMock = stubRepoAccess();
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events?after=seq:1", {
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = await response.json() as { events: Array<{ eventId: string }>; nextCursor: string };
    expect(payload.events.map((event) => event.eventId)).toEqual(["delivery-2"]);
    expect(payload.nextCursor).toBe("seq:3");
  });

  it("drains a 150-event repo burst in ascending cursor pages without gaps", async () => {
    const env = makeEnv();
    for (let index = 1; index <= 150; index += 1) {
      env.DB.run("insert into github_events", [
        "github-app",
        `delivery-${index}`,
        "check_run",
        `delivery-${index}`,
        "owner/repo",
        123,
        `GitHub check_run ${index}`,
        JSON.stringify({
          action: "completed",
          repository: { full_name: "owner/repo" },
          check_run: { id: index, name: "build", head_sha: `sha-${index}`, pull_requests: [] },
        }),
        new Date(1_750_000_000_000 + index).toISOString(),
      ]);
    }
    const fetchMock = stubRepoAccess();
    vi.stubGlobal("fetch", fetchMock);

    let cursor = "seq:0";
    let hasMore = true;
    const received: Array<{ id: string; cursor: string }> = [];
    while (hasMore) {
      const url = new URL("https://relay.example.com/github/repos/owner/repo/events");
      url.searchParams.set("after", cursor);
      url.searchParams.set("order", "asc");
      url.searchParams.set("limit", "100");
      const response = await handleRequest(new Request(url, { headers: githubAuthHeaders() }), env);
      expect(response.status).toBe(200);
      const page = await response.json() as {
        events: Array<{ eventId: string; cursor: string }>;
        nextCursor: string;
        hasMore: boolean;
      };
      received.push(...page.events.map((event) => ({ id: event.eventId, cursor: event.cursor })));
      cursor = page.nextCursor;
      hasMore = page.hasMore;
    }

    expect(received.map((event) => event.id)).toEqual(
      Array.from({ length: 150 }, (_, index) => `delivery-${index + 1}`),
    );
    expect(received.map((event) => event.cursor)).toEqual(
      Array.from({ length: 150 }, (_, index) => `seq:${index + 1}`),
    );
    expect(cursor).toBe("seq:150");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses positive repo authorization for polls and subscriptions and rechecks denials after the short negative window", async () => {
    const env = makeEnv();
    const subscriptionFetch = vi.fn(async () => new Response(null, { status: 204 }));
    const idFromName = vi.fn((name: string) => ({ name }) as unknown as DurableObjectId);
    env.REPO_EVENTS = {
      idFromName,
      get: vi.fn(() => ({ fetch: subscriptionFetch }) as unknown as DurableObjectStub),
    } as unknown as DurableObjectNamespace;
    const authorizedFetch = stubRepoAccess();
    vi.stubGlobal("fetch", authorizedFetch);

    const poll = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events", { headers: githubAuthHeaders() }),
      env,
    );
    const subscribe = await handleRequest(
      new Request("https://relay.example.com/github/repos/OWNER/Repo/subscribe", {
        headers: { ...githubAuthHeaders(), upgrade: "websocket" },
      }),
      env,
    );

    expect(poll.status).toBe(200);
    expect(subscribe.status).toBe(204);
    expect(authorizedFetch).toHaveBeenCalledTimes(1);
    expect(idFromName).toHaveBeenCalledWith("owner/repo");
    expect(subscriptionFetch).toHaveBeenCalledTimes(1);

    clearGitHubRepoAuthCacheForTests();
    const deniedFetch = stubRepoAccessDenied();
    vi.stubGlobal("fetch", deniedFetch);
    const deniedRequest = () => new Request("https://relay.example.com/github/repos/owner/repo/events", {
      headers: githubAuthHeaders("ghp_denied"),
    });
    expect((await handleRequest(deniedRequest(), env)).status).toBe(403);
    // A definitive denial is remembered only briefly, so a token that genuinely
    // cannot reach the repo stops hammering GitHub on every 30-second poll.
    expect((await handleRequest(deniedRequest(), env)).status).toBe(403);
    expect(deniedFetch).toHaveBeenCalledTimes(1);
  });

  // GitHub's 5,000/hour REST quota is shared by every ADE machine polling every
  // repository every 30 seconds. Cloudflare recycles isolates constantly, so the
  // in-memory verdict map alone re-verified almost every poll.
  describe("durable GitHub repo authorization cache", () => {
    const repoEventsRequest = (token = "ghp_repo_token") =>
      new Request("https://relay.example.com/github/repos/owner/repo/events", {
        headers: githubAuthHeaders(token),
      });

    /** Drops only the isolate-local caches, as a Worker isolate recycle does. */
    function recycleIsolate(): void {
      clearGitHubRepoAuthCacheForTests();
    }

    /** Mirrors the relay's durable cache key so tests can seed rows directly. */
    async function durableCacheKey(token: string, repositoryKey = "owner/repo"): Promise<string> {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return `${tokenHash}:${repositoryKey}:write`;
    }

    async function seedDurableAllow(
      env: ReturnType<typeof makeEnv>,
      token: string,
      repositoryKey = "owner/repo",
    ): Promise<void> {
      const cacheKey = await durableCacheKey(token, repositoryKey);
      env.DB.repoAuthVerdicts.set(cacheKey, {
        cache_key: cacheKey,
        token_hash: cacheKey.split(":")[0]!,
        repository_key: repositoryKey,
        access_level: "write",
        repository_id: 4242,
        verified_at: new Date(Date.now()).toISOString(),
        fresh_until: new Date(Date.now() + 60 * 60_000).toISOString(),
        stale_until: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      });
    }

    function stubRepoAccessRateLimited(options: {
      token?: string;
      status?: 403 | 429;
      remaining?: string;
      resetSeconds?: number;
      retryAfterSeconds?: number;
      message?: string;
    } = {}) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.remaining !== undefined) headers["x-ratelimit-remaining"] = options.remaining;
      if (options.resetSeconds !== undefined) headers["x-ratelimit-reset"] = String(options.resetSeconds);
      if (options.retryAfterSeconds !== undefined) headers["retry-after"] = String(options.retryAfterSeconds);
      return vi.fn(async () => new Response(
        JSON.stringify({ message: options.message ?? "API rate limit exceeded for user ID 1." }),
        { status: options.status ?? 403, headers },
      ));
    }

    it("serves a poll from the durable verdict after the isolate recycles", async () => {
      const env = makeEnv();
      const fetchMock = stubRepoAccess();
      vi.stubGlobal("fetch", fetchMock);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(env.DB.repoAuthVerdicts.size).toBe(1);

      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      // Verdict refreshes write; cache hits must never add a write to the poll.
      expect(env.DB.repoAuthVerdicts.size).toBe(1);
    });

    it("re-verifies against GitHub once the durable verdict expires", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      const fetchMock = stubRepoAccess();
      vi.stubGlobal("fetch", fetchMock);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);

      // Inside the 60-minute durable window a recycled isolate still hits cache.
      vi.setSystemTime(new Date("2026-07-16T12:59:00.000Z"));
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // No recycle here: promoting the durable hit into the isolate map must not
      // push the verdict past the durable deadline it was read under.
      vi.setSystemTime(new Date("2026-07-16T13:00:01.000Z"));
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("drops the durable allow when a live check denies the token, so no stale access survives", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal("fetch", stubRepoAccess());
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(env.DB.repoAuthVerdicts.size).toBe(1);

      // The durable allow has gone stale-only, so the next poll re-verifies and
      // GitHub now says the token lost access.
      vi.setSystemTime(new Date("2026-07-16T13:00:01.000Z"));
      recycleIsolate();
      vi.stubGlobal("fetch", stubRepoAccessDenied(403));
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(env.DB.repoAuthVerdicts.size).toBe(0);

      // A rate limit must not resurrect the retired allow, even after the short
      // isolate-level denial has expired.
      vi.setSystemTime(new Date("2026-07-16T13:10:00.000Z"));
      recycleIsolate();
      const rateLimited = stubRepoAccessRateLimited({ remaining: "0" });
      vi.stubGlobal("fetch", rateLimited);
      const response = await handleRequest(repoEventsRequest(), env);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(expect.objectContaining({ ok: false }));
    });

    it("removes a durable allow that landed after this request read its snapshot", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      vi.spyOn(console, "warn").mockImplementation(() => {});

      // This request starts with no durable row, so its snapshot is empty. A
      // concurrent request verifies the same token and writes its allow while
      // this one is still waiting on GitHub — the interleaving that makes a
      // snapshot-gated delete skip the row and leave it authorizing the token.
      const denyAfterConcurrentAllow = vi.fn(async () => {
        await seedDurableAllow(env, "ghp_repo_token");
        return new Response(JSON.stringify({ message: "Not Found" }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", denyAfterConcurrentAllow);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(denyAfterConcurrentAllow).toHaveBeenCalledTimes(1);
      // The racing allow must not survive the denial.
      expect(env.DB.repoAuthVerdicts.size).toBe(0);

      // And it must not come back through the stale-on-rate-limit path once the
      // short isolate-level denial has expired.
      vi.setSystemTime(new Date("2026-07-16T12:10:00.000Z"));
      recycleIsolate();
      vi.stubGlobal("fetch", stubRepoAccessRateLimited({ remaining: "0" }));
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
    });

    it("purges every repository verdict when the fallback /user call reports revoked credentials", async () => {
      const env = makeEnv();
      // Two repositories already verified for this token, one of which is not
      // the repository being requested.
      await seedDurableAllow(env, "ghp_repo_token", "owner/repo");
      await seedDurableAllow(env, "ghp_repo_token", "other/repo");
      env.DB.repoAuthVerdicts.forEach((row) => {
        row.fresh_until = "2020-01-01T00:00:00.000Z";
      });
      expect(env.DB.repoAuthVerdicts.size).toBe(2);

      // No `permissions` block forces the collaborator fallback, and GitHub then
      // reports the credential itself is no longer valid.
      const revokedOnFallback = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/owner/repo") {
          return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ message: "Bad credentials" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", revokedOnFallback);

      const response = await handleRequest(repoEventsRequest(), env);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ ok: false, error: "Bad credentials" });
      // Token-wide, not scoped to the requested repository.
      expect(env.DB.repoAuthVerdicts.size).toBe(0);

      // A revoked credential is never negative-cached, so the next attempt is
      // re-verified against GitHub rather than answered from the isolate.
      expect(revokedOnFallback).toHaveBeenCalledTimes(2);
      await handleRequest(repoEventsRequest(), env);
      expect(revokedOnFallback).toHaveBeenCalledTimes(4);
    });

    it("does not cache a fallback-path server error as a denial", async () => {
      const env = makeEnv();
      // No `permissions` block forces the documented collaborator fallback, and
      // GitHub then fails that call with a 5xx rather than answering it.
      const flakyFallback = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/owner/repo") {
          return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ message: "Server Error" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", flakyFallback);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(env.DB.repoAuthVerdicts.size).toBe(0);

      // Nothing was cached, so the caller is re-verified rather than locked out
      // for the negative-cache window, and now succeeds.
      expect(flakyFallback).toHaveBeenCalledTimes(2);
      const recovered = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/owner/repo") {
          return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === "https://api.github.com/user") {
          return new Response(JSON.stringify({ login: "octocat" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ permission: "write" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", recovered);
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(recovered).toHaveBeenCalledTimes(3);
    });

    it("still caches a fallback-path 404 as a definitive denial", async () => {
      const env = makeEnv();
      const notACollaborator = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/owner/repo") {
          return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === "https://api.github.com/user") {
          return new Response(JSON.stringify({ login: "octocat" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ message: "Not Found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", notACollaborator);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      // Three calls for the first attempt, none for the cached second.
      expect(notACollaborator).toHaveBeenCalledTimes(3);
      expect(env.DB.repoAuthVerdicts.size).toBe(0);
    });

    it("serves a stale verdict while GitHub rate limits the verification call", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal("fetch", stubRepoAccess());
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);

      // Past the fresh window, inside the 24-hour stale ceiling.
      vi.setSystemTime(new Date("2026-07-16T20:00:00.000Z"));
      recycleIsolate();
      const rateLimited = stubRepoAccessRateLimited({ remaining: "0" });
      vi.stubGlobal("fetch", rateLimited);

      const response = await handleRequest(repoEventsRequest(), env);
      expect(response.status).toBe(200);
      expect(rateLimited).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.flat().join(" ")).toContain("github_repo_auth_stale_served");
      // The stale verdict must never be logged alongside the token digest.
      expect(warn.mock.calls.flat().join(" ")).not.toContain("ghp_repo_token");
    });

    it("stops calling GitHub for a rate-limited token until the reset passes", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal("fetch", stubRepoAccess());
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);

      vi.setSystemTime(new Date("2026-07-16T20:00:00.000Z"));
      recycleIsolate();
      const resetAt = Date.parse("2026-07-16T20:30:00.000Z");
      const rateLimited = stubRepoAccessRateLimited({ remaining: "0", resetSeconds: resetAt / 1_000 });
      vi.stubGlobal("fetch", rateLimited);
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(rateLimited).toHaveBeenCalledTimes(1);

      // Further polls inside the cooldown are served stale without a GitHub call.
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(rateLimited).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date("2026-07-16T20:31:00.000Z"));
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(rateLimited).toHaveBeenCalledTimes(2);
    });

    it("honours a secondary rate limit retry-after even when remaining is not zero", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal("fetch", stubRepoAccess());
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);

      vi.setSystemTime(new Date("2026-07-16T20:00:00.000Z"));
      recycleIsolate();
      const secondary = stubRepoAccessRateLimited({
        remaining: "42",
        retryAfterSeconds: 120,
        message: "You have exceeded a secondary rate limit.",
      });
      vi.stubGlobal("fetch", secondary);
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);

      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(secondary).toHaveBeenCalledTimes(1);
    });

    it("denies a never-verified token when GitHub is rate limiting", async () => {
      const env = makeEnv();
      await handleRequest(
        await signedWebhookRequest(
          { repository: { full_name: "owner/repo" }, pull_request: { number: 42, title: "Secret" } },
          { "x-github-delivery": "delivery-1" },
        ),
        env,
      );
      const rateLimited = stubRepoAccessRateLimited({ remaining: "0" });
      vi.stubGlobal("fetch", rateLimited);

      const response = await handleRequest(repoEventsRequest("ghp_never_seen"), env);

      expect(response.status).toBe(403);
      const body = await response.json() as { ok: boolean; error: string; events?: unknown };
      expect(body.ok).toBe(false);
      expect(body.error).toContain("rate limiting");
      expect(body.events).toBeUndefined();
      // ADE's ingress backs off on Retry-After; without it the client falls back
      // to a generic cap and keeps polling through the outage.
      const retryAfter = Number(response.headers.get("retry-after"));
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
    });

    it("advertises GitHub's own reset instant in Retry-After when it sends one", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      const resetAt = Date.parse("2026-07-16T12:30:00.000Z");
      vi.stubGlobal("fetch", stubRepoAccessRateLimited({ remaining: "0", resetSeconds: resetAt / 1_000 }));

      const denied = await handleRequest(repoEventsRequest("ghp_never_seen"), env);
      expect(denied.status).toBe(403);
      expect(Number(denied.headers.get("retry-after"))).toBe(30 * 60);

      // The cooldown is persisted, so the advertised delay keeps shrinking in
      // step with the real reset instead of restarting at the full window.
      vi.setSystemTime(new Date("2026-07-16T12:20:00.000Z"));
      recycleIsolate();
      const later = await handleRequest(repoEventsRequest("ghp_never_seen"), env);
      expect(later.status).toBe(403);
      expect(Number(later.headers.get("retry-after"))).toBe(10 * 60);
    });

    it("caches a definitive denial in the isolate only, never in D1", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
      const env = makeEnv();
      const deniedFetch = stubRepoAccessDenied(404);
      vi.stubGlobal("fetch", deniedFetch);

      expect((await handleRequest(repoEventsRequest("ghp_denied"), env)).status).toBe(404);
      expect((await handleRequest(repoEventsRequest("ghp_denied"), env)).status).toBe(404);
      expect(deniedFetch).toHaveBeenCalledTimes(1);

      vi.setSystemTime(new Date("2026-07-16T12:05:01.000Z"));
      expect((await handleRequest(repoEventsRequest("ghp_denied"), env)).status).toBe(404);
      expect(deniedFetch).toHaveBeenCalledTimes(2);
    });

    it("never writes a durable row for a denial, so anonymous callers cannot grow D1", async () => {
      const env = makeEnv();
      const deniedFetch = stubRepoAccessDenied(404);
      vi.stubGlobal("fetch", deniedFetch);

      // Every attempt picks a fresh token, so each one is a distinct digest and
      // a distinct cache key: the exact shape that would amplify D1 writes.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        recycleIsolate();
        expect((await handleRequest(repoEventsRequest(`ghp_attacker_${attempt}`), env)).status).toBe(404);
      }

      expect(env.DB.repoAuthVerdicts.size).toBe(0);
      expect(deniedFetch).toHaveBeenCalledTimes(5);
    });

    it("does not cache a GitHub server error as a denial", async () => {
      const env = makeEnv();
      const failing = vi.fn(async () => new Response(JSON.stringify({ message: "Server Error" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }));
      vi.stubGlobal("fetch", failing);

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(env.DB.repoAuthVerdicts.size).toBe(0);
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(failing).toHaveBeenCalledTimes(2);
    });

    it("purges every cached verdict for a token GitHub reports as revoked", async () => {
      const env = makeEnv();
      vi.stubGlobal("fetch", stubRepoAccess());
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(env.DB.repoAuthVerdicts.size).toBe(1);

      const revoked = vi.fn(async () => new Response(JSON.stringify({ message: "Bad credentials" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }));
      vi.stubGlobal("fetch", revoked);
      // Force a re-verification the way a durable-window expiry would.
      env.DB.repoAuthVerdicts.forEach((row) => {
        row.fresh_until = "2020-01-01T00:00:00.000Z";
      });
      recycleIsolate();

      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
      expect(env.DB.repoAuthVerdicts.size).toBe(0);
      // The stale allow is gone, so the revoked token cannot ride it under a
      // later rate limit either.
      vi.stubGlobal("fetch", stubRepoAccessRateLimited({ remaining: "0" }));
      recycleIsolate();
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(403);
    });

    it("always re-checks admin access against GitHub", async () => {
      const env = makeEnv();
      env.GITHUB_APP_ID = "4180227";
      env.GITHUB_APP_PRIVATE_KEY = await generateTestPrivateKeyPem();
      const fetchMock = stubRepoAccessWithPermissions({ admin: false, push: true, pull: true });
      vi.stubGlobal("fetch", fetchMock);

      // Establish a cached write-level verdict for the same token and repo.
      expect((await handleRequest(repoEventsRequest(), env)).status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const healRequest = () => new Request("https://relay.example.com/github/repos/owner/repo/webhook/heal", {
        method: "POST",
        headers: githubAuthHeaders(),
      });
      expect((await handleRequest(healRequest(), env)).status).toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect((await handleRequest(healRequest(), env)).status).toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      // A write-level verdict must never be promoted into admin authority.
      expect([...env.DB.repoAuthVerdicts.values()].every((row) => row.access_level === "write")).toBe(true);
    });
  });

  it("refuses repo events when the token is valid but denied access to the repo", async () => {
    const env = makeEnv();
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 42, title: "Secret" } },
        { "x-github-delivery": "delivery-1" },
      ),
      env,
    );
    const fetchMock = stubRepoAccessDenied(403);
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events", {
        headers: githubAuthHeaders("ghp_unauthorized_token"),
      }),
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = await response.json() as { ok: boolean; events?: unknown };
    expect(body.ok).toBe(false);
    // The denied caller must never receive the stored webhook stream.
    expect(body.events).toBeUndefined();
  });

  it("refuses repo events when the token only has read access to the repo", async () => {
    const env = makeEnv();
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 42, title: "Secret" } },
        { "x-github-delivery": "delivery-1" },
      ),
      env,
    );
    const fetchMock = stubRepoAccessWithPermissions({ admin: false, push: false, pull: true }, "ghp_readonly_token");
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events", {
        headers: githubAuthHeaders("ghp_readonly_token"),
      }),
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = await response.json() as { ok: boolean; events?: unknown };
    expect(body.ok).toBe(false);
    expect(body.events).toBeUndefined();
  });

  it("authorizes repo events via the collaborator-permission fallback when the repo payload has no permissions field", async () => {
    const env = makeEnv();
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 42, title: "Visible" } },
        { "x-github-delivery": "delivery-fallback-1" },
      ),
      env,
    );
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/owner/repo") {
        return new Response(JSON.stringify({ full_name: "owner/repo" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ login: "collab-user" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/owner/repo/collaborators/collab-user/permission") {
        return new Response(JSON.stringify({ permission: "write" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events", {
        headers: githubAuthHeaders("ghu_app_user_token"),
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const body = await response.json() as { events: Array<{ summary: string }> };
    expect(body.events).toHaveLength(1);
  });

  it("refuses repo events via the collaborator-permission fallback when the user only has read", async () => {
    const env = makeEnv();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/owner/repo") {
        return new Response(JSON.stringify({ full_name: "owner/repo" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ login: "reader-user" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/owner/repo/collaborators/reader-user/permission") {
        return new Response(JSON.stringify({ permission: "read" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events", {
        headers: githubAuthHeaders("ghu_readonly_app_token"),
      }),
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const body = await response.json() as { ok: boolean; events?: unknown };
    expect(body.ok).toBe(false);
    expect(body.events).toBeUndefined();
  });

  it("refuses repo status when the token is valid but denied access to the repo", async () => {
    const env = makeEnv();
    const fetchMock = stubRepoAccessDenied(404);
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/status", {
        headers: githubAuthHeaders("ghp_unauthorized_token"),
      }),
      env,
    );

    expect(response.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = await response.json() as { ok: boolean };
    expect(body.ok).toBe(false);
  });

  it("refuses repo status when the token only has read access to the repo", async () => {
    const env = makeEnv();
    env.DB.appRepositories.push({
      repository_key: "owner/repo",
      repository_full_name: "owner/repo",
      owner: "owner",
      name: "repo",
      installation_id: 123,
      repository_selection: "selected",
      installed: 1,
      last_seen_at: "2026-06-30T00:00:00.000Z",
      removed_at: null,
      source_event: "installation",
    });
    const fetchMock = stubRepoAccessWithPermissions({ admin: false, push: false, pull: true }, "ghp_readonly_token");
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/status", {
        headers: githubAuthHeaders("ghp_readonly_token"),
      }),
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = await response.json() as { ok: boolean; installed?: unknown };
    expect(body.ok).toBe(false);
    expect(body.installed).toBeUndefined();
  });

  it("uses a monotonic cursor so same-timestamp delivery ids cannot be skipped", async () => {
    const env = makeEnv();
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 1, title: "First" } },
        { "x-github-delivery": "delivery-z" },
      ),
      env,
    );
    await handleRequest(
      await signedWebhookRequest(
        { repository: { full_name: "owner/repo" }, pull_request: { number: 2, title: "Second" } },
        { "x-github-delivery": "delivery-a" },
      ),
      env,
    );

    const response = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/events?after=delivery-z", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    const payload = await response.json() as { events: Array<{ eventId: string }> };
    expect(payload.events.map((event) => event.eventId)).toEqual(["delivery-a"]);
  });

  it("recovers when the client sends an expired cursor", async () => {
    const env = makeEnv();
    await handleRequest(await signedWebhookRequest({ repository: { full_name: "owner/repo" } }), env);

    const response = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/events?after=missing-cursor", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expect.objectContaining({
      cursorExpired: true,
      events: expect.arrayContaining([expect.objectContaining({ eventId: "delivery-1" })]),
      nextCursor: "seq:1",
    }));
  });

  it("requires the ADE relay token for event polling", async () => {
    const response = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/events"),
      makeEnv(),
    );

    expect(response.status).toBe(401);
  });

  it("requires GitHub repo access for repo-scoped event polling", async () => {
    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/events"),
      makeEnv(),
    );

    expect(response.status).toBe(401);
  });

  it("tracks GitHub App installation state per repository", async () => {
    const env = makeEnv();
    const missing = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );
    expect(await missing.json()).toEqual(expect.objectContaining({
      installed: false,
      state: "not_installed",
      installationId: null,
    }));

    const installationBody = {
      action: "created",
      installation: { id: 123, repository_selection: "all" },
      repositories: [{ full_name: "owner/repo", name: "repo" }],
    };
    const raw = JSON.stringify(installationBody);
    const installed = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "installation",
          "x-github-delivery": "installation-1",
          "x-hub-signature-256": await signGitHubWebhookBody("github-secret", raw),
        },
        body: raw,
      }),
      env,
    );
    expect(installed.status).toBe(202);

    const status = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );
    expect(await status.json()).toEqual(expect.objectContaining({
      installed: true,
      state: "configured",
      installationId: 123,
      repositorySelection: "all",
    }));
  });

  it("reports repo installation status through GitHub-token auth", async () => {
    const env = makeEnv();
    env.DB.appRepositories.push({
      repository_key: "owner/repo",
      repository_full_name: "owner/repo",
      owner: "owner",
      name: "repo",
      installation_id: 123,
      repository_selection: "selected",
      installed: 1,
      last_seen_at: "2026-06-30T00:00:00.000Z",
      removed_at: null,
      source_event: "installation",
    });
    const fetchMock = stubRepoAccess();
    vi.stubGlobal("fetch", fetchMock);

    const status = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/status", {
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(status.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await status.json()).toEqual(expect.objectContaining({
      installed: true,
      state: "configured",
      installationId: 123,
      repositorySelection: "selected",
    }));
  });

  it("reports repo installation status for an admin token", async () => {
    const env = makeEnv();
    env.DB.appRepositories.push({
      repository_key: "owner/repo",
      repository_full_name: "owner/repo",
      owner: "owner",
      name: "repo",
      installation_id: 123,
      repository_selection: "selected",
      installed: 1,
      last_seen_at: "2026-06-30T00:00:00.000Z",
      removed_at: null,
      source_event: "installation",
    });
    const fetchMock = stubRepoAccessWithPermissions({ admin: true, push: true, pull: true }, "ghp_admin_token");
    vi.stubGlobal("fetch", fetchMock);

    const status = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/status", {
        headers: githubAuthHeaders("ghp_admin_token"),
      }),
      env,
    );

    expect(status.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await status.json()).toEqual(expect.objectContaining({
      installed: true,
      state: "configured",
      installationId: 123,
      repositorySelection: "selected",
    }));
  });

  it("does not treat default install-status deliveries as missing selectable webhook events", async () => {
    const env = makeEnv();
    const pingBody = {
      hook: {
        events: ["pull_request", "status"],
      },
    };
    const raw = JSON.stringify(pingBody);
    await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "ping",
          "x-github-delivery": "ping-1",
          "x-hub-signature-256": await signGitHubWebhookBody("github-secret", raw),
        },
        body: raw,
      }),
      env,
    );

    const status = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(await status.json()).toEqual(expect.objectContaining({
      webhookEvents: ["pull_request", "status"],
      missingWebhookEvents: [],
      webhookState: "active",
    }));
  });

  it("reports when GitHub says the App webhook was removed", async () => {
    const env = makeEnv();
    const metaBody = {
      action: "deleted",
      hook_id: 123,
    };
    const raw = JSON.stringify(metaBody);
    await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "meta",
          "x-github-delivery": "meta-1",
          "x-hub-signature-256": await signGitHubWebhookBody("github-secret", raw),
        },
        body: raw,
      }),
      env,
    );

    const status = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(await status.json()).toEqual(expect.objectContaining({
      installed: false,
      state: "not_installed",
      webhookState: "deleted",
      webhookLastSeenAt: expect.any(String),
    }));
  });

  it("backfills repository install status from the GitHub App API when webhook state is missing", async () => {
    const env = {
      ...makeEnv(),
      GITHUB_APP_ID: "12345",
      GITHUB_APP_PRIVATE_KEY: await generateTestPrivateKeyPem(),
      GITHUB_API_BASE_URL: "https://api.github.test",
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://api.github.test/repos/owner/repo/installation");
      expect(init?.headers).toEqual(expect.objectContaining({
        accept: "application/vnd.github+json",
        authorization: expect.stringMatching(/^Bearer [-_A-Za-z0-9]+\.[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/),
        "user-agent": "DAEX GitHub Webhook Relay",
      }));
      return new Response(JSON.stringify({
        id: 456,
        repository_selection: "selected",
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const status = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await status.json()).toEqual(expect.objectContaining({
      installed: true,
      state: "configured",
      installationId: 456,
      repositorySelection: "selected",
    }));
    expect(env.DB.appRepositories).toEqual([
      expect.objectContaining({
        repository_key: "owner/repo",
        repository_full_name: "owner/repo",
        installation_id: 456,
        installed: 1,
        source_event: "github_app_api",
      }),
    ]);
  });

  it("marks repositories removed from an installation as not installed", async () => {
    const env = makeEnv();
    const addedBody = {
      action: "added",
      installation: { id: 123, repository_selection: "selected" },
      repository: { full_name: "owner/repo" },
    };
    const addedRaw = JSON.stringify(addedBody);
    await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "pull_request",
          "x-github-delivery": "pr-1",
          "x-hub-signature-256": await signGitHubWebhookBody("github-secret", addedRaw),
        },
        body: addedRaw,
      }),
      env,
    );

    const removedBody = {
      action: "removed",
      installation: { id: 123, repository_selection: "selected" },
      repositories_removed: [{ full_name: "owner/repo", name: "repo" }],
    };
    const removedRaw = JSON.stringify(removedBody);
    await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/webhook", {
        method: "POST",
        headers: {
          "x-github-event": "installation_repositories",
          "x-github-delivery": "installation-repos-1",
          "x-hub-signature-256": await signGitHubWebhookBody("github-secret", removedRaw),
        },
        body: removedRaw,
      }),
      env,
    );

    const status = await handleRequest(
      new Request("https://relay.example.com/projects/project-1/github/repos/owner/repo/status", {
        headers: await projectAuthHeaders(),
      }),
      env,
    );
    expect(await status.json()).toEqual(expect.objectContaining({
      installed: false,
      state: "not_installed",
      installationId: 123,
    }));
  });

  it("requires a GitHub token to heal the webhook secret", async () => {
    const env = makeEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/heal", { method: "POST" }),
      env,
    );

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses webhook heal for tokens without admin access", async () => {
    const env = makeEnv();
    env.GITHUB_APP_ID = "4180227";
    env.GITHUB_APP_PRIVATE_KEY = await generateTestPrivateKeyPem();
    const fetchMock = stubRepoAccessWithPermissions({ admin: false, push: true, pull: true });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/heal", {
        method: "POST",
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("heals the GitHub App webhook secret to the worker's current secret", async () => {
    const env = makeEnv();
    env.GITHUB_APP_ID = "4180227";
    env.GITHUB_APP_PRIVATE_KEY = await generateTestPrivateKeyPem();
    let patchedBody: unknown = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/owner/repo") {
        return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo", permissions: { admin: true, push: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/owner/repo/installation") {
        expect(String((init?.headers as Record<string, string>)?.authorization)).toMatch(/^Bearer eyJ/);
        return new Response(JSON.stringify({ id: 123, repository_selection: "selected" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/app/hook/config") {
        expect(init?.method).toBe("PATCH");
        expect(String((init?.headers as Record<string, string>)?.authorization)).toMatch(/^Bearer eyJ/);
        patchedBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ url: "https://relay.example.com/github/webhook", content_type: "json" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/heal", {
        method: "POST",
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    expect(patchedBody).toEqual({ secret: "github-secret" });
    expect(await response.json()).toEqual(expect.objectContaining({
      ok: true,
      healed: true,
      webhookUrl: "https://relay.example.com/github/webhook",
    }));
  });

  it("refuses webhook heal when the app is not installed on the repository", async () => {
    const env = makeEnv();
    env.GITHUB_APP_ID = "4180227";
    env.GITHUB_APP_PRIVATE_KEY = await generateTestPrivateKeyPem();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/owner/repo") {
        return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo", permissions: { admin: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/owner/repo/installation") {
        return new Response(JSON.stringify({ message: "Not Found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/heal", {
        method: "POST",
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(409);
    const body = await response.json() as { ok: boolean };
    expect(body.ok).toBe(false);
  });

  it("lists webhook deliveries filtered to the requested repository", async () => {
    const env = makeEnv();
    env.GITHUB_APP_ID = "4180227";
    env.GITHUB_APP_PRIVATE_KEY = await generateTestPrivateKeyPem();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/owner/repo") {
        return new Response(JSON.stringify({ id: 4242, full_name: "owner/repo", permissions: { admin: false, push: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://api.github.com/app/hook/deliveries")) {
        // The GitHub fetch always pulls the max page; the caller's `limit`
        // applies to the repo-filtered output instead.
        expect(url).toBe("https://api.github.com/app/hook/deliveries?per_page=100");
        expect(String((init?.headers as Record<string, string>)?.authorization)).toMatch(/^Bearer eyJ/);
        return new Response(JSON.stringify([
          { id: 1, guid: "g-1", event: "pull_request", action: "closed", status: "Invalid HTTP Response: 401", status_code: 401, delivered_at: "2026-07-02T00:00:00Z", redelivery: false, repository_id: 4242, installation_id: 123 },
          { id: 2, guid: "g-2", event: "pull_request", action: "opened", status: "OK", status_code: 202, delivered_at: "2026-07-02T00:01:00Z", redelivery: false, repository_id: 999, installation_id: 456 },
          { id: 3, guid: "g-3", event: "ping", action: null, status: "OK", status_code: 202, delivered_at: "2026-06-30T00:00:00Z", redelivery: false, repository_id: null, installation_id: null },
          // Repo-scoped but with an unprovable repo id — must fail closed.
          { id: 4, guid: "g-4", event: "pull_request", action: "closed", status: "OK", status_code: 202, delivered_at: "2026-07-02T00:02:00Z", redelivery: false, repository_id: "not-a-number", installation_id: 789 },
        ]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/deliveries?limit=50", {
        headers: githubAuthHeaders(),
      }),
      env,
    );

    expect(response.status).toBe(200);
    const body = await response.json() as { ok: boolean; deliveries: Array<{ guid: string | null; statusCode: number | null }> };
    expect(body.ok).toBe(true);
    expect(body.deliveries.map((delivery) => delivery.guid)).toEqual(["g-1", "g-3"]);
    expect(body.deliveries[0]).toEqual(expect.objectContaining({
      event: "pull_request",
      action: "closed",
      statusCode: 401,
      redelivery: false,
      installationId: 123,
    }));

    // `limit` bounds the post-filter result, not the GitHub fetch.
    const limited = await handleRequest(
      new Request("https://relay.example.com/github/repos/owner/repo/webhook/deliveries?limit=1", {
        headers: githubAuthHeaders(),
      }),
      env,
    );
    expect(limited.status).toBe(200);
    const limitedBody = await limited.json() as { deliveries: Array<{ guid: string | null }> };
    expect(limitedBody.deliveries.map((delivery) => delivery.guid)).toEqual(["g-1"]);
  });
});

class FakeRepoEventsSocket {
  attachment: unknown = null;
  sent: Array<string | ArrayBuffer> = [];
  closed: { code: number; reason: string } | null = null;

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  send(value: string | ArrayBuffer): void {
    this.sent.push(value);
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
}

class FakeRepoEventsStorage {
  readonly values = new Map<string, unknown>();
  alarm: number | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    return this.values.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<boolean> {
    return this.values.delete(key);
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }

  async setAlarm(time: number): Promise<void> {
    this.alarm = time;
  }

  async transaction<T>(callback: (transaction: FakeRepoEventsStorage) => Promise<T>): Promise<T> {
    return await callback(this);
  }
}

function makeRepoEventsState() {
  const storage = new FakeRepoEventsStorage();
  const sockets: FakeRepoEventsSocket[] = [];
  const accepted: Array<{ socket: FakeRepoEventsSocket; tags: string[] }> = [];
  const autoResponses: unknown[] = [];
  return {
    storage,
    sockets,
    accepted,
    autoResponses,
    state: {
      storage,
      setWebSocketAutoResponse: (pair: unknown) => autoResponses.push(pair),
      acceptWebSocket: (socket: FakeRepoEventsSocket, tags: string[]) => {
        accepted.push({ socket, tags });
        sockets.push(socket);
      },
      getWebSockets: (tag?: string) => tag === "subscriber" || tag == null ? sockets : [],
    } as unknown as DurableObjectState,
  };
}

describe("RepoEventsDurableObject", () => {
  it("accepts hibernating subscriptions with heartbeat auto-response and a four-hour expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
    const now = Date.now();
    const client = new FakeRepoEventsSocket();
    const server = new FakeRepoEventsSocket();
    class FakeAutoResponsePair {
      constructor(readonly request: string, readonly response: string) {}
    }
    vi.stubGlobal("WebSocketRequestResponsePair", FakeAutoResponsePair);
    vi.stubGlobal("WebSocketPair", class {
      0 = client;
      1 = server;
    });
    vi.stubGlobal("Response", class {
      readonly status: number;
      readonly webSocket: unknown;

      constructor(_body?: unknown, init: { status?: number; webSocket?: unknown } = {}) {
        this.status = init.status ?? 200;
        this.webSocket = init.webSocket;
      }
    });
    const fixture = makeRepoEventsState();
    const object = new RepoEventsDurableObject(fixture.state);

    const response = await object.fetch(new Request(
      "https://repo-events.internal/subscribe?repo=Owner%2FRepo",
      { headers: { upgrade: "websocket" } },
    ));

    expect(response.status).toBe(101);
    expect((response as unknown as { webSocket: unknown }).webSocket).toBe(client);
    expect(fixture.autoResponses).toEqual([
      expect.objectContaining({ request: "ping", response: "pong" }),
    ]);
    expect(fixture.accepted).toEqual([{ socket: server, tags: ["subscriber", "repo:owner/repo"] }]);
    expect(server.attachment).toEqual({ expiresAt: now + 4 * 60 * 60_000 });
    expect(fixture.storage.alarm).toBe(now + 4 * 60 * 60_000);
  });

  it("coalesces notifications into one frame and closes expired subscribers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-16T12:00:00.000Z"));
    vi.stubGlobal("WebSocketRequestResponsePair", class {
      constructor(readonly request: string, readonly response: string) {}
    });
    const fixture = makeRepoEventsState();
    const live = new FakeRepoEventsSocket();
    live.attachment = { expiresAt: Date.now() + 10_000 };
    const expired = new FakeRepoEventsSocket();
    expired.attachment = { expiresAt: Date.now() - 1 };
    fixture.sockets.push(live, expired);
    const object = new RepoEventsDurableObject(fixture.state);

    const notify = () => object.fetch(new Request("https://repo-events.internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repo: "owner/repo" }),
    }));
    expect((await notify()).status).toBe(202);
    const firstAlarm = fixture.storage.alarm;
    expect((await notify()).status).toBe(202);
    expect(fixture.storage.alarm).toBe(firstAlarm);

    // Cloudflare clears the fired alarm before invoking alarm().
    fixture.storage.alarm = null;
    await object.alarm();

    expect(live.sent).toEqual([JSON.stringify({ t: "github_delivery", repo: "owner/repo" })]);
    expect(expired.sent).toEqual([]);
    expect(expired.closed).toEqual({ code: 4401, reason: "subscription expired" });
    expect(fixture.storage.alarm).toBe((live.attachment as { expiresAt: number }).expiresAt);
  });
});

// Custom webhook "doorbells": account-authenticated registration, a public
// token-guarded delivery URL, a held-delivery inbox, and per-account acks. The
// account token setup mirrors test/account.test.ts.
describe("custom webhook URLs", () => {
  const ISSUER = "https://clerk.hooks.test";
  const OAUTH_CLIENT_ID = "client_ade_hooks";
  const HOOK_ID = "hook-deploys";
  const HOOK_TOKEN = "t".repeat(40);
  const HOOK_LABEL = "Deploys";
  let jwksUrl = "";
  let signingKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

  beforeAll(async () => {
    const keyPair = await generateKeyPair("RS256", { extractable: true });
    signingKey = keyPair.privateKey;
    const publicJwk = await exportJWK(keyPair.publicKey);
    const jwks = { keys: [{ ...publicJwk, alg: "RS256", kid: "hooks-test", use: "sig" }] };
    jwksUrl = `data:application/json,${encodeURIComponent(JSON.stringify(jwks))}`;
  });

  async function mintAccountToken(sub: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ azp: OAUTH_CLIENT_ID })
      .setProtectedHeader({ alg: "RS256", kid: "hooks-test" })
      .setIssuer(ISSUER)
      .setSubject(sub)
      .setAudience(OAUTH_CLIENT_ID)
      .setIssuedAt(now)
      .setExpirationTime(now + 600)
      .sign(signingKey);
  }

  function makeHookEnv() {
    return {
      ...makeEnv(),
      CLERK_JWKS_URL: jwksUrl,
      CLERK_ISSUER: ISSUER,
      CLERK_OAUTH_CLIENT_ID: OAUTH_CLIENT_ID,
    };
  }

  type HookEnv = ReturnType<typeof makeHookEnv>;

  function hookRequest(
    pathname: string,
    args: { method?: string; accountToken?: string; body?: unknown } = {},
  ): Request {
    return new Request(`https://relay.example.com${pathname}`, {
      method: args.method ?? "GET",
      headers: {
        ...(args.accountToken ? { "x-ade-account-token": args.accountToken } : {}),
        ...(args.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(args.body === undefined ? {} : { body: JSON.stringify(args.body) }),
    });
  }

  function hookDeliveryUrl(hookId = HOOK_ID, token = HOOK_TOKEN, query = ""): string {
    return `https://relay.example.com/hooks/${hookId}/${token}${query ? `?${query}` : ""}`;
  }

  async function registerHook(env: HookEnv, accountToken: string, hookId = HOOK_ID, token = HOOK_TOKEN): Promise<Response> {
    return await handleRequest(hookRequest("/hooks/register", {
      method: "POST",
      accountToken,
      body: { hookId, token, label: HOOK_LABEL },
    }), env);
  }

  async function listEvents(env: HookEnv, accountToken: string, hookId = HOOK_ID): Promise<Response> {
    return await handleRequest(hookRequest(`/hooks/events?hooks=${hookId}`, { accountToken }), env);
  }

  it("registers a hook and queues a delivery on its token URL", async () => {
    const env = makeHookEnv();
    const accountToken = await mintAccountToken("user_1");

    const registration = await registerHook(env, accountToken);
    expect(registration.status).toBe(200);
    expect(await registration.json()).toEqual(expect.objectContaining({ ok: true, hookId: HOOK_ID }));

    const delivery = await handleRequest(new Request(hookDeliveryUrl(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    }), env);

    expect(delivery.status).toBe(202);
    expect(await delivery.json()).toEqual(expect.objectContaining({ ok: true, queued: true }));
    expect(env.DB.customHookEvents).toHaveLength(1);
    expect(env.DB.customHookEvents[0]).toEqual(expect.objectContaining({
      hook_id: HOOK_ID,
      account_id: "user_1",
      method: "POST",
    }));

    // A full inbox refuses the sender. An inbox full of expired requests is
    // cleared and takes the delivery, even when no sweep ran since.
    const held = env.DB.customHookEvents[0]!;
    for (let index = 1; index < MAX_HELD_REQUESTS_PER_HOOK; index += 1) {
      env.DB.customHookEvents.push({ ...held, event_id: `held-${index}`, event_seq: held.event_seq + index });
    }
    const deliver = async (): Promise<Response> => await handleRequest(new Request(hookDeliveryUrl(), {
      method: "POST",
      body: JSON.stringify({ hello: "again" }),
    }), env);
    const full = await deliver();
    expect(full.status).toBe(503);
    expect(await full.json()).toEqual(expect.objectContaining({ error: "inbox_full" }));
    for (const entry of env.DB.customHookEvents) entry.received_at = "2020-01-01T00:00:00.000Z";
    const cleared = await deliver();
    expect(cleared.status).toBe(202);
    expect(env.DB.customHookEvents).toHaveLength(1);
  });

  it("answers 404 for a wrong token and an unknown hook without storing anything", async () => {
    const env = makeHookEnv();
    const accountToken = await mintAccountToken("user_1");
    expect((await registerHook(env, accountToken)).status).toBe(200);

    const wrongToken = await handleRequest(new Request(
      hookDeliveryUrl(HOOK_ID, "x".repeat(40)),
      { method: "POST", body: "{}" },
    ), env);
    const unknownHook = await handleRequest(new Request(
      hookDeliveryUrl("hook-unknown", HOOK_TOKEN),
      { method: "POST", body: "{}" },
    ), env);

    expect(wrongToken.status).toBe(404);
    expect(await wrongToken.json()).toEqual({ ok: false, error: "not_found" });
    expect(unknownHook.status).toBe(404);
    expect(await unknownHook.json()).toEqual({ ok: false, error: "not_found" });
    expect(env.DB.customHookEvents).toHaveLength(0);
  });

  it("lists held deliveries oldest first with method, query, headers, and base64 for a binary body", async () => {
    const env = makeHookEnv();
    const accountToken = await mintAccountToken("user_1");
    await registerHook(env, accountToken);

    const first = await handleRequest(new Request(
      hookDeliveryUrl(HOOK_ID, HOOK_TOKEN, "source=deploy&n=1"),
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-custom": "abc" },
        body: JSON.stringify({ step: "one" }),
      },
    ), env);
    const binaryBytes = new Uint8Array([0xff, 0xfe, 0x00, 0x01]);
    const second = await handleRequest(new Request(
      hookDeliveryUrl(),
      { method: "PUT", body: binaryBytes },
    ), env);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    const firstId = (await first.json() as { deliveryId: string }).deliveryId;
    const secondId = (await second.json() as { deliveryId: string }).deliveryId;

    const listed = await listEvents(env, accountToken);
    expect(listed.status).toBe(200);
    const payload = await listed.json() as {
      events: Array<{
        eventId: string;
        method: string;
        query: string;
        headers: Record<string, string>;
        body: string;
        bodyEncoding: string;
      }>;
      hasMore: boolean;
    };

    expect(payload.events.map((event) => event.eventId)).toEqual([firstId, secondId]);
    expect(payload.events[0]).toEqual(expect.objectContaining({
      method: "POST",
      query: "source=deploy&n=1",
      headers: expect.objectContaining({ "x-custom": "abc", "content-type": "application/json" }),
      body: JSON.stringify({ step: "one" }),
      bodyEncoding: "utf8",
    }));
    expect(payload.events[1]!.method).toBe("PUT");
    expect(payload.events[1]!.bodyEncoding).toBe("base64");
    expect(new Uint8Array(Buffer.from(payload.events[1]!.body, "base64"))).toEqual(binaryBytes);
  });

  it("deletes exactly the acknowledged ids and keeps another account out of the inbox", async () => {
    const env = makeHookEnv();
    const accountToken = await mintAccountToken("user_1");
    const otherAccountToken = await mintAccountToken("user_2");
    await registerHook(env, accountToken);

    const first = await handleRequest(new Request(hookDeliveryUrl(), { method: "POST", body: "one" }), env);
    const second = await handleRequest(new Request(hookDeliveryUrl(), { method: "POST", body: "two" }), env);
    const firstId = (await first.json() as { deliveryId: string }).deliveryId;
    const secondId = (await second.json() as { deliveryId: string }).deliveryId;

    const otherList = await listEvents(env, otherAccountToken);
    expect(otherList.status).toBe(200);
    expect(await otherList.json()).toEqual({ events: [], hasMore: false });
    const otherAck = await handleRequest(hookRequest("/hooks/ack", {
      method: "POST",
      accountToken: otherAccountToken,
      body: { eventIds: [firstId, secondId] },
    }), env);
    expect(await otherAck.json()).toEqual(expect.objectContaining({ ok: true, acknowledged: 0 }));
    expect(env.DB.customHookEvents).toHaveLength(2);

    const ack = await handleRequest(hookRequest("/hooks/ack", {
      method: "POST",
      accountToken,
      body: { eventIds: [firstId] },
    }), env);
    expect(await ack.json()).toEqual(expect.objectContaining({ ok: true, acknowledged: 1 }));

    const remaining = await listEvents(env, accountToken);
    const remainingPayload = await remaining.json() as { events: Array<{ eventId: string }> };
    expect(remainingPayload.events.map((event) => event.eventId)).toEqual([secondId]);
    expect(env.DB.customHookEvents).toHaveLength(1);
  });

  it("asks the account directory to wake the hook's resting computers with the delivery's facts", async () => {
    const posted: Array<{ url: string; secret: string | null; body: unknown }> = [];
    const env = {
      ...makeHookEnv(),
      CLOUD_EVENT_WAKE_SECRET: "wake-secret",
      ACCOUNT_DIRECTORY_PRODUCTION: {
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          posted.push({ url: String(input), secret: new Headers(init?.headers).get("x-ade-event-wake-secret"), body: JSON.parse(String(init?.body)) });
          return Response.json({ ok: true, subscribed: true, woken: 1 });
        }) as typeof fetch,
      },
    };
    const accountToken = await mintAccountToken("user_wake_facts");
    await registerHook(env, accountToken, "hook-wake");

    const delivery = await handleRequest(new Request(hookDeliveryUrl("hook-wake", HOOK_TOKEN, "env=prod"), {
      method: "POST",
      headers: { "content-type": "application/json", "x-deploy": "1" },
      body: JSON.stringify({ status: "failed" }),
    }), env);
    expect(delivery.status).toBe(202);

    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual({
      url: "https://account-directory.internal/cloud/internal/event-wake",
      secret: "wake-secret",
      body: {
        topic: "hooks-account:user_wake_facts",
        facts: {
          type: "webhook",
          webhook: expect.objectContaining({
            hookId: "hook-wake",
            query: { env: "prod" },
            body: { status: "failed" },
            headers: expect.objectContaining({ "x-deploy": "1" }),
          }),
        },
      },
    });
  });

  it("rejects a chunked body over the limit with no content-length and stores nothing", async () => {
    const env = makeHookEnv();
    const accountToken = await mintAccountToken("user_1");
    await registerHook(env, accountToken);

    const chunk = new Uint8Array(600 * 1024);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const request = new Request(hookDeliveryUrl(), {
      method: "POST",
      body: stream,
      duplex: "half",
    } as unknown as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();

    const response = await handleRequest(request, env);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ ok: false, error: "payload_too_large" });
    expect(env.DB.customHookEvents).toHaveLength(0);
  });
});
