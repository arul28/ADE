import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCloudBillingPublicRequest, reportExtraHours } from "../src/cloud/billing";
import { enforcePhoneAllowance, handleNomacWebhook, runPhoneChecks } from "../src/cloud/phones";
import { revylSpentMicros } from "../src/cloud/phoneRoute";
import { deleteCloudAccount } from "../src/cloud/accountDeletion";
import { CLOUD_BACKUP_MAX_ACCOUNT_BYTES, CLOUD_BACKUP_MAX_BYTES, CLOUD_BACKUP_MAX_PART_BYTES, CLOUD_BACKUP_NEVER_SAVED_SENTENCE, CLOUD_CAPSULE_MAX_PART_BYTES, CLOUD_CHAT_MAX_ACCOUNT_BYTES, CLOUD_CHAT_MAX_PART_BYTES, CLOUD_CHAT_MESSAGE_TTL_MS, CLOUD_CHAT_PROOF_MAX_BYTES, CLOUD_CHAT_PROOF_MAX_PER_CHAT, CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT, CLOUD_LAUNCH_MAX_FILE_BYTES, CLOUD_LAUNCH_MAX_OPEN_DRAFTS, CLOUD_SESSION_MAX_BYTES, CLOUD_OUTSIDE_AGENT_FREE_MESSAGE, CLOUD_MAC_SHAPE, CLOUD_PRICING_HEADER, CLOUD_PRICING_VERSION, CLOUD_FREE_MODELS_TERMS_VERSION, type CloudAccountState, type CloudPhoneState, type CloudCopyRecord, type CloudFreeRecord, type CloudMoveRecord, type CloudIdleHeldKind, CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, CLOUD_LAUNCH_SIGN_IN_TIMED_OUT_KEPT, CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER, CLOUD_LAUNCH_ZEN_QUERY, CLOUD_LAUNCH_CLEANUP_DELETE_REASON, CLOUD_COMPUTER_KEPT_CODE, CLOUD_LAUNCH_FAILED_COMPUTER_KEPT, CLOUD_COMPUTER_DELETE_OWED_CODE, CLOUD_LAUNCH_DELETE_OWED, LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, CLOUD_SIGN_IN_CODE_REFUSED, CLOUD_SIGN_IN_MAX_CODES, CLOUD_SIGN_IN_TOO_MANY_CODES, CLOUD_LAUNCH_COMPUTER_STOPPED, CLOUD_LAUNCH_OUT_OF_CREDITS, CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT, CLOUD_MAC_START_FAILED_SENTENCES, type CloudModelCatalog } from "../src/cloud/contract";
import { deleteAllAccountChats } from "../src/cloud/chats";
import { CLOUD_MENTION_SNAPSHOT_MAX_BYTES } from "../../desktop/src/shared/cloudMentionSnapshot";
import { pruneSponsored } from "../src/cloud/sponsoredReport";
import { STALE_CLAIM_MS } from "../src/cloud/sponsoredTurns";
import { PROOFS_A_DAY, handlePublicPricing, settlePhoneAtEnd } from "../src/cloud/adPrice";
import { phoneCreditMilliOf } from "../src/cloud/credits";
import { smallCloudLookAlarms, syncAllSmallRates } from "../src/cloud/sponsoredSmall";
import { expireAccountTests } from "../src/cloud/ownerAccounts";
import { sweepStaleBackupUploads } from "../src/cloud/laneBackups";
import { runIdleCleanup } from "../src/cloud/idleCleanup";
import { runPlanCleanupPicks } from "../src/cloud/planCleanup";
import { CloudProviderError, createCloudProvider } from "../src/cloud/provider";
import { startCloudUpdate } from "../src/cloud/updates";
import { failUnjoinedLaunches, MACHINE_LAUNCH_MIN_VERSION_SETTING } from "../src/cloud/launches";
import { createComputerProvider } from "../src/cloud/computerProvider";
import { markMacDeleteAfterSave } from "../src/cloud/macProvider";
import { chargeSignInWait } from "../src/cloud/signInWait";
import { blockAccount, enforceBlockOnComputer } from "../src/cloud/safety";
import { ACCOUNT_BLOCKED_MESSAGE } from "../src/cloud/blocks";
import { rateMoveStatements } from "../src/cloud/adPrice";
import { runCloudMoves } from "../src/cloud/moves";
import { rewardReferralIfDue } from "../src/cloud/referrals";
import { prepareStopBackupReportId, runCloudMinuteCron } from "../src/cloud/cron";
import { runLinearRenewalCron } from "../src/cloud/linearRenewal";
import { nextFireAt } from "../src/cloud/automationSchedule";
import { createComputer, forkComputer, handleCloudRequest } from "../src/cloud/routes";
import { handleSignupAnalyticsRequest } from "../src/signupAnalytics";
import { runAccountErasureRepeats } from "../src/accountErasure";
import { runStripeBackstop } from "../src/cloud/stripeBackstop";
import { handleAccountSelfDeleteRequest, type AccountSelfDeleteEnv } from "../src/accountSelfDelete";
import { handleRequest as handleDirectoryRequest, type Env as DirectoryEnv } from "../src/directory";
import { applyCloudPlanChange, liveUsedMilli, type CloudEnv, type ComputerRow } from "../src/cloud/store";
import { MAC_MILLI_PER_MINUTE } from "../src/cloud/plans";
import { runDailyCostReport } from "../src/cloud/costReport";
import { grantAad, seal, tokenKey } from "../src/githubApp/seal";
import { ISSUER, jwksEndpoint, mintFreshAuthToken, mintToken, OAUTH_CLIENT_ID } from "./jwks";
import { registerBody, request as directoryRequest } from "./helpers";
import { replaceMachineCopies } from "../src/accountProjects/store";
import { cloneOriginOf, projectKeysOf } from "../src/cloud/repositoryAddresses";

/**
 * ADE Cloud's money and ownership contracts, through the real routes, cron and
 * webhook, on the real migrations. Only the network is faked: the compute
 * provider and Stripe. A race is written by having the fake provider run the
 * other request after it answers, which is where a real one lands.
 */

const NOW = Date.UTC(2026, 10, 9, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OWNER = "user_owner";
const OTHER = "user_other";
const NEWCOMER = "user_newcomer";
const INSTANCE = "abcde12345";
const SECOND = "fghij67890";
const WEBHOOK_SECRET = "whsec_cloud_test";
const PROVIDER = "https://api.agent37.com/v1";
const SANDBOX = "https://sandbox.agent37.app/v1";
const STRIPE = "https://api.stripe.com/v1";
const RESEND = "https://api.resend.com";
const CLERK = "https://api.clerk.com/v1";
/** An ADE older than `ade cloud save-for-rest`: the save goes on without capsules. */
const OLD_ADE_EXEC = { exit_code: 127, stdout: "", stderr: "unknown command" };

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
};
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => { exec(sql: string): void; prepare(sql: string): SqliteStatement };
};

type Row = Record<string, unknown>;

/** D1 over node:sqlite with every migration applied; a batch is one transaction, as on D1. */
function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  const dir = path.join(__dirname, "../migrations");
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  let fault: ((sql: string, params: unknown[]) => boolean) | null = null;
  const statement = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => {
      if (fault?.(sql, params)) throw new Error("D1_ERROR: injected");
      return { success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } };
    },
    first: async <T>() => {
      if (fault?.(sql, params)) throw new Error("D1_ERROR: injected");
      return (db.prepare(sql).get(...params) ?? null) as T | null;
    },
    all: async <T>() => {
      if (fault?.(sql, params)) throw new Error("D1_ERROR: injected");
      return { success: true, results: db.prepare(sql).all(...params) as T[] };
    },
    apply: () => {
      if (fault?.(sql, params)) throw new Error("D1_ERROR: injected");
      // As in D1, a read in a batch answers its rows.
      if (/^\s*select\b/i.test(sql)) return { success: true, results: db.prepare(sql).all(...params), meta: { changes: 0 } };
      return { success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } };
    },
  });
  const DB = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: Array<ReturnType<typeof statement>>) => {
      db.exec("begin");
      try {
        const results = statements.map((entry) => entry.apply());
        db.exec("commit");
        return results;
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
    },
  } as unknown as D1Database;
  return {
    DB,
    injectFault: (next: typeof fault) => { fault = next; },
    insert: (table: string, row: Row) => {
      const keys = Object.keys(row);
      db.prepare(`insert into ${table} (${keys.join(", ")}) values (${keys.map(() => "?").join(", ")})`).run(...keys.map((key) => row[key]));
    },
    row: (sql: string, ...params: unknown[]) => db.prepare(sql).get(...params) as Row,
    rows: (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params),
    exec: (sql: string, ...params: unknown[]) => { db.prepare(sql).run(...params); },
  };
}

type FakeInstance = { id: string; status: string; type: string; metadata: Record<string, string>; resources?: Record<string, number> };
type Call = { method: string; url: string; body: Record<string, unknown> | null; idempotencyKey: string | null };

/** The compute provider and Stripe at `fetch`. */
function fakeNetwork() {
  const realFetch = globalThis.fetch;
  const instances = new Map<string, FakeInstance>();
  const subscriptions = new Map<string, Row>();
  const calls: Call[] = [];
  /** The next matching call answers this instead, or throws it, once. */
  const once: Array<{ match: RegExp; reply: Response | Error }> = [];
  /** Runs once after the matching call has its answer, before the caller sees it. */
  const after: Array<{ match: RegExp; run: () => Promise<void> | void }> = [];
  /** A computer's shell, when a test gives it one: what each command prints (else exit 0, nothing). */
  const hooks: { exec: ((id: string, command: string) => { exit_code: number; stdout: string } | null) | null } = { exec: null };

  const instanceJson = (instance: FakeInstance) => ({ ...instance, resources: instance.resources ?? { cpu: 2, memory: 4, disk: 4 } });
  const reply = (body: unknown, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status });
  const missing = () => reply({ error: { code: "not_found" } }, 404);

  function answer(method: string, url: string, body: Row | null): Response {
    // A customer's subscriptions, newest first (the fake keeps them in the order set: last set is newest).
    if (method === "GET" && url.startsWith(`${STRIPE}/subscriptions?`)) {
      const customer = new URL(url).searchParams.get("customer");
      return reply({ data: [...subscriptions].reverse().filter(([, row]) => row.customer === customer).map(([id, row]) => ({ id, ...row })) });
    }
    if (url.startsWith(`${STRIPE}/subscriptions/`)) {
      const id = decodeURIComponent(url.slice(`${STRIPE}/subscriptions/`.length).split("?")[0]!);
      const subscription = subscriptions.get(id);
      // A cancel ends it, as Stripe does.
      if (subscription && method === "DELETE") subscriptions.set(id, { ...subscription, status: "canceled" });
      return subscription ? reply({ id, ...subscription }) : reply({ error: { message: "no such subscription" } }, 404);
    }
    // A plan switch moves the item's price, as Stripe does, and answers with the item.
    const item = method === "POST" ? url.match(/\/subscription_items\/([^/?]+)$/) : null;
    if (item) {
      const id = decodeURIComponent(item[1]!);
      for (const subscription of subscriptions.values()) {
        const found = ((subscription.items as { data?: Row[] } | undefined)?.data ?? []).find((entry) => entry.id === id);
        if (found) {
          found.price = { id: body?.price };
          return reply({ id, price: { id: body?.price } });
        }
      }
      return reply({ error: { message: "no such item" } }, 404);
    }
    // A new item joins its subscription, as Stripe does.
    if (method === "POST" && url === `${STRIPE}/subscription_items`) {
      const subscription = subscriptions.get(String(body?.subscription));
      if (!subscription) return reply({ error: { message: "no such subscription" } }, 404);
      const items = ((subscription.items ??= { data: [] }) as { data: Row[] }).data;
      const added = { id: `si_new${items.length}`, price: { id: body?.price } };
      items.push(added);
      return reply(added);
    }
    if (url.startsWith(STRIPE)) return reply({});
    if (url.startsWith(RESEND)) return reply({ id: "email_1" });
    // The one-time sign-in ticket the device approval mints for a user.
    if (url.startsWith(`${CLERK}/sign_in_tokens`)) return reply({ url: `https://clerk.test/v1/tickets/accept?ticket=t_${String(body?.user_id)}` });
    const rest = url.replace(PROVIDER, "").replace(SANDBOX, "");
    if (method === "GET" && rest === "/instances") return reply({ data: [...instances.values()].map(instanceJson) });
    if (method === "GET" && rest.startsWith("/usage")) return reply({ instances: [] });
    if (method === "GET" && rest === "/billing") return reply({ balance_usd: 100, instance_limit: 100, auto_top_up: { enabled: true } });
    if (method === "POST" && rest === "/instances") {
      // A second computer made while the first is still there (a Retry that kept its used computer) gets its own id.
      const made: FakeInstance = { id: instances.has("madenew12345") ? "madenew67890" : "madenew12345", status: "running", type: "default", metadata: (body?.metadata ?? {}) as Record<string, string>, resources: body?.resources as Record<string, number> };
      instances.set(made.id, made);
      return reply(instanceJson(made), 201);
    }
    const match = rest.match(/^\/instances\/([^/]+)(?:\/([a-z-]+))?$/);
    if (!match) return reply({ error: { code: "not_found" } }, 404);
    const [, id, action] = match as unknown as [string, string, string | undefined];
    const instance = instances.get(id);
    if (method === "POST" && action === "fork" && instance) {
      const made: FakeInstance = { id: "copied123456", status: "running", type: instance.type, metadata: (body?.metadata ?? {}) as Record<string, string>, resources: body?.resources as Record<string, number> };
      instances.set(made.id, made);
      return reply(instanceJson(made), 201);
    }
    if (method === "GET" && action === "events") return reply({ events: [] });
    if (!instance) return missing();
    if (method === "GET" && !action) return reply(instanceJson(instance));
    if (method === "DELETE") {
      instances.delete(id);
      return reply(null, 204);
    }
    if (method === "POST" && action === "exec") return reply({ stderr: "", ...(hooks.exec?.(id, String(body?.command ?? "")) ?? { exit_code: 0, stdout: "" }) });
    if (method === "POST" && action === "signed-url") return reply({ url: `https://serve-${id}.test/?sig=secret-link`, expires_at: null });
    if (method === "POST" && action) {
      const next = ({ sleep: "sleeping", stop: "stopped", start: "running" } as Record<string, string>)[action] ?? instance.status;
      instance.status = next;
      return reply({ status: next });
    }
    return reply({});
  }

  const fetchStub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (![PROVIDER, SANDBOX, STRIPE, RESEND, CLERK].some((prefix) => url.startsWith(prefix))) return realFetch(input as RequestInfo, init);
    const method = init?.method ?? "GET";
    // JSON to the provider, a form to Stripe.
    const body = typeof init?.body !== "string" ? null
      : init.body.startsWith("{") ? JSON.parse(init.body) as Row
      : Object.fromEntries(new URLSearchParams(init.body)) as Row;
    calls.push({ method, url, body, idempotencyKey: new Headers(init?.headers).get("idempotency-key") });
    const planned = once.findIndex((entry) => entry.match.test(`${method} ${url}`));
    let response: Response;
    if (planned !== -1) {
      const { reply: planReply } = once.splice(planned, 1)[0]!;
      if (planReply instanceof Error) throw planReply;
      response = planReply;
    } else {
      response = answer(method, url, body);
    }
    const hook = after.findIndex((entry) => entry.match.test(`${method} ${url}`));
    if (hook !== -1) await after.splice(hook, 1)[0]!.run();
    return response;
  };
  return { instances, subscriptions, calls, once, after, hooks, fetchStub, reply };
}

type Harness = ReturnType<typeof sqliteD1> & {
  env: CloudEnv;
  net: ReturnType<typeof fakeNetwork>;
  /** What reached the push relay over the `ACTIVITY_RELAY` binding. */
  relayCalls: Array<{ method: string; url: string; directoryAuth: string | null }>;
  send: (caller: string, method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;
  tick: () => Promise<void>;
};

let clock = NOW;
let tokens: Record<string, string> = {};
let harness: Harness;
const originalFetch = globalThis.fetch;

function buildHarness(): Harness {
  const data = sqliteD1();
  const net = fakeNetwork();
  vi.stubGlobal("fetch", net.fetchStub);
  const env = {
    DB: data.DB,
    CLERK_JWKS_URL: jwksEndpoint(),
    CLERK_ISSUER: ISSUER,
    CLERK_OAUTH_CLIENT_ID: OAUTH_CLIENT_ID,
    AGENT37_API_KEY: "provider-key",
    STRIPE_SECRET_KEY: "stripe-key",
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PLAN_PRICE_ID: "price_plan",
    STRIPE_EXTRA_PRICE_ID: "price_extra",
  } as CloudEnv;
  return {
    ...data,
    env,
    net,
    relayCalls: [],
    send: (caller, method, url, body, headers = {}) => handleCloudRequest(new Request(`https://directory.test${url}`, {
      method,
      headers: { authorization: `Bearer ${tokens[caller]}`, "content-type": "application/json", ...headers },
      ...(method === "GET" || method === "HEAD" ? {} : { body: JSON.stringify(body ?? {}) }),
    }), env),
    tick: () => runCloudMinuteCron(env, { now: clock }),
  };
}

function seedAccount(data: Harness, userId: string, overrides: Row = {}): void {
  data.insert("cloud_accounts", {
    user_id: userId,
    plan: "free",
    included_milli: 100_000,
    period_start: NOW - 8 * DAY,
    period_end: NOW + 22 * DAY,
    created_at: NOW - 60 * DAY,
    updated_at: NOW - 60 * DAY,
    ...overrides,
  });
}

/** The race, written down: `run` (the other request) lands just before the first statement matching `match`. */
function landBefore(match: RegExp, run: () => Promise<unknown>): void {
  const db = harness.env.DB;
  let armed = true;
  const hold = async () => {
    if (!armed) return;
    armed = false;
    await run();
  };
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const hit = () => (match.test(sql) ? hold() : Promise.resolve());
    return {
      ...statement,
      sql,
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      run: async () => { await hit(); return statement.run(); },
      first: async (...args: []) => { await hit(); return statement.first(...args); },
      all: async () => { await hit(); return statement.all(); },
    } as unknown as D1PreparedStatement;
  };
  harness.env.DB = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: async (statements: Array<D1PreparedStatement & { sql?: string }>) => {
      if (statements.some((statement) => match.test(statement.sql ?? ""))) await hold();
      return db.batch(statements);
    },
  } as unknown as D1Database;
}

/**
 * One repository renamed on GitHub (acme/widgets → acme/gadgets, id 42) on the account's project list, beside a
 * different repository with a similar name (acme/widgets-tools, id 43) and two addresses only the list joins, with no
 * repository id (acme/sprockets and acme/cogs): those never join.
 */
function seedRenamedRepository(data: Harness): void {
  const project = (id: string, repoId: number | null, current: string, aliases: string[]) => {
    const [owner, name] = current.split("/").slice(1);
    data.insert("account_projects", { id, user_id: OWNER, host: "github.com", repo_id: repoId, repo_key: `repo:${current}`, owner, name, added_at: NOW, change_seq: 1, updated_at: NOW });
    for (const alias of aliases) data.insert("account_project_aliases", { user_id: OWNER, repo_key: `repo:${alias}`, project_id: id, created_at: NOW });
  };
  data.insert("account_project_state", { user_id: OWNER, seq: 1, floor_seq: 0, updated_at: NOW });
  project("ap_gadgets", 42, "github.com/acme/gadgets", ["github.com/acme/widgets", "github.com/acme/gadgets"]);
  project("ap_tools", 43, "github.com/acme/widgets-tools", ["github.com/acme/widgets-tools"]);
  project("ap_sprockets", null, "github.com/acme/sprockets", ["github.com/acme/sprockets", "github.com/acme/cogs"]);
}

/** A machine's checkout at `address` that GitHub says is repository `repoId` (`/account/projects/copies`), adding nothing. */
async function reportCheckout(data: Harness, address: string, repoId: number): Promise<string> {
  const [owner = "", name = ""] = address.split("/").slice(1);
  const [result] = await replaceMachineCopies(data.env.DB, OWNER, "key-new-repo", [{
    host: "github.com", owner, name, repoKey: `repo:${address}`, canonicalRepoKey: `repo:${address}`, repoId, defaultBranch: null,
    checkoutId: `checkout-${repoId}`, rootPath: `/work/${name}`, isMain: true, add: "none",
  }], clock);
  return result!.status;
}

function seedComputer(data: Harness, overrides: Row = {}): void {
  data.insert("cloud_computers", {
    instance_id: INSTANCE,
    user_id: OWNER,
    type: "default",
    cpu: 2,
    memory_gb: 4,
    disk_gb: 4,
    multiplier_milli: 1000,
    status: "running",
    status_changed_at: NOW,
    awake_since: NOW,
    last_awake_at: NOW,
    created_at: NOW - 40 * DAY,
    ...overrides,
  });
}

function provide(data: Harness, id = INSTANCE, status = "running", metadata: Record<string, string> = {}): FakeInstance {
  const instance = { id, status, type: "default", metadata };
  data.net.instances.set(id, instance);
  return instance;
}

/** The Workers Cache API, one store per cache name: what every Worker on one subdomain may share. */
function shareCaches(): void {
  const stores = new Map<string, Map<string, string>>();
  vi.stubGlobal("caches", {
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, string>();
      stores.set(name, store);
      return {
        match: async (url: string) => (store.has(url) ? new Response(store.get(url)) : undefined),
        put: async (url: string, response: Response) => { store.set(url, await response.text()); },
      };
    },
  });
}

const usedMilli = (data: Harness, user = OWNER): number => data.row("select used_milli from cloud_accounts where user_id = ?", user).used_milli as number;
const meteredMilli = (data: Harness, id = INSTANCE): number => Number(data.row("select coalesce(sum(metered_milli), 0) as total from cloud_computer_days where instance_id = ?", id).total);
const computer = (data: Harness, id = INSTANCE): Row => data.row("select * from cloud_computers where instance_id = ?", id);
const providerCalls = (data: Harness, pattern: RegExp) => data.net.calls.filter((call) => pattern.test(`${call.method} ${call.url}`));

beforeEach(async () => {
  clock = NOW;
  // Minted against the real clock: the token check reads it, not the mocked one below.
  tokens = Object.fromEntries(await Promise.all([OWNER, OTHER, NEWCOMER].map(async (sub) => [sub, await mintToken({ sub })])));
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  harness = buildHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.fetch = originalFetch;
});

describe("ADE Cloud account", () => {
  const instancePath = `/cloud/instances/${INSTANCE}`;
  it.each<[string, string, string, string, unknown]>([
    // Another account: a computer it doesn't own doesn't exist for it.
    ["another account reading a computer", OTHER, "GET", instancePath, undefined],
    ["another account deleting a computer", OTHER, "DELETE", instancePath, {}],
    ...["sleep", "idle", "start", "stop", "update", "resize", "fork", "exec", "backups", "signed-url", "public-ports"].map(
      (action): [string, string, string, string, unknown] => [`another account running ${action}`, OTHER, "POST", `${instancePath}/${action}`, { command: "id", port: 7337, ttlSeconds: 60, cpu: 2, memory: 4 }],
    ),
    ["another account renaming a computer", OTHER, "PUT", `${instancePath}/name`, { name: "mine now" }],
    ["another account setting auto-sleep", OTHER, "PUT", `${instancePath}/auto-sleep`, { autoSleep: false }],
    ["another account rewriting metadata", OTHER, "PUT", `${instancePath}/metadata`, { metadata: { ade_machine_key: "theirs" } }],
    ["another account moving from a computer", OTHER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, moveFromInstanceId: INSTANCE }],
    ["another account's timed wake", OTHER, "PUT", "/cloud/wake", { instanceId: INSTANCE, url: "https://wake-abc.agent37.app", at: NOW + HOUR }],
    ["another account saving a chat against a computer", OTHER, "PUT", "/cloud/chats/key-a/chat-a/parts/1", { text: "hello", instanceId: INSTANCE, row: {} }],
    ["another account saving a computer's @ menu", OTHER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey: "github.com/acme/web", snapshot: { version: 1, savedAt: NOW, rows: [], files: {} } }],
    ["another account setting a computer's event wakes", OTHER, "PUT", `${instancePath}/event-wakes`, { topics: [] }],
  ])("%s is refused as if it weren't there", async (_label, caller, method, url, body) => {
    const data = harness;
    data.env.CLOUD_CHATS = {} as R2Bucket;
    data.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(data, OWNER);
    seedComputer(data);
    provide(data);
    const before = computer(data);

    const response = await data.send(caller, method, url, body);

    expect(response.status).toBe(404);
    expect((await response.json() as { error: { code: string } }).error.code).toBe("not_found");
    // Not one call out, so the provider never heard about it and nothing was spent.
    expect(data.net.calls).toEqual([]);
    expect(computer(data)).toEqual(before);
    expect(usedMilli(data)).toBe(0);

    // The refusal is about this caller: the owner still reaches the same computer.
    const owners = await data.send(OWNER, "GET", instancePath);
    expect(owners.status).toBe(200);
    // ADE Cloud is open to every account: builds that still ask are told yes, even for an account it has never seen.
    const access = await (await data.send(NEWCOMER, "GET", "/cloud/access")).json() as { enabled: boolean };
    expect(access.enabled).toBe(true);
  });

  it("a computer's new name reaches the provider and the dashboard without control or bidi characters", async () => {
    const data = harness;
    seedAccount(data, OWNER);
    seedComputer(data);
    provide(data);

    const response = await data.send(OWNER, "PUT", `${instancePath}/name`, { name: "  Fix\u202e the\u0007\nlogin  " });

    expect(response.status).toBe(200);
    expect(providerCalls(data, /^PATCH /).map((call) => call.body)).toEqual([{ name: "Fix the login" }]);
    expect(computer(data).name).toBe("Fix the login");
  });

  it.each<[string, () => Promise<void>, number]>([
    ["a sleep and a status read racing it", async () => {
      // The computer asks to be slept, and a status read sees it asleep while that call is out.
      harness.net.after.push({ match: /POST .*\/sleep$/, run: async () => { await harness.send(OWNER, "GET", `/cloud/instances/${INSTANCE}`); } });
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/idle`)).status).toBe(200);
    }, 1000],
    ["two deletes at once", async () => {
      harness.net.after.push({ match: new RegExp(`DELETE .*/instances/${INSTANCE}$`), run: async () => { expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${INSTANCE}`)).status).toBe(200); } });
      expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${INSTANCE}`)).status).toBe(200);
      expect(computer(harness).status).toBe("deleted");
    }, 1000],
    ["the daily settle and a sleep racing it", async () => {
      // The tick has read this computer as awake; the sleep lands before the daily settle runs.
      harness.net.after.push({ match: /GET .*\/instances$/, run: async () => { expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200); } });
      await harness.tick();
      expect(harness.row("select value from cloud_settings where key = 'last_daily_day'").value).toBe("2026-11-09");
    }, 1000],
    ["a resize at the old rate", async () => {
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 4, memory: 8 })).status).toBe(200);
      expect(computer(harness).multiplier_milli).toBe(1000);
      clock += HOUR;
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200);
    }, 2000],
    ["a resize whose writes were lost, taken from the provider by the tick", async () => {
      // The provider resized it, but the restart cut the Worker off before its writes.
      Object.assign(harness.net.instances.get(INSTANCE)!, { resources: { cpu: 4, memory: 8, disk: 4 } });
      await harness.tick();
      expect(computer(harness)).toMatchObject({ cpu: 4, memory_gb: 8, multiplier_milli: 1000 });
      clock += HOUR;
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200);
    }, 2000],
    ["a resize that finishes its writes while the tick reads the provider", async () => {
      // The provider has resized it; the resize's own writes land after the tick read the row.
      Object.assign(harness.net.instances.get(INSTANCE)!, { resources: { cpu: 4, memory: 8, disk: 4 } });
      harness.net.after.push({ match: /GET .*\/instances$/, run: async () => {
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 4, memory: 8 })).status).toBe(200);
      } });
      await harness.tick();
      clock += HOUR;
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200);
    }, 2000],
  ])("charges one stretch once: %s", async (_label, run, expectedMilli) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { awake_since: NOW - HOUR, machine_key: "key-a" });
    harness.insert("machines", { user_id: OWNER, machine_key: "key-a", last_seen_at: NOW });
    provide(harness);

    await run();

    expect(usedMilli(harness)).toBe(expectedMilli);
    // The day's record and the account agree, so the daily reconcile can't correct a phantom charge.
    expect(meteredMilli(harness)).toBe(expectedMilli);
    expect(computer(harness).awake_since).toBeNull();
  });

  // The computer's own idle sleep waits while a person just started something for it (a sleep would freeze it under
  // that request); only rows younger than 10 minutes count, and the third ask in a row sleeps anyway, however far
  // apart the asks come. `wait`: the brain's idle wait in minutes (3 on Linux unless set); `fresh`: the busy row is
  // touched each minute (a launch's stage reports), which is not a person's act; `afterAsk`: what happens after an ask.
  type IdleAsks = { wait?: number; fresh?: boolean; afterAsk?: (ask: number, at: number) => void };
  const launchUnderWay = (at: number) => harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "waiting_for_sign_in", kind: "chat", instance_id: INSTANCE, created_at: at - MINUTE, updated_at: at - MINUTE, expires_at: at + DAY });
  it.each<[string, (at: number) => void, Array<200 | 409>, string | null, IdleAsks?]>([
    ["a launch for it still before its chat", (at) => harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "joined", kind: "chat", instance_id: INSTANCE, created_at: at - MINUTE, updated_at: at - MINUTE, expires_at: at + DAY }), [409, 409, 200], "launch"],
    ["a chat message queued for it", (at) => harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-a", chat_id: "c1", message_id: "m-1", instance_id: INSTANCE, via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: at - MINUTE, updated_at: at - MINUTE }), [409, 409, 200], "queued_message"],
    ["a person's wake 30 seconds ago", (at) => harness.insert("cloud_power_log", { instance_id: INSTANCE, user_id: OWNER, action: "wake", reason: "user", created_at: at - 30_000 }), [409, 200], "recent_use"],
    ["a launch and a queued message last touched 11 minutes ago", (at) => {
      harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "joined", kind: "chat", instance_id: INSTANCE, created_at: at - 11 * MINUTE, updated_at: at - 11 * MINUTE, expires_at: at + DAY });
      harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-a", chat_id: "c1", message_id: "m-1", instance_id: INSTANCE, via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: at - 11 * MINUTE, updated_at: at - 11 * MINUTE });
    }, [200], null],
    // No person's counted message: a message refused for room (`ref:`), a released first message (`rel:`), a send's
    // card request mark (`ask:`) and a meter's start over (`fmr:`), each in the last minute.
    ["only rows that are no counted message, 30 seconds ago", (at) => {
      for (const [turnId, kind] of [["ref:m-1", "sent"], ["rel:first-1", "sent"], ["ask:t-1", "reply"], ["fmr:t-1", "reply"]]) {
        harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "c1", turn_id: turnId, kind, instance_id: kind === "sent" || turnId.startsWith("ask:") ? INSTANCE : null, at: at - 30_000 });
      }
    }, [200], null],
    ["an ended launch", (at) => harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "done", kind: "chat", instance_id: INSTANCE, created_at: at - MINUTE, updated_at: at - MINUTE, expires_at: at + DAY }), [200], null],
    ["a launch reporting a stage each minute, asks 10 minutes apart (an idle wait set to 10)", launchUnderWay, [409, 409, 200], "launch", { wait: 10, fresh: true }],
    ["a queued message touched each minute for 30 minutes, asks 15 minutes apart", (at) => harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-a", chat_id: "c1", message_id: "m-1", instance_id: INSTANCE, via_launch: 0, seq: 1, body_sealed: "sealed", state: "waiting_for_sign_in", created_at: at - MINUTE, updated_at: at - MINUTE }), [409, 409, 200], "queued_message", { wait: 15, fresh: true }],
    ["a launch under way and the person's message after the second refusal (it starts the count again)", launchUnderWay, [409, 409, 409, 409, 200], "launch", { fresh: true, afterAsk: (ask, at) => {
      if (ask === 2) harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "c1", turn_id: "msg:m-2", kind: "sent", instance_id: INSTANCE, at: at + MINUTE });
    } }],
  ])("the computer's idle sleep with %s", async (_label, busy, answers, cause, asks = {}) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { awake_since: NOW - HOUR, machine_key: "key-a" });
    provide(harness);
    busy(clock);
    const seen: number[] = [];
    for (const _ of answers) {
      // The brain asks again after its whole idle wait, its refusal read as a wake.
      seen.push((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/idle`)).status);
      if (seen.at(-1) === 200) break;
      asks.afterAsk?.(seen.length, clock);
      for (let minute = 0; minute < (asks.wait ?? 3); minute += 1) {
        clock += MINUTE;
        if (!asks.fresh) continue;
        harness.exec("update cloud_launches set updated_at = ? where instance_id = ?", clock, INSTANCE);
        harness.exec("update cloud_chat_messages set updated_at = ? where instance_id = ?", clock, INSTANCE);
      }
    }
    expect(seen).toEqual(answers);
    expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? and action in ('idle_refused_busy', 'sleep') order by id", INSTANCE))
      .toEqual(answers.map((answer) => (answer === 409 ? { action: "idle_refused_busy", reason: cause } : { action: "sleep", reason: "idle_request" })));
    expect(providerCalls(harness, /POST .*\/sleep$/)).toHaveLength(1);
  });

  it("the person's Sleep goes ahead while a launch for the computer is under way", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { awake_since: NOW - HOUR, machine_key: "key-a" });
    provide(harness);
    harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "joined", kind: "chat", instance_id: INSTANCE, created_at: clock - MINUTE, updated_at: clock - MINUTE, expires_at: clock + DAY });
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200);
    expect(computer(harness).status).toBe("sleeping");
  });

  // A launch's computer has nothing to check in with until it signed in. A person who approved after the
  // no-check-in limit gets a computer that is past it the moment the launch moves on: the tick that sees the
  // launch leave `joining` before the first check-in lands must not sleep it. Linux and Mac alike.
  it.each<[string, Row, boolean]>([
    ["still joining in its window", { state: "needs_approval", join_used_at: NOW - 15 * MINUTE, join_expires_at: NOW + 15 * MINUTE }, false],
    ["joined and moved on a minute ago", { state: "waiting_for_sign_in", join_used_at: NOW - 15 * MINUTE, join_expires_at: NOW + 15 * MINUTE, updated_at: NOW - MINUTE }, false],
    ["joined and moved on long ago, still never checked in", { state: "waiting_for_sign_in", join_used_at: NOW - 15 * MINUTE, join_expires_at: NOW + 15 * MINUTE, updated_at: NOW - 15 * MINUTE }, true],
    ["failed a minute ago", { state: "failed", join_used_at: NOW - 15 * MINUTE, join_expires_at: NOW + 15 * MINUTE, updated_at: NOW - MINUTE }, true],
  ])("a launch's computer that never checked in, awake 20 minutes, its launch %s", async (_label, launch, slept) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { awake_since: NOW - 20 * MINUTE, status_changed_at: NOW - 20 * MINUTE });
    provide(harness);
    harness.insert("cloud_launches", {
      launch_id: "4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f70", user_id: OWNER, kind: "chat", instance_id: INSTANCE,
      created_at: NOW - 20 * MINUTE, updated_at: NOW - 15 * MINUTE, expires_at: NOW + DAY, ...launch,
    });

    await harness.tick();

    expect(providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/sleep$`))).toHaveLength(slept ? 1 : 0);
  });

  // A sleep freezes the computer: a turn it cuts must be stopped and saved first,
  // or its saved copy reads Done while it sleeps. A sleeping computer is never woken for it.
  // When the prepare also saved every lane, the computer rests saved: a move needs no wake.
  const SLEEP_REPORT = "e".repeat(32);
  // The save counts only when the computer froze new work until its sleep (`frozen`); an older ADE doesn't.
  const prepared = (backups: string, frozen: boolean) => JSON.stringify({ result: { stillRunning: 0, chatsNotUploaded: 0, timedOut: false, frozen, backups: { reportId: SLEEP_REPORT, state: backups } } });
  it.each<[string, "running" | "sleeping", string | null, boolean, boolean]>([
    ["an awake computer stops its turns, saves its chats and lanes, then sleeps saved", "running", "current", true, true],
    ["a lane save that didn't finish: it sleeps, not saved", "running", "failed", true, false],
    ["an ADE that did not freeze new work: it sleeps, not saved", "running", "current", false, false],
    ["a computer that already sleeps gets no command, so no wake", "sleeping", null, false, false],
  ])("the person's Sleep: %s", async (_label, status, backups, frozen, restsSaved) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a", backup_report_id: SLEEP_REPORT, backup_report_state: backups === "current" ? "current" : "failed" });
    provide(harness);
    harness.net.instances.get(INSTANCE)!.status = status;
    if (backups) harness.net.hooks.exec = (_id, command) => command.includes("prepare-stop") ? { exit_code: 0, stdout: prepared(backups, frozen) } : null;

    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/sleep`)).status).toBe(200);

    const lifecycle = providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/(exec|sleep)$`)).map((call) => call.url.endsWith("/exec") ? String(call.body?.command) : "sleep");
    expect(lifecycle).toEqual(backups
      ? [expect.stringContaining("ade cloud prepare-stop --timeout 20 --for-sleep --json"), "sleep"]
      : ["sleep"]);
    expect(computer(harness).backup_rest_at != null).toBe(restsSaved);
  });

  function webhook(event: Row): Promise<Response> {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(clock / 1000);
    return (async () => {
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
      const hex = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return handleCloudBillingPublicRequest(new Request("https://directory.test/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": `t=${timestamp},v1=${hex}` },
        body,
      }), harness.env);
    })();
  }

  const PERIOD_START_S = Math.floor((NOW - 8 * DAY) / 1000);
  const NEXT_PERIOD_S = Math.floor((NOW + 22 * DAY) / 1000);
  const renewalInvoice = {
    id: "evt_renewal",
    type: "invoice.paid",
    data: { object: { billing_reason: "subscription_cycle", period_end: NEXT_PERIOD_S, parent: { subscription_details: { subscription: "sub_1" } } } },
  };
  const paidAccount = { plan: "paid", included_milli: 300_000, used_milli: 120_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active", period_start: PERIOD_START_S * 1000 };
  const activeSubscription = {
    status: "active",
    customer: "cus_1",
    metadata: { ade_user_id: OWNER },
    cancel_at_period_end: false,
    items: { data: [{ price: { id: "price_plan" }, current_period_start: NEXT_PERIOD_S, current_period_end: NEXT_PERIOD_S + 30 * 86_400 }] },
    billing_thresholds: { amount_gte: 500 },
  };

  it.each<[string, () => Promise<void>]>([
    ["a renewal delivered twice resets the hours once", async () => {
      expect((await webhook(renewalInvoice)).status).toBe(200);
      expect(usedMilli(harness)).toBe(0);
      expect(harness.row("select period_start from cloud_accounts where user_id = ?", OWNER).period_start).toBe(NEXT_PERIOD_S * 1000);

      // Time used since the renewal must survive the replay.
      harness.exec("update cloud_accounts set used_milli = 7000 where user_id = ?", OWNER);
      const stripeCalls = harness.net.calls.length;
      const replay = await webhook(renewalInvoice);

      expect(await replay.json()).toEqual({ received: true, duplicate: true });
      expect(usedMilli(harness)).toBe(7000);
      expect(harness.net.calls).toHaveLength(stripeCalls);
    }],
    ["a delivery that failed halfway gives its claim back and the retry applies", async () => {
      harness.net.once.push({ match: /GET .*\/subscriptions\/sub_1$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      expect((await webhook(renewalInvoice)).status).toBe(500);
      expect(usedMilli(harness)).toBe(120_000);
      expect(harness.rows("select event_id from cloud_stripe_events")).toEqual([]);

      expect((await webhook(renewalInvoice)).status).toBe(200);
      expect(usedMilli(harness)).toBe(0);
      expect(harness.row("select applied_at from cloud_stripe_events where event_id = 'evt_renewal'").applied_at).toBe(NOW);
    }],
    ["a claim left behind by a crash is retaken, and a fresh one is left alone", async () => {
      harness.insert("cloud_stripe_events", { event_id: "evt_renewal", type: "invoice.paid", received_at: NOW - 30_000 });
      expect((await webhook(renewalInvoice)).status).toBe(409);
      expect(usedMilli(harness)).toBe(120_000);

      clock += 5 * 60_000;
      expect((await webhook(renewalInvoice)).status).toBe(200);
      expect(usedMilli(harness)).toBe(0);
    }],
    ["a subscription still paying at checkout starts the plan when it activates", async () => {
      harness.exec("update cloud_accounts set plan = 'free', included_milli = 50000, used_milli = 0, stripe_subscription_id = null, stripe_status = null where user_id = ?", OWNER);
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, status: "incomplete" });
      const completed = { id: "evt_checkout", type: "checkout.session.completed", data: { object: { mode: "subscription", subscription: "sub_1", client_reference_id: OWNER } } };

      expect((await webhook(completed)).status).toBe(200);
      expect(harness.row("select plan, stripe_status from cloud_accounts where user_id = ?", OWNER)).toEqual(expect.objectContaining({ plan: "free", stripe_status: "incomplete" }));

      harness.net.subscriptions.set("sub_1", activeSubscription);
      expect((await webhook({ id: "evt_active", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } })).status).toBe(200);
      expect(harness.row("select plan, included_milli, stripe_status from cloud_accounts where user_id = ?", OWNER))
        .toEqual(expect.objectContaining({ plan: "paid", included_milli: 100_000, stripe_status: "active" }));
    }],
    ["a failed threshold on a plan that just activated is retried", async () => {
      harness.exec("update cloud_accounts set plan = 'free', included_milli = 50000, used_milli = 0, stripe_status = 'incomplete' where user_id = ?", OWNER);
      const { billing_thresholds: _none, ...withoutThreshold } = activeSubscription;
      harness.net.subscriptions.set("sub_1", withoutThreshold);
      const activated = { id: "evt_active", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } };
      harness.net.once.push({ match: /POST .*\/subscriptions\/sub_1$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });

      expect((await webhook(activated)).status).toBe(500);
      expect((await webhook(activated)).status).toBe(200);

      expect(providerCalls(harness, /POST .*\/subscriptions\/sub_1$/)).toHaveLength(2);
    }],
    ["a renewal that fails halfway changes nothing, so its retry resets the extra-hours count", async () => {
      harness.exec("update cloud_accounts set extra_reported_milli = 3000 where user_id = ?", OWNER);
      harness.injectFault((sql) => /extra_reported_milli = \?/.test(sql) && /^\s*update cloud_accounts/.test(sql));
      expect((await webhook(renewalInvoice)).status).toBe(500);
      expect(usedMilli(harness)).toBe(120_000);

      harness.injectFault(null);
      expect((await webhook(renewalInvoice)).status).toBe(200);
      expect(harness.row("select used_milli, extra_reported_milli from cloud_accounts where user_id = ?", OWNER)).toEqual(expect.objectContaining({ used_milli: 0, extra_reported_milli: 0 }));
    }],
    ["a renewal moves a subscription bought before Cloud 7 to its plan's extra-hours price, uncharged, and leaves an old extra-disk item alone", async () => {
      Object.assign(harness.env, { STRIPE_DISK_PRICE_ID: "price_disk", STRIPE_EXTRA_HOURS_PLUS_PRICE_ID: "price_extra_plus" });
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, items: { data: [
        { ...activeSubscription.items.data[0], id: "si_plan" },
        { id: "si_extra", price: { id: "price_extra", recurring: { meter: "mtr_hours" } } },
        { id: "si_disk", price: { id: "price_disk_old", recurring: { meter: "mtr_disk" } } },
      ] } });

      expect((await webhook(renewalInvoice)).status).toBe(200);

      expect(providerCalls(harness, /POST .*\/subscription_items\//).map((call) => [call.url.split("/").pop(), call.body?.price, call.body?.proration_behavior]))
        .toEqual([["si_extra", "price_extra_plus", "none"]]);
    }],
    ["a renewal moves a price a plan no longer sells to the plan's new one, and adds no second hours item", async () => {
      Object.assign(harness.env, { STRIPE_EXTRA_HOURS_PLUS_PRICE_ID: "price_extra_plus_v2", STRIPE_EXTRA_HOURS_RETIRED_PRICE_IDS: "price_extra_pro_v1, price_extra_plus_v1" });
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, items: { data: [
        { ...activeSubscription.items.data[0], id: "si_plan" },
        { id: "si_extra", price: { id: "price_extra_plus_v1", recurring: { meter: "mtr_hours" } } },
      ] } });

      expect((await webhook(renewalInvoice)).status).toBe(200);

      expect(providerCalls(harness, /POST .*\/subscription_items\//).map((call) => [call.url.split("/").pop(), call.body?.price, call.body?.proration_behavior]))
        .toEqual([["si_extra", "price_extra_plus_v2", "none"]]);
      expect(providerCalls(harness, /POST .*\/subscription_items$/)).toHaveLength(0);
    }],
  ])("Stripe: %s", async (_label, run) => {
    seedAccount(harness, OWNER, paidAccount);
    harness.net.subscriptions.set("sub_1", activeSubscription);
    await run();
  });

  /**
   * The Stripe backstop (`stripeBackstop.ts`): an account whose Stripe event never came is matched to Stripe by one
   * read, with the webhook's own code; a read that fails changes nothing; the webhook after it changes nothing more.
   */
  const backstop = (at = clock) => runStripeBackstop(harness.env, at, () => undefined);
  const plan = () => harness.row("select plan, stripe_subscription_id, stripe_status, used_milli, period_start, period_end from cloud_accounts where user_id = ?", OWNER);
  // The backstop's own reads: a customer's list, or one subscription with its latest invoice.
  const stripeReads = () => harness.net.calls.filter((call) => call.method === "GET" && /\/subscriptions(\?customer=[^&]+&status=all&limit=10&|\/[^?]+\?expand)/.test(call.url)).length;
  const lostCheckout = () => {
    seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", used_milli: 40_000 });
    harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 2 * HOUR, next_check_at: NOW - HOUR, failures: 0 });
    harness.net.subscriptions.set("sub_1", paidCheckout);
  };
  const overduePeriod = (subscription: Row, account: Row = {}) => {
    seedAccount(harness, OWNER, { ...paidAccount, period_end: NOW - 2 * HOUR, ...account });
    harness.net.subscriptions.set("sub_1", subscription);
  };
  const paidRenewal = { ...activeSubscription, latest_invoice: { status: "paid", ...renewalInvoice.data.object } };
  // A first invoice: its line item's period is the period it pays (Stripe's service period); its own window is only
  // when items could join it, and need not end at the period's start (a billing anchor, a trial).
  const firstInvoice = { status: "paid", billing_reason: "subscription_create", period_start: PERIOD_START_S, period_end: PERIOD_START_S, lines: { data: [{ period: { start: NEXT_PERIOD_S, end: NEXT_PERIOD_S + 30 * 86_400 } }] } };
  const paidCheckout = { ...activeSubscription, latest_invoice: firstInvoice };
  const checkoutEvent = { id: "evt_checkout", type: "checkout.session.completed", data: { object: { mode: "subscription", subscription: "sub_1", customer: "cus_1", client_reference_id: OWNER } } };

  it.each<[string, () => Promise<void>]>([
    ["a lost Checkout: the plan starts from Stripe's subscription, and the late webhook changes nothing more", async () => {
      lostCheckout();
      await backstop();
      const started = plan();
      expect(started).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1", stripe_status: "active", period_start: NEXT_PERIOD_S * 1000 }));
      expect(stripeReads()).toBe(1);
      harness.exec("update cloud_accounts set used_milli = 7000 where user_id = ?", OWNER);
      expect((await webhook(checkoutEvent)).status).toBe(200);
      expect(plan()).toEqual({ ...started, used_milli: 7000 });
      expect(harness.net.calls.filter((call) => call.method === "DELETE")).toEqual([]);
      // Watched for duplicates while the Checkout is young, less often the older it is: the next hour reads nothing.
      await backstop(clock + HOUR);
      expect(stripeReads()).toBe(1);
    }],
    ["a lost renewal turns the period once: the late invoice.paid and the next run don't turn it again", async () => {
      overduePeriod(paidRenewal);
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
      harness.exec("update cloud_accounts set used_milli = 7000 where user_id = ?", OWNER);
      expect((await webhook(renewalInvoice)).status).toBe(200);
      await backstop(clock + 2 * HOUR);
      expect(plan()).toEqual(expect.objectContaining({ used_milli: 7000, period_start: NEXT_PERIOD_S * 1000 }));
      expect(stripeReads()).toBe(1);
    }],
    ["a past-due account whose paid invoice never came gets its plan back on Stripe's period", async () => {
      // Past due, it is on a free period that ends weeks away.
      overduePeriod(paidRenewal, { stripe_status: "past_due", period_start: NOW - DAY, period_end: NOW + 20 * DAY });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_status: "active", used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["a cancel undone in Stripe whose event never came is undone before the period ends", async () => {
      overduePeriod(paidRenewal, { cancel_at_period_end: 1, period_end: NOW + 90 * MINUTE });
      await backstop();
      expect(harness.row("select cancel_at_period_end from cloud_accounts where user_id = ?", OWNER).cancel_at_period_end).toBe(0);
      // Past its end, a load of the account no longer ends the plan.
      clock = NOW + 2 * HOUR;
      expect((await harness.send(OWNER, "GET", "/cloud/account")).status).toBe(200);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
    }],
    ["a cancel undone in Stripe, looked at only after the period ended, keeps the plan and renews it", async () => {
      overduePeriod(paidRenewal, { cancel_at_period_end: 1 });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1", used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
      expect(harness.row("select cancel_at_period_end from cloud_accounts where user_id = ?", OWNER).cancel_at_period_end).toBe(0);
    }],
    ["a Checkout whose payment was pending, paid with its event lost, starts the plan", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "incomplete", period_start: NOW - 5 * DAY });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 4 * DAY, next_check_at: NOW - HOUR, failures: 0 });
      harness.net.subscriptions.set("sub_1", paidCheckout);
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1", stripe_status: "active", period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["a paid first invoice whose line ends exactly where the period starts doesn't pay that period", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "incomplete", period_start: NOW - 5 * DAY });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 4 * DAY, next_check_at: NOW - HOUR, failures: 0 });
      const proration = { ...firstInvoice, lines: { data: [{ period: { start: NEXT_PERIOD_S - 10 * 86_400, end: NEXT_PERIOD_S } }] } };
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, latest_invoice: proration });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: "sub_1" }));
    }],
    ["a cancel carried out here that Stripe had undone gets the plan back once its renewal is paid, not before", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: null, period_start: NOW - 2 * HOUR });
      harness.net.subscriptions.set("sub_1", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "draft" } });
      harness.net.once.push({ match: /GET .*\/invoices\?subscription=sub_1/, reply: harness.net.reply({ data: [] }) });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: "sub_1" }));
      harness.net.subscriptions.set("sub_1", paidRenewal);
      await backstop(clock + 3 * HOUR);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1", stripe_status: "active", period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["a cancel just carried out here waits an hour for Stripe's own end, however old its Checkout", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: null, period_start: NOW - 10 * MINUTE });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 40 * DAY, next_check_at: null, failures: 0 });
      harness.net.subscriptions.set("sub_1", paidRenewal);
      await backstop();
      expect(stripeReads()).toBe(0);
    }],
    ["a plan Stripe still ends with its period keeps its cancel through the look before the end", async () => {
      overduePeriod({ ...paidRenewal, cancel_at_period_end: true }, { cancel_at_period_end: 1, period_end: NOW + 90 * MINUTE });
      // Even when the apply's own read then fails: nothing undid the cancel on the way.
      harness.net.once.push({ match: /GET .*\/subscriptions\/sub_1$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      await backstop();
      expect(stripeReads()).toBe(1);
      expect(harness.row("select plan, cancel_at_period_end from cloud_accounts where user_id = ?", OWNER)).toEqual({ plan: "paid", cancel_at_period_end: 1 });
      await backstop(clock + HOUR);
      expect(harness.row("select plan, cancel_at_period_end from cloud_accounts where user_id = ?", OWNER)).toEqual({ plan: "paid", cancel_at_period_end: 1 });
    }],
    ["a duplicate whose cancel failed stays watched until it is cancelled, the owner told once", async () => {
      Object.assign(harness.env, { RESEND_API_KEY: "re_test", CLOUD_ALERT_EMAIL: "owner@example.test" });
      lostCheckout();
      // Its Checkout's three days end half an hour from now.
      harness.exec("update cloud_stripe_backstop set checkout_at = ? where user_id = ?", NOW - 3 * DAY + 30 * MINUTE, OWNER);
      harness.net.subscriptions.set("sub_2", { ...paidCheckout });
      harness.net.once.push({ match: /DELETE .*\/subscriptions\/sub_2$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
      // An hour later, past those three days, it is looked at again and the duplicate goes.
      await backstop(clock + HOUR);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\/sub_2$/)).toHaveLength(2);
      await backstop(clock + 3 * HOUR);
      const refunds = harness.net.calls.filter((call) => call.url.includes("resend") && JSON.stringify(call.body).includes("double purchase"));
      expect(refunds).toHaveLength(1);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\/sub_2$/)).toHaveLength(2);
    }],
    ["a look whose Stripe calls hang ends the run on time: it finishes on its own, and no other account is taken", async () => {
      overduePeriod(paidRenewal);
      seedAccount(harness, OTHER, { ...paidAccount, stripe_customer_id: "cus_2", stripe_subscription_id: "sub_9", period_end: NOW - HOUR - MINUTE });
      harness.net.subscriptions.set("sub_9", { ...paidRenewal, customer: "cus_2", metadata: { ade_user_id: OTHER } });
      let answer: () => void = () => undefined;
      harness.net.after.push({ match: /GET .*\/subscriptions\/sub_1\?expand/, run: () => new Promise<void>((resolve) => { answer = resolve; }) });
      const finishing: Array<Promise<unknown>> = [];
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const run = runStripeBackstop(harness.env, clock, (promise) => { finishing.push(promise); });
        await vi.advanceTimersByTimeAsync(30_000);
        await run;
      } finally {
        vi.useRealTimers();
      }
      expect(stripeReads()).toBe(1);
      expect(finishing).toHaveLength(1);
      answer();
      await Promise.all(finishing);
      expect(plan()).toEqual(expect.objectContaining({ used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
      expect(harness.row("select period_start from cloud_accounts where user_id = ?", OTHER).period_start).toBe(PERIOD_START_S * 1000);
    }],
    ["a lost renewal whose latest invoice is a later one turns the period from the period's paid invoices", async () => {
      const threshold = { status: "paid", billing_reason: "subscription_threshold", period_end: NEXT_PERIOD_S + 3600 };
      overduePeriod({ ...activeSubscription, latest_invoice: threshold });
      harness.net.once.push({ match: /GET .*\/invoices\?subscription=sub_1/, reply: harness.net.reply({ data: [threshold, { status: "paid", ...renewalInvoice.data.object }] }) });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["usage written during the run's read doesn't hold back its apply", async () => {
      overduePeriod(paidRenewal);
      harness.net.after.push({ match: /GET .*\/subscriptions\/sub_1\?expand/, run: () => {
        harness.exec("update cloud_accounts set used_milli = used_milli + 1000, updated_at = ? where user_id = ?", NOW + 1, OWNER);
      } });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["an unpaid renewal turns nothing: the period waits for its paid invoice", async () => {
      overduePeriod({ ...activeSubscription, latest_invoice: { ...paidRenewal.latest_invoice, status: "open" } });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", used_milli: 120_000, period_start: PERIOD_START_S * 1000 }));
    }],
    ["a lost cancel ends the plan once the period is over, and not before", async () => {
      overduePeriod({ ...activeSubscription, status: "canceled" }, { period_end: NOW - 30 * MINUTE });
      await backstop();
      expect(stripeReads()).toBe(0);
      expect(plan().plan).toBe("paid");
      await backstop(clock + HOUR);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
    }],
    ["a failed or refused read changes nothing, and the account waits longer for each failure", async () => {
      overduePeriod({ ...activeSubscription, status: "canceled" });
      const before = plan();
      harness.net.once.push({ match: /GET .*\/subscriptions\/sub_1/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      await backstop();
      harness.net.once.push({ match: /GET .*\/subscriptions\/sub_1/, reply: harness.net.reply({ error: { message: "slow down" } }, 429) });
      await backstop(clock + HOUR);
      expect(plan()).toEqual(before);
      expect(harness.row("select failures, next_check_at from cloud_stripe_backstop where user_id = ?", OWNER)).toEqual({ failures: 2, next_check_at: clock + HOUR + 2 * HOUR });
      await backstop(clock + 2 * HOUR);
      expect(stripeReads()).toBe(2);
      await backstop(clock + 3 * HOUR);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
    }],
    ["a webhook during the run wins: the run's older read never overwrites it", async () => {
      Object.assign(harness.env, { STRIPE_PRO_PRICE_ID: "price_pro" });
      overduePeriod(paidRenewal);
      // Between the run's read and its apply, the person moves to Pro, and that event lands first.
      harness.net.after.push({ match: /GET .*\/subscriptions\/sub_1\?expand/, run: async () => {
        harness.net.subscriptions.set("sub_1", { ...paidRenewal, items: { data: [{ ...activeSubscription.items.data[0]!, price: { id: "price_pro" } }] } });
        clock += 1000;
        expect((await webhook({ id: "evt_upgrade", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } })).status).toBe(200);
        expect(harness.row("select paid_plan from cloud_accounts where user_id = ?", OWNER).paid_plan).toBe("pro");
      } });
      await backstop(NOW);
      // Left for the next run, which turns the period on Pro.
      expect(harness.row("select paid_plan, period_start from cloud_accounts where user_id = ?", OWNER)).toEqual({ paid_plan: "pro", period_start: PERIOD_START_S * 1000 });
      await backstop(NOW + 2 * HOUR);
      expect(harness.row("select paid_plan, included_milli, period_start from cloud_accounts where user_id = ?", OWNER)).toEqual({ paid_plan: "pro", included_milli: 600_000, period_start: NEXT_PERIOD_S * 1000 });
    }],
    ["a lost Checkout beside a newer one still waiting for its payment starts the plan on the live one", async () => {
      lostCheckout();
      harness.net.subscriptions.set("sub_2", { ...activeSubscription, status: "incomplete" });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1", stripe_status: "active" }));
    }],
    ["a new Checkout beside an old subscription whose renewal isn't paid starts the plan on the new one and cancels the old one, which never bills later", async () => {
      Object.assign(harness.env, { RESEND_API_KEY: "re_test", CLOUD_ALERT_EMAIL: "owner@example.test" });
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", stripe_status: null });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 2 * HOUR, next_check_at: NOW - HOUR, failures: 0 });
      harness.net.subscriptions.set("sub_old", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "draft" } });
      harness.net.subscriptions.set("sub_1", paidCheckout);
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
      // Cancelled with the plan's start: its renewal was unpaid, so nothing to refund.
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => [call.url.split("/").pop(), call.body])).toEqual([["sub_old", { prorate: "false", invoice_now: "false" }]]);
      // Stripe retries the old renewal later, inside the Checkout's three days; a live subscription would pay it.
      if (harness.net.subscriptions.get("sub_old")?.status !== "canceled") harness.net.subscriptions.set("sub_old", paidRenewal);
      await backstop(clock + 2 * HOUR);
      expect(harness.net.subscriptions.get("sub_old")?.status).toBe("canceled");
      expect(harness.net.calls.filter((call) => call.url.includes("resend"))).toEqual([]);
    }],
    ["an old subscription cancelled while its payment was on its way: the owner checks it then, and its late payment is one refund alert", async () => {
      Object.assign(harness.env, { RESEND_API_KEY: "re_test", CLOUD_ALERT_EMAIL: "owner@example.test" });
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", stripe_status: null });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 2 * HOUR, next_check_at: NOW - HOUR, failures: 0 });
      harness.net.subscriptions.set("sub_old", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "open" } });
      harness.net.subscriptions.set("sub_1", paidCheckout);
      await backstop();
      const emails = (subject: string) => harness.net.calls.filter((call) => call.url.includes("resend") && call.body?.subject === subject);
      expect(emails("DAEX Cloud cancelled subscription may still be charged")).toHaveLength(1);
      // Four days on, the debit settles: Stripe sends invoice.paid for the cancelled subscription, and again.
      clock = NOW + 4 * DAY;
      const latePaid = (id: string) => ({ id, type: "invoice.paid", data: { object: { id: "in_old_renewal", status: "paid", billing_reason: "subscription_cycle", period_end: NEXT_PERIOD_S, parent: { subscription_details: { subscription: "sub_old" } } } } });
      for (const id of ["evt_late", "evt_late_again"]) expect((await webhook(latePaid(id))).status).toBe(200);
      expect(emails("DAEX Cloud payment on a cancelled subscription to refund")).toHaveLength(1);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
    }],
    ["a paid final invoice after the person's own cancel is owed usage: no refund alert", async () => {
      Object.assign(harness.env, { RESEND_API_KEY: "re_test", CLOUD_ALERT_EMAIL: "owner@example.test" });
      seedAccount(harness, OWNER, paidAccount);
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, status: "canceled" });
      expect((await webhook({ id: "evt_ended", type: "customer.subscription.deleted", data: { object: { id: "sub_1" } } })).status).toBe(200);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
      // Stripe collects the last period's extra hours on the final invoice.
      const finalInvoice = { id: "evt_final", type: "invoice.paid", data: { object: { id: "in_final", status: "paid", billing_reason: "subscription_cycle", period_end: NEXT_PERIOD_S, parent: { subscription_details: { subscription: "sub_1" } } } } };
      expect((await webhook(finalInvoice)).status).toBe(200);
      expect(harness.net.calls.filter((call) => call.url.includes("resend"))).toEqual([]);
    }],
    ["the Checkout look never cancels the plan's own subscription while its renewal invoice is still a draft", async () => {
      seedAccount(harness, OWNER, paidAccount);
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 2 * HOUR, next_check_at: NOW - HOUR, failures: 0 });
      harness.net.subscriptions.set("sub_1", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "draft" } });
      await backstop();
      expect(harness.net.calls.filter((call) => call.method === "DELETE")).toEqual([]);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
    }],
    ["a Checkout still waiting for its payment cancels nothing; once paid, its plan's start cancels the old one it replaced", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", stripe_status: null });
      harness.net.subscriptions.set("sub_old", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "open" } });
      harness.net.subscriptions.set("sub_new", { ...activeSubscription, status: "incomplete" });
      expect((await webhook({ ...checkoutEvent, data: { object: { ...checkoutEvent.data.object, subscription: "sub_new" } } })).status).toBe(200);
      expect(harness.net.calls.filter((call) => call.method === "DELETE")).toEqual([]);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: "sub_new", stripe_status: "incomplete" }));
      // Paid: the plan starts on its own event, and the old id, overwritten, is found on the customer.
      harness.net.subscriptions.set("sub_new", paidCheckout);
      expect((await webhook({ id: "evt_active", type: "customer.subscription.updated", data: { object: { id: "sub_new" } } })).status).toBe(200);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_new" }));
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => call.url.split("/").pop())).toEqual(["sub_old"]);
    }],
    ["two Checkouts waiting for their payment whose events come out of order cancel neither; the one paid first starts the plan", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", used_milli: 40_000 });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - 2 * HOUR, next_check_at: NOW - HOUR, failures: 0 });
      harness.net.subscriptions.set("sub_a", { ...activeSubscription, status: "incomplete" });
      harness.net.subscriptions.set("sub_b", { ...activeSubscription, status: "incomplete" });
      const completed = (id: string, subscription: string) => ({ ...checkoutEvent, id, data: { object: { ...checkoutEvent.data.object, subscription } } });
      for (const [event, subscription] of [["evt_b", "sub_b"], ["evt_a", "sub_a"]]) expect((await webhook(completed(event!, subscription!))).status).toBe(200);
      expect(harness.net.calls.filter((call) => call.method === "DELETE")).toEqual([]);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: "sub_a" }));
      // B is paid, its own event lost: the backstop starts the plan on it, and A, still unpaid, goes.
      harness.net.subscriptions.set("sub_b", paidCheckout);
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_b" }));
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => call.url.split("/").pop())).toEqual(["sub_a"]);
    }],
    ["a Checkout's webhook beside an old subscription cancels it; a failed cancel tells the owner once and the backstop's next look cancels it", async () => {
      Object.assign(harness.env, { RESEND_API_KEY: "re_test", CLOUD_ALERT_EMAIL: "owner@example.test" });
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", stripe_status: null });
      harness.net.subscriptions.set("sub_old", { ...paidRenewal, latest_invoice: { ...paidRenewal.latest_invoice, status: "open" } });
      harness.net.subscriptions.set("sub_1", paidCheckout);
      harness.net.once.push({ match: /DELETE .*\/subscriptions\/sub_old$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      expect((await webhook(checkoutEvent)).status).toBe(200);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
      const alerts = () => harness.net.calls.filter((call) => call.url.includes("resend") && call.body?.subject === "DAEX Cloud old subscription left live beside a new plan");
      expect(alerts()).toHaveLength(1);
      expect(harness.row("select checkout_at from cloud_stripe_backstop where user_id = ?", OWNER).checkout_at).toBe(NOW);
      await backstop(clock + HOUR);
      expect(harness.net.subscriptions.get("sub_old")?.status).toBe("canceled");
      expect(alerts()).toHaveLength(1);
    }],
    ["an old subscription whose cancel keeps failing is tried for three days from the first failure, then given up with one report", async () => {
      seedAccount(harness, OWNER, { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_old", stripe_status: null });
      harness.net.subscriptions.set("sub_old", { ...paidRenewal, status: "past_due", latest_invoice: { ...paidRenewal.latest_invoice, status: "open" } });
      harness.net.subscriptions.set("sub_1", paidCheckout);
      let tried = 0;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method !== "DELETE" || !/\/subscriptions\/sub_old$/.test(String(input))) return harness.net.fetchStub(input, init);
        tried += 1;
        return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
      });
      const logged = vi.spyOn(console, "log");
      expect((await webhook(checkoutEvent)).status).toBe(200);
      const tries = () => tried;
      const triedBy = new Map<number, number>();
      for (let hour = 1; hour <= 6 * 24; hour += 1) {
        await backstop(NOW + hour * HOUR);
        triedBy.set(hour, tries());
      }
      // Tried again within the three days (past due: a dunning retry could still bill it), never after them.
      expect(triedBy.get(72)!).toBeGreaterThan(2);
      expect(triedBy.get(6 * 24)).toBe(triedBy.get(72));
      const gaveUp = logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Row).filter((line) => line.kind === "cloud.replaced_subscription_gave_up");
      expect(gaveUp).toHaveLength(1);
    }],
    ["two lost Checkouts: the first starts the plan, the second is cancelled as a duplicate", async () => {
      lostCheckout();
      harness.net.subscriptions.set("sub_2", { ...paidCheckout });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => call.url.split("/").pop())).toEqual(["sub_2"]);
    }],
    ["a failure after the read backs off too, and the account is read again only then", async () => {
      lostCheckout();
      harness.net.once.push({ match: /GET .*\/subscriptions\/sub_1$/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      await backstop();
      expect(plan().plan).toBe("free");
      expect(harness.row("select failures, next_check_at from cloud_stripe_backstop where user_id = ?", OWNER)).toEqual({ failures: 1, next_check_at: clock + HOUR });
      await backstop(clock + 45 * MINUTE);
      expect(stripeReads()).toBe(1);
      await backstop(clock + HOUR);
      expect(plan()).toEqual(expect.objectContaining({ plan: "paid", stripe_subscription_id: "sub_1" }));
    }],
    ["an account deleted as the run takes it gets no row back and is never read", async () => {
      lostCheckout();
      landBefore(/insert into cloud_stripe_backstop/, async () => {
        harness.exec("update cloud_accounts set deleted_at = ? where user_id = ?", NOW, OWNER);
        harness.exec("delete from cloud_stripe_backstop where user_id = ?", OWNER);
      });
      await backstop();
      expect(harness.rows("select user_id from cloud_stripe_backstop")).toEqual([]);
      expect(stripeReads()).toBe(0);
    }],
    ["an account deleted after the run's read gets nothing applied", async () => {
      lostCheckout();
      harness.net.after.push({ match: /GET .*\/subscriptions\?customer=/, run: () => { harness.exec("update cloud_accounts set deleted_at = ? where user_id = ?", NOW, OWNER); } });
      await backstop();
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
    }],
    ["a Checkout that finishes after the account was deleted is cancelled and starts nothing", async () => {
      lostCheckout();
      harness.exec("update cloud_accounts set deleted_at = ? where user_id = ?", NOW, OWNER);
      expect((await webhook(checkoutEvent)).status).toBe(200);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\/sub_1$/)).toHaveLength(1);
      expect(plan()).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
    }],
    ["a change in Stripe after the run's check is what it applies, never the run's older read", async () => {
      Object.assign(harness.env, { STRIPE_PRO_PRICE_ID: "price_pro" });
      overduePeriod(paidRenewal);
      // The person moves to Pro after the run checked the account, and that event lands before the run's next step.
      let landed = false;
      const upgrade = async () => {
        if (landed) return;
        landed = true;
        harness.net.subscriptions.set("sub_1", { ...paidRenewal, items: { data: [{ ...activeSubscription.items.data[0]!, price: { id: "price_pro" } }] } });
        clock += 1000;
        expect((await webhook({ id: "evt_upgrade", type: "customer.subscription.updated", data: { object: { id: "sub_1" } } })).status).toBe(200);
      };
      // Its next step: a read of the subscription, or else its write.
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET") === "GET" && /\/subscriptions\/sub_1$/.test(String(input))) await upgrade();
        return harness.net.fetchStub(input, init);
      });
      landBefore(/update cloud_accounts set plan = \?, included_milli/, upgrade);
      await backstop(NOW);
      expect(landed).toBe(true);
      expect(harness.row("select paid_plan, included_milli, used_milli, period_start from cloud_accounts where user_id = ?", OWNER)).toEqual({ paid_plan: "pro", included_milli: 600_000, used_milli: 0, period_start: NEXT_PERIOD_S * 1000 });
    }],
    ["two runs at once read Stripe once", async () => {
      overduePeriod(paidRenewal);
      await Promise.all([backstop(), backstop()]);
      expect(stripeReads()).toBe(1);
      expect(plan()).toEqual(expect.objectContaining({ used_milli: 0, period_start: NEXT_PERIOD_S * 1000 }));
    }],
    ["an account the test tool has acting as a plan, and a paid plan with no Stripe subscription, are never read", async () => {
      overduePeriod({ ...activeSubscription, status: "canceled" }, { test_plan: "max", test_until: NOW + DAY });
      seedAccount(harness, OTHER, { plan: "paid", period_end: NOW - 2 * HOUR, stripe_customer_id: "cus_2" });
      await backstop();
      expect(stripeReads()).toBe(0);
      expect(plan().plan).toBe("paid");
    }],
  ])("Stripe backstop: %s", async (_label, run) => {
    await run();
  });

  it.each<[string, () => Promise<void>]>([
    ["a create the provider timed out on keeps its slot, and the tick adopts the computer", async () => {
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
      const response = await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-create" } });
      expect(response.status).toBe(504);
      const pending = harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%'");
      expect(pending).toHaveLength(1);

      provide(harness, "lateid123456", "running", { ade_request_id: "req-create" });
      await harness.tick();
      expect(harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%'")).toEqual([]);
      expect(computer(harness, "lateid123456")).toEqual(expect.objectContaining({ user_id: OWNER, status: "running", awake_since: NOW, request_id: "req-create" }));
    }],
    ["a request tag is one account's: another can't take it or see that computer", async () => {
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
      const body = { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-mine" } };
      expect((await harness.send(OWNER, "POST", "/cloud/instances", body)).status).toBe(504);
      provide(harness, "mineid123456", "running", { ade_request_id: "req-mine" });

      expect((await harness.send(OTHER, "POST", "/cloud/instances", body)).status).toBe(400);
      const list = await (await harness.send(OTHER, "GET", "/cloud/instances")).json() as { data: unknown[] };
      expect(list.data).toEqual([]);
      expect(harness.rows("select user_id from cloud_computers where instance_id like 'pending:%'")).toEqual([{ user_id: OWNER }]);
    }],
    // The computer list's few-second copy (`instanceListCache.ts`) never answers a list this server didn't read.
    ...([
      ["another environment's server wrote the list first", () => {
        harness.env.CLOUD_ENVIRONMENT = "production";
        harness.net.instances.delete(INSTANCE);
      }, () => {
        provide(harness);
        harness.env.CLOUD_ENVIRONMENT = "development";
      }, [INSTANCE]],
      ["a Mac was adopted after the list was kept", () => {
        Object.assign(harness.env, { NOMAC_API_KEY: "nmk_test", MAC_COMPUTERS: "all" });
      }, () => {
        // An adoption keeps the row's old times, so the read after it is not a fresh one.
        seedComputer(harness, {
          instance_id: "mac0123456789abcdef0123456789abcdef", provider: "nomac", os: "mac", type: "mac", status: "stopped", status_changed_at: NOW - HOUR,
          awake_since: null, mac_state: "stopped", mac_session_id: "ses_mac", machine_key: "mk-mac",
        });
      }, [INSTANCE, "mac0123456789abcdef0123456789abcdef"]],
      ["the provider answered a list without its data", () => {
        harness.net.once.push({ match: /GET .*\/instances$/, reply: harness.net.reply({}) });
      }, () => {}, [INSTANCE]],
      // A provider whose key is missing while the account has computers of its kind: a failed read, never an empty part.
      ["the Linux provider's key is missing while the account has a Linux computer", () => {
        Object.assign(harness.env, { NOMAC_API_KEY: "nmk_test", MAC_COMPUTERS: "all", AGENT37_API_KEY: undefined });
      }, () => {}, 503],
      ["the Mac provider's key is missing while the account has a Mac", () => {
        seedComputer(harness, {
          instance_id: "mac0123456789abcdef0123456789abcdef", provider: "nomac", os: "mac", type: "mac", status: "stopped", status_changed_at: NOW - HOUR,
          awake_since: null, mac_state: "stopped", machine_key: "mk-mac",
        });
      }, async () => {
        // The tick neither takes the Mac for gone (Agent 37 answers 404 for its id) nor closes its row.
        await harness.tick();
        expect(computer(harness, "mac0123456789abcdef0123456789abcdef").deleted_at).toBeNull();
      }, 503],
    ] as Array<[string, () => void, () => void | Promise<void>, string[] | number]>).map(([label, before, between, listed]): [string, () => Promise<void>] => [
      `the computer list is never an earlier answer this server can't stand by: ${label}`, async () => {
        shareCaches();
        seedComputer(harness, { status_changed_at: NOW - HOUR });
        provide(harness);
        before();
        const ids = async () => {
          const answer = await harness.send(OWNER, "GET", "/cloud/instances");
          return answer.ok ? ((await answer.json()) as { data: Array<{ id: string }> }).data.map((entry) => entry.id).sort() : answer.status;
        };
        await ids();
        await between();
        expect(await ids()).toEqual(listed);
      },
    ]),
    ["a copy the provider timed out on keeps its slot", async () => {
      seedComputer(harness);
      provide(harness);
      harness.net.once.push({ match: /POST .*\/fork$/, reply: new Error("connection reset") });
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/fork`, { metadata: { ade_request_id: "req-copy" } })).status).toBe(502);
      expect(harness.rows("select request_id from cloud_computers where instance_id like 'pending:%'")).toEqual([expect.objectContaining({ request_id: "req-copy" })]);
    }],
    // An older desktop put the person's saved keys and Claude token in a new
    // computer's env; the host keeps that env in plain text for the computer's life.
    ["a create keeps only the client's ADE version in the new computer's env, never a sign-in or a launch's join", async () => {
      const response = await harness.send(OWNER, "POST", "/cloud/instances", {
        type: "default",
        resources: { cpu: 2, memory: 4 },
        env: {
          ADE_MIN_VERSION: "1.4.2-beta.3",
          OPENAI_API_KEY: "fixture-openai-value",
          CLAUDE_CODE_OAUTH_TOKEN: "fixture-claude-value",
          OPENROUTER_API_KEY: "fixture-openrouter-value",
          ADE_LAUNCH_ID: "forged-launch",
          ADE_LAUNCH_JOIN: "forged-join",
        },
      });
      expect(response.status).toBe(201);
      expect(providerCalls(harness, /POST .*\/instances$/)[0]?.body?.env).toEqual({ ADE_MIN_VERSION: "1.4.2-beta.3" });
      // A version-named variable that is not a version is dropped too: the entrypoint passes it to an install.
      await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, env: { ADE_MIN_VERSION: "1.0.0; curl x" } });
      expect(providerCalls(harness, /POST .*\/instances$/)[1]?.body).not.toHaveProperty("env");
    }],
    ["a provider that refuses ADE's key is ADE's problem, and leaves nothing behind", async () => {
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "invalid_api_key" } }, 401) });
      const response = await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 } });
      expect(response.status).toBe(502);
      expect((await response.json() as { error: { code: string } }).error.code).toBe("invalid_api_key");
      expect(harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%'")).toEqual([]);
    }],
    ["a move gets the source computer's disk, and goes at the free plan's computer limit (its computer replaces the old one)", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', included_milli = 500000 where user_id = ?", OWNER);
      seedComputer(harness, { disk_gb: 12 });
      provide(harness);
      const moved = await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, moveFromInstanceId: INSTANCE });
      expect(moved.status).toBe(201);
      expect(providerCalls(harness, /POST .*\/instances$/)[0]?.body?.resources).toEqual({ cpu: 2, memory: 4, disk: 12 });

      // That move failed (its new computer is gone); another computer holds 4 GB.
      harness.exec("update cloud_computers set deleted_at = ? where instance_id = 'madenew12345'", NOW);
      seedComputer(harness, { instance_id: SECOND, disk_gb: 4 });
      harness.exec("update cloud_accounts set plan = 'free' where user_id = ?", OWNER);
      const atLimit = await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, moveFromInstanceId: INSTANCE });
      expect(atLimit.status).toBe(201);
      expect(providerCalls(harness, /POST .*\/instances$/)[1]?.body?.resources).toEqual({ cpu: 2, memory: 4, disk: 12 });
    }],
    ["a copy can't shrink a disk", async () => {
      seedComputer(harness, { disk_gb: 8 });
      provide(harness);
      const refused = await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/fork`, { resources: { cpu: 2, memory: 4, disk: 4 } });
      expect(refused.status).toBe(400);
      expect(providerCalls(harness, /\/fork$/)).toEqual([]);
      expect(harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%'")).toEqual([]);
    }],
    ["a request id already on a computer can't stop the tick or adopt that computer", async () => {
      seedComputer(harness, { request_id: "req-dup" });
      seedComputer(harness, { instance_id: SECOND, status: "running" });
      seedComputer(harness, { instance_id: "pending:dup", request_id: "req-dup", status: "provisioning", awake_since: null, created_at: NOW });
      provide(harness, INSTANCE, "running", { ade_request_id: "req-dup" });
      provide(harness, SECOND, "sleeping");

      await harness.tick();

      // The rest of the tick still ran.
      expect(computer(harness, SECOND).status).toBe("sleeping");
      expect(computer(harness, "pending:dup").status).toBe("provisioning");
      expect(computer(harness).user_id).toBe(OWNER);

      clock += 16 * 60_000;
      await harness.tick();
      expect(harness.rows("select instance_id from cloud_computers where instance_id = 'pending:dup'")).toEqual([]);
    }],
    ["a sleeping computer that just woke isn't put back to sleep", async () => {
      seedComputer(harness, { status: "sleeping", awake_since: null, machine_key: "key-a", last_awake_at: NOW - 2 * DAY });
      harness.insert("machines", { user_id: OWNER, machine_key: "key-a", last_seen_at: NOW - DAY });
      provide(harness, INSTANCE, "running");
      await harness.tick();
      expect(providerCalls(harness, /POST .*\/sleep$/)).toEqual([]);
      expect(computer(harness).awake_since).toBe(NOW);
    }],
    ["a deleted account loses its plan, computers, machine list and saved chats even with analytics off", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
      seedComputer(harness);
      // The account's own desktop, a removed one, and the computer's logs and daily usage.
      harness.insert("machines", { user_id: OWNER, machine_key: "key-desk", name: "Studio", reachable_endpoints: "[\"10.0.0.2\"]", last_seen_at: NOW - DAY });
      harness.insert("revoked_machines", { user_id: OWNER, machine_key: "key-old", device_id: "dev-old", revoked_at: NOW - DAY });
      harness.insert("cloud_power_log", { instance_id: INSTANCE, user_id: OWNER, action: "wake", reason: "user", created_at: NOW - HOUR });
      harness.insert("cloud_computer_days", { instance_id: INSTANCE, day: "2026-01-01", user_id: OWNER, multiplier_milli: 1000, metered_ms: HOUR });
      harness.insert("cloud_disk_days", { user_id: OWNER, day: "2026-01-01", peak_gb: 20, plan_gb: 20 });
      harness.insert("cloud_linear_orgs", { user_id: OWNER, scope: "repo:github.com/acme/widgets", org_id: "org-own", checked_at: NOW - DAY });
      provide(harness);
      harness.insert("cloud_user_keys", { user_id: OWNER, sealed_key: "v1.x.y", created_at: NOW });
      harness.insert("cloud_stripe_backstop", { user_id: OWNER, checkout_at: NOW - DAY, next_check_at: NOW, failures: 0 });
      // Its status menu's facts carry no user id: they go with the computer.
      harness.insert("cloud_instance_events", { delivery_id: "evt_1", instance_id: INSTANCE, status: "running", at: NOW - DAY, received_at: NOW - DAY });
      harness.insert("cloud_computer_activity", { instance_id: INSTANCE, busy: 0, running_agents: 0, reported_at: NOW - DAY });
      harness.net.subscriptions.set("sub_1", activeSubscription);
      // One its Checkout made and the account never heard of, and one that ended long ago.
      harness.net.subscriptions.set("sub_unseen", { ...activeSubscription });
      harness.net.subscriptions.set("sub_ended", { ...activeSubscription, status: "canceled" });
      // Its own on a price no plan uses now (an old plan's) goes too.
      harness.net.subscriptions.set("sub_old_price", { ...activeSubscription, items: { data: [{ price: { id: "price_old" } }] } });
      // Never cancelled: another account's on the same customer; one that names nobody goes to the owner by email.
      harness.net.subscriptions.set("sub_other_account", { ...activeSubscription, metadata: { ade_user_id: OTHER } });
      harness.net.subscriptions.set("sub_unnamed", { ...activeSubscription, metadata: {}, items: { data: [{ price: { id: "price_other" } }] } });
      const response = await deleteAccountOverClerk();

      expect(response.status).toBe(200);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => call.url.split("/").pop()).sort()).toEqual(["sub_1", "sub_old_price", "sub_unseen"]);
      const unnamed = harness.net.calls.filter((call) => call.url.includes("resend") && call.body?.subject === "DAEX Cloud deleted account's customer holds an unknown subscription");
      expect(unnamed.map((call) => String(call.body?.text).includes("sub_unnamed"))).toEqual([true]);
      expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(1);
      expect(harness.row("select plan, stripe_subscription_id from cloud_accounts where user_id = ?", OWNER)).toEqual(expect.objectContaining({ plan: "free", stripe_subscription_id: null }));
      expect(computer(harness).deleted_at).toBe(NOW);
      expect(harness.rows("select user_id from cloud_user_keys where user_id = ?", OWNER)).toEqual([]);
      expect([...harness.rows("select instance_id from cloud_instance_events"), ...harness.rows("select instance_id from cloud_computer_activity")]).toEqual([]);
      // No table names the account any more, except its row marked deleted (a create
      // still running must find it). The usage and cost stay, under the hash, unnamed.
      const tables = harness.rows("select name from sqlite_master where type = 'table' and name not like 'sqlite_%'") as Array<{ name: string }>;
      // The list of deletions to run again keeps the ID too, for a day (`accountErasure.ts`).
      expect(tables.filter(({ name }) => harness.rows(`select * from "${name}"`).some((row) => Object.values(row).includes(OWNER))).map(({ name }) => name).sort())
        .toEqual(["account_erasures", "cloud_accounts"]);
      const hashed = expect.stringMatching(/^deleted:[0-9a-f]{64}$/);
      expect(harness.rows("select user_id, name, machine_key from cloud_computers")).toEqual([{ user_id: hashed, name: null, machine_key: null }]);
      expect(harness.rows("select user_id, metered_ms from cloud_computer_days")).toEqual([{ user_id: hashed, metered_ms: HOUR }]);
      expect(harness.rows("select user_id, peak_gb from cloud_disk_days")).toEqual([{ user_id: hashed, peak_gb: 20 }]);
      // Its vault and settings live in the push relay's D1, so the relay is asked to remove them.
      expect(harness.relayCalls).toEqual([
        { method: "DELETE", url: `https://relay.test/directory/accounts/${OWNER}`, directoryAuth: "directory-secret" },
      ]);
    }],
    ["a Stripe that fails or no longer has the customer never keeps a deleted account's data or computers", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', stripe_customer_id = 'cus_gone', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
      seedComputer(harness);
      provide(harness);
      harness.net.subscriptions.set("sub_1", { ...activeSubscription, customer: "cus_gone" });
      // Stripe down: everything else goes, and only the billing step fails, to run again.
      const stripeDown = () => harness.net.once.push({ match: /GET .*\/subscriptions\?customer=cus_gone/, reply: harness.net.reply({ error: { message: "boom" } }, 500) });
      stripeDown();
      const first = await deleteAccountOverClerk();
      expect(first.status).toBe(502);
      expect(await first.json()).toEqual({ error: "cloud_billing_cancel_failed" });
      expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(1);
      expect(harness.relayCalls).toHaveLength(1);
      expect(harness.row("select stripe_subscription_id from cloud_accounts where user_id = ?", OWNER).stripe_subscription_id).toBe("sub_1");
      // The owner hears of it by email at the first failure, once for the account however many runs fail.
      const ownerEmails = (subject: string) => harness.net.calls.filter((call) => call.url.includes("resend") && call.body?.subject === subject);
      stripeDown();
      expect((await deleteAccountOverClerk()).status).toBe(502);
      expect(ownerEmails("DAEX Cloud deleted account may still be billed")).toHaveLength(1);
      // Still failing when the deletion gives up, the relay too: the report names both steps, and the owner is told again.
      const logged = vi.spyOn(console, "log");
      stripeDown();
      const relayDown = { fetch: async () => new Response("down", { status: 503 }) };
      clock = NOW + 8 * DAY;
      harness.exec("update account_erasures set next_run_at = ? where user_id = ?", clock, OWNER);
      await runAccountErasureRepeats({ ...clerkDeletionEnv(), ACTIVITY_RELAY: relayDown }, clock);
      const gaveUp = logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Row).find((line) => line.kind === "account.erasure_gave_up");
      expect(gaveUp?.error).toBe("cloud_delete_failed,cloud_billing_cancel_failed");
      expect(ownerEmails("DAEX Cloud deleted account still billed")).toHaveLength(1);
      expect(harness.rows("select user_id from account_erasures")).toEqual([]);
      clock = NOW;
      // A customer Stripe no longer has holds nothing more: its known subscription still ends.
      harness.net.once.push({ match: /GET .*\/subscriptions\?customer=cus_gone/, reply: harness.net.reply({ error: { message: "No such customer: 'cus_gone'" } }, 400) });
      expect((await deleteAccountOverClerk()).status).toBe(200);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\/sub_1$/)).toHaveLength(1);
      expect(harness.row("select plan, stripe_subscription_id from cloud_accounts where user_id = ?", OWNER)).toEqual({ plan: "free", stripe_subscription_id: null });
    }],
    ["a block cancels a plan subscription the account never recorded, and only its own", async () => {
      harness.exec("update cloud_accounts set stripe_customer_id = 'cus_1' where user_id = ?", OWNER);
      harness.net.subscriptions.set("sub_unseen", { ...activeSubscription });
      harness.net.subscriptions.set("sub_other_product", { ...activeSubscription, items: { data: [{ price: { id: "price_other" } }] } });
      const summary = await blockAccount(harness.env, null, OWNER, "test", NOW);
      expect(summary.subscriptionCancelled).toBe(true);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//).map((call) => call.url.split("/").pop())).toEqual(["sub_unseen"]);
    }],
    ["a recorded subscription that isn't the account's own is never cancelled for it, by a block or a deletion", async () => {
      // Recorded, on the account's customer, but it names another account.
      harness.exec("update cloud_accounts set plan = 'paid', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_theirs', stripe_status = 'active' where user_id = ?", OWNER);
      harness.net.subscriptions.set("sub_theirs", { ...activeSubscription, metadata: { ade_user_id: OTHER } });
      expect((await blockAccount(harness.env, null, OWNER, "test", NOW)).subscriptionCancelled).toBe(false);
      // Recorded, naming no account, on another customer.
      harness.exec("update cloud_accounts set stripe_subscription_id = 'sub_elsewhere' where user_id = ?", OWNER);
      harness.net.subscriptions.set("sub_elsewhere", { ...activeSubscription, customer: "cus_2", metadata: {} });
      expect((await deleteAccountOverClerk()).status).toBe(200);
      expect(providerCalls(harness, /DELETE .*\/subscriptions\//)).toEqual([]);
      expect(harness.row("select stripe_subscription_id from cloud_accounts where user_id = ?", OWNER).stripe_subscription_id).toBeNull();
    }],
    ["what a computer still signed in writes after the deletion goes on the next run, and the account leaves the list after the last", async () => {
      expect((await deleteAccountOverClerk()).status).toBe(200);
      const relayPurges = () => harness.relayCalls.filter((call) => call.method === "DELETE").length;
      expect(relayPurges()).toBe(1);
      // Its token is still valid, but its heartbeat cannot register the machine again,
      // even as a re-pair: the deletion also took the machine's revocation.
      for (const body of [registerBody("key-desk"), { ...registerBody("key-desk"), pairing: true }]) {
        const heartbeat = await handleDirectoryRequest(directoryRequest("POST", "/account/machines/register", tokens[OWNER], body), harness.env as unknown as DirectoryEnv);
        expect(heartbeat.status).toBe(403);
        expect(await heartbeat.json()).toMatchObject({ code: "machine_revoked", revokedAt: NOW });
      }
      expect(harness.rows("select machine_key from machines")).toEqual([]);
      // A write that started before the deletion still lands.
      harness.insert("machines", { user_id: OWNER, machine_key: "key-desk", name: "Studio", last_seen_at: NOW + 60_000 });
      const run = async (at: number) => { clock = NOW + at; await runAccountErasureRepeats(clerkDeletionEnv(), clock); };

      await run(14 * 60_000);
      expect(harness.rows("select machine_key from machines")).toEqual([{ machine_key: "key-desk" }]);
      await run(15 * 60_000);
      expect(harness.rows("select machine_key from machines")).toEqual([]);
      // The push relay is purged again too, for what the same token wrote there.
      expect(relayPurges()).toBe(2);
      for (const at of [75 * 60_000, 3 * HOUR]) await run(at);
      expect(harness.rows("select runs from account_erasures where user_id = ?", OWNER)).toEqual([{ runs: 3 }]);
      await run(DAY);
      expect(harness.rows("select user_id from account_erasures")).toEqual([]);
      expect(relayPurges()).toBe(5);
    }],
    ["deleting your own account in the app removes its data within a minute with no webhook from Clerk; a delete Clerk refuses records and removes nothing", async () => {
      seedComputer(harness);
      harness.insert("machines", { user_id: OWNER, machine_key: "key-desk", name: "Studio", last_seen_at: NOW - DAY });
      const env = { ...(harness.env as unknown as AccountSelfDeleteEnv), CLERK_SECRET_KEY: "sk_test_clerk" };
      const selfDelete = (clerkStatus: number) => handleAccountSelfDeleteRequest(
        directoryRequest("POST", "/account/delete", tokens[OWNER], { confirm: "delete" }),
        env,
        (async () => new Response(null, { status: clerkStatus })) as unknown as typeof fetch,
      );
      const cron = async (at: number) => { clock = NOW + at; await runAccountErasureRepeats(clerkDeletionEnv(), clock); };

      expect((await selfDelete(503)).status).toBe(502);
      await cron(60_000);
      expect(harness.rows("select user_id from account_erasures")).toEqual([]);
      expect(harness.rows("select machine_key from machines")).toEqual([{ machine_key: "key-desk" }]);
      expect(computer(harness).deleted_at).toBeNull();

      clock = NOW;
      expect((await selfDelete(200)).status).toBe(200);
      await cron(60_000);
      expect(harness.rows("select machine_key from machines")).toEqual([]);
      expect(computer(harness).deleted_at).toBe(NOW + 60_000);
      // That first run was the deletion itself: the repeats keep the webhook's times, the first 15 minutes after.
      expect(harness.rows("select runs, next_run_at from account_erasures where user_id = ?", OWNER)).toEqual([{ runs: 0, next_run_at: NOW + 15 * 60_000 }]);
      // A late webhook keeps that record and runs the same steps again.
      expect((await deleteAccountOverClerk()).status).toBe(200);
      expect(harness.rows("select runs, next_run_at from account_erasures where user_id = ?", OWNER)).toEqual([{ runs: 0, next_run_at: NOW + 15 * 60_000 }]);
    }],
    ["the webhook relay reads the deleted accounts with the shared secret and nothing else", async () => {
      expect((await deleteAccountOverClerk()).status).toBe(200);
      const list = (headers: Record<string, string>) => harness.send(OTHER, "GET", "/cloud/internal/deleted-accounts", undefined, headers);
      expect((await list({ "x-ade-event-wake-secret": "wake-secret" })).status).toBe(503);
      (harness.env as CloudEnv & { CLOUD_EVENT_WAKE_SECRET?: string }).CLOUD_EVENT_WAKE_SECRET = "wake-secret";
      expect((await list({})).status).toBe(404);
      expect((await list({ "x-ade-event-wake-secret": "wrong-secret" })).status).toBe(404);
      const listed = await list({ "x-ade-event-wake-secret": "wake-secret" });
      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({ accounts: [{ userId: OWNER, deletedAt: NOW }] });
    }],
    ["an account deleted while its create runs still loses the computer it was making", async () => {
      harness.net.after.push({ match: /POST .*\/instances$/, run: async () => { expect((await deleteAccountOverClerk()).status).toBe(200); } });
      expect((await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-gone" } })).status).toBe(201);

      await harness.tick();

      expect(providerCalls(harness, /DELETE .*\/instances\/madenew12345$/)).toHaveLength(1);
      // The cron's delete clears it as the webhook's would: no log, and the row under the hash.
      expect(harness.rows("select instance_id from cloud_delete_log")).toEqual([]);
      expect(harness.rows("select user_id, deleted_at is not null as deleted from cloud_computers where instance_id = 'madenew12345'"))
        .toEqual([{ user_id: expect.stringMatching(/^deleted:[0-9a-f]{64}$/), deleted: 1 }]);
    }],
    ["a grow whose answer was lost goes to the provider again on retry", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', included_milli = 500000 where user_id = ?", OWNER);
      seedComputer(harness, { status: "sleeping", awake_since: null });
      provide(harness, INSTANCE, "sleeping");
      harness.net.once.push({ match: /POST .*\/resize$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 2, memory: 4, disk: 8 })).status).toBe(504);

      // The first try woke it (the provider resizes only an awake computer), so the retry says it's idle.
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 2, memory: 4, disk: 8, computerIdle: true })).status).toBe(200);

      expect(providerCalls(harness, /POST .*\/resize$/).map((call) => call.body?.disk)).toEqual([8, 8]);
      expect(computer(harness).disk_gb).toBe(8);
    }],
    ["a grow that never happened gives its room in the shared disk back", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', included_milli = 500000 where user_id = ?", OWNER);
      seedComputer(harness, { status: "sleeping", awake_since: null });
      provide(harness, INSTANCE, "sleeping");
      harness.net.once.push({ match: /POST .*\/resize$/, reply: new Error("connection reset") });
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 2, memory: 4, disk: 8 })).status).toBe(502);
      expect(computer(harness).disk_gb).toBe(8);

      // The provider's size can lag a grow that is still landing, so nothing is released yet.
      await harness.tick();
      expect(computer(harness).disk_gb).toBe(8);

      harness.exec("update cloud_computers set disk_reserved_at = ? where instance_id = ?", NOW - 11 * 60_000, INSTANCE);
      await harness.tick();

      expect(computer(harness).disk_gb).toBe(4);
    }],
    ["one account's failure doesn't cost another account its stop at 0 hours", async () => {
      seedAccount(harness, OTHER, { used_milli: 100_000 });
      harness.exec("update cloud_accounts set used_milli = 100000 where user_id = ?", OWNER);
      seedComputer(harness, { awake_since: NOW - 60_000 });
      seedComputer(harness, { instance_id: SECOND, user_id: OTHER, awake_since: NOW - 60_000 });
      provide(harness);
      provide(harness, SECOND);
      harness.injectFault((sql, params) => /set warned_zero_at/.test(sql) && params.includes(OWNER));

      await harness.tick();

      expect(computer(harness, SECOND).status).toBe("stopped");
      expect(computer(harness).status).toBe("running");
    }],
  ])("%s", async (_label, run) => {
    seedAccount(harness, OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    await run();
  });

  // Two servers can hold one provider key (a test on the development server):
  // the provider's list then holds both servers' computers, and a match by
  // request tag must never adopt the other's, which this server would then
  // sleep, stop or delete. A computer made before the tag is production's.
  const ENVIRONMENT_CASES = [
    ["another server's computer, on production", undefined, "development", false],
    ["an untagged computer, on production", undefined, undefined, true],
    ["an untagged computer, on the development server", "development", undefined, false],
    ["its own computer, on the development server", "development", "development", true],
  ] as const;
  const ADOPTERS: Array<[string, (body: Record<string, unknown>) => Promise<unknown>]> = [
    ["the tick", () => harness.tick()],
    ["a repeated create", (body) => harness.send(OWNER, "POST", "/cloud/instances", body)],
    ["the computer list", () => harness.send(OWNER, "GET", "/cloud/instances")],
  ];
  it.each(ADOPTERS.flatMap(([path, adopt]) => ENVIRONMENT_CASES.map(([label, server, tag, adopted]) => [path, label, server, tag, adopted, adopt] as const)))(
    "%s adopts by request tag only this server's computers: %s",
    async (_path, _label, server, tag, adopted, adopt) => {
      seedAccount(harness, OWNER);
      harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
      harness.env.CLOUD_ENVIRONMENT = server;
      // The client's own `ade_env` never reaches the provider: the tag is the server's.
      const body = { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-env", ade_env: "spoofed" } };
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
      expect((await harness.send(OWNER, "POST", "/cloud/instances", body)).status).toBe(504);
      expect(providerCalls(harness, /POST .*\/instances$/)[0]?.body?.metadata).toEqual(expect.objectContaining({ ade_request_id: "req-env", ade_env: server ?? "production" }));

      provide(harness, "envid1234567", "running", { ade_request_id: "req-env", ...(tag ? { ade_env: tag } : {}) });
      await adopt(body);

      expect(harness.rows("select user_id from cloud_computers where instance_id = 'envid1234567'")).toEqual(adopted ? [{ user_id: OWNER }] : []);
      expect(harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%'")).toHaveLength(adopted ? 0 : 1);
    },
  );

  // Money: extra disk, plan changes and the owner's limit (docs/features/ade-cloud/README.md, "Plans, credits and sizes").
  const MONEY_ENV = { STRIPE_PRO_PRICE_ID: "price_pro" };
  /** Each plan's own extra-hours price (Cloud 7); `price_extra` stays the first, graduated one older subscriptions hold. */
  const EXTRA_PRICES = { STRIPE_MAX_PRICE_ID: "price_max", STRIPE_EXTRA_HOURS_PLUS_PRICE_ID: "price_extra_plus", STRIPE_EXTRA_HOURS_PRO_PRICE_ID: "price_extra_pro", STRIPE_EXTRA_HOURS_MAX_PRICE_ID: "price_extra_max" };
  const plusAccount = { plan: "paid", paid_plan: "plus", included_milli: 300_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" };
  const proAccount = { ...plusAccount, paid_plan: "pro", included_milli: 1_600_000 };
  const DAY_ONE = "2026-11-09";
  const errorOf = async (response: Response) => ((await response.json()) as { error?: { code?: string; reason?: string; lanes?: Array<{ laneName: string; diskGb: number }> } }).error ?? null;
  const accountRow = () => harness.row("select plan, paid_plan, paid_plan_next, included_milli from cloud_accounts where user_id = ?", OWNER);

  /** Stopped computers holding `disks` GB, each the same size at the provider. */
  function seedStopped(disks: number[], size: { type: string; cpu: number; memory: number } = { type: "default", cpu: 2, memory: 4 }): void {
    disks.forEach((disk, index) => {
      const id = [INSTANCE, SECOND][index] ?? `stopped${String(index).padStart(5, "0")}`;
      seedComputer(harness, { instance_id: id, type: size.type, cpu: size.cpu, memory_gb: size.memory, disk_gb: disk, status: "stopped", awake_since: null, last_awake_at: NOW - 2 * DAY });
      const instance = provide(harness, id, "stopped");
      instance.type = size.type;
      instance.resources = { cpu: size.cpu, memory: size.memory, disk };
    });
  }

  const XLARGE = { type: "vm", cpu: 4, memory: 16 };
  // No account-wide disk (Pricing v2): a grow passes inside its size's own disk, whatever the
  // account's other computers hold, and is refused past it.
  it.each<[string, Row, { type: string; cpu: number; memory: number }, number, number, number, string | null]>([
    ["a grow inside the size's disk passes beside another computer's disk", plusAccount, XLARGE, 28, 100, 200, null],
    ["a grow past the size's disk is refused", plusAccount, XLARGE, 28, 104, 403, "tier_limit"],
    ["a free Small grows to its 12 GB beside another computer's disk", {}, { type: "default", cpu: 2, memory: 4 }, 8, 12, 200, null],
    ["a free Small can't grow past its 12 GB", {}, { type: "default", cpu: 2, memory: 4 }, 8, 16, 403, "tier_limit"],
  ])("disk grow: %s", async (_label, account, size, fromGb, toGb, status, reason) => {
    Object.assign(harness.env, MONEY_ENV);
    seedAccount(harness, OWNER, account);
    seedStopped([fromGb, 12], size);

    const response = await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: size.cpu, memory: size.memory, disk: toGb });

    expect(response.status).toBe(status);
    expect((await errorOf(response))?.reason ?? null).toBe(reason);
    expect(computer(harness).disk_gb).toBe(reason ? fromGb : toGb);
    expect(providerCalls(harness, /POST .*\/resize$/)).toHaveLength(reason ? 0 : 1);
  });

  const planItem = () => ((harness.net.subscriptions.get("sub_1")?.items as { data: Row[] }).data[0]!.price as Row).id;
  const itemCalls = () => providerCalls(harness, /POST .*\/subscription_items\/si_plan$/);
  function seedSubscribed(account: Row, price: string, disks: number[]): void {
    seedAccount(harness, OWNER, account);
    harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: [{ id: "si_plan", price: { id: price } }, { id: "si_extra", price: { id: "price_extra" } }] } });
    seedStopped(disks);
  }
  const checkout = (plan: string) => harness.send(OWNER, "POST", "/cloud/billing/checkout", { plan, knowsMax: true });

  it.each<[string, () => Promise<void>]>([
    ["Pro to Plus above Plus's computers is accepted for the period end, and names what Plus's limits free", async () => {
      seedSubscribed(proAccount, "price_pro", [28, 22, 4, 4]);
      const response = await checkout("plus");
      expect(response.status).toBe(200);
      const body = await response.json() as { change: string; cleanup?: { planId: string; computerCount: number; computerLimit: number; usedGb: number; limitGb: number; computers: unknown[] } };
      expect(body.change).toBe("next_period");
      // Older builds compared disk: they read a limit equal to the disk used, so they never ask for a pick over disk.
      expect(body.cleanup).toEqual(expect.objectContaining({ planId: "plus", computerCount: 4, computerLimit: 3, usedGb: 58, limitGb: 58 }));
      expect(body.cleanup?.computers).toHaveLength(1);
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "pro", paid_plan_next: "plus" }));
    }],
    ["Pro to Plus that fits waits for the period end, and Stay on Pro undoes it uncharged", async () => {
      seedSubscribed(proAccount, "price_pro", [12, 8]);
      expect(await (await checkout("plus")).json()).toEqual({ url: null, change: "next_period" });
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "pro", paid_plan_next: "plus", included_milli: 1_600_000 }));
      expect(planItem()).toBe("price_plan");

      expect((await checkout("pro")).status).toBe(200);
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "pro", paid_plan_next: null, included_milli: 1_600_000 }));
      expect(planItem()).toBe("price_pro");
      expect(itemCalls().map((call) => [call.body?.price, call.body?.proration_behavior, call.body?.payment_behavior ?? null]))
        .toEqual([["price_plan", "none", null], ["price_pro", "none", null]]);
    }],
    ["Pro with a move to Plus waiting, then Max: the item goes back to Pro uncharged, so Max is charged from what was paid", async () => {
      Object.assign(harness.env, EXTRA_PRICES);
      seedSubscribed({ ...proAccount, paid_plan_next: "plus" }, "price_plan", [4]);
      expect((await checkout("max")).status).toBe(200);
      expect(planItem()).toBe("price_max");
      expect(itemCalls().map((call) => [call.body?.price, call.body?.proration_behavior]))
        .toEqual([["price_pro", "none"], ["price_max", "always_invoice"]]);
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "max", paid_plan_next: null }));
    }],
    ["a Max plan isn't changed from a build that doesn't know Max (it reads Max as Plus)", async () => {
      Object.assign(harness.env, EXTRA_PRICES);
      seedSubscribed({ ...proAccount, paid_plan: "max", included_milli: 5_000_000 }, "price_max", [4]);
      const response = await harness.send(OWNER, "POST", "/cloud/billing/checkout", { plan: "pro" });
      expect(response.status).toBe(409);
      expect((await errorOf(response))?.code).toBe("update_needed");
      expect(itemCalls()).toHaveLength(0);
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "max", paid_plan_next: null }));
    }],
    ["Plus to Pro with a declined card leaves the plan, the hours and the item as they were", async () => {
      seedSubscribed(plusAccount, "price_plan", [4]);
      harness.net.once.push({ match: /POST .*\/subscription_items\/si_plan$/, reply: harness.net.reply({ error: { message: "Your card was declined." } }, 402) });
      const response = await checkout("pro");
      expect(response.status).toBe(402);
      expect((await errorOf(response))?.code).toBe("payment_failed");
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "plus", paid_plan_next: null, included_milli: 300_000 }));
      expect(planItem()).toBe("price_plan");
    }],
    ["a Stripe answer whose item isn't on the new price writes nothing", async () => {
      seedSubscribed(plusAccount, "price_plan", [4]);
      harness.net.once.push({ match: /POST .*\/subscription_items\/si_plan$/, reply: harness.net.reply({ id: "si_plan", price: { id: "price_plan" } }) });
      const response = await checkout("pro");
      expect(response.status).toBe(409);
      expect((await errorOf(response))?.code).toBe("plan_change_refused");
      expect(accountRow()).toEqual(expect.objectContaining({ paid_plan: "plus", included_milli: 300_000 }));
      expect(planItem()).toBe("price_plan");
    }],
    ["a grow counts in the day's disk only once the provider made it: refused never, a lost answer from the old size until the tick sees it", async () => {
      seedAccount(harness, OWNER, plusAccount);
      seedStopped([40], XLARGE);
      const grow = () => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 4, memory: 16, disk: 52 });
      const peak = () => harness.row("select peak_gb from cloud_disk_days where user_id = ? and day = ?", OWNER, DAY_ONE).peak_gb;
      harness.net.once.push({ match: /POST .*\/resize$/, reply: harness.net.reply({ error: { code: "invalid_request" } }, 400) });
      expect((await grow()).ok).toBe(false);
      harness.net.once.push({ match: /POST .*\/resize$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
      expect((await grow()).ok).toBe(false);
      await harness.tick();
      expect(peak()).toBe(40);

      // The grow landed and the computer woke: the tick settles it without waiting for it to rest.
      Object.assign(harness.net.instances.get(INSTANCE)!, { status: "running", resources: { cpu: 4, memory: 16, disk: 52 } });
      clock += 60_000;
      await harness.tick();
      expect(computer(harness).disk_reserved_at).toBeNull();
      clock += DAY;
      await harness.tick();
      expect(peak()).toBe(52);
    }],
    ["a move's old computer counts once while the move runs, and again if it outlives the move", async () => {
      seedAccount(harness, OWNER);
      harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
      seedStopped([8]);
      const wakeOld = () => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, {});
      const moveFrom = (id: string) => harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, moveFromInstanceId: id });
      const counted = async () => ((await (await harness.send(OWNER, "GET", "/cloud/account")).json()) as { disk: { usedGb: number }; computers: { total: number } });
      expect((await moveFrom(INSTANCE)).status).toBe(201);
      expect(await counted()).toMatchObject({ disk: { usedGb: 8 }, computers: { total: 1 } });
      expect((await wakeOld()).status).toBe(200);
      // One move at a time: neither the new computer nor the old one starts another while it runs.
      for (const id of ["madenew12345", INSTANCE]) expect((await errorOf(await moveFrom(id)))?.code).toBe("computer_busy");

      clock += 3 * HOUR;
      await harness.tick();
      expect(await counted()).toMatchObject({ disk: { usedGb: 16 }, computers: { total: 2 } });
    }],
    ["the owner's limit reached last month lets a new computer in once the month turns, with no computer left", async () => {
      seedAccount(harness, OWNER, plusAccount);
      harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
      harness.insert("cloud_settings", { key: "owner_cost_limit_usd", value: "10", updated_at: NOW });
      harness.insert("cloud_settings", { key: "cost_mtd_micros", value: "10000000", updated_at: NOW });
      clock = Date.UTC(2026, 11, 1, 3);
      await harness.tick();
      expect((await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 } })).status).toBe(201);
    }],
    ["the owner hears once per $50 the month's cost passes: once on crossing, never inside a step, and with no limit set", async () => {
      await costChecks([[40, 0], [60, 1], [90, 1]]);
      expect(stepEmails()[0]).toContain("$50");
    }],
    ["a jump over several $50 steps sends one email, for the highest below the limit", async () => {
      harness.insert("cloud_settings", { key: "owner_cost_limit_usd", value: "1000", updated_at: NOW });
      await costChecks([[40, 0], [170, 1]]);
      expect(stepEmails()[0]).toContain("$150");
    }],
    ["two owner checks at once send one email for a step", async () => {
      setMonthCost(60);
      clock += 11 * 60_000;
      await Promise.all([harness.tick(), harness.tick()]);
      expect(stepEmails()).toHaveLength(1);
    }],
    ["a step email that fails is sent again by the next check", async () => {
      harness.net.once.push({ match: /POST https:\/\/api\.resend\.com\/emails$/, reply: harness.net.reply({ message: "busy" }, 503) });
      await costChecks([[60, 1], [60, 2]]);
    }],
    ["a new month starts the steps again at $50", async () => {
      await costChecks([[60, 1]]);
      clock = Date.UTC(2026, 11, 1, 12) - 11 * 60_000;
      harness.exec("update cloud_settings set value = '2026-12-01' where key = 'last_daily_day'");
      harness.insert("cloud_computer_days", { instance_id: INSTANCE, day: "2026-12-01", user_id: OWNER, multiplier_milli: 1000, cost_micros: 55_000_000 });
      await costChecks([[null, 2]]);
      expect(stepEmails()[1]).toContain("$50");
    }],
    ["the cap counts free use only: paid use past it sends the step email and no cap email", async () => {
      harness.insert("cloud_settings", { key: "owner_cost_limit_usd", value: "100", updated_at: NOW });
      await costChecks([[120, 1]]);
      expect(stepEmails()).toEqual(["DAEX Cloud passed $100 this month"]);
    }],
    ["free use past 50% of the cap emails once; a cap email that fails is sent again by the next check", async () => {
      harness.insert("cloud_settings", { key: "owner_cost_limit_usd", value: "60", updated_at: NOW });
      harness.net.once.push({ match: /POST https:\/\/api\.resend\.com\/emails$/, reply: harness.net.reply({ message: "busy" }, 503) });
      setMonthCost(40, 40);
      await costChecks([[null, 1], [null, 2], [null, 2]]);
      expect(stepEmails()).toEqual(["DAEX Cloud free use passed 50% of your cap", "DAEX Cloud free use passed 50% of your cap"]);
    }],
    ["Plus to Pro moves extra hours to Pro's own price at once, uncharged; a move down keeps it until the renewal", async () => {
      Object.assign(harness.env, EXTRA_PRICES);
      seedSubscribed(plusAccount, "price_plan", [4]);
      expect((await checkout("pro")).status).toBe(200);
      expect((await checkout("plus")).status).toBe(200);
      expect(providerCalls(harness, /POST .*\/subscription_items\/si_extra$/).map((call) => [call.body?.price, call.body?.proration_behavior]))
        .toEqual([["price_extra_pro", "none"]]);
    }],
  ])("plans and billing: %s", async (_label, run) => {
    Object.assign(harness.env, MONEY_ENV, { RESEND_API_KEY: "resend-key", CLOUD_ALERT_EMAIL: "owner@example.test" });
    await run();
  });

  it.each<[string, string, string]>([
    ["plus", "price_plan", "price_extra_plus"],
    ["pro", "price_pro", "price_extra_pro"],
    ["max", "price_max", "price_extra_max"],
  ])("a new %s subscription sells only the plan; extra hours join at that plan's own price when turned on, once", async (plan, planPrice, extraPrice) => {
    Object.assign(harness.env, MONEY_ENV, EXTRA_PRICES);
    seedAccount(harness, OWNER, { stripe_customer_id: "cus_1" });
    harness.net.once.push({ match: /POST .*\/checkout\/sessions$/, reply: harness.net.reply({ url: "https://checkout.stripe.test/s" }) });

    const response = await harness.send(OWNER, "POST", "/cloud/billing/checkout", { plan });

    expect(response.status).toBe(200);
    const session = providerCalls(harness, /POST .*\/checkout\/sessions$/)[0]?.body ?? {};
    expect(Object.keys(session).filter((key) => key.startsWith("line_items[")).sort()).toEqual(["line_items[0][price]", "line_items[0][quantity]"]);
    expect(session["line_items[0][price]"]).toBe(planPrice);

    // Bought: the subscription holds the plan alone until extra hours go on.
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = ?, stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", plan, OWNER);
    harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: [{ id: "si_plan", price: { id: planPrice } }] } });
    const extraHours = (enabled: boolean) => harness.send(OWNER, "POST", "/cloud/billing/extra-hours", { enabled });
    const added = () => providerCalls(harness, /POST .*\/subscription_items$/).map((call) => [call.body?.subscription, call.body?.price]);
    expect((await extraHours(true)).status).toBe(200);
    expect(added()).toEqual([["sub_1", extraPrice]]);
    // Off leaves the item at zero (what was used before still bills); on again adds nothing.
    expect((await extraHours(false)).status).toBe(200);
    expect((await extraHours(true)).status).toBe(200);
    expect(added()).toHaveLength(1);
    expect(providerCalls(harness, /DELETE .*\/subscription_items\//)).toHaveLength(0);
    expect(harness.row("select extra_enabled from cloud_accounts where user_id = ?", OWNER).extra_enabled).toBe(1);
  });

  // Where Stripe sends the person back comes only from this server's own settings, never from the request.
  it.each<[string, Row, Record<string, unknown>, { success: string; cancel: string } | null]>([
    ["no returnTo: this server's page, on the request's origin", {}, {}, { success: "https://directory.test/billing/return?to=done&plan=plus", cancel: "https://directory.test/billing/return?to=cancelled" }],
    ["no returnTo with BILLING_RETURN_ORIGIN: the clean domain", { BILLING_RETURN_ORIGIN: "https://account.ade.test" }, {}, { success: "https://account.ade.test/billing/return?to=done&plan=plus", cancel: "https://account.ade.test/billing/return?to=cancelled" }],
    ["returnTo web: the web client's own origin", { WEB_CLIENT_ORIGIN: "https://app.ade.test" }, { returnTo: "web" }, { success: "https://app.ade.test/?cloudReturn=done", cancel: "https://app.ade.test/?cloudReturn=cancelled" }],
    ["returnTo web with no web client set up is refused", {}, { returnTo: "web" }, null],
    ["a returnTo naming an address is refused", { WEB_CLIENT_ORIGIN: "https://app.ade.test" }, { returnTo: "https://evil.test" }, null],
  ])("checkout's way back: %s", async (_label, env, extra, expected) => {
    Object.assign(harness.env, MONEY_ENV, env);
    seedAccount(harness, OWNER, { stripe_customer_id: "cus_1" });
    harness.net.once.push({ match: /POST .*\/checkout\/sessions$/, reply: harness.net.reply({ url: "https://checkout.stripe.test/s" }) });

    const response = await harness.send(OWNER, "POST", "/cloud/billing/checkout", { plan: "plus", ...extra });

    const sessions = providerCalls(harness, /POST .*\/checkout\/sessions$/);
    if (!expected) {
      expect(response.status).toBe(400);
      expect(sessions).toHaveLength(0);
      return;
    }
    expect(response.status).toBe(200);
    expect(sessions[0]?.body?.success_url).toBe(expected.success);
    expect(sessions[0]?.body?.cancel_url).toBe(expected.cancel);
  });

  const ITEM_CREATE = /POST .*\/subscription_items$/;
  it.each<[string, Row, Row[], { status: number; times?: number; landed?: boolean } | null, number, string[]]>([
    // A subscription bought before Cloud 8 already bills extra hours (on the first price until its renewal moves it).
    ["a subscription that already has an hours item gets no second one", plusAccount, [{ id: "si_plan", price: { id: "price_plan" } }, { id: "si_extra", price: { id: "price_extra" } }], null, 200, []],
    // Pro with a move to Plus waiting still pays Pro's hour until the renewal.
    ["a downgrade waiting adds the hour of the plan in force", { ...proAccount, paid_plan_next: "plus" }, [{ id: "si_plan", price: { id: "price_plan" } }], null, 200, ["price_extra_pro"]],
    // Stripe answers a key's 500 again for a day: one more try under a key of its own.
    ["a 500 with no item held tries once more under a new key", plusAccount, [{ id: "si_plan", price: { id: "price_plan" } }], { status: 500 }, 200, ["price_extra_plus", "price_extra_plus"]],
    ["Stripe refusing the item twice leaves extra hours off", plusAccount, [{ id: "si_plan", price: { id: "price_plan" } }], { status: 500, times: 2 }, 503, ["price_extra_plus", "price_extra_plus"]],
    // A second turn-on raced this one and its item landed: that item is all that's needed.
    ["a 409 while another turn-on's item landed still turns extra hours on", plusAccount, [{ id: "si_plan", price: { id: "price_plan" } }], { status: 409, landed: true }, 200, ["price_extra_plus"]],
    ["a 409 with no item held leaves extra hours off", plusAccount, [{ id: "si_plan", price: { id: "price_plan" } }], { status: 409 }, 503, ["price_extra_plus"]],
  ])("extra hours on: %s", async (_label, account, items, refuse, status, triedPrices) => {
    Object.assign(harness.env, MONEY_ENV, EXTRA_PRICES);
    seedAccount(harness, OWNER, account);
    harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: items } });
    for (let index = 0; index < (refuse?.times ?? (refuse ? 1 : 0)); index += 1) {
      harness.net.once.push({ match: ITEM_CREATE, reply: harness.net.reply({ error: { message: "no" } }, refuse!.status) });
    }
    if (refuse?.landed) {
      harness.net.after.push({ match: ITEM_CREATE, run: () => {
        harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: [...items, { id: "si_raced", price: { id: "price_extra_plus" } }] } });
      } });
    }

    const response = await harness.send(OWNER, "POST", "/cloud/billing/extra-hours", { enabled: true });

    expect(response.status).toBe(status);
    const creates = providerCalls(harness, ITEM_CREATE);
    expect(creates.map((call) => call.body?.price)).toEqual(triedPrices);
    // Each try has its own key: a repeated key would only get the first answer back.
    expect(new Set(creates.map((call) => call.idempotencyKey)).size).toBe(creates.length);
    // Never on without an item to bill it: an extra hour would be free.
    expect(harness.row("select extra_enabled from cloud_accounts where user_id = ?", OWNER).extra_enabled).toBe(status === 200 ? 1 : 0);
  });

  // The plan's computer limit (Pricing v2): asleep computers count, and the count is part of the
  // reservation's one insert, so creates at once can't pass it together. A move's count leaves its
  // own source out, but another running move's source counts: a source can outlive its move, so two
  // moves at once can't leave the account over. (The hidden awake cap, 25, is above every plan's
  // limit: a create meets the limit first.) A move whose reservation timed out stops counting, and
  // its source counts again at once, before the tick cleans the move up.
  it.each<[string, number, "create" | "move" | "move one computer twice" | "create after a timed-out move", Array<201 | "computer_limit" | "computer_busy" | "over_plan_limits">]>([
    ["19 asleep computers on Max don't stop a new one", 19, "create", [201]],
    ["20 asleep computers on Max stop a new one, with what the limit card shows", 20, "create", ["computer_limit"]],
    ["two creates at once with room for one: one is made, the other meets the limit", 19, "create", [201, "computer_limit"]],
    ["a move at the limit goes (its computer replaces the old one)", 20, "move", [201]],
    ["two moves at once at the limit: one goes, the other meets the limit", 20, "move", [201, "computer_limit"]],
    ["two moves of one computer at once at the limit: one goes, the other finds it busy", 20, "move one computer twice", [201, "computer_busy"]],
    ["an account already over its limit is refused a move like a create", 21, "move", ["over_plan_limits"]],
    ["a move whose reservation timed out counts its source again", 20, "create after a timed-out move", ["computer_limit"]],
  ])("computer limit: %s", async (_label, count, kind, outcomes) => {
    seedAccount(harness, OWNER, { plan: "paid", paid_plan: "max", included_milli: 1_500_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" });
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    const idOf = (index: number) => `cap${String(index).padStart(9, "0")}`;
    for (let index = 0; index < count; index += 1) {
      seedComputer(harness, { instance_id: idOf(index), disk_gb: 4, status: "stopped", awake_since: null, last_awake_at: NOW - index * 60_000 });
      provide(harness, idOf(index), "stopped");
    }
    if (kind === "create after a timed-out move") {
      seedComputer(harness, { instance_id: "pending:timed-out-move", moving_from: idOf(0), status: "provisioning", awake_since: null, created_at: NOW - 16 * 60_000 });
      const state = (await (await harness.send(OWNER, "GET", "/cloud/account")).json()) as { computers: { total: number } };
      expect(state.computers.total).toBe(count);
    }

    // Each move starts from its own computer, but for the one moved twice.
    let sent = 0;
    const send = () => {
      const index = sent++;
      const source = kind === "move" ? idOf(index) : kind === "move one computer twice" ? idOf(0) : null;
      return harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, ...(source ? { moveFromInstanceId: source } : {}) });
    };
    // A second request lands its whole request after the first passed every check and before its reservation is written.
    const others: Response[] = [];
    if (outcomes.length === 2) landBefore(/insert into cloud_computers/, async () => { others.push(await send()); });
    const responses = [await send(), ...others];

    const outcomeOf = async (response: Response) => (response.status === 201 ? 201 : ((await response.clone().json()) as { error: { code: string } }).error.code);
    expect((await Promise.all(responses.map(outcomeOf))).sort()).toEqual([...outcomes].sort());
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(outcomes.filter((outcome) => outcome === 201).length);
    const refused = responses.find((response) => response.status === 403);
    if (refused && outcomes.includes("computer_limit")) {
      const error = ((await refused.json()) as { error: { code: string; planId: string; limit: number; total: number; lanes: Array<{ instanceId: string }>; nextPlan: unknown } }).error;
      expect(error).toMatchObject({ code: "computer_limit", planId: "max", limit: 20, total: 20, nextPlan: null });
      // Least recently used first: the computer awake longest ago leads the card.
      // The race's winner is one of the 20 (its reservation counts the moment it is made).
      expect(error.lanes).toHaveLength(count + outcomes.filter((outcome) => outcome === 201).length);
      expect(error.lanes[0]?.instanceId).toBe(idOf(count - 1));
    }
  });

  // Outside agents (ADE MCP) may use ADE Cloud only on a paid plan; each route that makes or wakes a computer checks it.
  it.each<[string, "free" | "plus", "create" | "start" | "resize", boolean]>([
    ["a create on the free plan is refused", "free", "create", true],
    ["a start on the free plan is refused", "free", "start", true],
    ["a resize on the free plan is refused (it may wake the computer)", "free", "resize", true],
    ["a create on Plus goes", "plus", "create", false],
    ["a start on Plus goes", "plus", "start", false],
    ["a resize on Plus goes", "plus", "resize", false],
  ])("an outside agent: %s", async (_label, plan, action, refusedExpected) => {
    seedAccount(harness, OWNER, plan === "plus"
      ? { plan: "paid", paid_plan: "plus", included_milli: 100_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" }
      : {});
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedComputer(harness, { status: "stopped", awake_since: null });
    provide(harness, INSTANCE, "stopped");

    const response = action === "create"
      ? await harness.send(OWNER, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_made_by_agent: "mcp" } })
      : action === "start"
        ? await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, { origin: "mcp" })
        : await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 4, memory: 8, origin: "mcp" });

    const code = response.ok ? null : ((await response.clone().json()) as { error?: { code?: string; message?: string } }).error;
    const providerPath = action === "create" ? /POST .*\/instances$/ : action === "start" ? /POST .*\/start$/ : /POST .*\/resize$/;
    if (refusedExpected) {
      expect(response.status).toBe(403);
      expect(code).toMatchObject({ code: "outside_agent_free_plan", message: CLOUD_OUTSIDE_AGENT_FREE_MESSAGE });
      expect(providerCalls(harness, providerPath)).toHaveLength(0);
    } else {
      expect([response.status, code?.code ?? null]).toEqual([action === "create" ? 201 : 200, null]);
      expect(providerCalls(harness, providerPath)).toHaveLength(1);
    }
    expect(harness.rows("select instance_id from cloud_computers where deleted_at is null")).toHaveLength(refusedExpected || action !== "create" ? 1 : 2);
  });

  // Who a start is logged as: a person's own Start, or DAEX's start for a `--machine` call (an agent's or a CLI command's).
  it.each<[string, Row, string]>([
    ["a person's Start", {}, "user"],
    ["a `--machine` call's start", { cause: "machine_call" }, "machine_call"],
  ])("the power log names who started it: %s", async (_label, body, reason) => {
    seedAccount(harness, OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedComputer(harness, { status: "stopped", awake_since: null });
    provide(harness, INSTANCE, "stopped");
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, body)).status).toBe(200);
    expect(harness.rows("select action, reason from cloud_power_log where instance_id = ?", INSTANCE)).toEqual([{ action: "start", reason }]);
  });

  // The owner's alert emails (steps and the limit): every email but the daily report (the day's run is marked done, so only a new day sends one).
  const stepEmails = () => providerCalls(harness, /POST https:\/\/api\.resend\.com\/emails$/)
    .map((call) => String(call.body?.subject)).filter((subject) => !/daily report/i.test(subject));
  /** This month's settled cost, all on day one, of which `freeUsd` ran on free-plan rules. */
  function setMonthCost(usd: number, freeUsd = 0): void {
    if (!harness.rows("select 1 from cloud_accounts where user_id = ?", OWNER).length) seedAccount(harness, OWNER, plusAccount);
    if (!harness.rows("select 1 from cloud_settings where key = 'last_daily_day'").length) harness.insert("cloud_settings", { key: "last_daily_day", value: DAY_ONE, updated_at: NOW });
    harness.exec("delete from cloud_computer_days where day = ?", DAY_ONE);
    harness.insert("cloud_computer_days", { instance_id: INSTANCE, day: DAY_ONE, user_id: OWNER, multiplier_milli: 1000, cost_micros: usd * 1_000_000, free_cost_micros: freeUsd * 1_000_000 });
  }
  /** One owner check (ten minutes on) per step, each with the step emails expected after it; null keeps the cost. */
  async function costChecks(steps: Array<[number | null, number]>): Promise<void> {
    for (const [usd, emails] of steps) {
      if (usd != null) setMonthCost(usd);
      clock += 11 * 60_000;
      await harness.tick();
      expect(stepEmails()).toHaveLength(emails);
    }
  }

  // The owner's cap counts free use only: at it, an account on free-plan rules gets no new computer and no disk growth.
  it.each<[string, Row, string, string, Row, number, string | null, RegExp]>([
    ["a free account's new computer", {}, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 } }, 503, "unavailable", /POST .*\/instances$/],
    ["a free account's copy", {}, "POST", `/cloud/instances/${INSTANCE}/fork`, {}, 503, "unavailable", /POST .*\/fork$/],
    ["a free account's move", {}, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, moveFromInstanceId: INSTANCE }, 503, "unavailable", /POST .*\/instances$/],
    ["a free account's disk grow", {}, "POST", `/cloud/instances/${INSTANCE}/resize`, { cpu: 2, memory: 4, disk: 8 }, 403, "disk_limit", /POST .*\/resize$/],
    ["a past-due account is on free rules", { ...plusAccount, stripe_status: "past_due" }, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 } }, 503, "unavailable", /POST .*\/instances$/],
    ["a free account's wake still works", {}, "POST", `/cloud/instances/${INSTANCE}/start`, {}, 200, null, /POST .*\/start$/],
    ["a paid account's new computer is never refused", plusAccount, "POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 } }, 201, null, /POST .*\/instances$/],
  ])("owner's cap reached by free use: %s", async (_label, account, method, url, body, status, code, providerCall) => {
    seedAccount(harness, OWNER, account);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.insert("cloud_settings", { key: "owner_cost_limit_usd", value: "10", updated_at: NOW });
    harness.insert("cloud_settings", { key: "free_cost_mtd_micros", value: "10000000", updated_at: NOW });
    seedStopped([4]);

    const response = await harness.send(OWNER, method, url, body);

    expect(response.status).toBe(status);
    expect(code ? (await errorOf(response))?.code : null).toBe(code);
    expect(providerCalls(harness, providerCall)).toHaveLength(code ? 0 : 1);
    expect(harness.rows("select instance_id from cloud_computers where deleted_at is null")).toHaveLength(status === 201 ? 2 : 1);
    expect(computer(harness).disk_gb).toBe(4);
  });

  it("the free-use cap counts each provider's own bill: Agent 37's day less its disk, and Revyl's builds", async () => {
    seedAccount(harness, OWNER);
    seedStopped([4]);
    // 4 GB of disk counted on 2026-11-09; the disk grew to 32 GB after midnight, so only those 4 GB come off that day's bill.
    harness.insert("cloud_disk_days", { user_id: OWNER, day: "2026-11-09", peak_gb: 4, plan_gb: 0, billable: 4, free: 1 });
    harness.exec("update cloud_computers set disk_gb = 32 where instance_id = ?", INSTANCE);
    harness.net.instances.get(INSTANCE)!.resources = { cpu: 2, memory: 4, disk: 32 };
    harness.insert("cloud_settings", { key: "last_daily_day", value: "2026-11-09", updated_at: NOW });
    harness.env.REVYL_PARTNER_API_KEY = "rvl_test";
    harness.insert("cloud_phone_revyl", { user_id: OWNER, external_id: `ade-${OWNER}`, app_id: null, created_at: NOW, updated_at: NOW });
    const network = harness.net.fetchStub;
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      // Agent 37 billed $0.50 for the computer on 2026-11-09, its 4 GB disk ($0.012) in it.
      if (url.startsWith(`${PROVIDER}/usage?`)) return reply({ instances: url.includes("from=2026-11-09") ? [{ id: INSTANCE, awake_minutes: 60, total_micros: 500_000 }] : [] });
      if (url === "https://backend.revyl.ai/api/v1/partner/usage") return reply({ meters: [{ meter: "ios_simulator_seconds", unit_price_usd: 0.001 }, { meter: "ios_build_seconds", unit_price_usd: 0.001 }] });
      // The phone's own time is counted per phone; only the 100 build seconds are the day's other cost.
      if (url.startsWith(`https://backend.revyl.ai/api/v1/partner/connections/ade-${OWNER}/usage?`)) {
        const builds = url.includes("from=2026-11-09") ? 100 : 0;
        return reply({ usage: [{ feature: "ios_simulator_seconds", seconds: 600 }, { feature: "ios_build_seconds", seconds: builds }] });
      }
      return network(input, init);
    });

    clock = NOW + DAY;
    await harness.tick();

    expect(harness.row("select cost_micros, free_cost_micros from cloud_computer_days where instance_id = ? and day = '2026-11-09'", INSTANCE)).toEqual({ cost_micros: 488_000, free_cost_micros: 488_000 });
    expect(harness.row("select cost_micros, free from cloud_revyl_days where user_id = ? and day = '2026-11-09'", OWNER)).toEqual({ cost_micros: 100_000, free: 1 });
    clock += 11 * 60_000;
    await harness.tick();
    const diskMicros = Number(harness.row("select coalesce(sum(peak_gb), 0) as gb from cloud_disk_days where free = 1").gb) * 3_000;
    expect(Number(harness.row("select value from cloud_settings where key = 'free_cost_mtd_micros'").value)).toBe(488_000 + 100_000 + diskMicros);
  });

  // The daily reconcile charges awake minutes nothing explains, never the provider's rounding (it rounds awake time up
  // to whole minutes) and never free time. 6000 thousandths an hour: 100 a minute.
  const DAY_START = Date.UTC(2026, 10, 9);
  it.each<[string, { meteredMs: number; meteredMilli: number; freeMs: number; wakesAt: number[]; providerMinutes: number; periodStart?: number }, number]>([
    ["a free sign-in wait alone", { meteredMs: 0, meteredMilli: 0, freeMs: 185_167, wakesAt: [HOUR], providerMinutes: 4 }, 0],
    ["metered and free time the provider rounded up", { meteredMs: 102_000, meteredMilli: 170, freeMs: 452_103, wakesAt: [HOUR], providerMinutes: 10 }, 0],
    // 5.5 metered minutes explain 6 of the provider's 12: the 6 others are charged, at the day's rate.
    ["a real gap of several minutes", { meteredMs: 330_000, meteredMilli: 550, freeMs: 0, wakesAt: [HOUR], providerMinutes: 12 }, 600],
    ["a day of two stretches, each rounded up", { meteredMs: 330_000, meteredMilli: 550, freeMs: 0, wakesAt: [HOUR, 3 * HOUR], providerMinutes: 7 }, 0],
    ["a stretch carried over from the day before, and one more", { meteredMs: 330_000, meteredMilli: 550, freeMs: 0, wakesAt: [-2 * HOUR, HOUR], providerMinutes: 7 }, 0],
    // The provider billed less than the meter counted: the difference comes back, never more than the meter, even with
    // free time the provider never billed (two hours free, 6 awake minutes).
    ["a day the provider billed less than the meter", { meteredMs: 330_000, meteredMilli: 550, freeMs: 0, wakesAt: [HOUR], providerMinutes: 5 }, -50],
    ["free time longer than the provider's awake minutes", { meteredMs: 330_000, meteredMilli: 550, freeMs: 2 * HOUR, wakesAt: [HOUR], providerMinutes: 6 }, -550],
    // The day ended as the period began: it was the last period's, and the new one's credits never pay for it.
    ["a real gap on the last period's last day", { meteredMs: 330_000, meteredMilli: 550, freeMs: 0, wakesAt: [HOUR], providerMinutes: 12, periodStart: DAY_START + DAY }, 0],
  ])("the daily reconcile: %s", async (_label, day, charged) => {
    seedAccount(harness, OWNER, { used_milli: 1000, ...(day.periodStart ? { period_start: day.periodStart } : {}) });
    seedStopped([4]);
    harness.insert("cloud_computer_days", { instance_id: INSTANCE, day: "2026-11-09", user_id: OWNER, metered_ms: day.meteredMs, metered_milli: day.meteredMilli, multiplier_milli: 6000, free_ms: day.freeMs });
    for (const at of day.wakesAt) harness.insert("cloud_power_log", { instance_id: INSTANCE, user_id: OWNER, action: "wake", reason: "user", created_at: DAY_START + at });
    harness.insert("cloud_settings", { key: "last_daily_day", value: "2026-11-09", updated_at: NOW });
    const network = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(`${PROVIDER}/usage?`)) return new Response(JSON.stringify({ instances: url.includes("from=2026-11-09") ? [{ id: INSTANCE, awake_minutes: day.providerMinutes, total_micros: 10_000 }] : [] }), { status: 200 });
      return network(input, init);
    });
    const before = usedMilli(harness);

    clock = NOW + DAY;
    await harness.tick();

    expect(harness.row("select provider_minutes, corrected_milli from cloud_computer_days where instance_id = ? and day = '2026-11-09'", INSTANCE))
      .toEqual({ provider_minutes: day.providerMinutes, corrected_milli: charged });
    expect(usedMilli(harness) - before).toBe(charged);
  });

  it.each<[string, Error | null, number, string]>([
    // The row names no lane and the provider's metadata names none either: nothing to keep.
    ["the provider's metadata names no lane", null, 409, "no_lane"],
    // The provider couldn't be read and the row names no lane: the delete is refused, not guessed.
    ["the provider can't be read", new Error("upstream down"), 502, "lane_read_failed"],
  ])("a keep-the-lane delete with no lane facts deletes nothing (%s)", async (_label, readFailure, status, code) => {
    seedComputer(harness);
    provide(harness);
    if (readFailure) {
      harness.net.once.push({ match: new RegExp(`GET .*/instances/${INSTANCE}$`), reply: new Error(readFailure.message) });
    }

    const response = await harness.send(OWNER, "DELETE", instancePath, { keepLane: { branchRef: "feature/lost" } });

    expect(response.status).toBe(status);
    expect((await errorOf(response))?.code).toBe(code);
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toEqual([]);
    expect(computer(harness)).toEqual(expect.objectContaining({ deleted_at: null, lane_keep_reason: null }));
  });

  // A move from the saved copy deletes the computer only while it rests right after a save of all its work.
  const SAVED_REPORT = "d".repeat(32);
  it.each<[string, string, Row, number, string | null]>([
    ["it rests with every lane saved", "sleeping", { backup_rest_at: NOW - HOUR, backup_report_id: SAVED_REPORT, backup_report_state: "current" }, 200, null],
    ["it woke after the save", "running", { backup_rest_at: NOW - HOUR, backup_report_id: SAVED_REPORT, backup_report_state: "current" }, 409, "computer_awake"],
    ["its last save failed", "sleeping", { backup_rest_at: null, backup_report_id: SAVED_REPORT, backup_report_state: "failed" }, 409, "backup_not_current"],
    ["it never saved", "sleeping", { backup_rest_at: null, backup_report_id: null }, 409, "backup_never_saved"],
  ])("a keep-the-lane delete only if saved: %s", async (_label, status, backup, expected, code) => {
    seedComputer(harness, { status, awake_since: status === "running" ? NOW : null, lane_id: "lane_pricing", lane_name: "pricing", ...backup });
    provide(harness, INSTANCE, status);

    const response = await harness.send(OWNER, "DELETE", instancePath, { reason: "moved", keepLane: { branchRef: "ade/pricing", onlyIfSaved: true } });

    expect(response.status).toBe(expected);
    expect(code ? (await errorOf(response))?.code : null).toBe(code);
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(code ? 0 : 1);
    // A refusal deletes nothing and leaves no keep-the-lane mark behind; a delete keeps the lane.
    if (code) expect(computer(harness)).toEqual(expect.objectContaining({ deleted_at: null, lane_keep_reason: null }));
    expect(harness.rows("select lane_id from cloud_lanes_without_computer")).toEqual(code ? [] : [{ lane_id: "lane_pricing" }]);
  });

  // A person's lane delete whose work check read the saved copy sends back the rest it read (`onlyIfRestedAt`):
  // the computer goes only while it still rests from that rest. A start since, from any device, may have made work
  // the check never saw, so nothing is deleted.
  it.each<[string, string, number | null, number, string | null]>([
    ["it still rests from the rest the check read", "sleeping", null, 200, null],
    ["it was used and rested again since (a newer saved copy)", "sleeping", NOW - MINUTE, 409, "work_changed"],
    ["it is awake now", "running", null, 409, "computer_awake"],
  ])("a lane delete after a check of its saved copy: %s", async (_label, status, restedAgainAt, expected, code) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { status: "sleeping", awake_since: null, lane_id: "lane_pricing", lane_name: "pricing", backup_rest_at: NOW - HOUR, backup_report_id: SAVED_REPORT, backup_report_state: "current" });
    provide(harness, INSTANCE, "sleeping");
    // The work check's read: the rest its backups are from.
    const checked = ((await (await harness.send(OWNER, "GET", instancePath)).json()) as { backups?: { restedAt?: number | null } }).backups?.restedAt;
    expect(checked).toBe(NOW - HOUR);
    if (restedAgainAt != null) harness.exec("update cloud_computers set backup_rest_at = ? where instance_id = ?", restedAgainAt, INSTANCE);
    if (status === "running") {
      harness.exec("update cloud_computers set status = 'running', awake_since = ? where instance_id = ?", NOW, INSTANCE);
      harness.net.instances.get(INSTANCE)!.status = "running";
    }

    const response = await harness.send(OWNER, "DELETE", instancePath, { reason: "user", onlyIfRestedAt: checked });

    expect([response.status, code ? (await errorOf(response))?.code : null]).toEqual([expected, code]);
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(code ? 0 : 1);
    if (code) expect(computer(harness)).toEqual(expect.objectContaining({ deleted_at: null, idle_deleting_at: null }));
  });

  // While a move from the saved copy deletes the computer, no wake or command reaches it; a wake that got there first calls the delete off.
  it.each<[string, (() => Promise<Response>) | null, number, string | null]>([
    ["a start during the delete is refused and the delete goes on", () => harness.send(OWNER, "POST", `${instancePath}/start`, {}), 200, null],
    ["a command during the delete is refused and the delete goes on", () => harness.send(OWNER, "POST", `${instancePath}/exec`, { command: "ls" }), 200, null],
    ["a resize during the delete is refused and the delete goes on", () => harness.send(OWNER, "POST", `${instancePath}/resize`, { cpu: 2, memory: 4 }), 200, null],
    ["the computer woke just before the claim: nothing is deleted and it takes work again", null, 409, "computer_awake"],
  ])("a delete only if saved holds the computer: %s", async (_label, during, expected, code) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { status: "sleeping", awake_since: null, lane_id: "lane_pricing", lane_name: "pricing", backup_rest_at: NOW - HOUR, backup_report_id: SAVED_REPORT, backup_report_state: "current" });
    provide(harness, INSTANCE, "sleeping");
    const refusals: Array<[number, string | undefined]> = [];
    // The first live read comes before the claim: a wake lands there. The next read comes after the claim.
    harness.net.after.push({ match: new RegExp(`GET .*/instances/${INSTANCE}$`), run: () => {
      if (!during) harness.net.instances.get(INSTANCE)!.status = "running";
    } });
    harness.net.after.push({ match: new RegExp(`GET .*/instances/${INSTANCE}$`), run: async () => {
      if (!during) return;
      const response = await during();
      refusals.push([response.status, (await errorOf(response))?.code]);
    } });

    const response = await harness.send(OWNER, "DELETE", instancePath, { reason: "moved", keepLane: { branchRef: "ade/pricing", onlyIfSaved: true } });

    expect([response.status, code ? (await errorOf(response))?.code : null]).toEqual([expected, code]);
    expect(refusals).toEqual(during ? [[409, "computer_deleting"]] : []);
    expect(providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/(start|exec)$`))).toEqual([]);
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(code ? 0 : 1);
    if (code) {
      // The claim is given back: a start works again.
      expect(computer(harness)).toEqual(expect.objectContaining({ idle_deleting_at: null, deleted_at: null, lane_keep_reason: null }));
      expect((await harness.send(OWNER, "POST", `${instancePath}/start`, {})).status).toBe(200);
    }
  });

  it("a delete only if saved whose close fails after the provider's delete keeps the lane, and a retry closes it with no live computer", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { status: "sleeping", awake_since: null, lane_id: "lane_pricing", lane_name: "pricing", backup_rest_at: NOW - HOUR, backup_report_id: SAVED_REPORT, backup_report_state: "current" });
    provide(harness, INSTANCE, "sleeping");
    const del = () => harness.send(OWNER, "DELETE", instancePath, { reason: "moved", keepLane: { branchRef: "ade/pricing", onlyIfSaved: true } });
    harness.injectFault((sql) => /insert into cloud_delete_log/.test(sql));

    await expect(del()).rejects.toThrow("D1_ERROR");
    harness.injectFault(null);

    expect(harness.net.instances.has(INSTANCE)).toBe(false);
    expect(computer(harness)).toEqual(expect.objectContaining({ deleted_at: null, lane_keep_reason: "freed" }));
    const retried = await del();
    expect(retried.status).toBe(200);
    expect(computer(harness).deleted_at).toBe(NOW);
    expect(harness.rows("select lane_id from cloud_lanes_without_computer")).toEqual([{ lane_id: "lane_pricing" }]);
  });

  it("a repeated create by the same account gets its first computer back, and makes no second one", async () => {
    seedAccount(harness, OWNER, plusAccount);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    const body = { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-again" } };
    const first = await harness.send(OWNER, "POST", "/cloud/instances", body);
    expect(first.status).toBe(201);

    const again = await harness.send(OWNER, "POST", "/cloud/instances", body);

    expect(again.status).toBe(200);
    expect((await again.json() as { id: string }).id).toBe("madenew12345");
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);
    expect(harness.rows("select instance_id from cloud_computers where deleted_at is null")).toEqual([{ instance_id: "madenew12345" }]);
  });

  function deleteAccountOverClerk(): Promise<Response> {
    const secret = Buffer.from("clerk-webhook-secret-for-this-test");
    const body = JSON.stringify({ type: "user.deleted", timestamp: NOW, data: { id: OWNER, deleted: true } });
    const timestamp = String(Math.floor(NOW / 1000));
    const signature = createHmac("sha256", secret).update(`msg_del.${timestamp}.${body}`).digest("base64");
    return handleSignupAnalyticsRequest(new Request("https://directory.test/webhooks/clerk", {
      method: "POST",
      headers: { "svix-id": "msg_del", "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
      body,
    }), { ...clerkDeletionEnv(), CLERK_WEBHOOK_SIGNING_SECRET: `whsec_${secret.toString("base64")}` });
  }

  /** What the webhook and the minute cron's repeats of a deletion run with. */
  function clerkDeletionEnv() {
    return {
      DB: harness.DB,
      AGENT37_API_KEY: "provider-key",
      STRIPE_SECRET_KEY: "stripe-key",
      STRIPE_PLAN_PRICE_ID: "price_plan",
      RESEND_API_KEY: "re_test",
      CLOUD_ALERT_EMAIL: "owner@example.test",
      PUSH_RELAY_URL: "https://relay.test",
      DIRECTORY_AUTH_SECRET: "directory-secret",
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          harness.relayCalls.push({ method: init?.method ?? "GET", url: String(input), directoryAuth: headers.get("x-ade-directory-auth") });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    };
  }
});

/*
 * Earned hours, referrals and one free plan per computer (README "Referrals
 * and the free plan"). Races and hour accounting only: these have no surface
 * but the routes and the stored rows, so a test is how they are proven.
 */
describe("ADE Cloud saved chats list", () => {
  it("says whether each chat's computer still exists, and why a deleted one went", async () => {
    const data = harness;
    data.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
    seedAccount(data, OWNER);
    // Live; deleted by the person (a later provider close must not hide that); deleted by the idle cleanup; a computer whose key a live computer has again (its chat, saved by the deleted one, still exists).
    seedComputer(data, { instance_id: "live0000001", machine_key: "key-live" });
    seedComputer(data, { instance_id: "gone0000001", machine_key: "key-mine", status: "deleted", awake_since: null, deleted_at: NOW - DAY });
    seedComputer(data, { instance_id: "gone0000002", machine_key: "key-idle", status: "deleted", awake_since: null, deleted_at: NOW - 2 * DAY });
    seedComputer(data, { instance_id: "gone0000003", machine_key: "key-moved", status: "deleted", awake_since: null, deleted_at: NOW - 3 * DAY });
    seedComputer(data, { instance_id: "live0000002", machine_key: "KEY-MOVED" });
    data.insert("cloud_delete_log", { instance_id: "gone0000001", user_id: OWNER, who: "Studio", reason: "user", created_at: NOW - DAY });
    data.insert("cloud_delete_log", { instance_id: "gone0000001", user_id: OWNER, who: null, reason: "gone_from_provider", created_at: NOW - DAY + 60_000 });
    data.insert("cloud_delete_log", { instance_id: "gone0000002", user_id: OWNER, who: "system", reason: "idle_cleanup", created_at: NOW - 2 * DAY });
    const chat = (machineKey: string, chatId: string, instanceId: string | null) => data.insert("cloud_chat_copies", {
      user_id: OWNER, machine_key: machineKey, chat_id: chatId, instance_id: instanceId, r2_key: `chats/${OWNER}/${machineKey}/${chatId}/`, updated_at: NOW - HOUR,
    });
    chat("key-live", "chat-live", "live0000001");
    chat("key-mine", "chat-mine", "gone0000001");
    chat("key-idle", "chat-idle", "gone0000002");
    chat("key-moved", "chat-moved", "gone0000003");
    chat("key-unknown", "chat-unknown", null);

    const response = await data.send(OWNER, "GET", "/cloud/chats");
    expect(response.status).toBe(200);
    const { chats } = await response.json() as { chats: Array<{ chatId: string; computer: unknown }> };
    expect(Object.fromEntries(chats.map((row) => [row.chatId, row.computer]))).toEqual({
      "chat-live": { state: "exists" },
      // No lane on these chats: no last size (`sizeId` null: Small, or bigger if the project needs it).
      "chat-mine": { state: "deleted", deletedAt: NOW - DAY, reason: "you", sizeId: null },
      "chat-idle": { state: "deleted", deletedAt: NOW - 2 * DAY, reason: "idle", sizeId: null },
      "chat-moved": { state: "exists" },
      "chat-unknown": null,
    });
  });
});

describe("ADE Cloud automatic updates", () => {
  // An update the provider took while the computer was asleep: it boots about a minute later on its own.
  const asleepUpdate = (startedAt: number): Row => ({
    status: "sleeping",
    awake_since: null,
    update_state: "updating",
    update_reason: "asleep",
    update_started_at: startedAt,
  });
  it.each<[string, Row, boolean]>([
    ["the boot right after an asleep update is the update's, and free", asleepUpdate(NOW - 60_000), false],
    ["a wake with no update is metered", { status: "sleeping", awake_since: null }, true],
    ["a wake long after the update's window is metered", asleepUpdate(NOW - 2 * HOUR), true],
  ])("%s", async (_label, row, charged) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, row);
    provide(harness, INSTANCE, "running");
    await harness.tick();
    clock = NOW + 10 * 60_000;
    harness.net.instances.get(INSTANCE)!.status = "sleeping";
    await harness.tick();
    expect(computer(harness).status).toBe("sleeping");
    expect(usedMilli(harness) > 0).toBe(charged);
  });

  // An idle update of an awake computer opens its free window before the provider answers, which can take minutes.
  it.each<[string, boolean]>([
    ["a provider that refuses the idle update takes back its free window and power log", false],
    ["the same refusal after a tick saw the computer running meanwhile still takes them back", true],
  ])("%s", async (_label, tickDuring) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { awake_since: NOW - HOUR, last_awake_at: NOW - HOUR });
    provide(harness, INSTANCE, "running");
    const row = computer(harness) as unknown as ComputerRow;
    const provider = {
      updateInstance: async () => {
        if (tickDuring) await harness.tick();
        throw new CloudProviderError("no", "provider_error", 500);
      },
    };
    await expect(startCloudUpdate(harness.env, provider, row, { reason: "idle", target: "tmpl_new", expectsReport: true, now: NOW })).rejects.toThrow("no");
    expect(computer(harness)).toMatchObject({ status: "running", awake_since: NOW, free_wake_started_at: null, free_wake_until: null, update_state: null });
    expect(harness.rows("select action from cloud_power_log where instance_id = ? and action = 'update'", INSTANCE)).toEqual([]);
  });
});

describe("ADE Cloud earned hours, referrals and the free plan per computer", () => {
  const COMPUTER = "a".repeat(64);
  const OTHER_COMPUTER = "b".repeat(64);
  const from = (computer: string) => ({ "x-ade-computer": computer, "x-ade-computer-platform": "darwin" });
  const stateOf = async (user = OWNER, headers: Record<string, string> = {}) =>
    (await (await harness.send(user, "GET", "/cloud/account", undefined, headers)).json()) as CloudAccountState;
  const plus = { plan: "paid", paid_plan: "plus", included_milli: 300_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" };
  const extraReports = () => providerCalls(harness, /POST .*\/billing\/meter_events$/).filter((call) => String(call.body?.identifier).startsWith("ade-extra:"));
  const ctx = () => ({ now: clock, waitUntil: undefined });
  const grants = (user: string) => harness.rows("select reason, milli from cloud_earned_hours where user_id = ? order by id", user);
  const balance = (user: string) => harness.row("select earned_granted_milli, earned_used_milli from cloud_accounts where user_id = ?", user);

  it.each<[string, Row, { state: string; earnedLeft: number; extraUsed: number; reports: number }]>([
    ["a free account past its plan's hours keeps running on earned hours",
      { used_milli: 110_000, earned_granted_milli: 20_000 }, { state: "warn80", earnedLeft: 10_000, extraUsed: 0, reports: 0 }],
    ["a free account is out once its earned hours are gone too",
      { used_milli: 120_000, earned_granted_milli: 20_000 }, { state: "zero", earnedLeft: 0, extraUsed: 0, reports: 0 }],
    ["earned hours an ended period drew are gone",
      { used_milli: 105_000, earned_granted_milli: 20_000, earned_used_milli: 15_000 }, { state: "zero", earnedLeft: 0, extraUsed: 0, reports: 0 }],
    ["an account refused the free plan runs on earned hours from its first hour",
      { included_milli: 0, free_refused_at: NOW - DAY, used_milli: 5_000, earned_granted_milli: 20_000 }, { state: "none", earnedLeft: 15_000, extraUsed: 0, reports: 0 }],
    ["paid extra hours start only after earned hours, and earned hours are never billed",
      { ...plus, extra_enabled: 1, used_milli: 303_500, earned_granted_milli: 2_000 }, { state: "warn95", earnedLeft: 0, extraUsed: 1_500, reports: 1 }],
    ["hours granted after extra hours were billed cover only what comes next",
      { ...plus, extra_enabled: 1, used_milli: 320_000, extra_reported_milli: 20_000, earned_granted_milli: 20_000 }, { state: "warn95", earnedLeft: 20_000, extraUsed: 20_000, reports: 0 }],
  ])("order of use: %s", async (_label, overrides, expected) => {
    harness.env.STRIPE_METER_EVENT = "ade_cloud_extra_hours";
    seedAccount(harness, OWNER, overrides);

    const state = await stateOf();
    await reportExtraHours(harness.env, clock);

    expect({ state: state.hours.state, earnedLeft: state.earnedHours?.leftMilli, extraUsed: state.extraHours.usedMilli, reports: extraReports().length }).toEqual(expected);
  });

  it("a period's end draws its earned hours once, even when two reads roll it at once", async () => {
    seedAccount(harness, OWNER, { period_start: NOW - 31 * DAY, period_end: NOW - HOUR, used_milli: 110_000, earned_granted_milli: 20_000 });

    // The second read rolls the period while the first, holding the old row, is about to.
    let second: CloudAccountState | null = null;
    landBefore(/select \* from cloud_computers where user_id = \? and deleted_at is null/, async () => { second = await stateOf(); });
    const first = await stateOf();

    expect(balance(OWNER)).toEqual({ earned_granted_milli: 20_000, earned_used_milli: 10_000 });
    expect([first.earnedHours?.leftMilli, second!.earnedHours?.leftMilli]).toEqual([10_000, 10_000]);
    expect(first.hours.usedMilli).toBe(0);
  });

  // A person's stop (or a phone's settle) lands while the minute tick, or a period's roll, holds the row it
  // read with the use still open: it is charged once, and the tick never reads it twice into a false zero stop.
  it.each<[string, "tick" | "roll" | "phone" | "rolls"]>([
    ["the minute tick's zero check", "tick"],
    ["a period's roll", "roll"],
    ["the minute tick's re-read, after a phone's settle", "phone"],
    ["two rolls of one period, the stop between them", "rolls"],
  ])("a stop that charged a stretch meanwhile is counted once: %s", async (_name, holder) => {
    const id = "medium0001";
    const pro = { plan: "paid", paid_plan: "pro", included_milli: 600_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" };
    seedAccount(harness, OWNER, holder === "tick" ? { ...pro, used_milli: 592_000 }
      : holder === "phone" ? { ...pro, used_milli: 591_000 }
      : { period_start: NOW - 31 * DAY, period_end: NOW - HOUR, used_milli: 20_000 });
    seedComputer(harness, { instance_id: id, cpu: 4, memory_gb: 8, multiplier_milli: 1000, status: "running", awake_since: NOW - 5 * HOUR, status_changed_at: NOW - 5 * HOUR, machine_key: "mk-held" });
    harness.insert("machines", { user_id: OWNER, machine_key: "mk-held", last_seen_at: NOW });
    provide(harness, id).resources = { cpu: 4, memory: 8, disk: 4 };
    const stop = async () => expect((await harness.send(OWNER, "POST", `/cloud/instances/${id}/stop`, {})).status).toBe(200);
    if (holder === "tick") {
      // Between the tick's read of the computers and its read of the accounts.
      landBefore(/select \* from cloud_accounts where user_id in \(select value from json_each/, stop);
      await harness.tick();
      // 5 hours at 1,000 charged once: 597,000 of 600,000, not a zero stop.
      expect(harness.row("select used_milli, warned_zero_at from cloud_accounts where user_id = ?", OWNER)).toEqual({ used_milli: 597_000, warned_zero_at: null });
      expect(providerCalls(harness, /POST .*\/stop$/)).toHaveLength(1);
    } else if (holder === "phone") {
      // A running credits phone, 3 minutes unsettled: 591,000 + 5,000 + 3,000 is the 95% warning, which reads again.
      harness.insert("cloud_phones", { phone_id: "ses_tick", user_id: OWNER, device: "iphone", state: "live", created_at: NOW - 3 * 60_000, ready_at: NOW - 3 * 60_000, billed_seconds: 0, cost_micros: 0, free: 0, updated_at: NOW, credits: 1, credited_milli: 0 });
      // Before that read, the phone's provider bills its 3 minutes: they move into `used_milli`.
      landBefore(/select instance_id, status, status_changed_at, awake_since/, async () => {
        harness.exec("update cloud_phones set billed_seconds = 180, credited_milli = 3000 where phone_id = 'ses_tick'");
        harness.exec("update cloud_accounts set used_milli = used_milli + 3000 where user_id = ?", OWNER);
      });
      await harness.tick();
      // 594,000 + 5,000 (the tick charges the stretch) + 0 unsettled: 599,000 of 600,000, not 602,000 and a zero stop.
      expect(harness.row("select used_milli, warned_zero_at from cloud_accounts where user_id = ?", OWNER)).toEqual({ used_milli: 599_000, warned_zero_at: null });
      expect(providerCalls(harness, /POST .*\/stop$/)).toHaveLength(0);
      expect(computer(harness, id)).toMatchObject({ status: "running" });
      return;
    } else if (holder === "rolls") {
      // Roll A has read the ended period; roll B starts the next one first, then a stop 2 hours in charges 2,000 to it.
      landBefore(/insert into cloud_computer_days/, async () => {
        await stateOf();
        clock = NOW + 2 * HOUR;
        await stop();
      });
      await stateOf();
      // Roll A changes nothing: the new period keeps its 2,000.
      expect(harness.row("select used_milli, period_end > ? as current from cloud_accounts where user_id = ?", NOW, OWNER)).toEqual({ used_milli: 2_000, current: 1 });
      expect(meteredMilli(harness, id)).toBe(7_000);
      return;
    } else {
      // Between the roll's read of the computers and its batch.
      landBefore(/insert into cloud_computer_days/, stop);
      await stateOf();
      expect(computer(harness, id)).toMatchObject({ status: "stopped", awake_since: null });
    }
    expect(meteredMilli(harness, id)).toBe(5_000);
  });

  it("a failed payment and a paid invoice in the same period draw that period's earned hours once", async () => {
    seedAccount(harness, OWNER, { ...plus, used_milli: 320_000, earned_granted_milli: 30_000 });

    await applyCloudPlanChange(harness.env, OWNER, { stripeStatus: "past_due" }, clock);
    expect(balance(OWNER)).toEqual({ earned_granted_milli: 30_000, earned_used_milli: 20_000 });
    await applyCloudPlanChange(harness.env, OWNER, { stripeStatus: "active", plan: "paid" }, clock + HOUR);

    // The restored hours draw again when the period ends; what the cut drew came back.
    expect(balance(OWNER)).toEqual({ earned_granted_milli: 30_000, earned_used_milli: 0 });
    expect((await stateOf()).earnedHours?.leftMilli).toBe(10_000);
  });

  it.each<[string, Row, number]>([
    // A period that began on other terms (Pricing v2 halved the hours of periods already running).
    ["give back the hours the period had, not the plan's", { ...plus, included_milli: 250_000 }, 250_000],
    // Upgraded to Pro mid-period: Pro's 600 hours.
    ["give back the hours the period had after an upgrade", { ...plus, paid_plan: "pro", included_milli: 600_000 }, 600_000],
  ])("a failed payment and a paid invoice in the same period %s", async (_label, account, includedMilli) => {
    seedAccount(harness, OWNER, account);

    await applyCloudPlanChange(harness.env, OWNER, { stripeStatus: "past_due" }, clock);
    await applyCloudPlanChange(harness.env, OWNER, { stripeStatus: "active", plan: "paid" }, clock + HOUR);

    expect(harness.row("select included_milli from cloud_accounts where user_id = ?", OWNER)).toEqual({ included_milli: includedMilli });
    // No account-wide disk since Pricing v2.
    expect((await stateOf()).disk.limitGb).toBeNull();
  });

  it("two accounts using one computer at once: one gets its free plan, the other gets 0 free hours", async () => {
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    const create = { type: "default", resources: { cpu: 2, memory: 4 } };

    // OTHER claims the computer after OWNER saw it free and before OWNER's claim lands.
    landBefore(/insert into cloud_free_plan_claims/, () => harness.send(OTHER, "POST", "/cloud/instances", create, from(COMPUTER)));
    await harness.send(OWNER, "POST", "/cloud/instances", create, from(COMPUTER));

    expect(harness.rows("select user_id from cloud_free_plan_claims")).toEqual([{ user_id: OTHER }]);
    const refused = await stateOf(OWNER);
    expect(refused.freePlan).toMatchObject({ state: "refused", sentence: "This computer already used another account's free credits. Plus gives you 100 credits a month." });
    expect([refused.hours.includedMilli, refused.hours.state]).toEqual([0, "zero"]);
    expect((await stateOf(OTHER)).freePlan?.state).toBe("claimed");
    // Under Pricing v3 the number is in the credits the reading app shows: x10 for an app that knows it, today's for an older one.
    Object.assign(harness.env, { PRICING_V3: "all" });
    harness.insert("cloud_settings", { key: "pricing_v3", value: "all", updated_at: NOW });
    expect([(await stateOf(OWNER, { "X-ADE-Pricing": "3" })).freePlan?.sentence, (await stateOf(OWNER)).freePlan?.sentence].map((sentence) => sentence?.match(/Plus gives you ([\d,]+) credits/)?.[1]))
      .toEqual(["1,000", "100"]);

    // Paid rules as the person sees them (the account test tool's plan, or a real paid plan): no free plan to refuse.
    const freePlan = async () => (await stateOf(OWNER)).freePlan;
    harness.exec("update cloud_accounts set test_plan = 'pro', test_until = ? where user_id = ?", NOW + DAY, OWNER);
    expect(await freePlan()).toMatchObject({ state: "unclaimed", sentence: null });
    harness.exec("update cloud_accounts set test_plan = null, test_until = null, plan = 'paid', paid_plan = 'pro', included_milli = 1600000, stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    expect(await freePlan()).toMatchObject({ state: "unclaimed", sentence: null });
    // A paid plan is never refused by the free-plan rule.
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    expect((await harness.send(OWNER, "POST", "/cloud/instances", create, from(COMPUTER))).status).toBe(201);
    // Back on Free: refused again, read again on the next account read.
    harness.exec("update cloud_accounts set plan = 'free', stripe_status = 'canceled' where user_id = ?", OWNER);
    expect((await freePlan())?.state).toBe("refused");
  });

  it.each<[string, Array<[string, "GET" | "POST", Record<string, string>]>, Record<string, string>]>([
    ["a read never claims, so the first account to use the computer gets it",
      [[OWNER, "GET", from(COMPUTER)], [OTHER, "POST", from(COMPUTER)], [OWNER, "GET", from(COMPUTER)]], { [OWNER]: "refused", [OTHER]: "claimed" }],
    ["a reinstall on the same computer is the same claim",
      [[OWNER, "POST", from(COMPUTER)], [OWNER, "POST", from(COMPUTER)]], { [OWNER]: "claimed", [OTHER]: "unclaimed" }],
    ["an account with its own computer may use a shared one",
      [[OWNER, "POST", from(COMPUTER)], [OTHER, "POST", from(OTHER_COMPUTER)], [OTHER, "POST", from(COMPUTER)]], { [OWNER]: "claimed", [OTHER]: "claimed" }],
    ["a refused account gets its free hours back by using a computer of its own",
      [[OWNER, "POST", from(COMPUTER)], [OTHER, "GET", from(COMPUTER)], [OTHER, "POST", from(OTHER_COMPUTER)]], { [OWNER]: "claimed", [OTHER]: "claimed" }],
    ["a refused account's read from another computer (any id it sends) gives nothing back",
      [[OWNER, "POST", from(COMPUTER)], [OTHER, "GET", from(COMPUTER)], [OTHER, "GET", from(OTHER_COMPUTER)]], { [OWNER]: "claimed", [OTHER]: "refused" }],
    ["a computer that can't read its id, and the phone, claim nothing",
      [[OWNER, "POST", { "x-ade-computer": "unreadable" }], [OTHER, "POST", {}]], { [OWNER]: "unclaimed", [OTHER]: "unclaimed" }],
  ])("free plan per computer: %s", async (_label, steps, expected) => {
    seedAccount(harness, OWNER, { included_milli: 50_000 });
    seedAccount(harness, OTHER, { included_milli: 50_000 });
    for (const [user, method, headers] of steps) {
      await harness.send(user, method, method === "GET" ? "/cloud/account" : "/cloud/instances", method === "GET" ? undefined : { type: "default", resources: { cpu: 2, memory: 4 } }, headers);
    }

    const states = { [OWNER]: (await stateOf(OWNER)).freePlan?.state, [OTHER]: (await stateOf(OTHER)).freePlan?.state };
    expect(states).toEqual(expected);
    // Only a refused account loses the free plan's hours.
    for (const user of [OWNER, OTHER]) {
      expect(harness.row("select included_milli from cloud_accounts where user_id = ?", user).included_milli).toBe(expected[user] === "refused" ? 0 : 50_000);
    }
  });

  function seedReferral(friend: string, referrer: string): void {
    harness.insert("cloud_referrals", { friend_user_id: friend, referrer_user_id: referrer, entered_at: NOW - HOUR, state: "pending" });
  }

  it("two first chats at once pay the referral once: 20 hours to each account", async () => {
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    seedReferral(OTHER, OWNER);

    // The second first chat lands after the first read the referral as pending, before it pays.
    let inner: string | null = null;
    landBefore(/update cloud_referrals set state = 'rewarded'/, async () => { inner = await rewardReferralIfDue(harness.env, OTHER, ctx()); });
    const outer = await rewardReferralIfDue(harness.env, OTHER, ctx());

    expect([outer, inner].filter((outcome) => outcome === "rewarded")).toHaveLength(1);
    expect(grants(OTHER)).toEqual([{ reason: "referral_friend", milli: 20_000 }]);
    expect(grants(OWNER)).toEqual([{ reason: "referral_referrer", milli: 20_000 }]);
    expect([balance(OTHER).earned_granted_milli, balance(OWNER).earned_granted_milli]).toEqual([20_000, 20_000]);
  });

  it("a referrer's 10th and 11th rewards landing at once pay the referrer once; both friends get theirs", async () => {
    seedAccount(harness, OWNER);
    for (let index = 1; index <= 9; index += 1) {
      harness.insert("cloud_earned_hours", { user_id: OWNER, milli: 20_000, reason: "referral_referrer", reference: `user_earlier_${index}`, created_at: NOW - DAY });
    }
    seedReferral("user_friend_a", OWNER);
    seedReferral("user_friend_b", OWNER);

    // Friend B's reward is paid between friend A's read and A's payment.
    landBefore(/update cloud_referrals set state = 'rewarded'/, () => rewardReferralIfDue(harness.env, "user_friend_b", ctx()));
    await rewardReferralIfDue(harness.env, "user_friend_a", ctx());

    expect(grants(OWNER)).toHaveLength(10);
    expect(balance(OWNER).earned_granted_milli).toBe(200_000);
    expect([balance("user_friend_a").earned_granted_milli, balance("user_friend_b").earned_granted_milli]).toEqual([20_000, 20_000]);
    expect(Number(harness.row("select sum(referrer_rewarded) as paid from cloud_referrals").paid)).toBe(1);

    // Past the cap nothing comes back for the referrer: its out-of-hours warning and 30-day delete clock stay.
    harness.exec("update cloud_accounts set warned_zero_at = ?, hours_restored_at = null where user_id = ?", NOW - HOUR, OWNER);
    seedReferral("user_friend_c", OWNER);
    expect(await rewardReferralIfDue(harness.env, "user_friend_c", ctx())).toBe("rewarded");
    expect(balance("user_friend_c").earned_granted_milli).toBe(20_000);
    expect(harness.row("select warned_zero_at, hours_restored_at from cloud_accounts where user_id = ?", OWNER)).toEqual({ warned_zero_at: NOW - HOUR, hours_restored_at: null });
  });

  it.each<[string, () => void, string]>([
    ["the two accounts were seen on one computer", () => {
      harness.insert("cloud_account_computers", { user_id: OWNER, computer_hash: "shared", first_seen_at: NOW });
      harness.insert("cloud_account_computers", { user_id: OTHER, computer_hash: "shared", first_seen_at: NOW });
    }, "same_computer"],
    ["the friend's computer already gave another account its free hours", () => {
      harness.exec("update cloud_accounts set free_refused_at = ? where user_id = ?", NOW, OTHER);
    }, "friend_computer_used"],
  ])("no reward when %s, and the refusal keeps its reason", async (_label, arrange, reason) => {
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    seedReferral(OTHER, OWNER);
    arrange();

    expect(await rewardReferralIfDue(harness.env, OTHER, ctx())).toBe("refused");

    expect(harness.row("select state, reason from cloud_referrals where friend_user_id = ?", OTHER)).toEqual({ state: "refused", reason });
    expect(harness.rows("select 1 from cloud_earned_hours")).toEqual([]);
  });

  /* ---- The free plan's GitHub rules (`freePlanGithub.ts`) ---- */

  const GH_API = "https://github-api.test";
  const GH_TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
  const createBody = { type: "default", resources: { cpu: 2, memory: 4 } };
  /** What GitHub's `GET /user` answers next, per call; the default names user 77, 40 days old. */
  let githubUser: Array<() => Response> = [];
  let githubCalls = 0;

  function withGithub(): void {
    Object.assign(harness.env, { GITHUB_APP_CLIENT_ID: "Iv23test", GITHUB_APP_CLIENT_SECRET: "secret", GITHUB_APP_TOKEN_KEY: GH_TOKEN_KEY, GITHUB_API_BASE_URL: GH_API });
    githubUser = [];
    githubCalls = 0;
    const inner = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith(GH_API)) return inner(input, init);
      githubCalls += 1;
      const next = githubUser.shift();
      return next ? next() : new Response(JSON.stringify({ id: 77, login: "octo", created_at: new Date(clock - 40 * DAY).toISOString() }), { status: 200 });
    });
  }

  /** A connected GitHub account: the grant (a live token) and, when known, its age. */
  async function connectGithub(user: string, githubUserId: number, ageDays: number | null): Promise<void> {
    const key = await tokenKey(GH_TOKEN_KEY);
    harness.insert("github_app_grants", {
      user_id: user, github_user_id: githubUserId, github_login: `gh${githubUserId}`,
      access_token_sealed: await seal(key!, `token-${user}`, grantAad(user, "access")), access_token_sha256: "0".repeat(64),
      access_expires_at: clock + 8 * HOUR, origin: "web_flow", state: "active", generation: 1, created_at: clock, updated_at: clock,
    });
    if (ageDays != null) harness.exec("insert or replace into github_account_ages (github_user_id, github_created_at, checked_at, failures) values (?, ?, ?, 0)", githubUserId, clock - ageDays * DAY, clock);
  }

  const included = (user = OWNER) => harness.row("select included_milli from cloud_accounts where user_id = ?", user).included_milli;
  const githubClaims = () => harness.rows("select github_user_id, user_id from cloud_free_github_claims order by github_user_id");

  // `lock`: ADE Free Models follow the same rule (`freeModelsLockOf`): its reason, or null when unlocked.
  it.each<[string, () => Promise<void>, { state: string; included: number; claims: Row[]; create: number; lock: string | null }]>([
    ["no GitHub connected: no free hours, and a create is refused",
      async () => {}, { state: "no_github", included: 0, claims: [], create: 402, lock: "no_github" }],
    ["a GitHub account younger than 30 days waits, with the card option",
      () => connectGithub(OWNER, 77, 10), { state: "too_new", included: 0, claims: [], create: 402, lock: "too_new" }],
    ["a GitHub account another ADE account claimed is refused; the first keeps it",
      async () => { await connectGithub(OWNER, 77, 40); harness.insert("cloud_free_github_claims", { github_user_id: 77, user_id: OTHER, claimed_at: NOW - DAY }); },
      { state: "used", included: 0, claims: [{ github_user_id: 77, user_id: OTHER }], create: 402, lock: "used" }],
    ["a GitHub account 30 days old claims the free plan",
      () => connectGithub(OWNER, 77, 40), { state: "ok", included: 100_000, claims: [{ github_user_id: 77, user_id: OWNER }], create: 201, lock: null }],
    ["a revoked GitHub connection whose age is still stored gets no free hours",
      async () => { await connectGithub(OWNER, 77, 40); harness.exec("update github_app_grants set state = 'needs_reauth', state_reason = 'bad_refresh_token' where user_id = ?", OWNER); },
      { state: "no_github", included: 0, claims: [], create: 402, lock: "no_github" }],
    ["a former paid customer's card counts for a new GitHub account",
      async () => { await connectGithub(OWNER, 77, 10); harness.exec("update cloud_accounts set stripe_subscription_id = 'sub_old' where user_id = ?", OWNER); },
      { state: "ok", included: 100_000, claims: [{ github_user_id: 77, user_id: OWNER }], create: 201, lock: null }],
    ["an account that used ADE Cloud before the rules keeps its hours with no GitHub",
      async () => { harness.exec("update cloud_accounts set free_github_exempt = 1 where user_id = ?", OWNER); },
      { state: "ok", included: 100_000, claims: [], create: 201, lock: null }],
    ["a card saved with no charge unlocks ADE Free Models for a GitHub account another ADE account used, never its free hours",
      async () => {
        await connectGithub(OWNER, 77, 40);
        harness.insert("cloud_free_github_claims", { github_user_id: 77, user_id: OTHER, claimed_at: NOW - DAY });
        harness.exec("update cloud_accounts set free_card_unlocked_at = ? where user_id = ?", NOW, OWNER);
      },
      { state: "used", included: 0, claims: [{ github_user_id: 77, user_id: OTHER }], create: 402, lock: null }],
  ])("free plan per GitHub account: %s", async (_label, arrange, expected) => {
    withGithub();
    // ADE Free Models reach every account.
    Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all", GRAVITY_LIVE: "1" });
    for (const key of ["gravity_inference", "gravity_live"]) harness.insert("cloud_settings", { key, value: key === "gravity_live" ? "on" : "all", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    await arrange();

    const state = await stateOf();
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    const create = await harness.send(OWNER, "POST", "/cloud/instances", createBody);
    const refusal = create.status === 402 ? ((await create.json()) as { error: Row & { freeGithub?: Row } }).error : null;

    expect({ state: state.freePlan?.github?.state, included: included(), claims: githubClaims(), create: create.status, lock: state.freeModels?.locked?.reason ?? null }).toEqual(expected);
    // Refused for the hold, not for credits spent: the refusal names it, in the dashboard's words.
    if (refusal) expect([refusal.code, refusal.message, refusal.freeGithub?.state]).toEqual(["out_of_hours", state.freePlan?.github?.sentence, expected.state]);
    if (expected.state === "too_new") {
      expect(state.freePlan?.github).toMatchObject({ canUnlockWithCard: true, oldEnoughAt: clock + 20 * DAY });
      expect(state.freeModels?.locked).toMatchObject({ canUnlockWithCard: true, oldEnoughAt: clock + 20 * DAY, githubLogin: "gh77" });
    }
  });

  it.each<[string, () => void, { state: string; included: number }]>([
    ["a new free account gets no free hours while GitHub can't be checked", () => {}, { state: "checking", included: 0 }],
    ["a hold from before stays", () => harness.exec("update cloud_accounts set free_github_hold = 'no_github', included_milli = 0 where user_id = ?", OWNER), { state: "no_github", included: 0 }],
    ["an account that already claimed its GitHub account keeps its hours", () => harness.insert("cloud_free_github_claims", { github_user_id: 77, user_id: OWNER, claimed_at: NOW - DAY }), { state: "ok", included: 100_000 }],
    ["an account that used ADE Cloud before the rules keeps its hours", () => harness.exec("update cloud_accounts set free_github_exempt = 1 where user_id = ?", OWNER), { state: "ok", included: 100_000 }],
    ["a settle that throws holds a new free account's hours", () => {
      withGithub();
      // No GitHub connected, and the write of that hold fails: the settle throws.
      harness.injectFault((sql, params) => /set free_github_hold = \?/.test(sql) && params[0] === "no_github");
    }, { state: "checking", included: 0 }],
  ])("in production, the GitHub rules fail closed: %s", async (_label, arrange, expected) => {
    harness.env.SENTRY_ENVIRONMENT = "production";
    Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all", GRAVITY_LIVE: "1" });
    for (const key of ["gravity_inference", "gravity_live"]) harness.insert("cloud_settings", { key, value: key === "gravity_live" ? "on" : "all", updated_at: NOW });
    seedAccount(harness, OWNER);
    arrange();

    const state = await stateOf();

    expect({ state: state.freePlan?.github?.state, included: included() }).toEqual(expected);
    // ADE Free Models wait on the same check, with nothing to unlock until it is done.
    const lock = state.freeModels?.locked;
    expect(lock ? { reason: lock.reason, canUnlockWithCard: lock.canUnlockWithCard } : null)
      .toEqual(expected.state === "ok" ? null : { reason: expected.state, canUnlockWithCard: expected.state !== "checking" });
  });

  const WARNED = { warned_80_at: NOW - 2 * HOUR, warned_95_at: NOW - HOUR, warned_zero_at: NOW - HOUR };
  it.each<[string, Row, { included: number; warnings: Array<number | null> }]>([
    ["a free period that began on fewer hours gets today's free hours at once, and its hour warnings clear", { included_milli: 25_000, used_milli: 25_000, ...WARNED }, { included: 50_000, warnings: [null, null, null] }],
    ["an account refused the free plan keeps 0", { included_milli: 0, free_refused_at: NOW - DAY }, { included: 0, warnings: [null, null, null] }],
    ["a paid period keeps its own hours and warnings", { plan: "paid", paid_plan: "plus", included_milli: 50_000, warned_80_at: NOW - HOUR }, { included: 50_000, warnings: [NOW - HOUR, null, null] }],
  ])("free hours raised by a release: %s", async (_label, overrides, expected) => {
    seedAccount(harness, OWNER, overrides);

    const state = await stateOf();

    const row = harness.row("select warned_80_at, warned_95_at, warned_zero_at from cloud_accounts where user_id = ?", OWNER);
    expect({ included: included(), warnings: [row.warned_80_at, row.warned_95_at, row.warned_zero_at] }).toEqual(expected);
    expect(state.hours.includedMilli).toBe(expected.included);
  });

  it("two ADE accounts claiming one GitHub account at once: one gets the free plan, the other is refused", async () => {
    withGithub();
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    await connectGithub(OWNER, 77, 40);
    await connectGithub(OTHER, 77, 40);

    // OTHER claims after OWNER found the GitHub account unclaimed and before OWNER's claim lands.
    landBefore(/insert into cloud_free_github_claims/, () => stateOf(OTHER));
    const owner = await stateOf(OWNER);

    expect(githubClaims()).toEqual([{ github_user_id: 77, user_id: OTHER }]);
    expect([owner.freePlan?.github?.state, included(OWNER)]).toEqual(["used", 0]);
    expect([(await stateOf(OTHER)).freePlan?.github?.state, included(OTHER)]).toEqual(["ok", 100_000]);
  });

  it("switching GitHub accounts never lets one GitHub account feed two free plans", async () => {
    withGithub();
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    await connectGithub(OWNER, 77, 40);
    await stateOf(OWNER);
    // OWNER connects another GitHub account; OTHER connects OWNER's first one.
    harness.exec("update github_app_grants set github_user_id = 88 where user_id = ?", OWNER);
    harness.exec("insert into github_account_ages (github_user_id, github_created_at, failures) values (88, ?, 0)", clock - 40 * DAY);
    await connectGithub(OTHER, 77, 40);

    expect((await stateOf(OWNER)).freePlan?.github?.state).toBe("ok");
    expect([(await stateOf(OTHER)).freePlan?.github?.state, included(OTHER)]).toEqual(["used", 0]);
    expect(githubClaims()).toEqual([{ github_user_id: 77, user_id: OWNER }]);
  });

  it("GitHub down holds the hours and asks again after a wait; a revoked GitHub account means connect again", async () => {
    withGithub();
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    await connectGithub(OWNER, 77, null);
    githubUser.push(() => new Response("busy", { status: 502 }));

    expect((await stateOf()).freePlan?.github?.state).toBe("checking");
    expect(included()).toBe(0);
    // Inside the wait, no second call to GitHub; after it, GitHub answers and the hours come back.
    clock += 60_000;
    expect((await stateOf()).freePlan?.github?.state).toBe("checking");
    expect(githubCalls).toBe(1);
    clock += 5 * 60_000;
    expect((await stateOf()).freePlan?.github?.state).toBe("ok");
    expect([githubCalls, included()]).toEqual([2, 50_000]);

    // A GitHub account deleted (or the App revoked) before its age was read: connect GitHub again.
    await connectGithub(OTHER, 99, null);
    githubUser.push(() => new Response("{}", { status: 401 }));
    expect((await stateOf(OTHER)).freePlan?.github?.state).toBe("no_github");
  });

  /** Stripe's signed webhook, as the billing tests send it. */
  async function stripeWebhook(event: Row): Promise<Response> {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(clock / 1000);
    const signature = createHmac("sha256", WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest("hex");
    return handleCloudBillingPublicRequest(new Request("https://directory.test/webhooks/stripe", {
      method: "POST", headers: { "stripe-signature": `t=${timestamp},v1=${signature}` }, body,
    }), harness.env);
  }

  it("a card saved with no charge unlocks a new GitHub account's free hours, once per card; a card that didn't save unlocks nothing", async () => {
    Object.assign(harness.env, { RESEND_API_KEY: "resend-key", CLOUD_ALERT_EMAIL: "owner@example.test" });
    withGithub();
    seedAccount(harness, OWNER, { stripe_customer_id: "cus_1" });
    await connectGithub(OWNER, 77, 10);
    expect((await stateOf()).freePlan?.github?.state).toBe("too_new");
    harness.net.once.push(
      { match: /GET .*\/customers\/cus_1\/payment_methods/, reply: harness.net.reply({ data: [] }) },
      { match: /POST .*\/checkout\/sessions$/, reply: harness.net.reply({ id: "cs_1", url: "https://checkout.stripe.test/setup" }) },
    );

    const opened = await harness.send(OWNER, "POST", "/cloud/billing/free-unlock", {});
    expect(await opened.json()).toEqual({ url: "https://checkout.stripe.test/setup", unlocked: false });
    expect(providerCalls(harness, /POST .*\/checkout\/sessions$/).at(-1)?.body).toMatchObject({ mode: "setup", "metadata[ade_purpose]": "free_unlock" });
    expect(included()).toBe(0);

    const session = { id: "cs_1", object: "checkout.session", mode: "setup", status: "complete", setup_intent: "seti_1", client_reference_id: OWNER, metadata: { ade_user_id: OWNER, ade_purpose: "free_unlock" } };
    harness.net.once.push({ match: /GET .*\/setup_intents\/seti_1\?expand/, reply: harness.net.reply({ id: "seti_1", status: "requires_payment_method" }) });
    expect((await stripeWebhook({ id: "evt_unlock_failed", type: "checkout.session.completed", data: { object: session } })).status).toBe(200);
    expect([harness.row("select free_card_unlocked_at from cloud_accounts where user_id = ?", OWNER).free_card_unlocked_at, included()]).toEqual([null, 0]);

    // The card comes with the intent (`expand[]=payment_method`): its fingerprint is what one free unlock is held against.
    const card = (pm: string) => ({ id: pm, object: "payment_method", card: { fingerprint: "fp_card_1" } });
    harness.net.once.push({ match: /GET .*\/setup_intents\/seti_1\?expand/, reply: harness.net.reply({ id: "seti_1", status: "succeeded", payment_method: card("pm_1") }) });
    expect((await stripeWebhook({ id: "evt_unlock", type: "checkout.session.completed", data: { object: session } })).status).toBe(200);

    expect(harness.row("select free_card_unlocked_at, free_github_hold from cloud_accounts where user_id = ?", OWNER)).toEqual({ free_card_unlocked_at: clock, free_github_hold: null });
    expect([included(), githubClaims()]).toEqual([50_000, [{ github_user_id: 77, user_id: OWNER }]]);
    // A card already unlocked: the route says so and opens nothing.
    expect(await (await harness.send(OWNER, "POST", "/cloud/billing/free-unlock", {})).json()).toEqual({ url: null, unlocked: true });

    // The same card on a second new account unlocks nothing, comes off that customer, and alerts the owner once,
    // also when Stripe sends the completion again.
    seedAccount(harness, OTHER, { stripe_customer_id: "cus_2" });
    await connectGithub(OTHER, 88, 10);
    expect((await stateOf(OTHER)).freePlan?.github?.state).toBe("too_new");
    const otherSession = { ...session, id: "cs_2", setup_intent: "seti_2", client_reference_id: OTHER, metadata: { ade_user_id: OTHER, ade_purpose: "free_unlock" } };
    for (const eventId of ["evt_reuse", "evt_reuse_again"]) {
      harness.net.once.push({ match: /GET .*\/setup_intents\/seti_2\?expand/, reply: harness.net.reply({ id: "seti_2", status: "succeeded", payment_method: card("pm_2") }) });
      expect((await stripeWebhook({ id: eventId, type: "checkout.session.completed", data: { object: otherSession } })).status).toBe(200);
    }
    expect([harness.row("select free_card_unlocked_at from cloud_accounts where user_id = ?", OTHER).free_card_unlocked_at, included(OTHER), (await stateOf(OTHER)).freePlan?.github?.state])
      .toEqual([null, 0, "too_new"]);
    expect(providerCalls(harness, /POST .*\/payment_methods\/pm_2\/detach$/).length).toBeGreaterThan(0);
    expect(harness.rows("select card_fingerprint, user_id from cloud_free_card_claims")).toEqual([{ card_fingerprint: "fp_card_1", user_id: OWNER }]);
    expect(providerCalls(harness, /POST https:\/\/api\.resend\.com\/emails$/).map((call) => String(call.body?.subject)).filter((subject) => /used again/.test(subject)))
      .toEqual(["DAEX Cloud: a card was used again for free credits"]);
  });

  it("the owner's block: only the owner token reaches it; it cuts off, stops and cancels the account, and puts its GitHub account and saved card on the block list until unblocked", async () => {
    withGithub();
    harness.env.CLOUD_OWNER_TOKEN = "owner-token-test";
    const owner = (path: string, body: Row, bearer = "owner-token-test") => handleCloudRequest(new Request(`https://directory.test/cloud/owner/${path}`, {
      method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(body),
    }), harness.env);
    const blocks = () => harness.rows("select user_id, github_user_id, card_fingerprint from cloud_blocks order by card_fingerprint");
    seedAccount(harness, OWNER, plus);
    harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: [] } });
    await connectGithub(OWNER, 77, 400);
    seedComputer(harness);
    provide(harness);
    expect((await harness.send(OWNER, "GET", "/cloud/account")).status).toBe(200);

    // An account's own sign-in is not the owner's token.
    expect([(await owner("block", { userId: OWNER }, tokens[OWNER]!)).status, (await owner("block", { userId: OWNER }, "wrong")).status]).toEqual([401, 401]);
    expect(blocks()).toEqual([]);

    harness.net.once.push({ match: /GET .*\/customers\/cus_1\/payment_methods/, reply: harness.net.reply({ data: [{ id: "pm_9", card: { fingerprint: "fp_saved" } }] }) });
    expect((await owner("block", { userId: OWNER, reason: "spam" })).status).toBe(200);
    expect(blocks()).toEqual([{ user_id: OWNER, github_user_id: 77, card_fingerprint: "fp_saved" }]);
    expect(providerCalls(harness, new RegExp(`PATCH .*/instances/${INSTANCE}$`)).map((call) => call.body)).toEqual([{ network: "deny-all" }]);
    expect(providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/stop$`))).toHaveLength(1);
    expect(providerCalls(harness, /DELETE .*\/subscriptions\/sub_1$/).map((call) => call.body)).toEqual([{ prorate: "false", invoice_now: "false" }]);
    // Blocked is read-only: the reads in `CLOUD_BLOCKED_READ_ROUTES` answer, anything that does work is refused.
    const blockedAccount = await harness.send(OWNER, "GET", "/cloud/account");
    expect([blockedAccount.status, ((await blockedAccount.json()) as { blocked?: boolean }).blocked]).toEqual([200, true]);
    expect(await (await harness.send(OWNER, "GET", "/cloud/access")).json()).toEqual({ enabled: false, readOnly: true, reason: expect.any(String) });
    expect((await harness.send(OWNER, "GET", "/cloud/lanes/without-computer")).status).toBe(200);
    // Saved @ menus read like saved chats: nothing saved here, so not found, not refused.
    expect((await harness.send(OWNER, "GET", "/cloud/mentions/key-a?project=github.com%2Facme%2Fweb")).status).toBe(404);
    for (const [method, url] of [["POST", `/cloud/instances/${INSTANCE}/start`], ["GET", "/cloud/instances"], ["POST", "/cloud/chats/key/chat/messages"], ["DELETE", "/cloud/chats/key/chat"], ["POST", "/cloud/integrations/linear/query"], ["PUT", "/cloud/limits"]] as const) {
      const refused = await harness.send(OWNER, method, url, method === "GET" ? undefined : {});
      expect([url, refused.status, ((await refused.json()) as { error?: { code?: string } }).error?.code]).toEqual([url, 403, "account_blocked"]);
    }

    // The blocked GitHub account on a new ADE account gets no free plan.
    seedAccount(harness, OTHER);
    await connectGithub(OTHER, 77, 400);
    expect([(await stateOf(OTHER)).freePlan?.github?.state, included(OTHER)]).toEqual(["used", 0]);

    // Unblocked: the account's rows go with its GitHub account and card, the account works again,
    // and its computer gets the internet back but stays stopped (the person starts it).
    expect((await owner("unblock", { userId: OWNER })).status).toBe(200);
    expect(blocks()).toEqual([]);
    expect((await harness.send(OWNER, "GET", "/cloud/account")).status).toBe(200);
    expect(providerCalls(harness, new RegExp(`PATCH .*/instances/${INSTANCE}$`)).map((call) => call.body)).toEqual([{ network: "deny-all" }, { network: "allow-all" }]);
    expect(computer(harness).status).toBe("stopped");
  });

  it.each<[string, number, string[]]>([
    ["five sign-ups from one address within an hour raise the alarm", 5, ["5 sign-ups from one IP address within an hour from 10:00 UTC"]],
    ["four do not", 4, []],
  ])("the daily report's abuse lines: %s; a computer at full CPU for hours with no chat turn is listed", async (_label, signups, burstLines) => {
    Object.assign(harness.env, { RESEND_API_KEY: "resend-key", CLOUD_ALERT_EMAIL: "owner@example.test", CLOUD_CHAT_MASTER_KEY: Buffer.alloc(32, 3).toString("base64") });
    const day = new Date(NOW - DAY).toISOString().slice(0, 10);
    const dayStart = Date.parse(`${day}T00:00:00Z`);
    seedAccount(harness, OWNER);
    seedComputer(harness);
    provide(harness);
    const secret = Buffer.from("clerk-webhook-secret-for-this-test");
    for (let index = 0; index < signups; index += 1) {
      const body = JSON.stringify({ type: "user.created", data: { id: `user_burst_${index}`, created_at: dayStart + 10 * HOUR + index * 10 * 60_000 }, event_attributes: { http_request: { client_ip: "203.0.113.9", user_agent: "x" } } });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", secret).update(`msg_${index}.${timestamp}.${body}`).digest("base64");
      await handleSignupAnalyticsRequest(new Request("https://directory.test/webhooks/clerk", {
        method: "POST", headers: { "svix-id": `msg_${index}`, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` }, body,
      }), { DB: harness.DB, CLERK_WEBHOOK_SIGNING_SECRET: `whsec_${secret.toString("base64")}`, CLOUD_CHAT_MASTER_KEY: harness.env.CLOUD_CHAT_MASTER_KEY } as never);
    }
    // The raw address is never stored.
    expect(JSON.stringify(harness.rows("select * from cloud_signup_ips"))).not.toContain("203.0.113.9");
    clock = dayStart + 20 * HOUR;
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/cpu-report`, { since: dayStart + 15 * HOUR, minutes: 300, cpuPercent: 97 })).status).toBe(200);
    clock = NOW;

    await runDailyCostReport(harness.env, day);

    const report = String(providerCalls(harness, /POST https:\/\/api\.resend\.com\/emails$/).at(-1)?.body?.text ?? "");
    expect(report).toContain(`Computer ${INSTANCE} of account ${OWNER} (free) ran at 97% CPU or more for 5 hours from 15:00 UTC with no chat turn or agent working.`);
    for (const line of burstLines) expect(report).toContain(line);
    if (!burstLines.length) expect(report).not.toContain("sign-ups from one IP address");
  });
});

/**
 * A cheaper plan's limits free only the computers the person picked
 * (`planCleanup.ts`). The run deletes computers with nobody watching, from
 * the cron only, so a test is the one way to prove it frees exactly the pick,
 * never deletes a computer whose lanes aren't saved when `push` is on, never
 * wakes one, and never one whose pick no longer applies.
 */
describe("ADE Cloud plan cleanup", () => {
  const NEWER = ["newer000001", "newer000002", "newer000003"];
  const quiet = JSON.stringify({ result: { interruptedChats: 0, interruptedClis: 0, stillRunning: 0, chatsUploaded: 0, chatsNotUploaded: 0, timedOut: false } });
  const REPORT = "a".repeat(32);

  /** The free plan allows 3 computers; the person picked the oldest of 4, each lane's work saved first. */
  function seedOverFreePlan(): void {
    seedAccount(harness, OWNER, { plan_cleanup_choice_json: JSON.stringify({ planId: "free", push: true, instanceIds: [INSTANCE], at: NOW - HOUR }) });
    seedComputer(harness, { created_at: NOW - 40 * DAY, machine_key: "key-a" });
    provide(harness);
    NEWER.forEach((id, index) => seedComputer(harness, { instance_id: id, created_at: NOW - (10 - index) * DAY, disk_gb: 2 }));
  }

  /**
   * An awake computer's two answers, in order: prepare-stop, then save-for-rest.
   * Its save posts its backup report (`lanes`) as the real computer does,
   * before the exec answers; `lanes` null is an ADE older than lane backups.
   */
  function answerExecs(prepare: string, lanes: Row[] | null): void {
    harness.net.once.push({ match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`), reply: harness.net.reply({ exit_code: 0, stdout: prepare, stderr: "" }) });
    if (!lanes) {
      harness.net.once.push({ match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`), reply: harness.net.reply(OLD_ADE_EXEC) });
      return;
    }
    const saved = JSON.stringify({ result: { ok: true, capsules: 0, sessions: 0, git: 0, skipped: 0, backups: { reportId: REPORT, state: "current", saved: 0, unchanged: 0, clean: lanes.length, failed: 0 } } });
    harness.net.once.push({ match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`), reply: harness.net.reply({ exit_code: 0, stdout: saved, stderr: "" }) });
    harness.net.after.push({
      match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`),
      run: async () => {
        // The first exec (prepare-stop) passes; the report lands during the second.
        harness.net.after.push({
          match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`),
          run: async () => {
            const sent = await harness.send(OWNER, "POST", "/cloud/backups/report", { instanceId: INSTANCE, reportId: REPORT, complete: true, lanes });
            expect(sent.status).toBe(200);
          },
        });
      },
    });
  }

  const run = async () => runPlanCleanupPicks(harness.env, createCloudProvider("provider-key"), clock);
  const cleanLane = { laneId: "lane_main", state: "clean" };

  // `arrange` may return the reason a kept computer shows. `unfreezes`: an
  // awake computer kept after a confirmed prepare takes work again at once.
  it.each<[string, () => string | void, boolean, boolean]>([
    ["awake, every lane saved in place: freed", () => answerExecs(quiet, [cleanLane, { laneId: "lane_x", state: "clean" }]), true, false],
    ["awake, a lane too large to save: kept with the sentence", () => answerExecs(quiet, [{ laneId: "lane_x", laneName: "big", state: "too_large" }]), false, true],
    ["awake, an ADE older than lane backups: kept", () => answerExecs(quiet, null), false, true],
    // Not confirmed: the computer ends its own freeze.
    ["agents still running after prepare-stop: kept", () => answerExecs(JSON.stringify({ result: { stillRunning: 1, chatsNotUploaded: 0, timedOut: true } }), [cleanLane]), false, false],
    ["the person bought Plus while it saved, so the pick no longer applies: not freed", () => {
      answerExecs(quiet, [cleanLane]);
      harness.net.after.push({ match: new RegExp(`GET .*/instances/${INSTANCE}$`), run: () => { harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_status = 'active' where user_id = ?", OWNER); } });
    }, false, true],
    ["a move of it that began while it saved: not freed, so the move keeps its files", () => {
      answerExecs(quiet, [cleanLane]);
      harness.net.after.push({ match: new RegExp(`GET .*/instances/${INSTANCE}$`), run: () => { seedComputer(harness, { instance_id: "pending_move_target", moving_from: INSTANCE, status: "provisioning", created_at: NOW }); } });
    }, false, true],
    ["asleep, rested with every lane saved: freed with no start and no command", () => {
      harness.exec("update cloud_computers set status = 'sleeping', awake_since = null, backup_rest_at = ? where instance_id = ?", NOW - HOUR, INSTANCE);
      harness.net.instances.get(INSTANCE)!.status = "sleeping";
    }, true, false],
    ["asleep, its last save failed: kept, never woken", () => {
      harness.exec("update cloud_computers set status = 'sleeping', awake_since = null, backup_report_id = ?, backup_report_state = 'failed' where instance_id = ?", REPORT, INSTANCE);
      harness.net.instances.get(INSTANCE)!.status = "sleeping";
      return "DAEX couldn't save this lane's work.";
    }, false, false],
    ["asleep, it rested before its ADE saved lane work: kept, never woken, and told it isn't a failure", () => {
      harness.exec("update cloud_computers set status = 'sleeping', awake_since = null where instance_id = ?", INSTANCE);
      harness.net.instances.get(INSTANCE)!.status = "sleeping";
      return CLOUD_BACKUP_NEVER_SAVED_SENTENCE;
    }, false, false],
  ])("%s", async (_label, arrange, freed, unfreezes) => {
    seedOverFreePlan();
    const keptReason = arrange();
    const startedAs = harness.net.instances.get(INSTANCE)!.status;

    await run();

    expect(computer(harness).deleted_at != null).toBe(freed);
    // Never a wake: every wake is use.
    expect(providerCalls(harness, /POST .*\/(start|stop|sleep)$/)).toEqual([]);
    if (startedAs === "sleeping") expect(providerCalls(harness, /POST .*\/exec$/)).toEqual([]);
    // Never a commit or a push.
    const commands = providerCalls(harness, /POST .*\/exec$/).map((call) => String(call.body?.command));
    expect(commands).not.toContainEqual(expect.stringContaining("push-work"));
    // An awake computer freezes new work from its prepare until the delete, so nothing written after the save is lost.
    if (startedAs !== "sleeping") expect(commands[0]).toContain("ade cloud prepare-stop --timeout 40 --for-delete --json");
    expect(commands.filter((command) => command.includes("ade cloud unfreeze"))).toHaveLength(unfreezes ? 1 : 0);
    if (!freed) expect([harness.net.instances.get(INSTANCE)?.status, computer(harness).status]).toEqual([startedAs, startedAs]);
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(freed ? 1 : 0);
    // Only the pick: the newer computers are never touched.
    for (const id of NEWER) expect(computer(harness, id).deleted_at).toBeNull();
    if (keptReason) {
      const done = JSON.parse(String(harness.row("select plan_cleanup_result_json from cloud_accounts where user_id = ?", OWNER).plan_cleanup_result_json)) as { kept: Array<{ reason: string }> };
      expect(done.kept[0]!.reason).toContain(keptReason);
    }
  });

  it("a downgrade's pick is checked before Stripe is asked, then only the picked computers are freed, each saved before its delete", async () => {
    harness.env.STRIPE_PRO_PRICE_ID = "price_pro";
    seedAccount(harness, OWNER, { plan: "paid", paid_plan: "pro", included_milli: 600_000, stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1", stripe_status: "active" });
    harness.net.subscriptions.set("sub_1", { status: "active", customer: "cus_1", items: { data: [{ id: "si_plan", price: { id: "price_pro" } }, { id: "si_extra", price: { id: "price_extra" } }] } });
    // 4 computers against Plus's 3: a pick that frees none leaves the account over, freeing the oldest fits.
    seedComputer(harness, { disk_gb: 44, created_at: NOW - 40 * DAY, machine_key: "key-a" });
    provide(harness);
    for (const id of [SECOND, "third1234567", "fourth123456"]) {
      seedComputer(harness, { instance_id: id, disk_gb: 4, created_at: NOW - 10 * DAY });
      provide(harness, id);
    }
    const downgrade = (instanceIds: string[]) => harness.send(OWNER, "POST", "/cloud/billing/checkout", { plan: "plus", cleanup: { push: true, instanceIds } });
    const stored = () => harness.row("select paid_plan_next, plan_cleanup_choice_json is not null as picked from cloud_accounts where user_id = ?", OWNER);

    const refused = await downgrade([]);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error?: { code?: string } }).error?.code).toBe("cleanup_does_not_fit");
    expect(providerCalls(harness, /\/subscription_items\//)).toHaveLength(0);
    expect(stored()).toEqual({ paid_plan_next: null, picked: 0 });

    const made = await downgrade([INSTANCE]);
    expect(await made.json()).toEqual({ url: null, change: "next_period", freeing: [INSTANCE] });
    expect(stored()).toEqual({ paid_plan_next: "plus", picked: 1 });

    answerExecs(quiet, [cleanLane]);
    await run();
    expect([computer(harness).deleted_at != null, computer(harness, SECOND).deleted_at != null]).toEqual([true, false]);
    const savedAt = harness.net.calls.findIndex((call) => call.url.endsWith(`/instances/${INSTANCE}/exec`) && String(call.body?.command).includes("ade cloud save-for-rest"));
    const deletedAt = harness.net.calls.findIndex((call) => call.method === "DELETE" && call.url.endsWith(`/instances/${INSTANCE}`));
    expect(savedAt).toBeGreaterThan(-1);
    expect(deletedAt).toBeGreaterThan(savedAt);
    expect(providerCalls(harness, new RegExp(`(POST|DELETE) .*/instances/${SECOND}`))).toEqual([]);

    // Nothing left to free: the next tick finishes the pick.
    await run();
    expect(stored()).toEqual({ paid_plan_next: "plus", picked: 0 });
  });
});

/**
 * The idle cleanup (`idleCleanup.ts`) deletes unused computers from the cron
 * with nobody watching, so a test is the one way to prove the deletes that
 * must not happen: before the time the warning announced (a plan change
 * included), when a lane isn't saved, for an account out of hours,
 * for a computer used since its warning or while its save ran, and for one
 * with a timed wake-up booked; and that a failure never repeats every minute.
 */
describe("ADE Cloud idle cleanup", () => {
  const BRANCH = "ade/pricing-page";
  const run = async () => runIdleCleanup(harness.env, createCloudProvider("provider-key"), clock);
  const execs = () => providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/exec$`));
  const deletes = () => providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`));
  const wakes = () => providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/(start|stop|sleep)$`));
  /** Every email the cleanup sent, as Resend got it. */
  const emails = () => providerCalls(harness, /POST https:\/\/api\.resend\.com/).map((call) => ({ subject: String(call.body?.subject), text: String(call.body?.text) }));

  beforeEach(() => {
    Object.assign(harness.env, { RESEND_API_KEY: "resend-key", CLERK_SECRET_KEY: "sk_test" });
    seedAccount(harness, OWNER);
    // The account's address, for every email the run sends.
    for (let index = 0; index < 8; index += 1) {
      harness.net.once.push({ match: /GET https:\/\/api\.clerk\.com\/v1\/users\//, reply: harness.net.reply({ primary_email_address_id: "e1", email_addresses: [{ id: "e1", email_address: "person@example.test" }] }) });
    }
  });

  /** A sleeping lane computer last used `idleMs` ago, rested with every lane saved, with the ignored files it reported. */
  function seedIdle(idleMs: number, overrides: Row = {}): void {
    seedComputer(harness, {
      status: "sleeping",
      awake_since: null,
      last_awake_at: clock - idleMs,
      status_changed_at: clock - idleMs,
      created_at: clock - 30 * DAY,
      machine_key: "key-a",
      lane_id: "lane_pricing",
      lane_name: "pricing-page",
      lane_project_origin: "github.com/acme/web",
      lane_branch: BRANCH,
      backup_report_id: "b".repeat(32),
      backup_report_state: "current",
      backup_rest_at: clock - idleMs,
      ignored_files_json: JSON.stringify({ checkedAt: clock - idleMs, paths: [".env", "prisma/dev.db"], more: 1, rebuildable: 2 }),
      ...overrides,
    });
    provide(harness, INSTANCE, "sleeping");
  }

  it("a free computer is warned at 2 days, emailed again 6 hours before, and deleted no sooner than announced, with no wake, its lane kept", async () => {
    seedIdle(2 * DAY + 60_000);
    await run();
    const announced = computer(harness).idle_deletes_at as number;
    // The full day's lead from the warning.
    expect(announced).toBe(NOW + DAY);
    expect(emails()).toHaveLength(1);
    expect(emails()[0]!.subject).toBe("The computer for pricing-page will be deleted in 1 day");
    expect(emails()[0]!.text).toContain("these won't be kept: .env, prisma/dev.db and 1 more");

    // An overlapping tick sends nothing twice.
    await run();
    expect(emails()).toHaveLength(1);

    clock = announced - 6 * HOUR;
    await run();
    expect(emails()).toHaveLength(2);

    clock = announced - 60_000;
    await run();
    expect(deletes()).toEqual([]);

    clock = announced;
    await run();
    // Deleted as it rests: never started, no command run on it, nothing pushed.
    expect([wakes(), execs()]).toEqual([[], []]);
    expect(deletes()).toHaveLength(1);
    expect(computer(harness).deleted_at).toBe(announced);
    expect(harness.rows("select action from cloud_power_log where instance_id = ? and action = 'start'", INSTANCE)).toEqual([]);
    expect(meteredMilli(harness)).toBe(0);
    expect(harness.row("select reason from cloud_delete_log where instance_id = ?", INSTANCE).reason).toBe("idle_cleanup");
    // The power log says it went, and on which day's rule.
    expect(harness.rows("select action, reason, created_at from cloud_power_log where instance_id = ?", INSTANCE)).toEqual([{ action: "delete", reason: "idle_cleanup_day_3", created_at: announced }]);
    expect(harness.row("select lane_name, branch_ref, reason from cloud_lanes_without_computer where lane_id = 'lane_pricing'"))
      .toEqual({ lane_name: "pricing-page", branch_ref: BRANCH, reason: "idle_cleanup" });
    expect(emails().at(-1)!.text).toContain("nothing was pushed");
  });

  /** Warned a day ago on Free, its announced time now, its last email sent: due unless something below stops it. */
  const dueRow: Row = { idle_warned_at: NOW - DAY, idle_deletes_at: NOW, idle_emailed_at: NOW - 6 * HOUR };
  const notSaved: Row = { backup_rest_at: null, backup_report_state: "failed", backup_problems_json: JSON.stringify([{ laneId: "lane_pricing", laneName: "pricing-page", reason: "Git LFS files can't travel; push them first. ADE can't save this lane's work until then." }]) };

  it.each<[string, Row, () => Promise<void> | void, boolean]>([
    ["a lane isn't saved: kept as it rests, never woken, and told why", notSaved, () => {}, true],
    ["it slept on the provider's own timer, with no save: kept", { backup_rest_at: null }, () => {}, true],
    ["it rested before its ADE saved lane work: kept, and no email (nothing failed)", { backup_rest_at: null, backup_report_id: null, backup_report_state: null }, () => {}, false],
    ["the account is out of hours: never swept", {}, () => {
      harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    }, false],
    ["the computer was used after its warning: the clock restarts", {}, () => {
      harness.exec("update cloud_computers set last_awake_at = ? where instance_id = ?", NOW - HOUR, INSTANCE);
    }, false],
    ["the person pressed Keep it: the clock restarts with no wake", {}, async () => {
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/keep`)).status).toBe(200);
    }, false],
    ["a paid computer announced for later moved to Free: the announced time holds", {}, () => {
      harness.exec("update cloud_computers set idle_deletes_at = ?, idle_warned_at = ?, idle_emailed_at = ? where instance_id = ?", NOW + 2 * DAY, NOW - DAY, NOW - DAY, INSTANCE);
    }, false],
    ["a timed wake-up is booked weeks ahead: in use until it fires", {}, () => {
      harness.insert("cloud_wakes", { user_id: OWNER, instance_id: INSTANCE, wake_url: "https://box.agent37.app", wake_at: NOW + 20 * DAY, updated_at: NOW });
    }, false],
  ])("not deleted: %s", async (_label, row, arrange, held) => {
    seedIdle(3 * DAY + HOUR, { ...dueRow, ...row });
    await arrange();

    await run();

    expect(deletes()).toEqual([]);
    expect(computer(harness).deleted_at).toBeNull();
    // Kept as it is: never started, nothing run on it.
    expect([wakes(), execs()]).toEqual([[], []]);
    expect([harness.net.instances.get(INSTANCE)?.status, computer(harness).status]).toEqual(["sleeping", "sleeping"]);
    if (!held) expect(emails()).toEqual([]);
    if (held) {
      expect(String(computer(harness).idle_held_reason)).toContain("DAEX couldn't save this lane's work.");
      expect(emails().map((email) => email.subject)).toEqual(["DAEX didn't delete pricing-page's computer because it couldn't save its work"]);
      // A day later it reads again, and still deletes and wakes nothing.
      clock = NOW + DAY;
      await run();
      expect([deletes(), wakes(), execs()]).toEqual([[], [], []]);
      expect(emails()).toHaveLength(1);
      // Once it rests with its lanes saved (its next real use), the next read deletes it, still with no wake.
      harness.exec("update cloud_computers set backup_rest_at = ?, backup_report_state = 'current', backup_problems_json = null where instance_id = ?", clock, INSTANCE);
      clock = NOW + 3 * DAY + HOUR;
      await run();
      expect(wakes()).toEqual([]);
      expect(deletes()).toHaveLength(1);
    }
  });

  // The kind reaches the desktop and the phone: read from the stored reason
  // with the product name ignored, so what an older computer stored as "ADE …" maps the same.
  it.each<[string, string, CloudIdleHeldKind]>([
    ["a reason that names what to fix", "DAEX couldn't save this lane's work. pricing-page: Git LFS files can't travel; push them first. DAEX can't save this lane's work until then.", "fix_named"],
    ["a reason stored before the rename that the person can't act on", "ADE couldn't save this lane's work. pricing-page: ADE couldn't reach GitHub to check this lane's work. It checks again at the next rest.", "none"],
    ["a reason it doesn't know", "DAEX couldn't save this lane's work. pricing-page: something new went wrong.", "open_once"],
  ])("a held computer's kind on the account: %s", async (_label, reason, kind) => {
    seedIdle(3 * DAY + HOUR, { ...dueRow, idle_held_at: NOW - HOUR, idle_held_reason: reason, idle_held_count: 1 });

    const account = (await (await harness.send(OWNER, "GET", "/cloud/account")).json()) as CloudAccountState;

    expect(account.dueForDeletion?.map((entry) => entry.held?.kind)).toEqual([kind]);
  });

  it("a person who starts the computer while the cleanup reads it keeps it, awake", async () => {
    seedIdle(3 * DAY + HOUR, dueRow);
    // Lands as the run reads the computer, before the delete claim.
    harness.net.after.push({
      match: new RegExp(`GET .*/instances/${INSTANCE}$`),
      run: async () => {
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, {})).status).toBe(200);
      },
    });

    await run();

    expect(deletes()).toEqual([]);
    expect(computer(harness).deleted_at).toBeNull();
    expect([harness.net.instances.get(INSTANCE)?.status, computer(harness).status]).toEqual(["running", "running"]);
    // The start took it out of rest: its lanes may change, so the backups it rested with no longer count.
    expect(computer(harness).backup_rest_at).toBeNull();
  });

  it("Keep it pressed once the delete is under way is refused, never answered and then ignored", async () => {
    seedIdle(3 * DAY + HOUR, dueRow);
    let keep: Response | null = null;
    // Lands as the delete reads the computer's last events, just before the provider delete.
    harness.net.after.push({
      match: new RegExp(`GET .*/instances/${INSTANCE}/events$`),
      run: async () => { keep = await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/keep`); },
    });

    await run();

    expect(keep!.status).toBe(409);
    expect(computer(harness).deleted_at).toBe(NOW);
  });

  it("a delete the provider refuses waits before it runs again, never every minute", async () => {
    seedIdle(3 * DAY + HOUR, dueRow);
    harness.net.once.push({ match: new RegExp(`DELETE .*/instances/${INSTANCE}$`), reply: harness.net.reply({ error: { code: "server_error" } }, 500) });
    await run();
    expect(computer(harness).deleted_at).toBeNull();
    expect(deletes()).toHaveLength(1);

    clock = NOW + 60_000;
    await run();
    expect(deletes()).toHaveLength(1);

    clock = NOW + HOUR;
    await run();
    expect(computer(harness).deleted_at).toBe(clock);
    // Each try is a power log row: the refused one, then the delete.
    expect(harness.rows("select action, reason, created_at from cloud_power_log where instance_id = ? order by id", INSTANCE)).toEqual([
      { action: "delete_failed", reason: "idle_cleanup_day_3", created_at: NOW },
      { action: "delete", reason: "idle_cleanup_day_3", created_at: NOW + HOUR },
    ]);
  });

  it("a used computer is warned again only 2 days after its last use", async () => {
    seedIdle(2 * DAY + 60_000);
    await run();
    expect(computer(harness).idle_warned_at).toBe(NOW);

    harness.exec("update cloud_computers set last_awake_at = ? where instance_id = ?", NOW + HOUR, INSTANCE);
    clock = NOW + DAY + HOUR;
    await run();
    expect(computer(harness).idle_warned_at).toBeNull();
    expect(emails()).toHaveLength(1);

    clock = NOW + HOUR + 2 * DAY;
    await run();
    expect(computer(harness).idle_warned_at).toBe(clock);
    expect(computer(harness).idle_deletes_at).toBe(NOW + HOUR + 3 * DAY);
  });
});

/*
 * The server launcher (C6) and `/cloud/*` from a browser (C7): the launch id's
 * replay, the one-time join code's rules, and the CORS gate. The join is the
 * one `/cloud` route with no account token, so its code is the whole proof.
 */
describe("ADE Cloud server launcher", () => {
  const LAUNCH = "0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10";
  const USER_CODE = "BCDF-2345";
  const WEB = "https://app.ade.test";
  const launchBody = {
    launchId: LAUNCH,
    kind: "chat",
    sizeId: "small",
    project: { origin: "https://github.com/Acme/Widgets.git" },
    lane: { id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", name: "Fix the login page" },
    chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix the login page." },
  };

  beforeEach(() => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.env.WEB_CLIENT_ORIGIN = WEB;
    seedAccount(harness, OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
  });

  const madeCalls = () => providerCalls(harness, /POST .*\/instances$/);
  const joinCode = (): string => (madeCalls()[0]!.body!.env as Record<string, string>).ADE_LAUNCH_JOIN!;
  const join = (body: Record<string, unknown>, instanceId = "madenew12345", address = "203.0.113.7") => {
    const request = new Request(`https://directory.test/cloud/launches/${LAUNCH}/join`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ade-instance": instanceId, "cf-connecting-ip": address },
      body: JSON.stringify(body),
    });
    // The provider's network, as Cloudflare names it.
    Object.defineProperty(request, "cf", { value: { asn: 24940 } });
    return handleCloudRequest(request, harness.env);
  };
  const seedDeviceSignIn = (userCode = USER_CODE) => harness.insert("device_authorizations", {
    device_code: `device-${userCode}`, user_code: userCode, device_secret_hash: "hash", status: "pending", poll_interval_seconds: 5, created_at: NOW, expires_at: NOW + 60 * 60_000,
  });

  // A computer made from an image older than the launch's boot never joins.
  it.each([
    { stable: "ade@17", sent: undefined, channel: "beta", image: "ade@53" },
    { stable: "ade@17", sent: "stable", channel: "beta", image: "ade@53" },
    { stable: "ade@60", sent: undefined, channel: "stable", image: "ade@60" },
    { stable: "ade@60", sent: "stable", channel: "stable", image: "ade@60" },
    { stable: "ade@60", sent: "beta", channel: "beta", image: "ade@53" },
  ])("a launch with stable on $stable and $sent asked is made on $channel ($image)", async ({ stable, sent, channel, image }) => {
    harness.insert("cloud_settings", { key: "template_version_stable", value: stable, updated_at: NOW });
    harness.insert("cloud_settings", { key: "template_version_beta", value: "ade@53", updated_at: NOW });
    const started = await harness.send(OWNER, "POST", "/cloud/launches", sent ? { ...launchBody, channel: sent } : launchBody);
    expect(started.status).toBe(201);
    expect(harness.row("select channel, template_version from cloud_computers where instance_id = ?", "madenew12345")).toEqual({ channel, template_version: image });
  });

  it("one launch id makes one computer: a repeat answers the same launch, another account can't use it", async () => {
    const first = await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual(expect.objectContaining({ instanceId: "madenew12345", state: "joining" }));

    const again = await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(expect.objectContaining({ instanceId: "madenew12345", state: "joining" }));
    const theirs = await harness.send(OTHER, "POST", "/cloud/launches", launchBody);
    expect(theirs.status).toBe(400);

    expect(madeCalls()).toHaveLength(1);
    expect(harness.rows("select instance_id from cloud_computers where deleted_at is null")).toEqual([{ instance_id: "madenew12345" }]);
    // Only the code's hash is kept, never the code.
    expect(harness.row("select join_hash from cloud_launches where launch_id = ?", LAUNCH).join_hash).not.toBe(joinCode());
    // Another account sees no such launch.
    expect((await harness.send(OTHER, "GET", `/cloud/launches/${LAUNCH}`)).status).toBe(404);
    expect((await harness.send(OTHER, "DELETE", `/cloud/launches/${LAUNCH}`)).status).toBe(404);
  });

  it("a message queued before the chat exists is sent once: one claim takes it, a lost answer retried gets it back, only that claim finishes it", async () => {
    const messages = `/cloud/launches/${LAUNCH}/messages`;
    const claim = (claimId: string) => harness.send(OWNER, "POST", `${messages}/m2/claim`, { claimId });
    const report = (claimId: string, state: string) => harness.send(OWNER, "PUT", `${messages}/m2`, { claimId, state });
    const [CLAIM_A, CLAIM_B] = ["claim-aaaaaaaaaaaaaaaa", "claim-bbbbbbbbbbbbbbbb"];
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);

    // The same id twice is one message; another account sees no such launch.
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m2", text: "Also fix the footer." })).status).toBe(201);
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m2", text: "Also fix the footer." })).status).toBe(200);
    expect((await harness.send(OTHER, "GET", messages)).status).toBe(404);
    // Nothing is claimed before the chat exists: the computer would send it into no chat.
    expect((await claim(CLAIM_A)).status).toBe(409);

    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "running", sessionId: "chat-1" })).status).toBe(200);
    expect([(await claim(CLAIM_A)).status, (await claim(CLAIM_B)).status, (await claim(CLAIM_A)).status]).toEqual([200, 409, 200]);
    expect([(await report(CLAIM_B, "delivered")).status, (await report(CLAIM_A, "delivered")).status, (await report(CLAIM_A, "delivered")).status]).toEqual([409, 200, 200]);
    // Delivered stays delivered: no later claim sends it again, and a new message goes to the chat itself.
    expect((await claim(CLAIM_B)).status).toBe(409);
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m3", text: "And the header." })).status).toBe(409);

    const listed = await (await harness.send(OWNER, "GET", messages)).json() as { messages: Array<{ messageId: string; state: string }> };
    expect(listed.messages.map((message) => [message.messageId, message.state])).toEqual([[expect.any(String), "delivered"], ["m2", "delivered"]]);
  });

  it("the follow-ups queued before the chat existed join the new chat's own queue once its computer has its key: the chat shows each one as the launch sends it, a failed one with its reason", async () => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 4).toString("base64");
    const messages = `/cloud/launches/${LAUNCH}/messages`;
    const CLAIM = "claim-dddddddddddddddd";
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m2", text: "Also fix the footer." })).status).toBe(201);
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m3", text: "And the header." })).status).toBe(201);
    // The computer saved the new chat, as it does once the chat runs.
    harness.exec(
      "insert into cloud_chat_copies (user_id, machine_key, chat_id, lane_id, r2_key, updated_at) values (?, ?, ?, ?, ?, ?)",
      OWNER, "key-new", "chat-1", launchBody.lane.id, `chats/${OWNER}/key-new/chat-1`, NOW,
    );
    const chatQueue = async () => ((await (await harness.send(OWNER, "GET", "/cloud/chats/key-new/chat-1/messages")).json()) as {
      messages: Array<{ messageId: string; state: string; text: string; error: string | null }>;
    }).messages.map((message) => [message.messageId, message.state, message.text, message.error]);

    // The chat runs before the computer wrote its key (it does that off the launch's path): nothing to carry yet.
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "running", sessionId: "chat-1" })).status).toBe(200);
    expect(await chatQueue()).toEqual([]);
    // The key arrives: the follow-ups join the chat. A later report of the chat carries nothing twice.
    const carried = [["m2", "queued", "Also fix the footer.", null], ["m3", "queued", "And the header.", null]];
    expect((await harness.send(OWNER, "PUT", "/cloud/instances/madenew12345/metadata", { metadata: { ade_machine_key: "key-new" } })).status).toBe(200);
    expect(await chatQueue()).toEqual(carried);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "running", sessionId: "chat-1" })).status).toBe(200);
    expect(await chatQueue()).toEqual(carried);
    // The computer sends the launch's own rows and never claims the chat's copies.
    expect(((await (await harness.send(OWNER, "GET", "/cloud/instances/madenew12345/messages")).json()) as { messages: unknown[] }).messages).toEqual([]);

    expect((await harness.send(OWNER, "POST", `${messages}/m2/claim`, { claimId: CLAIM })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `${messages}/m2`, { claimId: CLAIM, state: "delivered" })).status).toBe(200);
    expect((await harness.send(OWNER, "POST", `${messages}/m3/claim`, { claimId: CLAIM })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `${messages}/m3`, { claimId: CLAIM, state: "failed", error: "The agent refused it." })).status).toBe(200);
    expect(await chatQueue()).toEqual([["m2", "delivered", "Also fix the footer.", null], ["m3", "failed", "And the header.", "The agent refused it."]]);
    // The carried rows settle at the report, not at the next cron: a failed one no longer counts as open.
    expect(harness.rows("select message_id, state from cloud_chat_messages where via_launch = 1 order by seq")).toEqual([
      { message_id: "m2", state: "delivered" }, { message_id: "m3", state: "failed" },
    ]);
  });

  it.each<[string, (code: string) => Promise<Response>, number]>([
    ["a wrong code", () => join({ nonce: "x".repeat(43), userCode: USER_CODE }), 403],
    ["the code from another computer", (code) => join({ nonce: code, userCode: USER_CODE }, "otherbox1234"), 403],
    ["the code after its 30 minutes", (code) => { clock = NOW + 31 * 60_000; return join({ nonce: code, userCode: USER_CODE }); }, 410],
  ])("%s is refused and leaves the code unused", async (_label, attempt, status) => {
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    seedDeviceSignIn();

    expect((await attempt(joinCode())).status).toBe(status);

    expect(harness.row("select join_used_at from cloud_launches where launch_id = ?", LAUNCH).join_used_at).toBeNull();
    expect(providerCalls(harness, /sign_in_tokens/)).toHaveLength(0);
    if (status !== 410) expect((await join({ nonce: joinCode(), userCode: USER_CODE })).status).toBe(200);
  });

  it("the join code is spent by the first join, and its links sign in only the launch's account", async () => {
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    seedDeviceSignIn();
    seedDeviceSignIn("GHJK-6789");

    const first = await join({ nonce: joinCode(), userCode: USER_CODE });
    // The same computer joining again while the launch still joins (a restart mid-sign-in) names a fresh sign-in.
    const second = await join({ nonce: joinCode(), userCode: "GHJK-6789" });

    expect(first.status).toBe(200);
    expect((await first.json() as { url: string }).url).toContain(`ticket=t_${OWNER}`);
    // The join is the computer's own (a code no person holds): its network is ADE Cloud's (Free Small's tripwire).
    expect(harness.row("select join_asn from cloud_computers where instance_id = ?", "madenew12345")?.join_asn).toBe(24940);
    expect(second.status).toBe(200);
    expect(providerCalls(harness, /sign_in_tokens/).map((call) => call.body?.user_id)).toEqual([OWNER, OWNER]);
    // After it was spent, the same computer may still say a person has to confirm.
    expect((await join({ nonce: joinCode(), needsApproval: true })).status).toBe(200);
    const record = await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json();
    expect(record).toEqual(expect.objectContaining({ state: "needs_approval", approval: expect.objectContaining({ userCode: "GHJK-6789" }) }));
  });

  it("Clerk's new-device email: a cloud computer's own sign-in after its join sends nothing, once; ADE sends every other one with its own next steps and the time in UTC", async () => {
    const secret = Buffer.from("clerk-webhook-secret-for-this-test");
    const env = { DB: harness.DB, RESEND_API_KEY: "resend-key", CLERK_WEBHOOK_SIGNING_SECRET: `whsec_${secret.toString("base64")}` };
    let delivery = 0;
    const clerkEmail = (id: string, data: Record<string, unknown> = {}, vars: Record<string, unknown> = {}, at = NOW + 5_000) => {
      delivery += 1;
      const body = JSON.stringify({
        type: "email.created",
        timestamp: at,
        data: {
          id, object: "email", slug: "new_device_sign_in", user_id: OWNER, to_email_address: "owner@example.test",
          subject: "New device signed in to your ADE account\n", delivered_by_clerk: false, ...data,
          data: { app: { name: "ADE" }, ip_address: "203.0.113.7", browser_name: "node", operating_system: "unknown", location: "Leesburg, US", session_created_at: "November 27, 11:44PM MST", revoke_session_url: "https://clerk.test/revoke", ...vars },
        },
      });
      const timestamp = String(Math.floor(NOW / 1000));
      const signature = createHmac("sha256", secret).update(`msg_${delivery}.${timestamp}.${body}`).digest("base64");
      return handleSignupAnalyticsRequest(new Request("https://directory.test/webhooks/clerk", {
        method: "POST", headers: { "svix-id": `msg_${delivery}`, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` }, body,
      }), env);
    };
    const sent = () => providerCalls(harness, /POST https:\/\/api\.resend\.com\/emails$/);

    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    seedDeviceSignIn();
    seedDeviceSignIn("GHJK-6789");
    // The computer joins over IPv4, then again (a restart mid-sign-in) over IPv6.
    expect((await join({ nonce: joinCode(), userCode: USER_CODE })).status).toBe(200);
    expect((await join({ nonce: joinCode(), userCode: "GHJK-6789" }, "madenew12345", "2001:db8:1:2::5")).status).toBe(200);

    // While Clerk still delivers it, ADE sends nothing and keeps the join's quiet email.
    expect(await (await clerkEmail("ema_dry", { delivered_by_clerk: true })).json()).toEqual({ delivered: "clerk" });
    // Every other email Clerk makes is acknowledged and left alone.
    expect(await (await clerkEmail("ema_code", { slug: "verification_code" })).json()).toEqual({ ignored: true });
    expect(sent()).toHaveLength(0);

    // The computer's own sign-ins: quiet, also when Clerk delivers the same email again (here its IPv4 address
    // written as IPv4-mapped IPv6 in hex), and over IPv6 by its /64.
    expect(await (await clerkEmail("ema_cloud", {}, { ip_address: "::ffff:cb00:7107" })).json()).toEqual({ delivered: "none" });
    expect(await (await clerkEmail("ema_cloud", {}, { ip_address: "::ffff:cb00:7107" })).json()).toEqual({ delivered: "none" });
    expect(await (await clerkEmail("ema_cloud_v6", {}, { ip_address: "2001:db8:1:2:abcd::9" })).json()).toEqual({ delivered: "none" });
    expect(sent()).toHaveLength(0);

    // A join quiets one email: a second sign-in from that address, another account, another address, or one past the window is sent.
    expect((await clerkEmail("ema_again")).status).toBe(200);
    expect((await clerkEmail("ema_other_user", { user_id: OTHER })).status).toBe(200);
    expect((await clerkEmail("ema_other_ip", {}, { ip_address: "198.51.100.9" })).status).toBe(200);
    expect((await clerkEmail("ema_late", {}, { ip_address: "2001:db8:1:2::6" }, NOW + 16 * 60_000)).status).toBe(200);
    expect(sent().map((call) => call.idempotencyKey)).toEqual(["clerk-email/ema_again", "clerk-email/ema_other_user", "clerk-email/ema_other_ip", "clerk-email/ema_late"]);

    // ADE's copy: the device, the time in UTC, and ADE's own next steps in place of Clerk's links.
    const notice = sent()[0]!.body as { to: string[]; subject: string; text: string; html: string };
    expect(notice.to).toEqual(["owner@example.test"]);
    expect(notice.subject).toBe("New device signed in to your ADE account");
    expect(notice.text).toContain("Device: node on unknown");
    expect(notice.text).toContain("UTC");
    expect(`${notice.text}${notice.html}`).not.toMatch(/MST|clerk\.test\/revoke/);

    // Resend down: an error, so Clerk delivers it again, and that delivery is sent under the same key.
    harness.net.once.push({ match: /POST https:\/\/api\.resend\.com\/emails$/, reply: harness.net.reply({ message: "busy" }, 503) });
    expect((await clerkEmail("ema_retry", {}, { ip_address: "198.51.100.10" })).status).toBe(502);
    expect((await clerkEmail("ema_retry", {}, { ip_address: "198.51.100.10" })).status).toBe(200);
    expect(sent().slice(-2).map((call) => call.idempotencyKey)).toEqual(["clerk-email/ema_retry", "clerk-email/ema_retry"]);
  });

  it("a Retry holds the failed launch while it deletes its computer: that computer's reports and a second start change nothing, the launch starts again with a new deadline", async () => {
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", LAUNCH);
    clock = NOW + 2 * HOUR;
    // A report the failed computer sent before the Retry: read against the old row, its body still arriving.
    let bodyRead!: () => void;
    const reading = new Promise<void>((resolve) => { bodyRead = resolve; });
    let sendBody!: () => void;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => new Promise<void>((resolve) => {
        bodyRead();
        sendBody = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ state: "running" })));
          controller.close();
          resolve();
        };
      }),
    });
    const earlyReport = handleCloudRequest(new Request(`https://directory.test/cloud/launches/${LAUNCH}/stages`, {
      method: "PUT",
      headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit), harness.env);
    await reading;
    // While the delete is in flight, where a real one lands: a late report, the early one's body, and a second start.
    const during: number[] = [];
    harness.net.after.push({ match: /DELETE .*\/instances\/madenew12345$/, run: async () => {
      during.push((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "joined" })).status);
      sendBody();
      during.push((await earlyReport).status);
      during.push((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, retry: true })).status);
      during.push(madeCalls().length);
    } });

    const retried = await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, retry: true });

    expect(retried.status).toBe(201);
    // Both reports refused, the second start answered with no computer made.
    expect(during).toEqual([409, 409, 200, 1]);
    expect(providerCalls(harness, /DELETE .*\/instances\/madenew12345$/)).toHaveLength(1);
    expect(madeCalls()).toHaveLength(2);
    expect(harness.row("select state, expires_at from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "joining", expires_at: clock + 7 * DAY });
  });

  it("a Retry whose delete the provider refuses keeps the launch failed with its computer, so the next Retry deletes it", async () => {
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", LAUNCH);
    harness.net.once.push({ match: /DELETE .*\/instances\/madenew12345$/, reply: harness.net.reply({ error: { code: "upstream" } }, 500) });

    expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, retry: true })).status).toBe(503);
    expect(harness.row("select state, instance_id from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "failed", instance_id: "madenew12345" });
    expect(madeCalls()).toHaveLength(1);
    // A later Retry whose Worker stopped mid-delete leaves its hold: after 5 minutes a read says failed, so the client retries.
    harness.exec("update cloud_launches set state = 'retrying', updated_at = ? where launch_id = ?", clock, LAUNCH);
    clock += 6 * 60_000;
    expect(await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()).toEqual(expect.objectContaining({ state: "failed", instanceId: null }));

    expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, retry: true })).status).toBe(201);
    expect(providerCalls(harness, /DELETE .*\/instances\/madenew12345$/)).toHaveLength(2);
    expect(madeCalls()).toHaveLength(2);
  });

  // A start whose answer was lost (the provider timed out, or the tab or the Worker went away mid-create)
  // leaves the launch `making` with no computer, while the provider makes the computer anyway.
  const loseStart = async () => {
    harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "upstream_timeout" } }, 504) });
    expect((await harness.send(OWNER, "POST", "/cloud/launches", launchBody)).status).toBe(504);
    expect(harness.row("select state, instance_id from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "making", instance_id: null });
  };
  // The computer the provider made anyway, with the metadata the lost create asked for.
  const provideLate = (extra: Record<string, string> = {}) =>
    provide(harness, "lateid123456", "running", { ...(madeCalls()[0]!.body!.metadata as Record<string, string>), ...extra });
  const launchState = async () => (await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()) as { state: string; instanceId: string | null; error: string | null };
  const endUnjoined = () => failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });

  it("a start whose answer was lost is linked when the tick adopts its computer: it stays awake for its join, joins, and its first message reaches the chat", async () => {
    await loseStart();
    provideLate();
    clock = NOW + 60_000;
    await harness.tick();
    expect(await launchState()).toEqual(expect.objectContaining({ state: "joining", instanceId: "lateid123456" }));

    // Past the no-check-in sleep: a computer whose launch waits for its join is left awake.
    clock = NOW + 12 * 60_000;
    await harness.tick();
    expect(computer(harness, "lateid123456").status).toBe("running");
    seedDeviceSignIn();
    expect((await join({ nonce: joinCode(), userCode: USER_CODE }, "lateid123456")).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "running", sessionId: "chat-1" })).status).toBe(200);
    const listed = (await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}/messages`)).json()) as { messages: Array<{ state: string }> };
    expect(listed.messages.map((message) => message.state)).toEqual(["delivered"]);
  });

  // A start that is only slow holds its reservation until the tick adopts its computer, or releases it after 15 minutes with nothing made.
  it.each<[string, { released: boolean; atMinutes: number }, string]>([
    ["a slow start that still holds its reservation stays making", { released: false, atMinutes: 21 }, "making"],
    ["a start whose reservation was released stays making for 20 minutes", { released: true, atMinutes: 19 }, "making"],
    ["a start that made nothing fails after 20 minutes, and its Retry makes the computer", { released: true, atMinutes: 21 }, "failed"],
  ])("%s", async (_label, { released, atMinutes }, state) => {
    await loseStart();
    if (released) {
      clock = NOW + 16 * 60_000;
      await harness.tick();
      expect(harness.rows("select instance_id from cloud_computers where instance_id like 'pending:%' and deleted_at is null")).toEqual([]);
    }
    clock = NOW + atMinutes * 60_000;
    await endUnjoined();

    expect(await launchState()).toEqual(expect.objectContaining({ state, error: state === "failed" ? expect.any(String) : null }));
    if (state !== "failed") return;
    expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, retry: true })).status).toBe(201);
    expect(await launchState()).toEqual(expect.objectContaining({ state: "joining", instanceId: "madenew12345" }));
  });

  it.each<[string, { metadata?: Record<string, string>; then?: string }, boolean]>([
    ["the computer the provider made anyway is deleted once the tick adopts it", {}, true],
    ["a computer of another server's environment is never adopted or deleted", { metadata: { ade_env: "development" } }, false],
    ["a computer that checked in is kept", { then: "update cloud_computers set machine_key = 'key-late' where instance_id = 'lateid123456'" }, false],
    ["a computer whose launch's join code was used is kept", { then: `update cloud_launches set join_used_at = ${NOW} where launch_id = '${LAUNCH}'` }, false],
  ])("a start cancelled while making: %s", async (_label, { metadata, then }, deleted) => {
    await loseStart();
    expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}`)).status).toBe(200);
    provideLate(metadata);
    clock = NOW + 60_000;
    await harness.tick();
    if (then) harness.exec(then);
    await endUnjoined();

    expect(providerCalls(harness, /DELETE .*\/instances\/lateid123456$/)).toHaveLength(deleted ? 1 : 0);
    expect((await launchState()).state).toBe("cancelled");
  });

  // A big repository's install fills the 4 GB every computer starts with: the setup grows it,
  // the computer restarts and setup runs again. The next launch starts at that disk instead,
  // inside the size's own disk (Pricing v2 has no account-wide disk).
  // `before`: a disk an earlier setup needed, and how long ago. `later`: one more launch that much later, and its disk.
  it.each<[string, { paid: boolean; agentStarted: boolean; before?: { diskGb: number; agoMs: number }; later?: { afterMs: number; diskGb: number } }, number | null, number]>([
    ["a paid account's next launch starts at the disk its setup grew to", { paid: true, agentStarted: false }, 8, 8],
    ["a free account's next launch starts at that disk too: there is no shared disk to leave room in", { paid: false, agentStarted: false }, 8, 8],
    ["a grow after the agent started is not the setup's, and records nothing", { paid: true, agentStarted: true }, null, 4],
    // A launch that grew only partway keeps the most the setup needed; a Small starts at its own limit, never past it.
    ["a smaller grow keeps the larger disk, and a Small starts at its 12 GB limit", { paid: true, agentStarted: false, before: { diskGb: 20, agoMs: DAY } }, 20, 12],
    ["a memory past its 90 days is replaced by the new grow", { paid: true, agentStarted: false, before: { diskGb: 20, agoMs: 91 * DAY } }, 8, 8],
    // The smaller grow on day 80 keeps day 0's peak and its date, so the peak still ages out: day 100 starts small.
    ["a smaller grow keeps the peak's date, so the peak still ages out", { paid: true, agentStarted: false, before: { diskGb: 20, agoMs: 80 * DAY }, later: { afterMs: 20 * DAY, diskGb: 4 } }, 20, 12],
  ])("%s", async (_label, { paid, agentStarted, before, later }, remembered, nextDisk) => {
    if (paid) harness.exec("update cloud_accounts set plan = 'paid', included_milli = 500000 where user_id = ?", OWNER);
    await harness.send(OWNER, "POST", "/cloud/launches", launchBody);
    // Written while this launch (started at 4 GB) was being made, by another computer's setup.
    if (before) {
      harness.insert("cloud_repo_disks", { user_id: OWNER, project_origin: "github.com/acme/widgets", setup_key: "", disk_gb: before.diskGb, launch_id: null, recorded_at: clock - before.agoMs });
    }
    if (agentStarted) harness.exec("update cloud_launches set state = 'running', stages_json = ? where launch_id = ?", JSON.stringify([{ id: "agent", status: "running" }]), LAUNCH);

    const grow = await harness.send(OWNER, "POST", "/cloud/instances/madenew12345/resize", { cpu: 2, memory: 4, disk: 8, computerIdle: true, origin: "auto" });
    expect(grow.status).toBe(200);
    expect(harness.rows("select disk_gb from cloud_repo_disks where user_id = ?", OWNER)).toEqual(remembered == null ? [] : [{ disk_gb: remembered }]);

    clock += HOUR;
    const next = await harness.send(OWNER, "POST", "/cloud/launches", {
      ...launchBody, launchId: "9d4f6b8a-3e5c-4c7d-9a1b-2c3d4e5f6a7b", lane: { id: "4e6a8c0b-3d5f-4c7b-9d2e-0f1a2b3c4d5e", name: "Next" },
    });
    expect(next.status).toBe(201);
    expect(madeCalls()[1]!.body!.resources).toEqual(expect.objectContaining({ disk: nextDisk }));
    // The reserved and billed disk is the disk the provider was asked for.
    expect(harness.row("select disk_gb from cloud_computers where request_id = ?", "9d4f6b8a-3e5c-4c7d-9a1b-2c3d4e5f6a7b")).toEqual({ disk_gb: nextDisk });
    if (later) {
      clock += later.afterMs;
      const last = await harness.send(OWNER, "POST", "/cloud/launches", {
        ...launchBody, launchId: "1b3d5f7a-9c2e-4d6f-8a1b-3c5d7e9f0a2b", lane: { id: "6a8c0e2b-4d6f-4a8c-9e1d-2f3a4b5c6d7e", name: "Later" },
      });
      expect(last.status).toBe(201);
      expect(madeCalls()[2]!.body!.resources).toEqual(expect.objectContaining({ disk: later.diskGb }));
    }
  });

  describe("a default-size launch whose setup runs out of memory", () => {
    const LAUNCH_2 = "7a2e4c6b-1d3f-4a5b-8c9d-0e1f2a3b4c5d";
    const LANE_2 = "3c5e7a9b-2d4f-4b6a-8c1d-9e0f1a2b3c4d";
    const moveUp = (launchId = LAUNCH, instanceId = "madenew12345") =>
      harness.send(OWNER, "POST", `/cloud/instances/${instanceId}/resize`, { cpu: 4, memory: 8, computerIdle: true, origin: "auto", launchId });
    const remembered = () => harness.rows("select project_origin, setup_key, size_id from cloud_repo_sizes where user_id = ?", OWNER);

    it("moves its own computer to Medium once, and the repository's next default launch starts there", async () => {
      await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeChoice: "default" });

      expect((await moveUp()).status).toBe(200);
      expect(computer(harness, "madenew12345")).toEqual(expect.objectContaining({ cpu: 4, memory_gb: 8 }));
      expect(remembered()).toEqual([{ project_origin: "github.com/acme/widgets", setup_key: "", size_id: "medium" }]);
      expect(await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()).toEqual(expect.objectContaining({
        sizeId: "medium",
        autoSize: { from: "small", to: "medium", why: "setup_memory" },
      }));
      // One step: a second ask for the same launch (Medium ran out too) moves nothing.
      const again = await moveUp();
      expect([again.status, ((await again.json()) as { error: { code: string; reason: string } }).error]).toEqual([409, expect.objectContaining({ code: "size_kept", reason: "moved" })]);
      expect(providerCalls(harness, /POST .*\/resize$/)).toHaveLength(1);

      clock += HOUR;
      const next = await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, launchId: LAUNCH_2, lane: { id: LANE_2, name: "Next" }, sizeChoice: "default" });
      expect(await next.json()).toEqual(expect.objectContaining({ sizeId: "medium", autoSize: expect.objectContaining({ why: "remembered" }) }));
      expect(madeCalls()[1]!.body!.resources).toEqual(expect.objectContaining({ cpu: 4, memory: 8 }));
    });

    it.each<[string, Record<string, unknown>, "picked" | "capped" | null]>([
      ["a size picked for the launch", {}, "picked"],
      ["a default Small the agent limits keep", { sizeChoice: "capped" }, "capped"],
      ["a move the provider refuses", { sizeChoice: "default" }, null],
    ])("%s stays Small and records nothing", async (_label, choice, reason) => {
      await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, ...choice });
      if (!reason) harness.net.once.push({ match: /POST .*\/resize$/, reply: harness.net.reply({ error: { code: "quota_exceeded" } }, 422) });

      const response = await moveUp();

      expect(response.ok).toBe(false);
      if (reason) expect(((await response.json()) as { error: { reason: string } }).error.reason).toBe(reason);
      expect(remembered()).toEqual([]);
      expect(harness.row("select size_id, auto_size from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ size_id: "small", auto_size: null });
      expect(computer(harness, "madenew12345")).toEqual(expect.objectContaining({ cpu: 2, memory_gb: 4 }));
      // The next default launch of the repository still starts at Small.
      await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, launchId: LAUNCH_2, lane: { id: LANE_2, name: "Next" }, sizeChoice: "default" });
      expect(madeCalls()[1]!.body!.resources).toEqual(expect.objectContaining({ cpu: 2, memory: 4 }));
    });

    it("a repository remembered as needing Medium starts at Small when the account has no hours left (Small may still run)", async () => {
      harness.insert("cloud_repo_sizes", { user_id: OWNER, project_origin: "github.com/acme/widgets", setup_key: "", size_id: "medium", launch_id: LAUNCH_2, recorded_at: clock });
      harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);

      const started = await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeChoice: "default" });

      expect(started.status).toBe(201);
      expect(await started.json()).toEqual(expect.objectContaining({ sizeId: "small", autoSize: null }));
      expect(madeCalls()[0]!.body!.resources).toEqual(expect.objectContaining({ cpu: 2, memory: 4 }));
      // Its setup can't move it up either: Medium uses hours.
      expect(((await (await moveUp()).json()) as { error: { code: string } }).error.code).toBe("out_of_hours");
    });

    // A Retry deletes the failed computer and starts a new one: at the size chosen now (the repository
    // needed Medium since), and with the choice sent now (an agent whose limits were lowered sends "capped").
    it.each<[string, "default" | "capped", string, { cpu: number; memory: number }]>([
      ["a retry of a default launch after the repository needed Medium starts there", "default", "medium", { cpu: 4, memory: 8 }],
      ["a retry the agent limits now hold at Small starts Small, and keeps that choice for a setup move", "capped", "small", { cpu: 2, memory: 4 }],
    ])("%s", async (_label, retryChoice, sizeId, resources) => {
      await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeChoice: "default" });
      harness.insert("cloud_repo_sizes", { user_id: OWNER, project_origin: "github.com/acme/widgets", setup_key: "", size_id: "medium", launch_id: LAUNCH_2, recorded_at: clock });
      harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", LAUNCH);

      expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeChoice: retryChoice, retry: true })).status).toBe(201);

      expect(madeCalls()[1]!.body!.resources).toEqual(expect.objectContaining(resources));
      // What a setup move checks (`launchAutoSizeCheck`): the retry's own choice.
      const row = harness.row("select size_id, request_json from cloud_launches where launch_id = ?", LAUNCH) as { size_id: string; request_json: string };
      expect([row.size_id, JSON.parse(row.request_json).sizeChoice]).toEqual([sizeId, retryChoice]);
    });

    it("moves only the launch's own computer", async () => {
      await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeChoice: "default" });
      seedComputer(harness);
      provide(harness);

      const response = await moveUp(LAUNCH, INSTANCE);

      expect([response.status, ((await response.json()) as { error: { reason: string } }).error.reason]).toEqual([409, "not_launch"]);
      expect(providerCalls(harness, /POST .*\/resize$/)).toHaveLength(0);
      expect(remembered()).toEqual([]);
    });
  });

  it.each<[string, Record<string, string>, number, string | null]>([
    ["a preflight from the web client", { origin: WEB, "access-control-request-method": "POST", "access-control-request-headers": "authorization, content-type" }, 204, WEB],
    ["a preflight from another site", { origin: "https://evil.test", "access-control-request-method": "POST" }, 403, null],
  ])("CORS: %s", async (_label, headers, status, allowed) => {
    const response = await handleCloudRequest(new Request("https://directory.test/cloud/launches", { method: "OPTIONS", headers }), harness.env);
    expect(response.status).toBe(status);
    expect(response.headers.get("access-control-allow-origin")).toBe(allowed);
  });

  it("CORS: a browser call from another site is refused before anything runs; the web client's is answered", async () => {
    const refused = await harness.send(OWNER, "POST", "/cloud/launches", launchBody, { origin: "https://evil.test" });
    expect(refused.status).toBe(403);
    expect(madeCalls()).toHaveLength(0);

    const answered = await harness.send(OWNER, "GET", "/cloud/account", undefined, { origin: WEB });
    expect(answered.status).toBe(200);
    expect(answered.headers.get("access-control-allow-origin")).toBe(WEB);
  });

  /*
   * A start's provider sign-in wait (`signInWait.ts`): free time on its
   * computer from the computer's start, at most 3 an account a UTC day, until
   * someone uses the computer or the sign-in finishes (then charged as before).
   * A Medium here: 1000 milli an hour.
   */
  describe("a start's provider sign-in wait", () => {
    const MADE = "madenew12345";
    const MIN = 60_000;
    const milliFor = (minutes: number) => Math.round((minutes * MIN * 1000) / HOUR);
    const signIn = (at: number) => ({
      provider: "codex", label: "Codex", kind: "device", jobId: "job-aaaaaaaa", url: "https://auth.example.test/device",
      userCode: "ABCD-1234", needsPastedCode: false, signInId: null, reason: null, expiresAt: at + 30 * MIN,
    });
    const stages = (body: Row) => harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, body);
    const at = (minutes: number) => { clock = NOW + minutes * MIN; };
    /** The brain's report of a finished sign-in (`cloudLaunchSignInWait.ts`): its step's stage done. */
    const signedIn = () => stages({ state: "joined", stages: [{ id: "computer", status: "done" }, { id: "clone", status: "done" }, { id: "sign_in", status: "done" }] });
    /** A brain that restarted mid-wait reports its setup again (`cloudBootLaunch.ts`), before its new wait. */
    const restarted = () => stages({ state: "joined", stages: [{ id: "computer", status: "done" }, { id: "join", status: "done" }, { id: "clone", status: "running" }] });
    /** The scheduled sweep deletes a launch's computer once the launch failed (`failUnjoinedLaunches`). */
    const endFailed = async () => {
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
      expect(computer(harness, MADE).deleted_at).toBe(clock);
    };
    /** A cancel; `confirmed`: the person saw that someone used the computer and chose to delete it too. */
    const cancel = async (confirmed = false) => expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}${confirmed ? `?${CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER}` : ""}`)).status).toBe(200);
    const read = async () => (await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()) as { signIn: { charge: unknown; freeModel: unknown } | null; endNote: string | null };
    /** The computer started at NOW; its join and clone took 3 minutes, then it waits. */
    const startWaiting = async () => {
      harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_status = 'active', included_milli = 300000 where user_id = ?", OWNER);
      expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium" })).status).toBe(201);
      at(3);
      // The computer reports its sign-in step as a stage (`SIGN_IN_STAGE` in ade-cli).
      expect((await stages({ state: "waiting_for_sign_in", signIn: signIn(clock), stages: [{ id: "computer", status: "done" }, { id: "clone", status: "done" }, { id: "sign_in", status: "running" }] })).status).toBe(200);
    };
    const freeModelsOn = () => {
      Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
      harness.insert("cloud_settings", { key: "gravity_inference", value: "testers", updated_at: NOW });
      harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
      harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    };
    const opensToday = (count: number) => {
      for (let index = 0; index < count; index += 1) {
        harness.insert("cloud_launches", { launch_id: `earlier-${index}`, user_id: OWNER, state: "cancelled", kind: "chat", sign_in_free_at: NOW - HOUR, sign_in_free_opened_at: NOW - HOUR + index, created_at: NOW - HOUR, updated_at: NOW - HOUR, expires_at: NOW + DAY });
      }
    };

    it.each<[string, () => void, () => Promise<void>, number]>([
      ["the computer's own timeout, then its delete, is free", () => {}, async () => {
        at(33);
        expect((await stages({ state: "failed", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT })).status).toBe(200);
        await endFailed();
      }, 0],
      ["a released computer's timeout in the earlier words, then its delete, is free", () => {}, async () => {
        at(33);
        expect((await stages({ state: "failed", error: LEGACY_CLOUD_LAUNCH_SIGN_IN_TIMED_OUT })).status).toBe(200);
        await endFailed();
      }, 0],
      ["a cancel is free", () => {}, async () => { at(10); await cancel(); }, 0],
      ["a brain restart mid-wait starts its own clock again: the step stays, the first end holds, and the sweep ends the wait there, free", () => {}, async () => {
        at(15);
        expect((await restarted()).status).toBe(200);
        // Still the same wait: the step and its end stay, and nothing of an end ran (no charge, the window open).
        expect(((await read()).signIn as { expiresAt?: number } | null)?.expiresAt).toBe(NOW + 33 * MIN);
        at(16);
        expect((await stages({ state: "waiting_for_sign_in", signIn: signIn(clock) })).status).toBe(200);
        expect(((await read()).signIn as { expiresAt?: number } | null)?.expiresAt).toBe(NOW + 33 * MIN);
        // The first end plus the grace: the free window's own end.
        at(35);
        await endFailed();
        expect(harness.row("select state, error from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "failed", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT });
      }, 0],
      ["a brain restart that reports each setup step (clone running, then done), then its new wait: one wait, the first end kept, free", () => {}, async () => {
        at(15);
        expect((await restarted()).status).toBe(200);
        // A report with the clone already done (a repository cloned before), sign-in not started yet.
        at(16);
        expect((await stages({ state: "joined", stages: [{ id: "computer", status: "done" }, { id: "join", status: "done" }, { id: "clone", status: "done" }, { id: "sign_in", status: "pending" }] })).status).toBe(200);
        expect(((await read()).signIn as { expiresAt?: number } | null)?.expiresAt).toBe(NOW + 33 * MIN);
        at(17);
        expect((await stages({ state: "waiting_for_sign_in", signIn: signIn(clock) })).status).toBe(200);
        expect(((await read()).signIn as { expiresAt?: number } | null)?.expiresAt).toBe(NOW + 33 * MIN);
        at(18);
        await cancel();
      }, 0],
      ["a brain restart, then the provider already signed in: its started chat ends the wait, charged as a finished sign-in", () => {}, async () => {
        at(15);
        expect((await restarted()).status).toBe(200);
        // No sign-in step this time (`waitForSignIn` answers ready): the next report is the started chat.
        at(16);
        expect((await stages({ state: "running", stages: [{ id: "computer", status: "done" }, { id: "clone", status: "done" }, { id: "agent", status: "running" }] })).status).toBe(200);
        const record = await read() as unknown as { state: string; signIn: unknown };
        expect([record.state, record.signIn]).toEqual(["running", null]);
      }, milliFor(16)],
      ["a move to a free model, then a cancel, is free", freeModelsOn, async () => {
        at(5);
        expect((await harness.send(OWNER, "POST", `/cloud/launches/${LAUNCH}/free-model`, {})).status).toBe(200);
        at(6);
        await cancel();
      }, 0],
      ["a move to a free model, then a failed setup and the client's Retry of its first request: one new computer, on the free model, the wait free", freeModelsOn, async () => {
        at(5);
        expect((await harness.send(OWNER, "POST", `/cloud/launches/${LAUNCH}/free-model`, {})).status).toBe(200);
        at(6);
        expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
        // The client sends its own copy of the first request (the first provider) again.
        const retried = await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium", retry: true });
        expect(retried.status).toBe(201);
        expect(((await retried.json()) as { request: { chat: Row } }).request.chat).toMatchObject({ provider: "opencode", modelId: "opencode/ade-free/deepseek-v4.1-flash", prompt: launchBody.chat.prompt });
        expect(providerCalls(harness, /DELETE .*\/instances\/madenew12345$/)).toHaveLength(1);
        expect(madeCalls()).toHaveLength(2);
      }, 0],
      ["a finished sign-in charges the whole wait from the computer's start, as before", () => {}, async () => {
        at(20);
        expect((await signedIn()).status).toBe(200);
      }, milliFor(20)],
      ["a finished sign-in, then a later wait for a sign-in again, gets a fresh 30 minutes", () => {}, async () => {
        at(10);
        expect((await signedIn()).status).toBe(200);
        at(12);
        expect((await stages({ state: "waiting_for_sign_in", signIn: signIn(clock) })).status).toBe(200);
        expect(((await read()).signIn as { expiresAt?: number } | null)?.expiresAt).toBe(NOW + 42 * MIN);
        at(13);
        await cancel();
      }, milliFor(13)],
      ["a fourth wait the same day is charged", () => opensToday(3), async () => { at(10); await cancel(); }, milliFor(10)],
      ["the first remote work during the wait (`/use`) charges from that moment", () => {}, async () => {
        at(12);
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
        at(20);
        await cancel(true);
      }, milliFor(8)],
      ["a terminal in the brain's activity report charges from that report", () => {}, async () => {
        at(12);
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: 0, reportedAt: clock, openTerminals: 1 })).status).toBe(200);
        at(20);
        await cancel(true);
      }, milliFor(8)],
      ["work during the wait, then a finished sign-in, charges the whole wait once", () => {}, async () => {
        at(12);
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
        at(20);
        expect((await signedIn()).status).toBe(200);
        // The stretch that runs on after the sign-in is charged from 20 minutes, not again from 12.
        at(30);
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/stop`, {})).status).toBe(200);
      }, milliFor(30)],
    ])("%s", async (_label, before, end, expected) => {
      before();
      await startWaiting();
      await end();
      expect(usedMilli(harness)).toBe(expected);
    });

    /*
     * The server never deletes a computer the person used before the launch's
     * chat started (`launchComputerInUse`): its sign-in timeout, a sweep a tick
     * later and a Retry keep it. The day's fourth wait has no free window, so
     * only the launch's own use note keeps it, not the window's.
     */
    const sweep = () => failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    const serverTimeout = async () => { at(36); await sweep(); };
    const ownTimeout = async () => {
      at(33);
      expect((await stages({ state: "failed", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT })).status).toBe(200);
      at(34);
      await sweep();
    };
    const activity = (report: Row) => harness.send(OWNER, "POST", `/cloud/instances/${MADE}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: 0, reportedAt: clock, ...report });
    it.each<[string, () => Promise<unknown>, () => Promise<void>, boolean]>([
      ["no other use: the server's timeout deletes it", async () => {}, serverTimeout, false],
      ["no other use: the computer's own timeout, then the sweep, deletes it", async () => {}, ownTimeout, false],
      ["a terminal (`/use`) on the day's fourth wait", () => harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {}), serverTimeout, true],
      ["a terminal in an activity report, then the computer's own timeout", () => activity({ openTerminals: 1 }), ownTimeout, true],
      ["another chat's agent in an activity report", () => activity({ runningAgents: 1 }), serverTimeout, true],
      ["another chat's ad proof on it", async () => harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "other-chat", turn_id: "msg:m1", kind: "sent", instance_id: MADE, at: clock }), serverTimeout, true],
      // A message refused only for room is no proof, but the person's app still sent it there: the computer holds that chat.
      ["another chat's message on it, refused for room", async () => harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "other-chat", turn_id: "ref:m1", kind: "sent", instance_id: MADE, at: clock }), serverTimeout, true],
      ["another chat's saved copy on it", async () => harness.insert("cloud_chat_copies", { user_id: OWNER, machine_key: "mk-made", chat_id: "other-chat", instance_id: MADE, r2_key: "k", updated_at: clock }), ownTimeout, true],
      ["a brain restart, its new wait, then a terminal: the first end still times out the wait", async () => {
        expect((await restarted()).status).toBe(200);
        at(13);
        expect((await stages({ state: "waiting_for_sign_in", signIn: signIn(clock) })).status).toBe(200);
        return harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {});
      }, serverTimeout, true],
    ])("a sign-in timeout keeps a computer the person used: %s", async (_label, use, end, kept) => {
      opensToday(3);
      await startWaiting();
      at(12);
      await use();
      await end();
      const record = await read() as unknown as { state: string; error: string | null; computerInUse: boolean };
      // A kept computer's record says so in its error, on every screen; the stored error stays the sweeps' match.
      expect([record.state, record.error]).toEqual(["failed", kept ? CLOUD_LAUNCH_SIGN_IN_TIMED_OUT_KEPT : CLOUD_LAUNCH_SIGN_IN_TIMED_OUT]);
      expect(harness.row("select error from cloud_launches where launch_id = ?", LAUNCH).error).toBe(CLOUD_LAUNCH_SIGN_IN_TIMED_OUT);
      expect(computer(harness, MADE).deleted_at).toBe(kept ? null : clock);
      // The sweep a tick later decides nothing again.
      at(40);
      await sweep();
      expect(computer(harness, MADE).deleted_at != null).toBe(!kept);
      expect(record.computerInUse).toBe(kept);
      // Nor does the launch cleanup of the app that started it: the kept computer keeps its request id, and is refused,
      // in a failed launch's own words.
      if (kept) {
        const refused = await harness.send(OWNER, "DELETE", `/cloud/instances/${MADE}`, { who: "Mac.lan", reason: CLOUD_LAUNCH_CLEANUP_DELETE_REASON });
        expect([refused.status, ((await refused.json()) as { error: { code: string; message: string } }).error]).toEqual([409, { code: CLOUD_COMPUTER_KEPT_CODE, message: CLOUD_LAUNCH_FAILED_COMPUTER_KEPT }]);
      }
    });

    it("a launch's own chat, once its agent stage started, is not other use: computerInUse stays false", async () => {
      await startWaiting();
      at(10);
      expect((await stages({ state: "running", stages: [{ id: "computer", status: "done" }, { id: "clone", status: "done" }, { id: "sign_in", status: "done" }, { id: "agent", status: "running" }] })).status).toBe(200);
      at(11);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: 1, reportedAt: clock, openTerminals: 0 })).status).toBe(200);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      const record = await read() as unknown as { state: string; computerInUse: boolean };
      expect([record.state, record.computerInUse]).toEqual(["running", false]);
    });

    /** A launch's own cleanup delete, as every app since server launches sends it: its status and error code. */
    const refusedCleanup = async (instanceId: string): Promise<[number, string | null]> => {
      const answer = await harness.send(OWNER, "DELETE", `/cloud/instances/${instanceId}`, { who: "Mac.lan", reason: CLOUD_LAUNCH_CLEANUP_DELETE_REASON });
      return [answer.status, answer.status === 200 ? null : ((await answer.json()) as { error: { code: string } }).error.code];
    };

    it("a Retry of a used computer keeps it and makes the new one beside it; at the computer limit it is refused and nothing changes", async () => {
      await startWaiting();
      at(12);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      at(13);
      expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
      const retry = () => harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium", retry: true });
      // A limit of one computer: the kept one fills it.
      harness.exec("update cloud_accounts set test_computers = 1 where user_id = ?", OWNER);
      const refused = await retry();
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("computer_limit");
      expect(harness.row("select state, instance_id from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "failed", instance_id: MADE });
      harness.exec("update cloud_accounts set test_computers = null where user_id = ?", OWNER);
      const retried = await retry();
      expect(retried.status).toBe(201);
      expect(((await retried.json()) as { instanceId: string }).instanceId).toBe("madenew67890");
      expect(providerCalls(harness, /DELETE /)).toHaveLength(0);
      expect(computer(harness, MADE)).toMatchObject({ deleted_at: null, request_id: null });
      // A launch cleanup's delete of the kept computer is refused too; the launch's own new computer still goes.
      expect(await refusedCleanup(MADE)).toEqual([409, CLOUD_COMPUTER_KEPT_CODE]);
      expect(providerCalls(harness, /DELETE /)).toHaveLength(0);
      expect(await refusedCleanup("madenew67890")).toEqual([200, null]);
      expect(computer(harness, "madenew67890").deleted_at).toBe(clock);
    });

    // A cancel never deletes work someone did on the computer without the person's confirm, given after the warning.
    it.each<[string, boolean, boolean, boolean]>([
      ["in use, no confirm: the launch ends and the computer is kept, the answer names it", true, false, false],
      ["in use, with the confirm: the computer is deleted", true, true, true],
      ["not in use: the computer is deleted, as before", false, false, true],
    ])("a cancel: %s", async (_label, used, confirmed, deleted) => {
      await startWaiting();
      at(12);
      if (used) expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      at(13);
      const answer = await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}${confirmed ? `?${CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER}` : ""}`);
      expect(answer.status).toBe(200);
      const record = (await answer.json()) as { state: string; keptComputerId: string | null; error: string | null };
      expect([record.state, record.keptComputerId, record.error]).toEqual(["cancelled", deleted ? null : MADE, deleted ? null : CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT]);
      expect(computer(harness, MADE)).toMatchObject(deleted ? { deleted_at: clock } : { deleted_at: null, request_id: null });
      // A cancel sent again (a lost answer) and the sweep decide nothing new.
      at(14);
      expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}`)).status).toBe(200);
      await sweep();
      expect(computer(harness, MADE).deleted_at != null).toBe(deleted);
      if (deleted) return;
      // The app that started the launch (one already out, too) then deletes "its own computers": refused for the kept one.
      expect(await refusedCleanup(MADE)).toEqual([409, CLOUD_COMPUTER_KEPT_CODE]);
      expect(computer(harness, MADE).deleted_at).toBeNull();
      // The person's own delete (Settings, the lane's Delete) still goes.
      at(15);
      expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${MADE}`, { reason: "user" })).status).toBe(200);
      expect(computer(harness, MADE).deleted_at).toBe(clock);
    });

    it("the sweep skips a computer kept for its use in the sign-in wait, so it reaches an unused one behind a full tick of them", async () => {
      const failed = (launchId: string, instanceId: string, signInUsedAt: number | null) => {
        seedComputer(harness, { instance_id: instanceId, request_id: launchId });
        harness.insert("cloud_launches", { launch_id: launchId, user_id: OWNER, state: "failed", kind: "chat", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, instance_id: instanceId, sign_in_used_at: signInUsedAt, created_at: NOW, updated_at: NOW, expires_at: NOW + DAY });
      };
      // A full tick (20) of computers used in their free window, then one nobody used.
      for (let index = 0; index < 20; index += 1) failed(`used-${index}`, `useduse${String(index).padStart(4, "0")}`, NOW);
      failed("unused-1", "unusedcomp01", null);
      at(40);
      await sweep();
      expect(computer(harness, "unusedcomp01").deleted_at).toBe(clock);
      expect(computer(harness, "useduse0000").deleted_at).toBeNull();
    });

    const paidPlan = () => harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_status = 'active', included_milli = 300000 where user_id = ?", OWNER);
    const creditsRunOut = async () => {
      harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
      await harness.tick();
    };
    it.each<[string, () => void, () => Promise<void>, string]>([
      ["the credits ran out during the join", paidPlan, creditsRunOut, CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT.credits],
      // Retry makes a Medium again, which 0 credits refuses: the way out is a new start on Small.
      ["the credits ran out on Free with ads on, on a Medium", () => {
        Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_ADS: "all", PRICING_V3: "all" });
        harness.insert("cloud_settings", { key: "gravity_ads", value: "all", updated_at: NOW });
        harness.insert("cloud_settings", { key: "pricing_v3", value: "all", updated_at: NOW });
        harness.insert("cloud_sponsored_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW - DAY, notice_seen_at: NOW - DAY });
      }, creditsRunOut, CLOUD_LAUNCH_OUT_OF_CREDITS + CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT.ads_on_bigger],
      ["a block", paidPlan, async () => {
        harness.insert("cloud_blocks", { user_id: OWNER, reason: "spam", created_at: clock });
        await enforceBlockOnComputer(harness.env, createCloudProvider("provider-key"), harness.row("select * from cloud_computers where instance_id = ?", MADE) as never, clock);
      }, ACCOUNT_BLOCKED_MESSAGE],
      ["another stop", paidPlan, async () => {
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/stop`, {})).status).toBe(200);
      }, CLOUD_LAUNCH_COMPUTER_STOPPED],
    ])("a computer stopped before its chat started ends the launch at the next tick with why (%s), and nothing is charged after the stop", async (_label, account, stop, sentence) => {
      account();
      expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium" })).status).toBe(201);
      at(1);
      await stop();
      expect(computer(harness, MADE).status).toBe("stopped");
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
      const record = (await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()) as { state: string; error: string | null };
      expect([record.state, record.error]).toEqual(["failed", sentence]);
      const used = usedMilli(harness);
      at(40);
      await harness.tick();
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
      expect(usedMilli(harness)).toBe(used);
    });

    it.each<[string, boolean, string | null, string, string, string | null, boolean?]>([
      ["back within the grace: the launch goes on", true, null, "seen_by_tick", "joining", null],
      ["still stopped after the grace: the launch ends with Retry", false, null, "seen_by_tick", "failed", CLOUD_LAUNCH_COMPUTER_STOPPED],
      ["a Mac whose start failed for good: the launch ends at the next tick with the Mac's sentence", false, "queue_expired", "seen_by_tick", "failed", CLOUD_MAC_START_FAILED_SENTENCES.queue_expired],
      ["a late report after a Mac's end leaves the launch failed", false, "queue_expired", "seen_by_tick", "failed", CLOUD_MAC_START_FAILED_SENTENCES.queue_expired, true],
      // The boot cap ends its own launch first (`bootFailed`); one that never did ends after the grace.
      ["the boot cap's own stop waits the grace, then ends with the Mac's sentence", false, "unavailable", "boot_failed", "failed", CLOUD_MAC_START_FAILED_SENTENCES.unavailable],
    ])("a stop the server didn't make (the provider's, a Mac's) waits 10 minutes before it ends a launch: %s", async (_label, cameBack, macStartFailed, stopReason, state, error, lateReport) => {
      expect((await harness.send(OWNER, "POST", "/cloud/launches", launchBody)).status).toBe(201);
      at(1);
      // What the tick writes when the provider says stopped on its own (`seen_by_tick`).
      harness.exec("update cloud_computers set status = 'stopped', status_changed_at = ? where instance_id = ?", clock, MADE);
      harness.insert("cloud_power_log", { instance_id: MADE, user_id: OWNER, action: "stop", reason: stopReason, created_at: clock });
      if (macStartFailed) harness.exec("update cloud_computers set provider = 'nomac', mac_start_failed = ? where instance_id = ?", macStartFailed, MADE);
      const sweep = () => failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
      if (macStartFailed && stopReason !== "boot_failed") {
        at(2);
        await sweep();
        expect(harness.row("select state, error from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state, error });
        if (lateReport) {
          at(3);
          expect((await stages({ state: "joined" })).status).toBe(409);
          expect(harness.row("select state, error from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state, error });
        }
        return;
      }
      at(2);
      await sweep();
      expect(harness.row("select state from cloud_launches where launch_id = ?", LAUNCH).state).toBe("joining");
      at(9);
      await sweep();
      expect(harness.row("select state from cloud_launches where launch_id = ?", LAUNCH).state).toBe("joining");
      if (cameBack) harness.exec("update cloud_computers set status = 'running', status_changed_at = ? where instance_id = ?", clock, MADE);
      at(12);
      await sweep();
      expect(harness.row("select state, error from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state, error });
    });

    it("a free sign-in wait at 0 credits keeps its computer: the zero stop skips the free window, and the step goes on", async () => {
      await startWaiting();
      harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
      at(5);
      await harness.tick();
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
      expect(providerCalls(harness, /POST .*\/instances\/madenew12345\/stop$/)).toHaveLength(0);
      expect(((await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json()) as { state: string }).state).toBe("waiting_for_sign_in");
    });

    it("an older computer (its step names no end) gets no free wait: a cancel is charged as before", async () => {
      harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_status = 'active', included_milli = 300000 where user_id = ?", OWNER);
      expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium" })).status).toBe(201);
      at(3);
      const { expiresAt: _end, ...older } = signIn(clock);
      expect((await stages({ state: "waiting_for_sign_in", signIn: older })).status).toBe(200);
      at(10);
      await cancel();
      expect(usedMilli(harness)).toBe(milliFor(10));
    });

    // A Retry long after the move to a free model: the new computer's chat calls first, before any device
    // says it is open, so the launch's stand-in must be fresh (`noteFreeModelLaunch`, `LAUNCH_CLAIM_MS`).
    it.each<[string, Row | null, boolean]>([
      ["a Retry with the client's own first request", {}, true],
      ["a Retry whose request names the free model already", { chat: { ...launchBody.chat, provider: "opencode", modelId: "opencode/ade-free/deepseek-v4.1-flash" } }, true],
      ["no Retry: the move's note is too old", null, false],
    ])("the free model's first call 40 minutes after the move: %s", async (_label, retryBody, watched) => {
      const person = { "cf-connecting-ip": "203.0.113.7" };
      freeModelsOn();
      await startWaiting();
      at(5);
      expect((await harness.send(OWNER, "POST", `/cloud/launches/${LAUNCH}/free-model`, {}, person)).status).toBe(200);
      at(6);
      expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
      at(40);
      if (retryBody) {
        const retried = await harness.send(OWNER, "POST", "/cloud/launches", { ...launchBody, sizeId: "medium", ...retryBody, retry: true }, person);
        expect(retried.status).toBe(201);
        expect(((await retried.json()) as { request: { chat: Row } }).request.chat).toMatchObject({ provider: "opencode", modelId: "opencode/ade-free/deepseek-v4.1-flash" });
      }
      at(45);
      // A chat id nobody reported yet, from the new computer's network.
      const call = await harness.send(OWNER, "POST", "/cloud/free-models/v1/chat/completions", {
        model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], stream: true,
      }, { "x-ade-chat-id": "chat-after-retry", "cf-connecting-ip": "198.51.100.9" });
      const code = call.status === 200 ? null : ((await call.json()) as { error?: { code?: string } }).error?.code ?? null;
      if (watched) expect(code).not.toBe("free_models_not_watched");
      else expect(code).toBe("free_models_not_watched");
    });

    it("the move to a free model: only the person, once, the same message on the same computer", async () => {
      freeModelsOn();
      await startWaiting();
      const move = (body: Row = {}) => harness.send(OWNER, "POST", `/cloud/launches/${LAUNCH}/free-model`, body);
      // The step's offer, for a client that doesn't know Zen's free model and one that does, by the account's answer.
      const DAEX = "opencode/ade-free/deepseek-v4.1-flash";
      const ZEN = "opencode/opencode/big-pickle";
      const offered = async (query: string) => {
        const body = (await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}${query}`)).json()) as { signIn: { freeModel: { modelId: string } | null } | null };
        return body.signIn?.freeModel?.modelId ?? null;
      };
      const answered = (consent: "granted" | "declined" | null) => {
        harness.exec("delete from cloud_free_model_consent where user_id = ?", OWNER);
        if (consent) harness.insert("cloud_free_model_consent", { user_id: OWNER, consent, email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
      };
      const moveRefusal = async (query: string) => {
        const response = await harness.send(OWNER, "POST", `/cloud/launches/${LAUNCH}/free-model${query}`, {});
        return [response.status, ((await response.json()) as { error?: { code?: string } }).error?.code];
      };
      const offers: Array<[string, () => void, string | null, string]> = [
        ["yes", () => answered("granted"), DAEX, DAEX],
        ["no answer", () => answered(null), DAEX, DAEX],
        ["no", () => answered("declined"), DAEX, ZEN],
        ["not reached", () => { answered("granted"); harness.exec("delete from cloud_sponsored_testers where user_id = ?", OWNER); }, null, ZEN],
      ];
      for (const [label, arrange, plain, zenAware] of offers) {
        arrange();
        expect([label, await offered(""), await offered(`?${CLOUD_LAUNCH_ZEN_QUERY}=1`)]).toEqual([label, plain, zenAware]);
      }
      // The move asks the same gate: a missing yes is asked for (Zen or not); a no moves only a client that knows Zen.
      answered(null);
      harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
      expect(await moveRefusal("")).toEqual([409, "free_models_consent"]);
      expect(await moveRefusal(`?${CLOUD_LAUNCH_ZEN_QUERY}=1`)).toEqual([409, "free_models_consent"]);
      answered("declined");
      expect(await moveRefusal("")).toEqual([409, "free_models_consent"]);
      harness.exec("delete from cloud_sponsored_testers where user_id = ?", OWNER);
      answered("granted");
      expect(await moveRefusal("")).toEqual([409, "free_models_unavailable"]);
      harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
      // A refused move changed nothing: the chat is still offered the way out.
      expect(await offered("")).toBe(DAEX);
      // An outside agent never takes it for the person.
      expect((await move({ origin: "mcp" })).status).toBe(403);
      const moved = await move();
      expect(moved.status).toBe(200);
      const chat = ((await moved.json()) as { request: { chat: Row } }).request.chat;
      expect(chat).toMatchObject({ provider: "opencode", modelId: "opencode/ade-free/deepseek-v4.1-flash", prompt: launchBody.chat.prompt });
      // A second call answers the same record; nothing new is made.
      const again = await move();
      expect(again.status).toBe(200);
      expect(((await again.json()) as { request: { chat: Row } }).request.chat).toEqual(chat);
      expect(madeCalls()).toHaveLength(1);
      // Once the step ended, a launch that never moved can't.
      harness.exec("update cloud_launches set state = 'joined', request_json = replace(request_json, 'opencode/ade-free/deepseek-v4.1-flash', 'gpt-5') where launch_id = ?", LAUNCH);
      expect((await move()).status).toBe(409);
    });

    it("a pasted code gets the computer's verdict (an older computer's stays pending), and one sign-in takes at most 10 codes", async () => {
      await startWaiting();
      let answer: Row = { state: "failed", verdict: "refused", reason: "Invalid code" };
      harness.net.hooks.exec = (_id, command) => (command.includes("sign-in-code") ? { exit_code: 0, stdout: JSON.stringify(answer) } : null);
      const send = async () => {
        const response = await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/sign-ins/job-aaaaaaaa/code`, { code: "abc-123" });
        return [response.status, await response.json()] as const;
      };
      // Refused: the sentence that says what to do next, whatever the provider printed.
      expect(await send()).toEqual([200, expect.objectContaining({ state: "failed", verdict: "refused", reason: CLOUD_SIGN_IN_CODE_REFUSED })]);
      answer = { state: "pending", verdict: "accepted" };
      expect(await send()).toEqual([200, expect.objectContaining({ state: "pending", verdict: "accepted" })]);
      answer = { state: "pending" };
      const [, older] = await send();
      expect(older).toMatchObject({ state: "pending" });
      expect(older).not.toHaveProperty("verdict");
      for (let sent = 3; sent < CLOUD_SIGN_IN_MAX_CODES; sent += 1) expect((await send())[0]).toBe(200);
      expect(await send()).toEqual([429, { error: expect.objectContaining({ code: "sign_in_too_many_codes", message: CLOUD_SIGN_IN_TOO_MANY_CODES }) }]);
      // The window is an hour: later, the same sign-in takes codes again.
      clock += HOUR + MIN;
      expect((await send())[0]).toBe(200);
    });

    it("the step says what the wait costs; once someone used the computer, it says it uses credits", async () => {
      await startWaiting();
      expect((await read()).signIn?.charge).toEqual({ free: true, sentence: "Nothing is charged if you cancel here." });
      at(12);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      expect((await read()).signIn?.charge).toEqual({ free: false, sentence: "This Medium computer uses credits while it waits." });
    });

    // A money sentence: each end of a wait in its sign-in step says what the wait cost, and only what is true.
    const used = async () => {
      at(12);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
    };
    const timedOut = async () => {
      at(20);
      expect((await stages({ state: "failed", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT })).status).toBe(200);
    };
    const stopped = async () => {
      at(20);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/stop`, {})).status).toBe(200);
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    };
    const cancelAt20 = async () => { at(20); await cancel(); };
    it.each<[string, () => void, (() => Promise<void>) | null, () => Promise<void>, string | null]>([
      ["free, then a cancel", () => {}, null, cancelAt20, "Nothing was charged for the wait."],
      ["free, then the timeout", () => {}, null, timedOut, "Nothing was charged for the wait."],
      ["used, then a cancel", () => {}, used, cancelAt20, "The wait was free until the computer was used, then it used credits."],
      ["used, then the timeout", () => {}, used, timedOut, "The wait was free until the computer was used, then it used credits."],
      ["used, then a stopped computer", () => {}, used, stopped, "The wait was free until the computer was used, then it used credits."],
      ["no free window (the fourth wait), then a cancel", () => opensToday(3), null, cancelAt20, "This wait used credits."],
      ["no free window, then the timeout", () => opensToday(3), null, timedOut, "This wait used credits."],
      ["no free window, then a stopped computer", () => opensToday(3), null, stopped, "This wait used credits."],
      ["a finished sign-in, then a failed setup: charged as the chat started, no note", () => {}, async () => {
        at(10);
        expect((await signedIn()).status).toBe(200);
      }, async () => {
        at(12);
        expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
      }, null],
      ["no free window, a finished sign-in, then a failed setup: not an end in the sign-in step, no note", () => opensToday(3), async () => {
        at(10);
        expect((await stages({ state: "joined", stages: [{ id: "computer", status: "done" }, { id: "clone", status: "done" }, { id: "sign_in", status: "done" }] })).status).toBe(200);
      }, async () => {
        at(12);
        expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
      }, null],
    ])("a wait that ended says what it cost: %s", async (_label, before, during, end, note) => {
      before();
      await startWaiting();
      if (during) await during();
      await end();
      const record = await read() as Awaited<ReturnType<typeof read>> & { state: string; stages: Array<{ id: string; status: string }> };
      expect([record.state === "failed" || record.state === "cancelled", record.endNote]).toEqual([true, note]);
      // An ended launch shows no stage running: the sign-in it left reads failed, or not started after a cancel.
      expect(record.stages.filter((stage) => stage.status === "running")).toEqual([]);
      if (record.state === "cancelled") expect(record.stages.find((stage) => stage.id === "sign_in")?.status).toBe("pending");
    });

    it("a cancel's own answer says what the wait cost, as a read does", async () => {
      opensToday(3);
      await startWaiting();
      at(20);
      const answer = await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}`);
      expect(((await answer.json()) as { endNote: string | null }).endNote).toBe("This wait used credits.");
    });

    it("the fourth wait of a day says it uses credits before anything is charged", async () => {
      opensToday(3);
      await startWaiting();
      expect((await read()).signIn?.charge).toEqual({ free: false, sentence: "This Medium computer uses credits while it waits." });
    });

    /*
     * A cancel's delete the provider refuses (the person's confirm, or a computer nobody used): the launch stays
     * cancelled, the computer owes its delete, and the minute sweep tries it until the provider deletes it. It is
     * charged up to the cancel and nothing from there; its free time lands in `free_ms`, so the reconcile agrees.
     */
    const failDeletes = (times: number) => {
      for (let index = 0; index < times; index += 1) {
        harness.net.once.push({ match: new RegExp(`DELETE .*/instances/${MADE}$`), reply: harness.net.reply({ error: { code: "upstream" } }, 500) });
      }
    };
    const deletes = () => providerCalls(harness, new RegExp(`DELETE .*/instances/${MADE}$`)).length;
    const dayRows = () => harness.row("select sum(metered_ms) as metered, sum(free_ms) as free from cloud_computer_days where instance_id = ?", MADE);
    /** The cancel at 13 minutes, whose delete the provider refuses: the answer says the delete is owed. */
    const cancelOwed = async (confirmed: boolean) => {
      at(13);
      const answer = await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}${confirmed ? `?${CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER}` : ""}`);
      expect([answer.status, ((await answer.json()) as { error: { code: string; message: string } }).error]).toEqual([503, { code: CLOUD_COMPUTER_DELETE_OWED_CODE, message: CLOUD_LAUNCH_DELETE_OWED }]);
      expect(harness.row("select state, error from cloud_launches where launch_id = ?", LAUNCH)).toEqual({ state: "cancelled", error: null });
      expect(computer(harness, MADE)).toMatchObject({ deleted_at: null, mac_delete_after_save_at: clock });
    };
    it.each<[string, boolean, number, { metered: number; free: number }]>([
      // Used at 12: the wait was free until then, the minute up to the cancel is charged, nothing after it. The
      // server's stop at the cancel closes the free time there.
      ["a confirmed cancel of a used computer", true, milliFor(1), { metered: 1 * MIN, free: 12 * MIN }],
      ["a cancel of a computer nobody used", false, 0, { metered: 0, free: 13 * MIN }],
    ])("an owed delete (%s) is tried every tick until the provider deletes it, and charges nothing from the cancel", async (_label, used, charged, day) => {
      await startWaiting();
      at(12);
      if (used) expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      failDeletes(3);
      await cancelOwed(used);
      // It is stopped while it waits, written as the server's own stop, and gone for the person: no place, no read.
      expect(providerCalls(harness, new RegExp(`POST .*/instances/${MADE}/stop$`))).toHaveLength(1);
      expect(computer(harness, MADE)).toMatchObject({ status: "stopped", awake_since: null });
      expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? and action = 'stop'", MADE)).toEqual([{ action: "stop", reason: "delete_owed" }]);
      expect((await harness.send(OWNER, "GET", `/cloud/instances/${MADE}`)).status).toBe(404);
      at(14);
      await sweep();
      at(15);
      await sweep();
      expect(computer(harness, MADE).deleted_at).toBeNull();
      expect(JSON.parse(computer(harness, MADE).mac_delete_after_save_json as string)).toMatchObject({ owed: true, launchId: LAUNCH, tries: 3 });
      expect(usedMilli(harness)).toBe(charged);
      at(16);
      await sweep();
      expect(computer(harness, MADE).deleted_at).toBe(clock);
      expect(deletes()).toBe(4);
      expect(usedMilli(harness)).toBe(charged);
      expect(dayRows()).toEqual(day);
      // The sweep after it decides nothing.
      at(17);
      await sweep();
      expect(deletes()).toBe(4);
    });

    /*
     * A Retry keeps a used computer (`request_id` cleared) and holds the launch `retrying`, still naming that computer,
     * until its new one is made. A cancel in that window (with the confirm too), after a hold whose Worker went away,
     * or sent again later, never deletes the kept computer: the launch ends as a cancel's keep.
     */
    it.each<[string, () => void]>([
      ["while the Retry's hold stands", () => at(14)],
      ["after the Retry's hold stopped (its Worker went away)", () => at(25)],
    ])("a cancel with the confirm never deletes the computer a Retry kept: %s", async (_label, when) => {
      await startWaiting();
      at(12);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      at(13);
      expect((await stages({ state: "failed", error: "The clone failed." })).status).toBe(200);
      // The Retry's claim and keep (`restartFailedLaunch`), before its release names the new computer.
      harness.exec("update cloud_launches set state = 'retrying', updated_at = ? where launch_id = ?", clock, LAUNCH);
      harness.exec("update cloud_computers set request_id = null where instance_id = ?", MADE);
      when();
      const answer = await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}?${CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER}`);
      expect(answer.status).toBe(200);
      const record = (await answer.json()) as { state: string; keptComputerId: string | null; error: string | null };
      expect([record.state, record.keptComputerId, record.error]).toEqual(["cancelled", MADE, CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT]);
      // Sent again, and the sweeps a tick later: still nothing deleted.
      at(30);
      expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}?${CLOUD_LAUNCH_CANCEL_DELETE_COMPUTER}`)).status).toBe(200);
      await sweep();
      expect(deletes()).toBe(0);
      expect(computer(harness, MADE)).toMatchObject({ deleted_at: null, mac_delete_after_save_at: null });
    });

    it("a cancel sent again never deletes a computer a keep took after the first cancel", async () => {
      await startWaiting();
      at(12);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MADE}/use`, {})).status).toBe(200);
      // A cancel closed the launch, then a keep cleared the computer's request id (a cancel that landed mid-Retry).
      harness.exec("update cloud_launches set state = 'cancelled' where launch_id = ?", LAUNCH);
      harness.exec("update cloud_computers set request_id = null where instance_id = ?", MADE);
      at(14);
      const answer = await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}`);
      expect(answer.status).toBe(200);
      expect(((await answer.json()) as { keptComputerId: string | null }).keptComputerId).toBe(MADE);
      expect(deletes()).toBe(0);
      expect(computer(harness, MADE).deleted_at).toBeNull();
    });

    it("a cancel sent again tries an owed delete at once", async () => {
      await startWaiting();
      failDeletes(1);
      await cancelOwed(false);
      at(14);
      expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${LAUNCH}`)).status).toBe(200);
      expect(computer(harness, MADE).deleted_at).toBe(clock);
      expect(usedMilli(harness)).toBe(0);
    });

    // The sweep deletes only a computer still the cancelled launch's: never one a keep took (a cancel's or a Retry's,
    // which clears `request_id`), nor one whose launch says it was kept. It is the person's again, metered from then.
    it.each<[string, () => void]>([
      ["its launch says the cancel kept it", () => harness.exec("update cloud_launches set error = ? where launch_id = ?", CLOUD_LAUNCH_CANCELLED_COMPUTER_KEPT, LAUNCH)],
      ["a keep took it (a Retry, the same lane: request_id cleared)", () => harness.exec("update cloud_computers set request_id = null where instance_id = ?", MADE)],
    ])("an owed delete never deletes a computer that isn't the cancelled launch's: %s", async (_label, take) => {
      await startWaiting();
      failDeletes(1);
      await cancelOwed(false);
      take();
      at(15);
      await sweep();
      expect(deletes()).toBe(1);
      // Stopped at the cancel: the person's again, and it meters from its next wake.
      expect(computer(harness, MADE)).toMatchObject({ deleted_at: null, mac_delete_after_save_at: null, status: "stopped", awake_since: null, free_wake_until: null });
      expect((await harness.send(OWNER, "GET", `/cloud/instances/${MADE}`)).status).toBe(200);
      at(17);
      await sweep();
      expect(deletes()).toBe(1);
    });

    it("an owed computer the stop reached reconciles on its day with no correction, then is deleted the next day", async () => {
      await startWaiting();
      failDeletes(1);
      await cancelOwed(false);
      expect(computer(harness, MADE)).toMatchObject({ status: "stopped", awake_since: null });
      harness.insert("cloud_settings", { key: "last_daily_day", value: "2026-11-08", updated_at: NOW });
      const network = harness.net.fetchStub;
      let refusing = true;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        // The provider bills the day's awake minutes: the wait up to the stop at the cancel.
        if (url.startsWith(`${PROVIDER}/usage?`)) return new Response(JSON.stringify({ instances: url.includes("from=2026-11-09") ? [{ id: MADE, awake_minutes: 13, total_micros: 100_000 }] : [] }), { status: 200 });
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (refusing && new RegExp(`/instances/${MADE}$`).test(url) && method === "DELETE") return new Response(JSON.stringify({ error: { code: "upstream" } }), { status: 500 });
        return network(input, init);
      });
      clock = NOW + DAY;
      await harness.tick();
      expect(harness.row("select value from cloud_settings where key = 'last_daily_day'").value).toBe("2026-11-10");
      expect(harness.row("select provider_minutes, corrected_milli, reconciled_at from cloud_computer_days where instance_id = ? and day = '2026-11-09'", MADE))
        .toEqual({ provider_minutes: 13, corrected_milli: 0, reconciled_at: clock });
      expect(usedMilli(harness)).toBe(0);
      refusing = false;
      clock += MIN;
      await sweep();
      expect(computer(harness, MADE).deleted_at).toBe(clock);
      expect(usedMilli(harness)).toBe(0);
    });

    it("the next day's reconcile charges nothing of a computer whose delete is owed, even one its stop didn't reach", async () => {
      await startWaiting();
      failDeletes(1);
      // The stop fails too: the computer runs on at the provider, and its free time isn't in `free_ms` yet.
      harness.net.once.push({ match: new RegExp(`POST .*/instances/${MADE}/stop$`), reply: harness.net.reply({ error: { code: "upstream" } }, 500) });
      await cancelOwed(false);
      harness.insert("cloud_settings", { key: "last_daily_day", value: "2026-11-08", updated_at: NOW });
      const network = harness.net.fetchStub;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        // The provider bills every awake minute of the day, the time after the cancel too.
        if (url.startsWith(`${PROVIDER}/usage?`)) return new Response(JSON.stringify({ instances: url.includes("from=2026-11-09") ? [{ id: MADE, awake_minutes: 300, total_micros: 100_000 }] : [] }), { status: 200 });
        // Still refused at the provider: the delete stays owed through the tick.
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if ((new RegExp(`/instances/${MADE}$`).test(url) && method === "DELETE") || new RegExp(`/instances/${MADE}/stop$`).test(url)) {
          return new Response(JSON.stringify({ error: { code: "upstream" } }), { status: 500 });
        }
        return network(input, init);
      });
      clock = NOW + DAY;
      await harness.tick();
      expect(harness.row("select value from cloud_settings where key = 'last_daily_day'").value).toBe("2026-11-10");
      expect(computer(harness, MADE).deleted_at).toBeNull();
      expect(usedMilli(harness)).toBe(0);
    });

    it("the next day's reconcile charges no minute of a free wait back", async () => {
      await startWaiting();
      at(33);
      expect((await stages({ state: "failed", error: CLOUD_LAUNCH_SIGN_IN_TIMED_OUT })).status).toBe(200);
      await endFailed();
      expect(harness.row("select free_ms from cloud_computer_days where instance_id = ?", MADE)).toEqual({ free_ms: 33 * MIN });
      harness.insert("cloud_settings", { key: "last_daily_day", value: "2026-11-08", updated_at: NOW });
      const network = harness.net.fetchStub;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        // The provider bills every awake minute of the day, the free wait too.
        if (url.startsWith(`${PROVIDER}/usage?`)) return new Response(JSON.stringify({ instances: url.includes("from=2026-11-09") ? [{ id: MADE, awake_minutes: 33, total_micros: 100_000 }] : [] }), { status: 200 });
        return network(input, init);
      });
      clock = NOW + DAY;
      await harness.tick();
      expect(harness.row("select value from cloud_settings where key = 'last_daily_day'").value).toBe("2026-11-10");
      expect(usedMilli(harness)).toBe(0);
    });

    // A rate move during the wait (Pricing v3 off: an ad rate back to the full one; on: the full rate to the ad
    // one) restarts the stretch at `max(awake_since, edge)`: the window's future start stays, nothing lost or doubled.
    it.each<[string, { from: number; fromAd: number | null; to: number; toAd: number | null }]>([
      ["Pricing v3 off", { from: 800, fromAd: 1000, to: 1000, toAd: null }],
      ["Pricing v3 on", { from: 1000, fromAd: null, to: 800, toAd: 1000 }],
    ])("a rate move during the wait keeps it free (%s), and a finished sign-in charges it once at the new rate", async (_label, rates) => {
      await startWaiting();
      harness.exec("update cloud_computers set multiplier_milli = ?, ad_full_milli = ? where instance_id = ?", rates.from, rates.fromAd, MADE);
      at(5);
      const row = computer(harness, MADE) as unknown as ComputerRow;
      const windowEnd = row.awake_since;
      await harness.env.DB.batch(rateMoveStatements(harness.env as never, row, rates.to, rates.toAd, clock));
      expect(computer(harness, MADE)).toMatchObject({ multiplier_milli: rates.to, awake_since: windowEnd, free_wake_until: windowEnd });
      expect(usedMilli(harness)).toBe(0);
      at(20);
      expect((await signedIn()).status).toBe(200);
      expect(usedMilli(harness)).toBe(Math.round((20 * MIN * rates.to) / HOUR));
    });
  });
});

/*
 * Automations whose home is ADE Cloud (C9): the server starts each run, so
 * its own rules are the whole guard against running a rule twice at once,
 * running it without end, and taking a delivery nobody signed.
 */
describe("ADE Cloud automations", () => {
  const VERSION = "2026-11-09T12:00:00.000Z";
  const spec = (triggers: unknown[], limits: Record<string, unknown> = {}) => ({
    name: "Nightly review",
    project: { origin: "https://github.com/Acme/Widgets.git" },
    triggers,
    sizeId: "small",
    chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Review the latest changes." },
    limits,
  });
  const register = (ruleId: string, body: Record<string, unknown>) =>
    harness.send(OWNER, "PUT", `/cloud/automations/${ruleId}`, { ruleVersion: VERSION, enabled: true, ...body });
  const runs = (ruleId: string) => harness.rows("select state, reason from cloud_automation_runs where rule_id = ? order by created_at, rowid", ruleId) as Array<{ state: string; reason: string | null }>;

  beforeEach(() => {
    seedAccount(harness, OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    // The vault answers (a GitHub sign-in, no stored agent limits: the default): limits never read refuse spending.
    Object.assign(harness.env, {
      PUSH_RELAY_URL: "https://relay.test",
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes("/attention/account/vault")
          ? { items: [{ kind: "integration", key: "github", value: JSON.stringify({ v: 1, token: "gho_test" }) }] }
          : { ok: true }), { status: 200 }),
      },
    });
  });

  it("starts one run at a time with one waiting, and pauses a rule past its runs an hour", async () => {
    expect((await register("nightly", { spec: spec([{ kind: "manual" }]) })).status).toBe(200);
    const states = [];
    for (let index = 0; index < 3; index += 1) {
      states.push(((await (await harness.send(OWNER, "POST", "/cloud/automations/nightly/run")).json()) as { state: string }).state);
    }
    // One computer made: the second waits for the first, the third is recorded and dropped.
    expect(states).toEqual(["running", "queued", "skipped"]);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);

    expect((await register("storm", { spec: spec([{ kind: "manual" }], { maxRunsPerHour: 1 }) })).status).toBe(200);
    await harness.send(OWNER, "POST", "/cloud/automations/storm/run");
    clock += 60_000;
    const stopped = await (await harness.send(OWNER, "POST", "/cloud/automations/storm/run")).json() as { state: string; reason: string };
    expect(stopped.state).toBe("skipped");
    expect(harness.row("select enabled, paused_reason from cloud_automations where rule_id = 'storm'")).toEqual({ enabled: 0, paused_reason: "storm" });
    expect(runs("storm").map((run) => run.state)).toEqual(["running", "skipped"]);
  });

  // A rule's server id carries its repository's address, so a rename (or two machines reading two names) registers
  // one rule twice: the newest version keeps one row, so a trigger fires once. Money: two rows are two computers.
  it("one rule under two addresses of a renamed repository keeps one row, and its run clones the current address", async () => {
    seedRenamedRepository(harness);
    const idUnder = (address: string) => `nightly.r${createHash("sha256").update(`repo:${address}`).digest("hex").slice(0, 12)}`;
    const [underOld, underNew, underTools] = ["github.com/acme/widgets", "github.com/acme/gadgets", "github.com/acme/widgets-tools"].map(idUnder);
    const later = "2026-11-10T12:00:00.000Z";
    const rows = () => harness.rows("select rule_id from cloud_automations order by rule_id").map((row) => row.rule_id);
    expect((await register(underOld, { spec: spec([{ kind: "manual" }]) })).status).toBe(200);
    // Saved before the rename, it clones what the repository is called now.
    expect((await harness.send(OWNER, "POST", `/cloud/automations/${underOld}/run`)).status).toBe(202);
    const launched = JSON.parse(String(harness.row("select request_json from cloud_launches").request_json)) as { project: { origin: string } };
    expect(launched.project.origin).toBe("github.com/acme/gadgets");

    // The same rule from a machine on the new name, a newer save: it replaces the old row.
    expect((await harness.send(OWNER, "PUT", `/cloud/automations/${underNew}`, { ruleVersion: later, enabled: true, spec: { ...spec([{ kind: "manual" }]), project: { origin: "https://github.com/acme/gadgets" } } })).status).toBe(200);
    expect(rows()).toEqual([underNew]);
    // The old machine's older version is not written back.
    const stale = await register(underOld, { spec: spec([{ kind: "manual" }]) });
    expect(await stale.json()).toMatchObject({ changed: false, current: false });
    expect(rows()).toEqual([underNew]);
    // A different repository with a similar name keeps its own rule.
    expect((await register(underTools, { spec: { ...spec([{ kind: "manual" }]), project: { origin: "https://github.com/acme/widgets-tools" } } })).status).toBe(200);
    expect(rows()).toEqual([underNew, underTools].sort());
    // Listing by either name finds the repository's rule, and only it.
    const listed = async (origin: string) => ((await (await harness.send(OWNER, "GET", `/cloud/automations?origin=${encodeURIComponent(origin)}`)).json()) as { automations: Array<{ ruleId: string }> }).automations.map((rule) => rule.ruleId);
    expect(await listed("https://github.com/acme/widgets")).toEqual([underNew]);
  });

  it("a rule under an old name a new repository took is a different rule: the renamed repository's row stays", async () => {
    seedRenamedRepository(harness);
    const idUnder = (address: string) => `nightly.r${createHash("sha256").update(`repo:${address}`).digest("hex").slice(0, 12)}`;
    expect((await harness.send(OWNER, "PUT", `/cloud/automations/${idUnder("github.com/acme/gadgets")}`, { ruleVersion: VERSION, enabled: true, spec: { ...spec([{ kind: "manual" }]), project: { origin: "https://github.com/acme/gadgets" } } })).status).toBe(200);
    expect(await reportCheckout(harness, "github.com/acme/widgets", 99)).toBe("not_on_account");
    expect((await harness.send(OWNER, "PUT", `/cloud/automations/${idUnder("github.com/acme/widgets")}`, { ruleVersion: "2026-11-10T12:00:00.000Z", enabled: true, spec: spec([{ kind: "manual" }]) })).status).toBe(200);
    expect(harness.rows("select rule_id from cloud_automations order by rule_id").map((row) => row.rule_id)).toEqual([idUnder("github.com/acme/gadgets"), idUnder("github.com/acme/widgets")].sort());
  });

  it("two rules started at once can't both take the day's last computer", async () => {
    for (const ruleId of ["first", "second"]) expect((await register(ruleId, { spec: spec([{ kind: "manual" }]) })).status).toBe(200);
    harness.exec("update cloud_automations set limits_json = ?", JSON.stringify({ unattendedSpend: true, machinesPerDay: 1, maxShape: "4x16" }));
    // The second rule's run starts while the first one's computer is being made.
    let second: { state: string; reason: string | null } | null = null;
    harness.net.after.push({ match: /POST .*\/instances$/, run: async () => {
      second = await (await harness.send(OWNER, "POST", "/cloud/automations/second/run")).json() as { state: string; reason: string | null };
    } });
    const first = await (await harness.send(OWNER, "POST", "/cloud/automations/first/run")).json() as { state: string };
    expect(first.state).toBe("running");
    expect(second).toMatchObject({ state: "failed", reason: expect.stringContaining("1 new computer a day") });
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);
  });

  it("takes a webhook delivery only signed with the hook's own key, and one run per delivery", async () => {
    const registered = await (await register("hooked", { spec: spec([{ kind: "webhook", hookId: "hook-abcdef12" }]) })).json() as { forward: { url: string; secret: string } };
    const deliver = (body: string, options: { secret?: string; timestamp?: number; hookId?: string } = {}) => {
      const timestamp = String(options.timestamp ?? clock);
      const signature = createHmac("sha256", Buffer.from(options.secret ?? registered.forward.secret, "hex")).update(`${timestamp}.${body}`).digest("hex");
      return handleCloudRequest(new Request(registered.forward.url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ade-hook-id": options.hookId ?? "hook-abcdef12", "x-ade-hook-timestamp": timestamp, "x-ade-hook-signature": signature },
        body,
      }), harness.env);
    };
    const delivery = JSON.stringify({ eventId: "0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a11", method: "POST", body: "{\"ok\":true}", bodyEncoding: "utf8", receivedAt: new Date(clock).toISOString() });

    expect((await deliver(delivery, { secret: "ab".repeat(32) })).status).toBe(401);
    expect((await deliver(delivery, { timestamp: clock - 10 * 60_000 })).status).toBe(401);
    expect((await deliver(delivery, { hookId: "hook-unknown1" })).status).toBe(410);
    expect(runs("hooked")).toEqual([]);

    const first = await deliver(delivery);
    expect(first.status).toBe(202);
    // The relay sends again until it hears 2xx: the same delivery is the same run.
    const again = await deliver(delivery);
    expect((await again.json() as { runId: string }).runId).toBe((await first.json() as { runId: string }).runId);
    expect(runs("hooked")).toHaveLength(1);
  });

  it.each<[string, string, string, string, string | null]>([
    ["9:00 the day the clocks go forward", "0 9 * * *", "America/New_York", "2026-03-07T15:00:00Z", "2026-03-08T13:00:00.000Z"],
    ["3:30 the morning the clocks go forward", "30 3 * * *", "America/New_York", "2026-03-07T15:00:00Z", "2026-03-08T07:30:00.000Z"],
    ["a time the clocks skip doesn't fire that day", "30 2 * * *", "America/New_York", "2026-03-07T08:00:00Z", "2026-03-09T06:30:00.000Z"],
    ["a time the clocks pass twice fires at its first pass", "30 1 * * *", "America/New_York", "2026-11-01T04:00:00Z", "2026-11-01T05:30:00.000Z"],
    ["...and not again at its second", "30 1 * * *", "America/New_York", "2026-11-01T05:30:00Z", "2026-11-02T06:30:00.000Z"],
    ["Monday 9:00 in Berlin", "0 9 * * 1", "Europe/Berlin", "2026-11-11T12:00:00Z", "2026-11-16T08:00:00.000Z"],
    ["every 15 minutes in UTC", "*/15 * * * *", "UTC", "2026-11-11T12:07:00Z", "2026-11-11T12:15:00.000Z"],
    ["a zone ADE doesn't know", "0 9 * * *", "Mars/Olympus", "2026-11-11T12:00:00Z", null],
  ])("a schedule's next fire: %s", (_label, cron, zone, after, expected) => {
    const next = nextFireAt(cron, zone, Date.parse(after));
    expect(next == null ? null : new Date(next).toISOString()).toBe(expected);
  });
});

// --- server-edge ---
/*
 * Account data with no computer, and wakes from events: the privacy and trust
 * seams only. A secrets list must never carry a value, whatever relay
 * answers; Jira calls never leave atlassian.net; only the webhook relay's
 * secret wakes a computer, at most once per cooldown.
 */
describe("ADE Cloud account data and event wakes", () => {
  const RELAY = "https://relay.test";
  const vaultRows = [
    { scope: "all", kind: "provider_api_key", key: "anthropic", value: "sk-ant-secret-value", updatedAt: "2026-11-01T00:00:00.000Z" },
    { scope: "all", kind: "secret", key: "mcp/github/env/GITHUB_TOKEN", value: "ghp_secret_value", updatedAt: "2026-11-01T00:00:00.000Z" },
    { scope: "all", kind: "provider_login", key: "antigravity/0123456789ab.default", value: "login-secret-blob", updatedAt: "2026-11-01T00:00:00.000Z" },
  ];

  function withRelay(data: Harness, narrowRoutes: boolean): void {
    Object.assign(data.env, {
      PUSH_RELAY_URL: RELAY,
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL) => {
          const url = new URL(String(input));
          const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
          if (url.pathname === "/attention/account/vault/keys") {
            if (!narrowRoutes) return reply({ ok: false, error: "not found" }, 404);
            return reply({ ok: true, items: vaultRows.map(({ value: _value, ...row }) => row) });
          }
          if (url.pathname === "/attention/account/vault") return reply({ ok: true, items: vaultRows, truncated: false, cursor: null });
          return reply({ ok: false, error: "not found" }, 404);
        },
      },
    });
  }

  it.each([["a relay with the keys read", true], ["an older relay (full read)", false]])(
    "lists saved secrets by name only, never a value, from %s",
    async (_label, narrowRoutes) => {
      const data = harness;
      seedAccount(data, OWNER);
      withRelay(data, narrowRoutes);
      const response = await data.send(OWNER, "GET", "/cloud/account-secrets");
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        secrets: [
          { scope: "all", kind: "provider_api_key", key: "anthropic", updatedAt: "2026-11-01T00:00:00.000Z" },
          { scope: "all", kind: "secret", key: "mcp/github/env/GITHUB_TOKEN", updatedAt: "2026-11-01T00:00:00.000Z" },
        ],
      });
      expect(text).not.toMatch(/secret-value|secret_value|login-secret|antigravity/);
    },
  );

  // Which carried sign-ins DAEX Cloud may use: the vault's key names and the account's `providerLogins.cloud`
  // setting; a setting that can't be read names none (never "all on").
  it.each<[string, Response | Row | null, Row | undefined]>([
    ["never set: every carried sign-in on", null, { enabled: true, providers: { codex: true, antigravity: true } }],
    ["one provider's key switched off", { off: ["codex/0123456789ab.default"] }, { enabled: true, providers: { antigravity: true } }],
    ["all switched off", { enabled: false }, { enabled: false, providers: { codex: true, antigravity: true } }],
    ["unreadable", new Response("{}", { status: 500 }), undefined],
    ["on a later page", new Response(JSON.stringify({ settings: [], truncated: true }), { status: 200 }), undefined],
  ])("a carried sign-in's switch for DAEX Cloud, setting %s", async (_label, setting, carriedOn) => {
    seedAccount(harness, OWNER);
    const keys = ["codex/0123456789ab.default", "antigravity/0123456789ab.default"].map((key) => ({ scope: "all", kind: "provider_login", key, updatedAt: "2026-11-01T00:00:00.000Z" }));
    Object.assign(harness.env, {
      PUSH_RELAY_URL: RELAY,
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL) => {
          const url = new URL(String(input));
          if (url.pathname === "/attention/account/vault/keys") return new Response(JSON.stringify({ ok: true, items: keys }), { status: 200 });
          if (url.pathname !== "/attention/account/settings") return new Response("{}", { status: 404 });
          if (setting instanceof Response) return setting;
          return new Response(JSON.stringify({ settings: setting ? [{ key: "providerLogins.cloud", value: setting }] : [], truncated: false }), { status: 200 });
        },
      },
    });
    const response = await harness.send(OWNER, "GET", "/cloud/sign-ins");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { carried?: Row; carriedOn?: Row };
    // What was carried reads the same whatever the switch says.
    expect(body.carried).toEqual({ codex: true, antigravity: true });
    expect(body.carriedOn).toEqual(carriedOn);
  });

  // A repository renamed on GitHub: its current name also finds what the old name saved (names only, never a value),
  // and an old name, which a new repository may have taken, reads only its own.
  it("a renamed repository's current name lists and reads what its old name saved; the old name reads only its own", async () => {
    seedAccount(harness, OWNER);
    seedRenamedRepository(harness);
    const at = "2026-11-01T00:00:00.000Z";
    const rows = [
      { scope: "repo:github.com/acme/widgets", kind: "secret", key: "API_TOKEN", value: "old-secret-value", updatedAt: at },
      { scope: "repo:github.com/acme/gadgets", kind: "secret", key: "DB_URL", value: "new-secret-value", updatedAt: at },
      { scope: "repo:github.com/acme/widgets", kind: "integration", key: "linear", value: JSON.stringify({ v: 1, token: "lin_api_old", authMode: "manual" }), updatedAt: at },
    ];
    Object.assign(harness.env, {
      PUSH_RELAY_URL: RELAY,
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL) => {
          const url = new URL(String(input));
          const scope = url.searchParams.get("scope");
          const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
          if (url.pathname === "/attention/account/vault/keys") return reply({ ok: true, items: rows.filter((row) => row.scope === scope && (!url.searchParams.get("kind") || row.kind === url.searchParams.get("kind"))).map(({ value: _value, ...row }) => row) });
          if (url.pathname === "/attention/account/vault/item") {
            return reply({ ok: true, item: rows.find((row) => row.scope === scope && row.kind === url.searchParams.get("kind") && row.key === url.searchParams.get("key")) ?? null });
          }
          return new Response("{}", { status: 404 });
        },
      },
    });
    const network = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => String(input instanceof Request ? input.url : input) === "https://api.linear.app/graphql"
      ? new Response(JSON.stringify({ data: { viewer: { id: "u1", authorization: new Headers(init?.headers).get("authorization") } } }), { status: 200 })
      : network(input, init));
    const names = async (origin: string) => {
      const text = await (await harness.send(OWNER, "GET", `/cloud/account-secrets?kind=secret&origin=${encodeURIComponent(origin)}`)).text();
      expect(text).not.toMatch(/secret-value/);
      return (JSON.parse(text) as { secrets: Array<{ scope: string; key: string }> }).secrets.map((row) => `${row.scope} ${row.key}`);
    };
    expect(await names("https://github.com/acme/gadgets")).toEqual(["repo:github.com/acme/gadgets DB_URL", "repo:github.com/acme/widgets API_TOKEN"]);
    expect(await names("https://github.com/acme/widgets")).toEqual(["repo:github.com/acme/widgets API_TOKEN"]);
    const linear = async (origin: string) => {
      const body = await (await harness.send(OWNER, "POST", "/cloud/integrations/linear/query", { origin, op: "identity" })).json() as { error?: { code: string }; data?: { viewer?: { authorization?: string } } };
      return body.error?.code ?? body.data?.viewer?.authorization;
    };
    expect(await linear("https://github.com/acme/gadgets")).toBe("lin_api_old");
    expect(await linear("https://github.com/acme/widgets-tools")).toBe("linear_not_connected");
  });

  it.each<[string, string | null]>([
    ["acme.atlassian.net", "https://acme.atlassian.net"],
    ["https://Acme.atlassian.net/jira/software", "https://acme.atlassian.net"],
    ["http://acme.atlassian.net", null],
    ["https://acme.atlassian.net:8443", null],
    ["https://user:pw@acme.atlassian.net", null],
    ["https://acme.atlassian.net.evil.example", null],
    ["https://evil.example/.atlassian.net", null],
    ["https://evil.example#.atlassian.net", null],
    ["https://169.254.169.254", null],
    ["https://jira.acme.example", null],
  ])("lets Jira reach %s only as %s", async (siteUrl, expected) => {
    const { jiraSiteOrigin } = await import("../src/cloud/integrations");
    expect(jiraSiteOrigin(siteUrl)).toBe(expected);
  });

  const SECRET = "event-wake-secret-for-tests";
  const wake = (secret: string | null, topic = `hooks-account:${OWNER}`) => handleCloudRequest(new Request("https://directory.test/cloud/internal/event-wake", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-ade-event-wake-secret": secret } : {}) },
    body: JSON.stringify({ topic }),
  }), harness.env);

  it("wakes a listening computer only for the webhook relay's secret, once per cooldown", async () => {
    const data = harness;
    seedAccount(data, OWNER);
    seedComputer(data, { status: "sleeping", awake_since: null });
    provide(data, INSTANCE, "sleeping");
    const set = await data.send(OWNER, "PUT", `/cloud/instances/${INSTANCE}/event-wakes`, { topics: [`hooks-account:${OWNER}`] });
    expect(set.status).toBe(200);
    const starts = () => providerCalls(data, new RegExp(`POST .*/instances/${INSTANCE}/start$`)).length;

    expect((await wake(null)).status).toBe(503);
    (data.env as CloudEnv & { CLOUD_EVENT_WAKE_SECRET?: string }).CLOUD_EVENT_WAKE_SECRET = SECRET;
    expect((await wake(null)).status).toBe(404);
    expect((await wake("not-the-secret")).status).toBe(404);
    expect(starts()).toBe(0);

    const first = await wake(SECRET);
    expect(await first.json()).toEqual({ subscribed: true, woken: 1 });
    expect(starts()).toBe(1);
    // Asleep again, a second delivery inside the cooldown wakes nothing.
    data.exec("update cloud_computers set status = 'sleeping' where instance_id = ?", INSTANCE);
    data.net.instances.get(INSTANCE)!.status = "sleeping";
    clock = NOW + 60_000;
    await wake(SECRET);
    expect(starts()).toBe(1);
    clock = NOW + 6 * 60_000;
    await wake(SECRET);
    expect(starts()).toBe(2);
    expect(await (await wake(SECRET, "linear-org:org-unknown")).json()).toEqual({ subscribed: false, woken: 0 });

    // A move from the saved copy claims the delete after this wake read the computer: the wake starts nothing.
    data.exec("update cloud_computers set status = 'sleeping', awake_since = null where instance_id = ?", INSTANCE);
    data.net.instances.get(INSTANCE)!.status = "sleeping";
    clock = NOW + 12 * 60_000;
    data.injectFault((sql) => {
      if (/insert into cloud_event_wake_state/.test(sql)) data.exec("update cloud_computers set idle_deleting_at = ? where instance_id = ?", clock, INSTANCE);
      return false;
    });
    expect(await (await wake(SECRET)).json()).toEqual({ subscribed: true, woken: 0 });
    data.injectFault(null);
    expect(starts()).toBe(2);
  });

  it("a computer listens to a Linear workspace only when its lane's own Linear connection is in it, and every account's newest listener wakes first", async () => {
    const data = harness;
    seedAccount(data, OWNER);
    seedAccount(data, OTHER);
    seedComputer(data, { status: "sleeping", awake_since: null, lane_project_origin: "https://github.com/acme/widgets" });
    provide(data, INSTANCE, "sleeping");
    (data.env as CloudEnv & { CLOUD_EVENT_WAKE_SECRET?: string }).CLOUD_EVENT_WAKE_SECRET = SECRET;
    let vaultUp = true;
    let linearCalls = 0;
    Object.assign(data.env, {
      PUSH_RELAY_URL: RELAY,
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL) => {
          const url = new URL(String(input));
          if (!vaultUp) return new Response("{}", { status: 503 });
          if (url.pathname !== "/attention/account/vault/item" || url.searchParams.get("key") !== "linear" || !url.searchParams.get("scope")?.includes("widgets")) return new Response("{}", { status: 404 });
          const item = { scope: url.searchParams.get("scope"), kind: "integration", key: "linear", value: JSON.stringify({ v: 1, authMode: "manual", token: "lin_api_test" }), updatedAt: "2026-11-01T00:00:00.000Z" };
          return new Response(JSON.stringify({ ok: true, item }), { status: 200 });
        },
      },
    });
    const netFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input instanceof Request ? input.url : input).startsWith("https://api.linear.app/")) return netFetch(input, init);
      linearCalls += 1;
      return new Response(JSON.stringify({ data: { organization: { id: "org-own" } } }), { status: 200 });
    });
    const put = (topics: string[]) => data.send(OWNER, "PUT", `/cloud/instances/${INSTANCE}/event-wakes`, { topics });
    const stored = () => data.rows("select topic from cloud_event_wakes where instance_id = ? order by topic", INSTANCE).map((row) => row.topic);

    // Another team's workspace is left out; the lane's own is kept, and the account topic as it is.
    // Not a success, so the computer sends the list again later instead of recording it as sent.
    expect((await put([`hooks-account:${OWNER}`, "linear-org:org-own", "linear-org:org-victim"])).status).toBe(409);
    expect(stored()).toEqual([`hooks-account:${OWNER}`, "linear-org:org-own"]);
    // A workspace that can't be checked now waits too; one it already listens to stays, and the rest still changes.
    vaultUp = false;
    expect((await put(["linear-org:org-other", "linear-org:org-own"])).status).toBe(409);
    expect(stored()).toEqual(["linear-org:org-own"]);
    vaultUp = true;
    // The same account's lane of another project has no Linear connection: it doesn't borrow the first one's workspace.
    seedComputer(data, { instance_id: SECOND, machine_key: "key-other-lane", status: "sleeping", awake_since: null, lane_project_origin: "https://github.com/acme/gadgets" });
    expect((await data.send(OWNER, "PUT", `/cloud/instances/${SECOND}/event-wakes`, { topics: ["linear-org:org-own"] })).status).toBe(409);
    expect(data.rows("select topic from cloud_event_wakes where instance_id = ?", SECOND)).toEqual([]);

    // Twenty newer rows of another account on the topic still leave this computer in a delivery's twenty.
    for (let n = 0; n < 20; n += 1) {
      seedComputer(data, { instance_id: `othr${String(n).padStart(6, "0")}`, user_id: OTHER, machine_key: `key-o${n}`, status: "sleeping", awake_since: null });
      data.insert("cloud_event_wakes", { instance_id: `othr${String(n).padStart(6, "0")}`, topic: "linear-org:org-own", user_id: OTHER, updated_at: NOW + 1 + n });
    }
    // Sent again as it rests, the workspace Linear named this week for this project is not asked for again.
    expect((await put(["linear-org:org-own"])).status).toBe(200);
    expect(linearCalls).toBe(1);
    await wake(SECRET, "linear-org:org-own");
    expect(providerCalls(data, new RegExp(`POST .*/instances/${INSTANCE}/start$`))).toHaveLength(1);
  });

  it("refuses an event topic of another account", async () => {
    const data = harness;
    seedAccount(data, OWNER);
    seedComputer(data);
    const response = await data.send(OWNER, "PUT", `/cloud/instances/${INSTANCE}/event-wakes`, { topics: [`hooks-account:${OTHER}`] });
    expect(response.status).toBe(400);
    expect(data.row("select count(*) as n from cloud_event_wakes").n).toBe(0);
  });
});

/*
 * The directory renews a Linear grant when no computer does (linearRenewal.ts):
 * the lease and its conditional writes only. A rotated refresh token that the
 * vault never receives signs the person out of Linear on every computer, so
 * these pin: no exchange without a settled lease, one exchange per lease, a
 * publish that names the lease revision, and a renewed grant that outlives a
 * failed publish until the cron's lease route delivers it.
 */
describe("ADE Cloud Linear renewal", () => {
  const ORIGIN = "https://github.com/acme/app";
  const SCOPE = "repo:github.com/acme/app";
  const ADE_CLIENT = "e552c738cd63ea5967f08bbc9c09b54c";
  const MACHINE = "device-machine-a";
  const SERVER = "ade-cloud-directory";
  type Row = { value: string; updatedAt: string; refreshOwner: string | null; writer: string | null; deleted?: boolean };

  let vault: Map<string, Row>;
  let revisionClock: number;
  let failVaultWrites: boolean;
  let leaseCalls: Array<{ auth: string | null; body: Record<string, unknown> }>;
  let tokenCalls: Array<{ refreshToken: string | null; clientId: string | null }>;
  let tokenAnswer: () => Response;
  let pending: Promise<unknown>[];
  let beforeItemRead: Array<() => void>;
  const itemKey = `${SCOPE}|integration|linear`;
  const nextRevision = () => new Date(++revisionClock).toISOString();
  const grant = (token: string, refresh: string, expiresAt: number, extra: Record<string, unknown> = { clientId: ADE_CLIENT }) =>
    JSON.stringify({ v: 1, authMode: "oauth", token, refreshToken: refresh, expiresAt: new Date(expiresAt).toISOString(), ...extra });
  const stored = () => JSON.parse(vault.get(itemKey)!.value) as Record<string, unknown>;

  beforeEach(() => {
    vault = new Map();
    revisionClock = NOW - HOUR;
    failVaultWrites = false;
    leaseCalls = [];
    tokenCalls = [];
    pending = [];
    beforeItemRead = [];
    let issued = 0;
    tokenAnswer = () => {
      issued += 1;
      return new Response(JSON.stringify({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, expires_in: 86_399 }), { status: 200 });
    };
    Object.assign(harness.env, {
      PUSH_RELAY_URL: "https://relay.test",
      DIRECTORY_AUTH_SECRET: "directory-secret",
      CLOUD_CHAT_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
      // The relay's vault, with its revision rule: a write names the revision it replaces, or this device wrote last.
      ACTIVITY_RELAY: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(String(input));
          const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
          if (url.pathname === "/attention/account/vault/item") {
            beforeItemRead.shift()?.();
            const row = vault.get(`${url.searchParams.get("scope")}|${url.searchParams.get("kind")}|${url.searchParams.get("key")}`);
            return reply({ ok: true, item: row ? { scope: SCOPE, kind: "integration", key: "linear", ...row } : null });
          }
          if (url.pathname === "/attention/account/vault" && init?.method === "PUT") {
            if (failVaultWrites) return reply({ ok: false }, 500);
            const body = JSON.parse(String(init.body)) as { deviceId: string; items: Array<Record<string, string>> };
            const item = body.items[0]!;
            const key = `${item.scope}|${item.kind}|${item.key}`;
            const row = vault.get(key);
            if (row && row.updatedAt !== item.ifRevision && row.writer !== body.deviceId) return reply({ ok: true, results: [{ status: "stale" }] });
            vault.set(key, { value: item.value!, updatedAt: nextRevision(), refreshOwner: item.refreshOwner ?? null, writer: body.deviceId });
            return reply({ ok: true, results: [{ status: "written" }] });
          }
          const lease = url.pathname.match(/^\/directory\/accounts\/([^/]+)\/vault\/linear-lease$/);
          if (lease && init?.method === "PUT") {
            const body = JSON.parse(String(init.body)) as Record<string, string>;
            leaseCalls.push({ auth: new Headers(init.headers).get("x-ade-directory-auth"), body });
            const row = vault.get(`${body.scope}|integration|linear`);
            if (!row || row.deleted || (JSON.parse(row.value) as { refreshToken?: string }).refreshToken !== body.spentRefreshToken) return reply({ ok: true, written: 0 });
            vault.set(`${body.scope}|integration|linear`, { value: body.value!, updatedAt: nextRevision(), refreshOwner: body.refreshOwner!, writer: body.refreshOwner! });
            return reply({ ok: true, written: 1 });
          }
          return reply({ ok: false }, 404);
        },
      },
    });
    const providerFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://api.linear.app/oauth/token") {
        const form = new URLSearchParams(String(init?.body));
        tokenCalls.push({ refreshToken: form.get("refresh_token"), clientId: form.get("client_id") });
        return tokenAnswer();
      }
      if (url === "https://api.linear.app/graphql") {
        return new Response(JSON.stringify({ data: { viewer: { id: "u1", authorization: new Headers(init?.headers).get("authorization") } } }), { status: 200 });
      }
      return providerFetch(input, init);
    });
    seedAccount(harness, OWNER);
  });

  const ask = async () => {
    const response = await handleCloudRequest(new Request("https://directory.test/cloud/integrations/linear/query", {
      method: "POST",
      headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json" },
      body: JSON.stringify({ origin: ORIGIN, op: "identity" }),
    }), harness.env, (promise) => { pending.push(promise); });
    await Promise.all(pending.splice(0));
    const body = await response.json() as { error?: { code: string }; data?: { viewer?: { authorization?: string } } };
    return body.error?.code ?? body.data?.viewer?.authorization ?? `status ${response.status}`;
  };

  it("claims a quiet owner's grant, exchanges once after the claim settles, and publishes it against the lease revision", async () => {
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });

    expect(await ask()).toBe("linear_renewing");
    expect(vault.get(itemKey)).toMatchObject({ refreshOwner: SERVER });
    expect(stored().refreshToken).toBe("refresh-0");
    clock = NOW + 10_000;
    expect(await ask()).toBe("linear_renewing");
    expect(tokenCalls).toEqual([]);

    // Past the settle, two requests at once: one exchange.
    clock = NOW + 31_000;
    const both = await Promise.all([ask(), ask()]);
    expect(both).toEqual(["linear_renewing", "linear_renewing"]);
    expect(tokenCalls).toEqual([{ refreshToken: "refresh-0", clientId: ADE_CLIENT }]);
    expect(stored()).toMatchObject({ token: "access-1", refreshToken: "refresh-1", clientId: ADE_CLIENT });
    expect(vault.get(itemKey)!.refreshOwner).toBe(SERVER);
    expect(harness.row("select count(*) as n from cloud_linear_renewals").n).toBe(0);
    expect(await ask()).toBe("Bearer access-1");
  });

  it("lets go without exchanging when another device writes the item after the lease was read", async () => {
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });
    await ask();
    clock = NOW + 31_000;
    // The request reads the item; then the old owner wakes and publishes its own turn before the exchange looks again.
    beforeItemRead.push(() => {}, () => {
      vault.set(itemKey, { value: grant("access-m", "refresh-m", NOW + DAY), updatedAt: nextRevision(), refreshOwner: MACHINE, writer: MACHINE });
    });
    expect(await ask()).toBe("linear_renewing");
    expect(tokenCalls).toEqual([]);
    expect(stored()).toMatchObject({ refreshToken: "refresh-m" });
    expect(vault.get(itemKey)!.refreshOwner).toBe(MACHINE);
    expect(await ask()).toBe("Bearer access-m");
  });

  it("leaves an owner inside its grace, a grant of another client, and a dead grant alone", async () => {
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 2 * 60_000), updatedAt: new Date(NOW - 2 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });
    const before = vault.get(itemKey);
    expect(await ask()).toBe("linear_renewing");
    expect(vault.get(itemKey)).toBe(before);

    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000, {}), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });
    expect(await ask()).toBe("linear_needs_renewal");
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000, { clientId: "a-persons-own-client" }), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });
    expect(await ask()).toBe("linear_needs_renewal");
    expect(tokenCalls).toEqual([]);

    // Dead at Linear: the vault item is a computer's to remove, never the server's.
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: MACHINE, writer: MACHINE });
    tokenAnswer = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    await ask();
    clock = NOW + 31_000;
    await ask();
    expect(tokenCalls).toHaveLength(1);
    expect(stored().refreshToken).toBe("refresh-0");
    expect(vault.get(itemKey)!.deleted).toBeUndefined();
    expect(harness.row("select count(*) as n from cloud_linear_renewals").n).toBe(0);
  });

  it("keeps a renewed grant sealed when its publish fails, uses it, and the cron delivers it through the lease route", async () => {
    vault.set(itemKey, { value: grant("access-0", "refresh-0", NOW - 20 * 60_000), updatedAt: new Date(NOW - 20 * 60_000).toISOString(), refreshOwner: null, writer: MACHINE });
    await ask();
    clock = NOW + 31_000;
    failVaultWrites = true;
    expect(await ask()).toBe("linear_renewing");
    expect(tokenCalls).toHaveLength(1);
    expect(stored().refreshToken).toBe("refresh-0");
    const row = harness.row("select state, sealed_grant from cloud_linear_renewals");
    expect(row.state).toBe("publish");
    expect(String(row.sealed_grant)).not.toMatch(/refresh-1|access-1/);

    // The person keeps working on the renewed grant meanwhile; no second exchange.
    clock = NOW + 45_000;
    expect(await ask()).toBe("Bearer access-1");
    expect(tokenCalls).toHaveLength(1);

    clock = NOW + 2 * 60_000;
    await runLinearRenewalCron(harness.env, clock);
    expect(leaseCalls).toEqual([{ auth: "directory-secret", body: expect.objectContaining({ scope: SCOPE, spentRefreshToken: "refresh-0", refreshOwner: SERVER }) }]);
    expect(stored()).toMatchObject({ token: "access-1", refreshToken: "refresh-1" });
    expect(harness.row("select count(*) as n from cloud_linear_renewals").n).toBe(0);
  });
});

/** R2 in memory: only what the saved-chat and capsule routes call. */
function memoryBucket(): R2Bucket {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  const objectOf = (key: string) => {
    const stored = objects.get(key);
    return stored ? { key, size: stored.bytes.byteLength, customMetadata: stored.customMetadata, arrayBuffer: async () => stored.bytes.slice().buffer } : null;
  };
  return {
    put: async (key: string, value: ArrayBuffer | Uint8Array | string, options?: { customMetadata?: Record<string, string> }) => {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value instanceof Uint8Array ? value : new Uint8Array(value));
      objects.set(key, { bytes: bytes.slice(), customMetadata: options?.customMetadata });
      return objectOf(key);
    },
    get: async (key: string) => objectOf(key),
    head: async (key: string) => objectOf(key),
    delete: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key);
    },
    list: async ({ prefix = "" }: { prefix?: string } = {}) => ({
      objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).sort().map((key) => objectOf(key)!),
      truncated: false,
    }),
  } as unknown as R2Bucket;
}

describe("ADE Cloud without a computer", () => {
  const LANE = "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21";

  beforeEach(() => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
  });

  const savePart = (instanceId: string, machineKey: string, seq: number, text: string, row: Record<string, unknown> = {}) => harness.send(OWNER, "PUT", `/cloud/chats/${machineKey}/c1/parts/${seq}`, {
    instanceId, text, row: { lastSeq: seq, laneId: LANE, projectKey: "github.com/acme/widgets", provider: "claude", model: "claude-sonnet", ...row },
  });

  it("a resting computer's @ menu: only it saves it, sealed; an older save never replaces a newer one; a client reads one lane's files once per sleep; it goes with its lane and with the account", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a" });
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-b" });
    provide(harness);
    const project = "github.com/acme/widgets";
    const OTHER_LANE = "7b2c9d4e-1a3f-4b5c-8d6e-0f9a8b7c6d5e";
    const menu = (savedAt: number, title: string) => ({
      version: 1,
      savedAt,
      rows: [{ kind: "lane", id: LANE, title }, { kind: "machine", id: "key-b", title: "Desk" }],
      files: { [LANE]: { files: ["src/secret-plan.ts"], directories: ["src"], truncated: false }, [OTHER_LANE]: { files: ["other.ts"], directories: [], truncated: false } },
    });
    const save = (instanceId: string, machineKey: string, savedAt: number, title: string) =>
      harness.send(OWNER, "PUT", `/cloud/mentions/${machineKey}`, { instanceId, projectKey: project, snapshot: menu(savedAt, title) });
    const read = async (query: string) => {
      const response = await harness.send(OWNER, "GET", `/cloud/mentions/key-a?project=${encodeURIComponent(project)}${query}`);
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };

    // Another of the person's computers can't save under this computer's key.
    expect((await save(SECOND, "key-a", NOW, "upload-fix")).status).toBe(404);
    expect((await read("")).status).toBe(404);

    expect(await (await save(INSTANCE, "key-a", NOW, "upload-fix")).json()).toEqual({ ok: true, kept: false });
    // Names and paths are the person's: stored sealed, never as text.
    const [stored] = harness.rows("select sealed from cloud_mention_snapshots where user_id = ?", OWNER) as Array<{ sealed: string }>;
    expect(stored!.sealed).not.toContain("secret-plan");
    expect(stored!.sealed).not.toContain("upload-fix");

    // A late save from before the last one, or one at the same time, changes nothing.
    expect(await (await save(INSTANCE, "key-a", NOW - 1, "stale")).json()).toEqual({ ok: true, kept: true });
    expect(await (await save(INSTANCE, "key-a", NOW, "stale")).json()).toEqual({ ok: true, kept: true });
    // ADE Web (a trusted page) can read the menu, never write it.
    harness.env.WEB_CLIENT_ORIGIN = "https://app.ade.test";
    expect((await harness.send(OWNER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey: project, snapshot: menu(NOW + 5, "stale") }, { origin: "https://app.ade.test" })).status).toBe(404);
    expect((await harness.send(OWNER, "GET", `/cloud/mentions/key-a?project=${encodeURIComponent(project)}`, undefined, { origin: "https://app.ade.test" })).status).toBe(200);
    delete harness.env.WEB_CLIENT_ORIGIN;
    const first = await read(`&lane=${LANE}`);
    expect(first.body).toEqual({
      snapshot: {
        version: 1,
        savedAt: NOW,
        // Machines come live from the account, never from the saved copy.
        rows: [{ kind: "lane", id: LANE, title: "upload-fix" }],
        files: { [LANE]: { files: ["src/secret-plan.ts"], directories: ["src"], truncated: false } },
      },
    });
    // The client holds that copy: the next read downloads nothing.
    expect((await read(`&lane=${LANE}&since=${NOW}`)).body).toEqual({ unchanged: true, savedAt: NOW });

    // A deleted saved chat leaves the menu, and a client holding the old copy downloads it again.
    const withChat = { ...menu(NOW + 10, "upload-fix"), rows: [{ kind: "chat", id: "c1", title: "Deploy notes" }, { kind: "lane", id: LANE, title: "upload-fix" }] };
    await harness.send(OWNER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey: project, snapshot: withChat });
    expect((await savePart(INSTANCE, "key-a", 1, "{}\n")).status).toBe(200);
    expect((await harness.send(OWNER, "DELETE", "/cloud/chats/key-a/c1")).status).toBe(200);
    const afterDelete = await read(`&lane=${LANE}&since=${NOW + 10}`);
    expect(afterDelete.body).toMatchObject({ snapshot: { savedAt: NOW + 11, rows: [{ kind: "lane", id: LANE, title: "upload-fix" }] } });
    // Two chats deleted at once both leave it: a write that lost the race reads the copy again.
    const twoChats = { ...menu(NOW + 20, "upload-fix"), rows: [{ kind: "chat", id: "c2", title: "Two" }, { kind: "chat", id: "c3", title: "Three" }, { kind: "lane", id: LANE, title: "upload-fix" }] };
    expect(await (await harness.send(OWNER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey: project, snapshot: twoChats })).json()).toEqual({ ok: true, kept: false });
    for (const chatId of ["c2", "c3"]) {
      expect((await harness.send(OWNER, "PUT", `/cloud/chats/key-a/${chatId}/parts/1`, { instanceId: INSTANCE, text: "{}\n", row: { lastSeq: 1, laneId: LANE, projectKey: project } })).status).toBe(200);
    }
    expect((await Promise.all(["c2", "c3"].map((chatId) => harness.send(OWNER, "DELETE", `/cloud/chats/key-a/${chatId}`)))).map((response) => response.status)).toEqual([200, 200]);
    expect(((await read(`&lane=${LANE}`)).body as { snapshot: { rows: unknown[] } }).snapshot.rows).toEqual([{ kind: "lane", id: LANE, title: "upload-fix" }]);

    // The computer's own next save is still newer than that change; a path in another case files it under its own key.
    expect(await (await save(INSTANCE, "KEY-A", NOW + 30, "upload-fix")).json()).toEqual({ ok: true, kept: false });
    expect(harness.rows("select machine_key from cloud_mention_snapshots")).toEqual([{ machine_key: "key-a" }]);
    // A read in another case finds that copy.
    const upper = await harness.send(OWNER, "GET", `/cloud/mentions/KEY-A?project=${encodeURIComponent(project)}`);
    expect(((await upper.json()) as { snapshot?: { savedAt: number } }).snapshot?.savedAt).toBe(NOW + 30);
    // A partial copy (a roster the computer failed to read) never replaces one, but fills a gap.
    const partial = (projectKey: string) =>
      harness.send(OWNER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey, snapshot: menu(NOW + 31, "partial"), partial: true });
    expect(await (await partial(project)).json()).toEqual({ ok: true, kept: true });
    expect(await (await partial("github.com/acme/other")).json()).toEqual({ ok: true, kept: false });
    // A save from far past the server's clock is refused, so it can't hold off the computer's next ones.
    expect((await save(INSTANCE, "key-a", NOW + HOUR, "future")).status).toBe(400);
    expect((await read(`&since=${NOW + 30}`)).body).toEqual({ unchanged: true, savedAt: NOW + 30 });
    // The computer's key changing case keeps its copy readable: the row takes the key the copy is sealed under.
    harness.exec("update cloud_computers set machine_key = 'KEY-A' where instance_id = ?", INSTANCE);
    expect(await (await save(INSTANCE, "key-a", NOW + 40, "upload-fix")).json()).toEqual({ ok: true, kept: false });
    expect((await read(`&since=${NOW + 30}`)).body).toMatchObject({ snapshot: { savedAt: NOW + 40 } });
    harness.exec("update cloud_computers set machine_key = 'key-a' where instance_id = ?", INSTANCE);

    // Deleting the lane's saved chats deletes the menu its computer saved, whatever case the path used.
    expect((await harness.send(OWNER, "DELETE", `/cloud/chats/KEY-A/lanes/${LANE}`)).status).toBe(200);
    expect((await read("")).status).toBe(404);

    // And deleting the account's saved data does too.
    await save(INSTANCE, "key-a", NOW + 13, "upload-fix");
    expect((await read("")).status).toBe(200);
    await deleteAllAccountChats(harness.env, OWNER);
    expect(harness.rows("select machine_key from cloud_mention_snapshots")).toEqual([]);

    // One computer keeps its newest 8 projects' menus, however many it names.
    for (let index = 0; index < 10; index += 1) {
      clock = NOW + 100 + index;
      await harness.send(OWNER, "PUT", "/cloud/mentions/key-a", { instanceId: INSTANCE, projectKey: `github.com/acme/p${index}`, snapshot: menu(NOW + 100, "x") });
    }
    expect((harness.rows("select project_key from cloud_mention_snapshots order by project_key") as Array<{ project_key: string }>).map((row) => row.project_key))
      .toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((index) => `github.com/acme/p${index}`));

    // Deleting the computer with its lane (not freeing it) takes its menus.
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${INSTANCE}`)).status).toBe(200);
    expect(harness.rows("select project_key from cloud_mention_snapshots")).toEqual([]);
  });

  // The computer's own idle sleep: a message queued while the provider puts it to sleep finds it still running, so the
  // queue only asks it to drain, and its freeze refuses that. The server wakes it again, once for that message: a real
  // wake whose idle count starts over, so a message it never delivers holds it at most for two refusals, then it sleeps.
  const queueDuringSleep = (during: () => Promise<void> | void) => harness.net.after.push({ match: /POST .*\/sleep$/, run: during });
  const idleAsk = () => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/idle`);
  const powerRows = () => harness.rows("select action, reason from cloud_power_log where instance_id = ? and action <> 'idle_refused_busy' order by id", INSTANCE);
  const readyForMessages = async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a", awake_since: NOW - HOUR });
    provide(harness);
    expect((await savePart(INSTANCE, "key-a", 1, "{}\n")).status).toBe(200);
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/booted`, { adeVersion: "1.2.131", features: ["chat_queue"] })).status).toBe(200);
  };

  it("a message queued while its idle sleep goes through wakes the computer again once, and a message it never delivers holds it only twice more", async () => {
    await readyForMessages();
    queueDuringSleep(async () => {
      expect((await harness.send(OWNER, "POST", "/cloud/chats/key-a/c1/messages", { messageId: "m1", text: "Fix the footer." })).status).toBe(201);
    });
    expect((await idleAsk()).status).toBe(200);
    expect(computer(harness).status).toBe("running");
    expect(powerRows()).toEqual([
      { action: "sleep", reason: "idle_request" },
      { action: "idle_sleep_rewoken", reason: "m1" },
      { action: "wake", reason: "idle_sleep_rewoken" },
    ]);
    // The queue's own drain met the freeze; the rewake asks again once the computer is awake.
    expect(providerCalls(harness, /POST .*\/exec$/).map((call) => call.body?.command)).toEqual(["ade cloud messages drain --json", "ade cloud messages drain --json"]);

    // Never delivered (its chat isn't on the computer, say): it holds the computer twice, then the third ask sleeps it, for
    // good, even with the message still under a minute old: it woke the computer once already.
    const answers: number[] = [];
    for (let ask = 0; ask < 3; ask += 1) {
      clock += 15_000;
      answers.push((await idleAsk()).status);
    }
    expect(answers).toEqual([409, 409, 200]);
    expect(computer(harness).status).toBe("sleeping");
    expect(providerCalls(harness, /POST .*\/start$/)).toHaveLength(1);
  });

  it("a message added to its launch while its idle sleep goes through wakes the computer again too", async () => {
    await readyForMessages();
    // The launch's chat runs on it (started 11 minutes ago, so it doesn't hold the sleep); the person adds a second message.
    harness.insert("cloud_launches", { launch_id: "l-1", user_id: OWNER, state: "running", kind: "chat", instance_id: INSTANCE, created_at: clock - 11 * MINUTE, updated_at: clock - 11 * MINUTE, expires_at: clock + DAY });
    harness.insert("cloud_launch_messages", { launch_id: "l-1", message_id: "lm1", user_id: OWNER, seq: 1, text: "Fix the footer.", state: "delivered", created_at: clock - 11 * MINUTE, updated_at: clock - 11 * MINUTE });
    queueDuringSleep(() => harness.insert("cloud_launch_messages", { launch_id: "l-1", message_id: "lm2", user_id: OWNER, seq: 2, text: "And the header.", state: "queued", created_at: clock, updated_at: clock }));
    expect((await idleAsk()).status).toBe(200);
    expect(computer(harness).status).toBe("running");
    expect(powerRows()).toEqual([
      { action: "sleep", reason: "idle_request" },
      { action: "idle_sleep_rewoken", reason: "lm2" },
      { action: "wake", reason: "idle_sleep_rewoken" },
    ]);
  });

  it.each<[string, () => void]>([
    ["nothing queued", () => {}],
    ["a message the computer claimed already (waiting for a sign-in)", () => harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-a", chat_id: "c1", message_id: "m2", instance_id: INSTANCE, via_launch: 0, seq: 1, body_sealed: "sealed", state: "waiting_for_sign_in", claim_id: "claim-claim-claim-1", created_at: clock, updated_at: clock })],
    ["a message queued 2 minutes ago that it never delivered", () => harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-a", chat_id: "c1", message_id: "m3", instance_id: INSTANCE, via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: clock - 2 * MINUTE, updated_at: clock - 2 * MINUTE })],
  ])("an idle sleep with %s stays asleep", async (_label, during) => {
    await readyForMessages();
    queueDuringSleep(during);
    expect((await idleAsk()).status).toBe(200);
    expect(computer(harness).status).toBe("sleeping");
    expect(powerRows()).toEqual([{ action: "sleep", reason: "idle_request" }]);
    expect(providerCalls(harness, /POST .*\/start$/)).toHaveLength(0);
  });

  it("a computer with no boot report yet keeps a message (not known yet) and wakes; a report without chat_queue then fails it with the update's words", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a", status: "sleeping", awake_since: null });
    provide(harness, INSTANCE, "sleeping");
    expect((await savePart(INSTANCE, "key-a", 1, "{}\n")).status).toBe(200);
    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-a/c1/messages", { messageId: "m1", text: "Fix the footer." });
    expect([sent.status, providerCalls(harness, /POST .*\/start$/).length]).toEqual([201, 1]);
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/booted`, { adeVersion: "1.2.100" })).status).toBe(200);
    const row = harness.row("select state, error from cloud_chat_messages where message_id = 'm1'") as { state: string; error: string };
    expect([row.state, row.error.startsWith("This computer runs an older DAEX")]).toEqual(["failed", true]);
  });

  it("a message to a resting chat is kept once and sent once: a refused send stores nothing, two claims race and one wins, only it finishes the message, its checked settings go sealed to the computer only", async () => {
    seedAccount(harness, OWNER, { used_milli: 100_000 });
    seedComputer(harness, { machine_key: "key-a", status: "sleeping", awake_since: null });
    provide(harness, INSTANCE, "sleeping");
    expect((await savePart(INSTANCE, "key-a", 1, "{}\n")).status).toBe(200);
    const messages = "/cloud/chats/key-a/c1/messages";
    const queued = () => harness.rows("select message_id, state from cloud_chat_messages");

    // Out of hours: refused like a wake, and nothing is kept to arrive later.
    const refused = await harness.send(OWNER, "POST", messages, { messageId: "m1", text: "Fix the footer." });
    expect([refused.status, ((await refused.json()) as { error?: { code?: string } }).error?.code]).toEqual([402, "out_of_hours"]);
    expect(queued()).toEqual([]);
    expect(providerCalls(harness, /POST .*\/start$/)).toHaveLength(0);

    harness.exec("update cloud_accounts set used_milli = 0 where user_id = ?", OWNER);
    // An image whose boot report didn't list `chat_queue` can't drain: refused before anything is kept, until its boot report lists it.
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/booted`, { adeVersion: "1.2.100" })).status).toBe(200);
    const old = await harness.send(OWNER, "POST", messages, { messageId: "m1", text: "Fix the footer." });
    expect([old.status, ((await old.json()) as { error?: { code?: string } }).error?.code]).toEqual([409, "update_needed"]);
    expect(queued()).toEqual([]);
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/booted`, { adeVersion: "1.2.131", features: ["chat_queue", "later_feature"] })).status).toBe(200);
    expect(harness.row("select ade_features from cloud_computers where instance_id = ?", INSTANCE).ade_features).toBe("chat_queue");
    // Settings keep known keys with short plain values only.
    const settings = { reasoningEffort: "xhigh", fastMode: true, fastTier: "turbo", presetId: "<b>p</b>", runtimeActor: "cto", compactFirst: true };
    const sent = await harness.send(OWNER, "POST", messages, { messageId: "m1", text: "Fix the footer.", settings });
    expect(sent.status).toBe(201);
    expect(((await sent.json()) as { wake: unknown }).wake).toEqual({ state: "waking" });
    // The same id again is the same message, with no second wake.
    expect((await harness.send(OWNER, "POST", messages, { messageId: "m1", text: "Fix the footer." })).status).toBe(200);
    expect(providerCalls(harness, /POST .*\/start$/)).toHaveLength(1);
    expect(providerCalls(harness, /POST .*\/exec$/).map((call) => call.body?.command)).toEqual(["ade cloud messages drain --json"]);
    // The text is sealed at rest; another account sees no such chat or computer.
    expect(JSON.stringify(harness.rows("select * from cloud_chat_messages"))).not.toContain("footer");
    expect(JSON.stringify(harness.rows("select * from cloud_chat_messages"))).not.toContain("xhigh");
    // The person's own list shows no settings; the computer's list carries them, checked.
    expect(JSON.stringify(await (await harness.send(OWNER, "GET", messages)).json())).not.toContain("xhigh");
    const forComputer = (await (await harness.send(OWNER, "GET", `/cloud/instances/${INSTANCE}/messages`)).json()) as { messages: Array<{ settings?: unknown }> };
    expect(forComputer.messages.map((message) => message.settings)).toEqual([{ reasoningEffort: "xhigh", fastMode: true, compactFirst: true }]);
    expect((await harness.send(OTHER, "GET", messages)).status).toBe(404);
    expect((await harness.send(OTHER, "GET", `/cloud/instances/${INSTANCE}/messages`)).status).toBe(404);

    const claim = (claimId: string) => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/messages/m1/claim`, { claimId });
    const report = (claimId: string, state: string) => harness.send(OWNER, "PUT", `/cloud/instances/${INSTANCE}/messages/m1`, { claimId, state });
    const [CLAIM_A, CLAIM_B] = ["claim-aaaaaaaaaaaaaaaa", "claim-bbbbbbbbbbbbbbbb"];
    const raced = await Promise.all([claim(CLAIM_A), claim(CLAIM_B)]);
    expect(raced.map((response) => response.status).sort()).toEqual([200, 409]);
    const [winner, loser] = raced[0]!.status === 200 ? [CLAIM_A, CLAIM_B] : [CLAIM_B, CLAIM_A];
    expect([(await report(loser, "delivered")).status, (await report(winner, "delivered")).status, (await report(winner, "failed")).status]).toEqual([409, 200, 409]);
    // Delivered stays delivered: no later claim or cancel touches it.
    expect([(await claim(loser)).status, (await harness.send(OWNER, "DELETE", `${messages}/m1`)).status]).toEqual([409, 409]);
    expect(queued()).toEqual([{ message_id: "m1", state: "delivered" }]);
  });

  it("a fork restore moves a saved chat to the new computer with its full history, settings and lane color: it lists once, old names still read it, nothing is uploaded again", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-old" });
    // A lane color that isn't `#rrggbb` is left out, never a refused part.
    expect((await savePart(INSTANCE, "key-old", 1, "first\n", { laneColor: "url(x)" })).status).toBe(200);
    expect(((await (await harness.send(OWNER, "GET", "/cloud/chats")).json()) as { chats: Array<{ laneColor: unknown }> }).chats[0]!.laneColor).toBeNull();
    // The row's composer settings: known keys with one-token values are kept, the rest left out.
    const settings = { reasoningEffort: "xhigh", fastMode: true, modelId: "anthropic/claude-opus-4-1[1m]", presetId: "two words", permissionMode: 5, notASetting: "x" };
    expect((await savePart(INSTANCE, "key-old", 2, "second\n", { settings, laneColor: "#60A5FA" })).status).toBe(200);
    // Sealed with the summary, never a plain column.
    expect(JSON.stringify(harness.rows("select * from cloud_chat_copies"))).not.toMatch(/xhigh|60a5fa/i);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-new" });
    const move = (caller: string, toMachineKey = "key-new") => harness.send(caller, "POST", "/cloud/chats/key-old/c1/move", { toMachineKey, instanceId: SECOND });
    const partsOf = async (machineKey: string) => ((await (await harness.send(OWNER, "GET", `/cloud/chats/${machineKey}/c1`)).json()) as { parts: Array<{ text: string }> }).parts.map((part) => part.text);

    expect([(await move(OTHER)).status, (await move(OWNER, "key-else")).status]).toEqual([404, 409]);
    const moved = await move(OWNER);
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ chat: expect.objectContaining({ machineKey: "key-new", lastSeq: 2, forkedFrom: { machineKey: "key-old", chatId: "c1" } }), moved: true });
    // Once, under the new key; the same move again answers the moved row.
    const listed = (await (await harness.send(OWNER, "GET", "/cloud/chats")).json()) as { chats: Array<{ machineKey: string; chatId: string; settings: unknown; laneColor: unknown }> };
    expect(listed.chats.map((chat) => [chat.machineKey, chat.chatId])).toEqual([["key-new", "c1"]]);
    expect(listed.chats[0]!.settings).toEqual({ reasoningEffort: "xhigh", fastMode: true, modelId: "anthropic/claude-opus-4-1[1m]" });
    expect(listed.chats[0]!.laneColor).toBe("#60a5fa");
    expect(((await (await move(OWNER)).json()) as { moved: boolean }).moved).toBe(false);
    // The full history reads under the new key, and under the old one (an older client), with no new upload.
    expect([await partsOf("key-new"), await partsOf("key-old")]).toEqual([["second\n", "first\n"], ["second\n", "first\n"]]);
    // The new computer's uploader goes on from the restored seq; the old key can't write over the moved parts.
    expect((await savePart(SECOND, "key-new", 3, "third\n")).status).toBe(200);
    expect(await partsOf("key-new")).toEqual(["third\n", "second\n", "first\n"]);
    // A row sent with no new text (a lane recolored) is an empty part: a one-part page (the phone's) still reads the newest text.
    expect((await savePart(SECOND, "key-new", 4, "", { laneColor: "#22C55E" })).status).toBe(200);
    const newest = (await (await harness.send(OWNER, "GET", "/cloud/chats/key-new/c1?limit=1")).json()) as { chat: { laneColor: unknown }; parts: Array<{ seq: number; text: string }>; nextBefore: number | null };
    expect([newest.chat.laneColor, newest.parts, newest.nextBefore]).toEqual(["#22c55e", [{ seq: 3, text: "third\n" }], 3]);
    seedComputer(harness, { instance_id: "thirdbox12", machine_key: "key-old" });
    expect((await savePart("thirdbox12", "key-old", 1, "other\n")).status).toBe(409);
  });

  it("a fork capsule is replaced only at its new upload's commit, a move keeps it when asked, and its delete removes every part", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-old" });
    const capsule = "/cloud/capsules/key-old/c1";
    const putPart = async (part: number, text: string) => (await harness.send(OWNER, "PUT", `${capsule}/parts/${part}`, text, { "x-ade-instance": INSTANCE })).status;
    const commit = async (parts: number) => (await harness.send(OWNER, "POST", `${capsule}/commit`, { instanceId: INSTANCE, parts, provider: "claude", transportKind: "claude-jsonl", sessionKind: "chat", laneId: LANE })).status;
    const readPart = async (part: number) => {
      const response = await harness.send(OWNER, "GET", `${capsule}/parts/${part}`);
      return response.status === 200 ? JSON.parse(await response.text()) as string : response.status;
    };
    const manifestParts = async () => ((await (await harness.send(OWNER, "GET", capsule)).json()) as { parts?: number }).parts ?? null;
    const stored = async () => (await harness.env.CLOUD_CHATS!.list({ prefix: "capsules/" })).objects.length;

    expect([await putPart(1, "old 1"), await putPart(2, "old 2"), await commit(2)]).toEqual([200, 200, 200]);
    // A new upload that stops after its first part: the committed capsule reads whole, as before.
    expect(await putPart(1, "new 1")).toBe(200);
    expect([await manifestParts(), await readPart(1), await readPart(2)]).toEqual([2, "old 1", "old 2"]);
    // A commit that names parts it never uploaded changes nothing.
    expect([await commit(2), await readPart(1)]).toEqual([409, "old 1"]);
    // Its commit swaps it in, and only then do the older parts go.
    expect(await commit(1)).toBe(200);
    expect([await manifestParts(), await readPart(1), await readPart(2), await stored()]).toEqual([1, "new 1", 404, 1]);

    // A restore's move keeps the capsule at its old key until the restore used it.
    expect((await savePart(INSTANCE, "key-old", 1, "first\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-new" });
    expect((await harness.send(OWNER, "POST", "/cloud/chats/key-old/c1/move", { toMachineKey: "key-new", instanceId: SECOND, keepCapsule: true })).status).toBe(200);
    expect(await readPart(1)).toBe("new 1");
    expect(await (await harness.send(OWNER, "DELETE", capsule)).json()).toEqual({ deleted: true });
    expect([await manifestParts(), await stored()]).toEqual([null, 0]);

    // A new save starts while a delete sweeps: the delete takes only the uploads it ended, never the new one's parts.
    const putAs = async (part: number, text: string) => (await harness.send(OWNER, "PUT", `${capsule}/parts/${part}`, text, { "x-ade-instance": SECOND })).status;
    expect(await putAs(1, "gone 1")).toBe(200);
    const bucket = harness.env.CLOUD_CHATS!;
    const list = bucket.list.bind(bucket);
    let savedDuring: number | null = null;
    bucket.list = async (options) => {
      if (savedDuring == null && options?.prefix?.startsWith("capsules/")) savedDuring = await putAs(1, "kept 1");
      return list(options);
    };
    expect(await (await harness.send(OWNER, "DELETE", capsule)).json()).toEqual({ deleted: true });
    bucket.list = list;
    const committed = await harness.send(OWNER, "POST", `${capsule}/commit`, { instanceId: SECOND, parts: 1, provider: "claude", transportKind: "claude-jsonl", sessionKind: "chat", laneId: LANE });
    expect([savedDuring, committed.status, await readPart(1), await stored()]).toEqual([200, 200, "kept 1", 1]);
  });

  it("two uploads of one capsule never mix, and a new upload never deletes one that committed while it started", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-old" });
    const capsule = "/cloud/capsules/key-old/c1";
    const putPart = async (part: number, text: string, uploadId?: string) => {
      const response = await harness.send(OWNER, "PUT", `${capsule}/parts/${part}`, text, { "x-ade-instance": INSTANCE, ...(uploadId ? { "x-ade-capsule-upload": uploadId } : {}) });
      const body = (await response.json()) as { uploadId?: string; error?: { code?: string } };
      return { status: response.status, uploadId: body.uploadId ?? null, code: body.error?.code ?? null };
    };
    const commit = async (parts: number, uploadId?: string) => (await harness.send(OWNER, "POST", `${capsule}/commit`, { instanceId: INSTANCE, uploadId, parts, provider: "claude", transportKind: "claude-jsonl", sessionKind: "chat", laneId: LANE })).status;
    const readParts = async () => {
      const manifest = (await (await harness.send(OWNER, "GET", capsule)).json()) as { parts?: number };
      const parts: unknown[] = [];
      for (let part = 1; part <= (manifest.parts ?? 0); part += 1) {
        const response = await harness.send(OWNER, "GET", `${capsule}/parts/${part}`);
        parts.push(response.status === 200 ? JSON.parse(await response.text()) : response.status);
      }
      return parts;
    };

    // Two saves at once: B's part 1 replaces A's upload, so A's later part and commit are refused, never mixed into B's.
    const a = await putPart(1, "a 1");
    const b = await putPart(1, "b 1");
    expect([a.status, b.status, a.uploadId !== b.uploadId]).toEqual([200, 200, true]);
    expect((await putPart(2, "a 2", a.uploadId!)).code).toBe("capsule_replaced");
    expect(await commit(2, a.uploadId!)).toBe(409);
    expect((await putPart(2, "b 2", b.uploadId!)).status).toBe(200);
    expect([await commit(2, b.uploadId!), await readParts()]).toEqual([200, ["b 1", "b 2"]]);
    // The same commit again answers the capsule; nothing of A's upload is left.
    expect(await commit(2, b.uploadId!)).toBe(200);
    expect((await harness.env.CLOUD_CHATS!.list({ prefix: "capsules/" })).objects).toHaveLength(2);

    // A new part 1 read C as pending, then C committed before the part 1 replaced it: C stays readable.
    const c = await putPart(1, "c 1");
    let landed = false;
    harness.injectFault((sql) => {
      if (!landed && /pending_parts = 0/.test(sql)) {
        landed = true;
        harness.exec(`update cloud_fork_capsules set r2_key = pending_r2_key, parts = pending_parts, committed_at = ?, pending_r2_key = null, pending_parts = 0, pending_bytes = 0
          where pending_r2_key = ?`, NOW, `capsules/${OWNER}/key-old/c1/u/${c.uploadId}/`);
      }
      return false;
    });
    expect((await putPart(1, "d 1")).status).toBe(200);
    harness.injectFault(null);
    expect([landed, await readParts()]).toEqual([true, ["c 1"]]);

    // A retry of E's part 2 lands after E committed: the committed capsule keeps reading that part.
    const e = await putPart(1, "e 1");
    expect((await putPart(2, "e 2", e.uploadId!)).status).toBe(200);
    let committedFirst = false;
    harness.injectFault((sql) => {
      if (!committedFirst && /set pending_parts = max\(pending_parts/.test(sql)) {
        committedFirst = true;
        harness.exec(`update cloud_fork_capsules set r2_key = pending_r2_key, parts = pending_parts, committed_at = ?, pending_r2_key = null, pending_parts = 0, pending_bytes = 0
          where pending_r2_key = ?`, NOW, `capsules/${OWNER}/key-old/c1/u/${e.uploadId}/`);
      }
      return false;
    });
    expect((await putPart(2, "e 2", e.uploadId!)).code).toBe("capsule_replaced");
    harness.injectFault(null);
    expect([committedFirst, await readParts()]).toEqual([true, ["e 1", "e 2"]]);
  });

  it("a CLI copy that two computers move at once lands on one: only that move says moved, and the copy reads there", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-cli" });
    const saved = await harness.send(OWNER, "PUT", "/cloud/sessions/key-cli/cli-1", {
      instanceId: INSTANCE, format: "text", text: "$ ready\n", row: { kind: "cli", toolType: "cursor-cli", laneId: LANE, projectKey: "github.com/acme/widgets" },
    });
    expect(saved.status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-new" });
    seedComputer(harness, { instance_id: "thirdbox12", machine_key: "key-third" });
    const moveTo = (instanceId: string, toMachineKey: string) => harness.send(OWNER, "POST", "/cloud/sessions/key-cli/cli-1/move", { toMachineKey, instanceId });

    const answers = await Promise.all([moveTo(SECOND, "key-new"), moveTo("thirdbox12", "key-third")]);
    const read = await Promise.all(answers.map(async (answer) => [answer.status, answer.status === 200 ? ((await answer.json()) as { moved: boolean }).moved : ((await answer.json()) as { error?: { code?: string } }).error?.code]));

    expect(read.map(String).sort()).toEqual(["200,true", "409,session_moved"]);
    const winner = read[0]![1] === true ? "key-new" : "key-third";
    expect(harness.rows("select machine_key from cloud_session_copies")).toEqual([{ machine_key: winner }]);
    const copy = await harness.send(OWNER, "GET", `/cloud/sessions/${winner}/cli-1`);
    expect([copy.status, ((await copy.json()) as { text: string }).text]).toEqual([200, "$ ready\n"]);
  });

  it("a CLI copy's move reads again when the copies change under it: a new computer's copy that goes, or a newer save, never loses the copy or its messages", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-cli" });
    const save = (instanceId: string, key: string, text: string) => harness.send(OWNER, "PUT", `/cloud/sessions/${key}/cli-1`, {
      instanceId, format: "text", text, row: { kind: "cli", toolType: "cursor-cli", laneId: LANE, projectKey: "github.com/acme/widgets" },
    });
    const textAt = async (key: string) => {
      const copy = await harness.send(OWNER, "GET", `/cloud/sessions/${key}/cli-1`);
      return copy.status === 200 ? ((await copy.json()) as { text: string }).text : copy.status;
    };
    const waitingAt = () => harness.rows("select machine_key from cloud_chat_messages where message_id = 'm-wait'");
    expect((await save(INSTANCE, "key-cli", "$ ready\n")).status).toBe(200);
    harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-cli", chat_id: "cli-1", message_id: "m-wait", via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: NOW, updated_at: NOW });
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-new" });
    expect((await save(SECOND, "key-new", "$ new\n")).status).toBe(200);
    // The new computer's copy is deleted after the move read it, before its write: the write moves nothing,
    // and the move's second read finds no copy there and moves the old one, with its message.
    let gone = false;
    let waitingOnRetry: unknown = null;
    harness.injectFault((sql) => {
      if (!gone && /^\s*update cloud_chat_messages set machine_key/.test(sql)) {
        gone = true;
        harness.exec("delete from cloud_session_copies where machine_key = 'key-new'");
      } else if (gone && waitingOnRetry == null && /^\s*insert into cloud_session_copies/.test(sql)) {
        waitingOnRetry = waitingAt();
      }
      return false;
    });
    const moved = await harness.send(OWNER, "POST", "/cloud/sessions/key-cli/cli-1/move", { toMachineKey: "key-new", instanceId: SECOND });
    harness.injectFault(null);
    expect([gone, waitingOnRetry, moved.status, await moved.json()]).toEqual([true, [{ machine_key: "key-cli" }], 200, { moved: true }]);
    expect([harness.rows("select machine_key from cloud_session_copies"), waitingAt(), await textAt("key-new")]).toEqual([[{ machine_key: "key-new" }], [{ machine_key: "key-new" }], "$ ready\n"]);

    // A newer save lands just after a move read the copy: the move takes the newer save, never the one it read first.
    expect((await save(SECOND, "key-new", "$ again\n")).status).toBe(200);
    seedComputer(harness, { instance_id: "thirdbox12", machine_key: "key-third" });
    const bucket = harness.env.CLOUD_CHATS!;
    const get = bucket.get.bind(bucket);
    let savedDuring: number | null = null;
    bucket.get = async (key) => {
      const object = await get(key);
      if (savedDuring == null && key.startsWith("sessions/")) savedDuring = (await save(SECOND, "key-new", "$ newer\n")).status;
      return object;
    };
    const movedOn = await harness.send(OWNER, "POST", "/cloud/sessions/key-new/cli-1/move", { toMachineKey: "key-third", instanceId: "thirdbox12" });
    bucket.get = get;
    expect([savedDuring, movedOn.status, await textAt("key-third"), harness.rows("select machine_key from cloud_session_copies")]).toEqual([200, 200, "$ newer\n", [{ machine_key: "key-third" }]]);
    expect(harness.rows("select r2_key from cloud_storage_sweeps")).toEqual([]);
  });

  it("a kept lane moved to the person's own machine: only that account's machine takes a deleted computer's chat onto its key, and the lane's forget keeps what moved there", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-old" });
    expect((await savePart(INSTANCE, "key-old", 1, "first\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    harness.insert("cloud_lanes_without_computer", {
      user_id: OWNER, lane_id: LANE, lane_name: "Fix the login page", project_origin: "https://github.com/acme/widgets", branch_ref: "ade/fix-login",
      reason: "idle_cleanup", type: "default", cpu: 2, memory_gb: 4, former_instance_id: INSTANCE, former_machine_key: "key-old", created_at: NOW,
    });
    harness.insert("machines", { user_id: OWNER, machine_key: "key-mac", last_seen_at: NOW });
    harness.insert("machines", { user_id: OTHER, machine_key: "key-theirs", last_seen_at: NOW });
    const move = (caller: string, from: string, toMachineKey: string) => harness.send(caller, "POST", `/cloud/chats/${from}/c1/move`, { toMachineKey });

    // Another account, to its own machine or to the owner's: no such chat or machine of theirs.
    expect([(await move(OTHER, "key-old", "key-theirs")).status, (await move(OTHER, "key-old", "key-mac")).status]).toEqual([404, 404]);
    // The owner's chat, to a key that is no machine of the owner's.
    expect((await move(OWNER, "key-old", "key-theirs")).status).toBe(404);
    // A copy whose computer still exists stays with it.
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-live" });
    expect((await savePart(SECOND, "key-live", 1, "live\n")).status).toBe(200);
    expect((await move(OWNER, "key-live", "key-mac")).status).toBe(409);

    // A message still waiting for the deleted computer: no machine of the person's drains a queue, so it fails with its text kept.
    harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "key-old", chat_id: "c1", message_id: "m-wait", via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: NOW - 60_000, updated_at: NOW - 60_000 });
    // The key as the client spells it: stored under the machine's own spelling, which every read matches.
    const moved = await move(OWNER, "key-old", "KEY-MAC");
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ chat: expect.objectContaining({ machineKey: "key-mac", lastSeq: 1, forkedFrom: { machineKey: "key-old", chatId: "c1" } }), moved: true });
    expect(harness.rows("select machine_key from cloud_chat_copies where user_id = ?", OWNER).map((row) => row.machine_key).sort()).toEqual(["key-live", "key-mac"]);
    expect(harness.rows("select machine_key, state, error from cloud_chat_messages where message_id = 'm-wait'")).toEqual([{ machine_key: "key-mac", state: "failed", error: expect.stringContaining("Send it again") }]);
    // It lists as the machine's chat, not as a deleted computer's.
    const listed = (await (await harness.send(OWNER, "GET", "/cloud/chats")).json()) as { chats: Array<{ machineKey: string; computer?: unknown }> };
    expect(listed.chats.find((chat) => chat.machineKey === "key-mac")?.computer).toBeNull();
    // From there it is no deleted computer's copy: it doesn't move on to another machine this way.
    harness.insert("machines", { user_id: OWNER, machine_key: "key-desk", last_seen_at: NOW });
    expect((await move(OWNER, "key-mac", "key-desk")).status).toBe(404);

    // The lane is on the machine now: the record goes, the chat that moved there stays.
    // A cleanup that fails part way keeps the record, so the same forget again finishes it.
    harness.injectFault((sql) => /^\s*delete from cloud_(?!lanes_without_computer)/.test(sql));
    await expect(harness.send(OWNER, "POST", `/cloud/lanes/without-computer/${LANE}/moved`, { toMachineKey: "key-mac", keepBackups: false })).rejects.toThrow("injected");
    harness.injectFault(null);
    expect(harness.rows("select lane_id from cloud_lanes_without_computer")).toEqual([{ lane_id: LANE }]);
    const forgot = await harness.send(OWNER, "POST", `/cloud/lanes/without-computer/${LANE}/moved`, { toMachineKey: "key-mac", keepBackups: false });
    expect(await forgot.json()).toEqual({ forgotten: true });
    expect(harness.rows("select lane_id from cloud_lanes_without_computer")).toEqual([]);
    const kept = (await (await harness.send(OWNER, "GET", "/cloud/chats/key-mac/c1")).json()) as { parts: Array<{ text: string }> };
    expect(kept.parts.map((part) => part.text)).toEqual(["first\n"]);
  });

  it("a lane's forget deletes only the rows it listed: a chat that moved to the person's machine while it ran stays there", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-old" });
    const saveChat = (chatId: string, text: string) => harness.send(OWNER, "PUT", `/cloud/chats/key-old/${chatId}/parts/1`, {
      instanceId: INSTANCE, text, row: { lastSeq: 1, laneId: LANE, projectKey: "github.com/acme/widgets", provider: "claude", model: "claude-sonnet" },
    });
    expect([(await saveChat("c1", "one\n")).status, (await saveChat("c2", "two\n")).status]).toEqual([200, 200]);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    harness.insert("cloud_lanes_without_computer", {
      user_id: OWNER, lane_id: LANE, lane_name: "Fix the login page", project_origin: "https://github.com/acme/widgets", branch_ref: "ade/fix-login",
      reason: "idle_cleanup", type: "default", cpu: 2, memory_gb: 4, former_instance_id: INSTANCE, former_machine_key: "key-old", created_at: NOW,
    });
    harness.insert("machines", { user_id: OWNER, machine_key: "key-mac", last_seen_at: NOW });
    // While the forget deletes c1's parts, the person's machine takes c2.
    const bucket = harness.env.CLOUD_CHATS!;
    const deleteObjects = bucket.delete.bind(bucket);
    let movedDuring: number | null = null;
    bucket.delete = async (keys) => {
      await deleteObjects(keys);
      if (movedDuring == null) movedDuring = (await harness.send(OWNER, "POST", "/cloud/chats/key-old/c2/move", { toMachineKey: "key-mac" })).status;
    };

    const forgot = await harness.send(OWNER, "POST", `/cloud/lanes/without-computer/${LANE}/moved`, { toMachineKey: "key-mac", keepBackups: false });

    expect([forgot.status, movedDuring]).toEqual([200, 200]);
    expect(harness.rows("select machine_key, chat_id from cloud_chat_copies")).toEqual([{ machine_key: "key-mac", chat_id: "c2" }]);
    const kept = (await (await harness.send(OWNER, "GET", "/cloud/chats/key-mac/c2")).json()) as { parts: Array<{ text: string }> };
    expect(kept.parts.map((part) => part.text)).toEqual(["two\n"]);
  });

  it("a saved chat's delete sweeps only its own copy's storage, and a sweep that fails is finished by the tick", async () => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a" });
    const read = async () => {
      const response = await harness.send(OWNER, "GET", "/cloud/chats/key-a/c1");
      return response.status === 200 ? ((await response.json()) as { parts: Array<{ text: string }> }).parts.map((part) => part.text) : response.status;
    };
    const objects = async () => (await harness.env.CLOUD_CHATS!.list({ prefix: `chats/${OWNER}/` })).objects.length;
    const bucket = harness.env.CLOUD_CHATS!;

    // The computer starts its copy over while the delete sweeps: the new copy keeps its part.
    expect((await savePart(INSTANCE, "key-a", 1, "first\n")).status).toBe(200);
    const list = bucket.list.bind(bucket);
    let savedDuring: number | null = null;
    bucket.list = async (options) => {
      if (savedDuring == null && options?.prefix?.startsWith("chats/")) savedDuring = (await savePart(INSTANCE, "key-a", 1, "again\n")).status;
      return list(options);
    };
    expect(await (await harness.send(OWNER, "DELETE", "/cloud/chats/key-a/c1")).json()).toEqual({ deleted: true });
    bucket.list = list;
    expect([savedDuring, await read(), await objects()]).toEqual([200, ["again\n"], 1]);

    // The storage fails mid-delete: the chat is gone at once, and the next tick removes what was left.
    const remove = bucket.delete.bind(bucket);
    bucket.delete = async () => { throw new Error("R2 down"); };
    await expect(harness.send(OWNER, "DELETE", "/cloud/chats/key-a/c1")).rejects.toThrow("R2 down");
    bucket.delete = remove;
    expect([await read(), await objects()]).toEqual([404, 1]);
    clock = NOW + 11 * 60_000;
    await harness.tick();
    expect([await objects(), harness.rows("select r2_key from cloud_storage_sweeps")]).toEqual([0, []]);
  });

  it.each([
    { name: "fails before its agent runs: its computer goes and the lane is kept without one", agent: false, kept: true, used: false },
    { name: "fails after its agent ran: its computer stays", agent: true, kept: false, used: false },
    { name: "fails before its agent runs on a computer the person used: it stays, and the next send continues the chat on a new one", agent: false, kept: false, used: true },
  ])("a continue launch that $name", async ({ agent, kept, used }) => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m1", text: "Go on." });
    const { wake } = (await sent.json()) as { wake: { launchId: string } };
    const { instance_id: instanceId } = harness.row("select instance_id from cloud_launches where launch_id = ?", wake.launchId) as { instance_id: string };
    expect(harness.row("select lane_id from cloud_computers where instance_id = ? and deleted_at is null", instanceId)).toEqual({ lane_id: LANE });

    const stages = [
      { id: "clone", status: "done", detail: null, error: null },
      { id: "checkout", status: agent ? "done" : "failed", detail: null, error: agent ? null : "Branch 'ade/fix-login' not found" },
      ...(agent ? [{ id: "agent", status: "failed", detail: null, error: "The agent stopped." }] : []),
    ];
    // A terminal the person opened on it while it set up (its brain joined; the setup runs).
    if (used) {
      harness.exec("update cloud_launches set state = 'running' where launch_id = ?", wake.launchId);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${instanceId}/use`, {})).status).toBe(200);
    }
    harness.exec("update cloud_launches set state = 'failed', error = 'It failed.', stages_json = ? where launch_id = ?", JSON.stringify(stages), wake.launchId);
    await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });

    const alive = harness.rows("select instance_id from cloud_computers where instance_id = ? and deleted_at is null", instanceId);
    const lanes = ((await (await harness.send(OWNER, "GET", "/cloud/lanes/without-computer")).json()) as { lanes?: Array<{ laneId: string; branchRef: string | null }> }).lanes ?? [];
    expect([alive.length, lanes.map((lane) => [lane.laneId, lane.branchRef])]).toEqual(kept ? [0, [[LANE, "ade/fix-login"]]] : [1, []]);
    if (!used) return;
    const next = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m2", text: "And this." });
    const { wake: again } = (await next.json()) as { wake: { launchId: string } };
    const continued = harness.row("select instance_id, continue_chat_id from cloud_launches where launch_id = ?", again.launchId) as { instance_id: string; continue_chat_id: string };
    expect([next.status, again.launchId !== wake.launchId, continued.continue_chat_id, continued.instance_id !== instanceId]).toEqual([201, true, "c1", true]);
    expect(harness.rows("select instance_id from cloud_computers where instance_id = ? and deleted_at is null", instanceId)).toHaveLength(1);
  });

  it.each([
    { name: "that never joined cancels the launch and deletes its computer", used: false, agent: false, status: 200, launch: "cancelled", alive: 0 },
    { name: "on a computer the person used cancels the launch and keeps the computer", used: true, agent: false, status: 200, launch: "cancelled", alive: 1 },
    { name: "whose agent started is refused: the message is on its way", used: false, agent: true, status: 409, launch: "running", alive: 1 },
  ])("a cancel of the message that started a continue launch $name", async ({ used, agent, status, launch, alive }) => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m1", text: "Go on." });
    const { wake } = (await sent.json()) as { wake: { launchId: string } };
    const { instance_id: instanceId } = harness.row("select instance_id from cloud_launches where launch_id = ?", wake.launchId) as { instance_id: string };
    if (used) {
      harness.exec("update cloud_launches set state = 'running' where launch_id = ?", wake.launchId);
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${instanceId}/use`, {})).status).toBe(200);
    }
    if (agent) {
      harness.exec("update cloud_launches set state = 'running', stages_json = ? where launch_id = ?", JSON.stringify([{ id: "agent", status: "running", detail: null, error: null }]), wake.launchId);
    }

    const cancel = await harness.send(OWNER, "DELETE", "/cloud/chats/key-gone/c1/messages/m1");
    expect(cancel.status).toBe(status);
    if (status === 200) expect(((await cancel.json()) as { state?: string }).state).toBe("cancelled");
    expect(harness.row("select state from cloud_launches where launch_id = ?", wake.launchId)).toEqual({ state: launch });
    expect(harness.rows("select instance_id from cloud_computers where instance_id = ? and deleted_at is null", instanceId)).toHaveLength(alive);
  });

  const v3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
  // A continue's computer takes its lane off the lanes without a computer when it is made. Every delete of it by
  // its launch (before the lane's chat reached it) puts the lane back, with what the next continue starts from.
  it.each<[string, (launchId: string) => Promise<void>]>([
    ["the person cancels the message that started it", async () => {
      expect((await harness.send(OWNER, "DELETE", "/cloud/chats/key-gone/c1/messages/m1")).status).toBe(200);
    }],
    ["the person cancels the launch", async (launchId) => {
      expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${launchId}`)).status).toBe(200);
    }],
    ["its computer never signs in", async (launchId) => {
      harness.exec("update cloud_launches set state = 'joining', join_expires_at = 0 where launch_id = ?", launchId);
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }],
    ["its provider sign-in wait stalls", async (launchId) => {
      harness.exec("update cloud_launches set state = 'waiting_for_sign_in', updated_at = 0 where launch_id = ?", launchId);
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }],
    ["it failed with its computer left, and the tick deletes it", async (launchId) => {
      harness.exec("update cloud_launches set state = 'failed', error = ? where launch_id = ?", CLOUD_LAUNCH_SIGN_IN_TIMED_OUT, launchId);
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }],
    ["it was cancelled with its computer left, and the tick deletes it", async (launchId) => {
      harness.exec("update cloud_launches set state = 'cancelled' where launch_id = ?", launchId);
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }],
    ["a Retry makes it a new computer, then the person cancels that", async (launchId) => {
      const stored = harness.row("select request_json from cloud_launches where launch_id = ?", launchId) as { request_json: string };
      harness.exec("update cloud_launches set state = 'failed', error = 'It failed.' where launch_id = ?", launchId);
      // The provider never gives the Retry's computer the id of the one it deleted (the fake would reuse it).
      const failedId = String(harness.row("select instance_id from cloud_launches where launch_id = ?", launchId).instance_id);
      const inner = harness.net.fetchStub;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const answer = await inner(input, init);
        if (init?.method === "DELETE" && String(input).endsWith(`/instances/${failedId}`)) harness.net.instances.set(failedId, { id: failedId, status: "deleted", type: "default", metadata: {} });
        return answer;
      });
      expect((await harness.send(OWNER, "POST", "/cloud/launches", { ...JSON.parse(stored.request_json), retry: true }, v3)).status).toBeLessThan(300);
      // The Retry's computer holds the lane: one row at most, none while it lives.
      expect(harness.rows("select lane_id from cloud_lanes_without_computer where user_id = ?", OWNER)).toEqual([]);
      expect((await harness.send(OWNER, "DELETE", `/cloud/launches/${launchId}`)).status).toBe(200);
    }],
  ])("a continue launch whose computer its launch deletes keeps the lane for the next continue: %s", async (_name, end) => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    // The lane's computer was freed: its row closed (its lane facts cleared), its lane kept at Medium on its pushed branch.
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec(`update cloud_computers set deleted_at = ?, status = 'deleted', lane_id = null, lane_name = null, lane_project_origin = null, lane_branch = null
      where instance_id = ?`, NOW, INSTANCE);
    const kept = { lane_name: "Fix the login page", project_origin: "https://github.com/acme/widgets", branch_ref: "ade/fix-login", type: "default", cpu: 4, memory_gb: 8 };
    harness.insert("cloud_lanes_without_computer", { user_id: OWNER, lane_id: LANE, ...kept, reason: "freed", former_instance_id: INSTANCE, former_machine_key: "key-gone", created_at: NOW });
    const keptRow = () => harness.rows("select lane_name, project_origin, branch_ref, type, cpu, memory_gb, former_machine_key from cloud_lanes_without_computer where user_id = ? and lane_id = ?", OWNER, LANE);

    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m1", text: "Go on." }, v3);
    expect(sent.status).toBe(201);
    const { wake } = (await sent.json()) as { wake: { launchId: string } };
    expect([harness.row("select size_id from cloud_launches where launch_id = ?", wake.launchId).size_id, keptRow()]).toEqual(["medium", []]);

    await end(wake.launchId);
    expect(harness.rows("select instance_id from cloud_computers where user_id = ? and deleted_at is null", OWNER)).toEqual([]);
    // The origin as the continue's computer holds it (normalized, as every computer's).
    expect(keptRow()).toEqual([{ ...kept, project_origin: "github.com/acme/widgets", former_machine_key: "key-gone" }]);
    // The next send continues on the lane's branch, at its size.
    const next = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m2", text: "And this." }, v3);
    const { wake: again } = (await next.json()) as { wake: { launchId: string } };
    const launch = harness.row("select size_id, request_json from cloud_launches where launch_id = ?", again.launchId) as { size_id: string; request_json: string };
    expect([next.status, launch.size_id, JSON.parse(launch.request_json).lane]).toEqual([201, "medium", expect.objectContaining({ id: LANE, name: "Fix the login page", existingBranch: "ade/fix-login" })]);
  });

  it("a message's file reaches the computer that runs it: read from its upload, kept as long as the message can wait, and brought to a new computer", async () => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    // The phone uploads to a draft of its own, then names that draft on the message.
    const upload = "3f6c2a1e-8b4d-4c7a-9e2f-5a1b0c9d8e7f";
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${upload}/files/photo-1`, "png", { "content-type": "image/png" })).status).toBe(201);
    const file = { launchId: upload, fileId: "photo-1", name: "photo.png", contentType: "image/png", sizeBytes: 5 };
    // Copies that would carry the account past its draft bytes start no computer and copy nothing.
    harness.exec("update cloud_launches set draft_bytes = ? where launch_id = ?", CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - 4, upload);
    const refused = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m0", text: "What is this?", attachments: [file] });
    expect([refused.status, ((await refused.json()) as { error: { code: string } }).error.code]).toEqual([429, "uploads_full"]);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(0);
    expect(harness.rows("select launch_id from cloud_launches where user_id = ?", OWNER)).toEqual([{ launch_id: upload }]);
    harness.exec("update cloud_launches set draft_bytes = 5 where launch_id = ?", upload);
    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m1", text: "What is this?", attachments: [file] });
    expect(sent.status).toBe(201);
    const { wake } = (await sent.json()) as { wake: { launchId: string } };
    const read = async (launchId: string) => (await harness.send(OWNER, "GET", `/cloud/launches/${launchId}/files/photo-1`)).status;
    expect([await read(wake.launchId), await read(upload)]).toEqual([200, 200]);
    expect((harness.row("select expires_at from cloud_launches where launch_id = ?", upload) as { expires_at: number }).expires_at)
      .toBeGreaterThanOrEqual(NOW + CLOUD_CHAT_MESSAGE_TTL_MS);
  });

  /** A raw upload as a client sends it: its length when it has one, else a stream with no length. */
  const rawPut = (path: string, body: Uint8Array | ReadableStream<Uint8Array>, headers: Record<string, string> = {}, caller = OWNER) =>
    handleCloudRequest(new Request(`https://directory.test${path}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${tokens[caller]}`, "content-type": "application/octet-stream", ...(body instanceof Uint8Array ? { "content-length": String(body.byteLength) } : {}), ...headers },
      body: body as BodyInit,
      ...(body instanceof Uint8Array ? {} : { duplex: "half" }),
    } as RequestInit), harness.env);
  /** A body with no length, made as it is read: `pulled` is how much the server asked for. */
  const streamOf = (total: number) => {
    const chunk = 1024 * 1024;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= total) return controller.close();
        const size = Math.min(chunk, total - pulled);
        pulled += size;
        controller.enqueue(new Uint8Array(size).fill(0x7b));
      },
    }, { highWaterMark: 0 });
    return { stream, pulled: () => pulled };
  };

  it("an account's open launch drafts stay under their caps: a new draft past the count, a file past the bytes, a request past the minute are refused, and a refused upload holds nothing", async () => {
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    const draft = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const fileOf = (launchId: string, fileId: string, body: Uint8Array | ReadableStream<Uint8Array>, caller = OWNER) =>
      rawPut(`/cloud/launches/${launchId}/files/${fileId}`, body, {}, caller);
    const answer = async (response: Promise<Response>) => {
      const sent = await response;
      return [sent.status, sent.status === 201 ? null : ((await sent.json()) as { error: { code: string } }).error.code];
    };
    const bytes = (size: number) => new Uint8Array(size).fill(1);
    const heldBytes = () => Number(harness.row("select coalesce(sum(draft_bytes), 0) as total from cloud_launches where user_id = ? and state = 'draft'", OWNER).total);
    const insertDraft = (n: number, state = "draft", expiresAt = NOW + DAY) => harness.insert("cloud_launches", { launch_id: draft(n), user_id: OWNER, state, created_at: NOW, updated_at: NOW, expires_at: expiresAt });

    // One short of the count; an expired draft and a started launch don't count.
    for (let n = 0; n < CLOUD_LAUNCH_MAX_OPEN_DRAFTS - 1; n += 1) insertDraft(n);
    insertDraft(500, "draft", NOW - 1);
    insertDraft(501, "making");
    expect(await answer(fileOf(draft(1000), "photo-1", bytes(3)))).toEqual([201, null]);
    // A new draft past the count is refused before any row exists; the open draft still takes files; another account is its own.
    expect(await answer(fileOf(draft(1001), "photo-1", bytes(3)))).toEqual([429, "uploads_full"]);
    expect(harness.rows("select 1 from cloud_launches where launch_id = ?", draft(1001))).toHaveLength(0);
    expect(await answer(fileOf(draft(1000), "photo-2", bytes(3)))).toEqual([201, null]);
    expect(await answer(fileOf(draft(2000), "photo-1", bytes(3), OTHER))).toEqual([201, null]);
    // An expired draft takes nothing more: the account's sum no longer counts it.
    expect(await answer(fileOf(draft(500), "photo-1", bytes(3)))).toEqual([410, "files_expired"]);
    expect(heldBytes()).toBe(6);

    // Room for one whole file: a body with no length that runs past a file holds nothing after its refusal.
    harness.exec("update cloud_launches set draft_bytes = ? where launch_id = ?", CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - CLOUD_LAUNCH_MAX_FILE_BYTES - 6, draft(0));
    expect(await answer(fileOf(draft(1000), "photo-3", streamOf(CLOUD_LAUNCH_MAX_FILE_BYTES + 1).stream))).toEqual([413, "file_too_big"]);
    expect(heldBytes()).toBe(CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - CLOUD_LAUNCH_MAX_FILE_BYTES);
    // No length reserves a whole file and settles to its real size; then a whole file no longer fits, a known small one does.
    expect(await answer(fileOf(draft(1000), "photo-3", streamOf(5).stream))).toEqual([201, null]);
    expect(heldBytes()).toBe(CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - CLOUD_LAUNCH_MAX_FILE_BYTES + 5);
    expect(await answer(fileOf(draft(1000), "photo-4", streamOf(5).stream))).toEqual([429, "uploads_full"]);
    expect(await answer(fileOf(draft(1000), "photo-4", bytes(5)))).toEqual([201, null]);

    // Five bytes of room: a file sent again in its place gives its old bytes back once it is stored.
    harness.exec("update cloud_launches set draft_bytes = draft_bytes + ? where launch_id = ?", CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - 5 - heldBytes(), draft(0));
    expect(await answer(fileOf(draft(1000), "photo-4", bytes(5)))).toEqual([201, null]);
    expect(heldBytes()).toBe(CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - 5);
    // Past the bytes, a new file is refused, and a new draft leaves no row behind.
    expect(await answer(fileOf(draft(1000), "photo-5", bytes(6)))).toEqual([429, "uploads_full"]);
    harness.exec("delete from cloud_launches where launch_id = ?", draft(1));
    expect(await answer(fileOf(draft(1002), "photo-1", bytes(6)))).toEqual([429, "uploads_full"]);
    expect(harness.rows("select 1 from cloud_launches where launch_id = ?", draft(1002))).toHaveLength(0);
    expect(heldBytes()).toBe(CLOUD_LAUNCH_MAX_DRAFT_BYTES_PER_ACCOUNT - 5);

    // The upload minute counts these files.
    harness.exec("update cloud_launches set draft_bytes = 0 where user_id = ?", OWNER);
    harness.exec("update cloud_request_windows set count = 1200 where user_id = ? and bucket = 'uploads'", OWNER);
    expect((await fileOf(draft(1000), "photo-5", bytes(1))).status).toBe(429);
  });

  it.each([
    ["a launch file", CLOUD_LAUNCH_MAX_FILE_BYTES, async () => `/cloud/launches/${"4a7d2c1e-9b3f-4e8a-8c6d-2f1b0a9e8d7c"}/files/photo-1`],
    ["a chat part", CLOUD_CHAT_MAX_PART_BYTES, async () => "/cloud/chats/key-a/c1/parts/1"],
    ["a chat's proof picture", CLOUD_CHAT_PROOF_MAX_BYTES, async () => "/cloud/chats/key-a/c1/proof/shot-1"],
    ["a session copy", CLOUD_SESSION_MAX_BYTES, async () => "/cloud/sessions/key-a/cli-1"],
    ["a saved @ menu", CLOUD_MENTION_SNAPSHOT_MAX_BYTES, async () => "/cloud/mentions/key-a"],
    ["a fork capsule part", CLOUD_CAPSULE_MAX_PART_BYTES, async () => "/cloud/capsules/key-a/c1/parts/1"],
    ["a lane backup part", CLOUD_BACKUP_MAX_PART_BYTES, async () => {
      const started = await harness.send(OWNER, "POST", "/cloud/backups/key-a/lane_big/uploads", {
        instanceId: INSTANCE, fingerprint: "f".repeat(64), bundleBytes: 2 * CLOUD_BACKUP_MAX_PART_BYTES, patchBytes: 0,
        facts: { branchRef: "ade/big", laneName: "big", projectKey: "github.com/acme/web", headSha: "1".repeat(40), snapshotSha: "2".repeat(40), baseSha: "3".repeat(40), commits: 1, files: 1 },
      });
      const { uploadId } = (await started.json()) as { uploadId: string };
      return `/cloud/backups/key-a/lane_big/uploads/${uploadId}/bundle/1`;
    }],
  ])("%s with no length is refused once it runs past its cap, without reading the rest", async (_label, cap, pathOf) => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-a" });
    provide(harness);
    const total = 2 * cap + 8 * 1024 * 1024;
    const body = streamOf(total);
    const sent = await rawPut(await pathOf(), body.stream, { "x-ade-instance": INSTANCE });
    expect(sent.status).toBe(413);
    expect(body.pulled()).toBeLessThan(total);
  });

  describe("a saved chat's proof", () => {
    const bytesOf = (...parts: Array<number[] | string>) => new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...new TextEncoder().encode(part)] : part)));
    const PNG = bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "secret-pixels");
    const WEBP = bytesOf("RIFF", [0x10, 0, 0, 0], "WEBPVP8 still-frame");
    const proofPath = (chat = "c1", artifact = "shot-1") => `/cloud/chats/key-a/${chat}/proof/${artifact}`;
    const putProof = (body: Uint8Array, options: { headers?: Record<string, string>; path?: string; caller?: string } = {}) =>
      rawPut(options.path ?? proofPath(), body, { "x-ade-instance": INSTANCE, ...options.headers }, options.caller ?? OWNER);
    const prefix = () => (harness.row("select r2_key from cloud_chat_copies where chat_id = 'c1'") as { r2_key: string }).r2_key;
    const copyBytes = () => (harness.row("select bytes from cloud_chat_copies where chat_id = 'c1'") as { bytes: number }).bytes;
    const proofObjects = async () => (await harness.env.CLOUD_CHATS!.list({ prefix: `${prefix()}proof/` })).objects;
    const codeOf = async (response: Response) => ((await response.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code ?? null;

    beforeEach(async () => {
      seedAccount(harness, OWNER);
      seedComputer(harness, { machine_key: "key-a" });
      expect((await savePart(INSTANCE, "key-a", 1, "{}\n")).status).toBe(200);
    });

    it("is sealed, counted against the account, read back with a fixed picture type, written once, and goes with the chat", async () => {
      const before = copyBytes();
      expect((await putProof(PNG)).status).toBe(200);
      const [stored] = await proofObjects();
      // Sealed: the stored object holds none of the picture, and its size counts on the chat's copy.
      const sealed = await harness.env.CLOUD_CHATS!.get(stored!.key);
      expect(Buffer.from(await sealed!.arrayBuffer()).includes(Buffer.from("secret-pixels"))).toBe(false);
      expect(copyBytes()).toBe(before + stored!.size);
      // The same picture again writes nothing.
      expect((await putProof(PNG)).status).toBe(200);
      expect(copyBytes()).toBe(before + stored!.size);
      const read = await harness.send(OWNER, "GET", proofPath());
      expect([read.status, read.headers.get("content-type"), read.headers.get("x-content-type-options"), read.headers.get("content-disposition"), read.headers.get("x-ade-proof-source")])
        .toEqual([200, "image/png", "nosniff", "inline", "image"]);
      // A decrypted picture never sits in a shared cache.
      expect(read.headers.get("cache-control")).toMatch(/\bprivate\b/);
      expect(new Uint8Array(await read.arrayBuffer())).toEqual(PNG);
      // A video's still, as WebP: the type follows the bytes, never the request's own content type.
      expect((await putProof(WEBP, { headers: { "x-ade-proof-source": "video", "content-type": "text/html" }, path: proofPath("c1", "rec-1") })).status).toBe(200);
      const still = await harness.send(OWNER, "GET", proofPath("c1", "rec-1"));
      expect([still.headers.get("content-type"), still.headers.get("x-ade-proof-source")]).toEqual(["image/webp", "video"]);
      // The chat's delete takes its proof with it.
      expect(await (await harness.send(OWNER, "DELETE", "/cloud/chats/key-a/c1")).json()).toEqual({ deleted: true });
      expect((await harness.send(OWNER, "GET", proofPath())).status).toBe(404);
      expect((await harness.env.CLOUD_CHATS!.list({ prefix: "chats/" })).objects.filter((object) => object.key.includes("/proof/"))).toEqual([]);
    });

    const fillChat = async () => {
      for (let index = 0; index < CLOUD_CHAT_PROOF_MAX_PER_CHAT; index += 1) await harness.env.CLOUD_CHATS!.put(`${prefix()}proof/old-${index}`, "x");
    };
    const fillAccount = async () => {
      harness.exec("update cloud_chat_copies set bytes = ? where chat_id = 'c1'", CLOUD_CHAT_MAX_ACCOUNT_BYTES);
    };
    it.each<[string, (() => Promise<void>) | null, () => Promise<Response>, number, string]>([
      ["from another account's caller", null, () => putProof(PNG, { caller: OTHER }), 404, "not_found"],
      ["from no computer of the account", null, () => putProof(PNG, { headers: { "x-ade-instance": "notmybox99" } }), 404, "not_found"],
      ["for a chat with no saved copy", null, () => putProof(PNG, { path: proofPath("c-none") }), 404, "copy_not_found"],
      ["an SVG", null, () => putProof(bytesOf('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), 415, "proof_unsupported"],
      ["HTML named as a picture", null, () => putProof(bytesOf("<html><body>hi</body></html>"), { headers: { "content-type": "image/png" } }), 415, "proof_unsupported"],
      ["an empty body", null, () => putProof(new Uint8Array(0)), 400, "bad_request"],
      ["past the size cap", null, () => putProof(bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "x".repeat(CLOUD_CHAT_PROOF_MAX_BYTES))), 413, "proof_too_large"],
      ["past the chat's most pictures", fillChat, () => putProof(PNG), 409, "proof_limit"],
      ["past the account's saved bytes", fillAccount, () => putProof(PNG), 413, "account_full"],
      ["a read by another account", async () => { expect((await putProof(PNG)).status).toBe(200); }, () => harness.send(OTHER, "GET", proofPath()), 404, "not_found"],
    ])("%s is refused and stores nothing", async (_label, setup, request, status, code) => {
      await setup?.();
      const objectsBefore = (await proofObjects()).length;
      const bytesBefore = copyBytes();
      const response = await request();
      expect([response.status, await codeOf(response)]).toEqual([status, code]);
      expect((await proofObjects()).length).toBe(objectsBefore);
      expect(copyBytes()).toBe(bytesBefore);
    });
  });

  it("a send to a chat whose computer is gone continues it on one new computer, at the size the person picked: a second send rides the same launch", async () => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    const send = (messageId: string, extra: Record<string, unknown> = {}) =>
      harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId, text: "Go on.", ...extra });

    // A size ADE Cloud doesn't offer is refused before anything is stored or started.
    expect((await send("m0", { sizeId: "huge" })).status).toBe(400);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(0);

    const first = await send("m1", { sizeId: "medium" });
    expect(first.status).toBe(201);
    const { wake } = (await first.json()) as { wake: { state: string; launchId: string } };
    expect(wake).toEqual({ state: "launching", launchId: expect.any(String) });
    const launch = harness.row("select lane_id, size_id, continue_machine_key, continue_chat_id, request_json from cloud_launches where launch_id = ?", wake.launchId);
    expect([launch.lane_id, launch.continue_machine_key, launch.continue_chat_id]).toEqual([LANE, "key-gone", "c1"]);
    expect(JSON.parse(String(launch.request_json)).lane).toEqual(expect.objectContaining({ id: LANE, existingBranch: "ade/fix-login" }));
    // The picked size, kept as picked: ADE's own sizing never changes it.
    expect([launch.size_id, JSON.parse(String(launch.request_json)).sizeChoice]).toEqual(["medium", "picked"]);

    // The second send finds the launch already continuing this chat: no second computer.
    const second = await send("m2");
    expect([second.status, ((await second.json()) as { wake: unknown }).wake]).toEqual([201, { state: "launching", launchId: wake.launchId }]);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);
    expect(harness.rows("select message_id from cloud_launch_messages where launch_id = ? order by seq", wake.launchId)).toEqual([{ message_id: "m1" }, { message_id: "m2" }]);

    // The launch fails: both messages read failed with its sentence at once, and the minute cron writes it down.
    harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", wake.launchId);
    const listed = async () => ((await (await harness.send(OWNER, "GET", "/cloud/chats/key-gone/c1/messages")).json()) as { messages: Array<{ messageId: string; state: string; error: string | null }> }).messages
      .map((message) => [message.messageId, message.state, message.error]);
    expect(await listed()).toEqual([["m1", "failed", "The clone failed."], ["m2", "failed", "The clone failed."]]);
    await harness.tick();
    expect(harness.rows("select message_id, state, error from cloud_chat_messages order by seq")).toEqual([
      { message_id: "m1", state: "failed", error: "The clone failed." },
      { message_id: "m2", state: "failed", error: "The clone failed." },
    ]);

    // A Retry of the failed launch sends them after all: the computer's report wins over the failed mark, and the cron keeps it.
    harness.exec("update cloud_launches set state = 'joined', error = null where launch_id = ?", wake.launchId);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${wake.launchId}/stages`, { state: "running", sessionId: "c1" })).status).toBe(200);
    expect((await harness.send(OWNER, "POST", `/cloud/launches/${wake.launchId}/messages/m2/claim`, { claimId: "claim-cccccccccccccccc" })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${wake.launchId}/messages/m2`, { claimId: "claim-cccccccccccccccc", state: "delivered" })).status).toBe(200);
    expect(harness.rows("select message_id, state, error from cloud_chat_messages where message_id in ('m1', 'm2') order by seq")).toEqual([
      { message_id: "m1", state: "delivered", error: null },
      { message_id: "m2", state: "delivered", error: null },
    ]);
    harness.exec("update cloud_launches set state = 'failed', error = 'The computer stopped.' where launch_id = ?", wake.launchId);
    clock += 25 * HOUR;
    await harness.tick();
    expect((await listed()).slice(0, 2)).toEqual([["m1", "delivered", null], ["m2", "delivered", null]]);
    // A send after it starts a new launch: the failed one no longer holds the chat.
    const third = await send("m3");
    expect([third.status, ((await third.json()) as { wake: { launchId: string } }).wake.launchId]).toEqual([201, expect.not.stringMatching(wake.launchId)]);
  });

  // A message to a chat whose computer is gone makes the lane's last size again, for an app that knows Pricing v3.
  type Shape = { type: string; cpu: number; memory_gb: number };
  const SMALL_SHAPE: Shape = { type: "default", cpu: 2, memory_gb: 4 };
  const MEDIUM_SHAPE: Shape = { type: "default", cpu: 4, memory_gb: 8 };
  const MAC_SHAPE: Shape = { type: "mac", cpu: CLOUD_MAC_SHAPE.cpu, memory_gb: CLOUD_MAC_SHAPE.memoryGb };
  type KeepCase = { last: Shape; from?: "former"; sizeId?: string; old?: boolean; macOff?: boolean; zero?: boolean; full?: boolean; outsideAgent?: boolean };
  type KeepAnswer = { size: string; choice: string } | { refused: [number, string] };
  it.each<[string, KeepCase, string | null, KeepAnswer]>([
    ["Small", { last: SMALL_SHAPE }, "small", { size: "small", choice: "default" }],
    ["Medium", { last: MEDIUM_SHAPE }, "medium", { size: "medium", choice: "picked" }],
    ["Large", { last: { type: "vm", cpu: 4, memory_gb: 8 } }, "large", { size: "large", choice: "picked" }],
    ["X-Large, from the former computer's row (no kept lane: only its saved chat says it)", { last: { type: "vm", cpu: 4, memory_gb: 16 }, from: "former" }, "xlarge", { size: "xlarge", choice: "picked" }],
    // A Mac's create needs its drive, which this harness has none of: only the Mac path answers `template_unset`.
    ["a Mac", { last: MAC_SHAPE }, "mac", { refused: [503, "template_unset"] }],
    ["a size the app names wins", { last: MEDIUM_SHAPE, sizeId: "small" }, "medium", { size: "small", choice: "picked" }],
    ["a size the app names wins over a Mac", { last: MAC_SHAPE, sizeId: "medium" }, "mac", { size: "medium", choice: "picked" }],
    ["a Mac lane the Mac switch no longer reaches: the plain lane it reads as", { last: MAC_SHAPE, macOff: true }, "medium", { size: "medium", choice: "picked" }],
    ["a Medium that 0 credits can't start: refused, no Small instead", { last: MEDIUM_SHAPE, zero: true }, "medium", { refused: [402, "out_of_hours"] }],
    ["the plan's computer limit: refused, nothing made", { last: MEDIUM_SHAPE, full: true }, "medium", { refused: [403, "computer_limit"] }],
    ["an older app (no header): Small, as before", { last: MEDIUM_SHAPE, old: true }, "medium", { size: "small", choice: "default" }],
    ["an older app's Mac lane keeps its Mac, as before", { last: MAC_SHAPE, old: true }, "mac", { refused: [503, "template_unset"] }],
    // The owner's rule: the last size as it was, whoever sends (an outside agent needs a paid plan).
    ["X-Large, an outside agent's message on a paid plan: the last size too", { last: { type: "vm", cpu: 4, memory_gb: 16 }, outsideAgent: true }, "xlarge", { size: "xlarge", choice: "picked" }],
  ])("a send to a chat whose computer is gone, the lane last on %s", async (_label, c, listed, answer) => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    Object.assign(harness.env, { NOMAC_API_KEY: "nmk_test", MAC_COMPUTERS: "all" });
    harness.insert("cloud_settings", { key: "mac_computers", value: c.macOff ? "off" : "all", updated_at: NOW });
    seedAccount(harness, OWNER);
    if (c.zero) harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    if (c.outsideAgent) harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    seedComputer(harness, { machine_key: "key-gone", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login", ...c.last });
    expect((await savePart(INSTANCE, "key-gone", 1, "{}\n")).status).toBe(200);
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    if (c.from !== "former") {
      harness.insert("cloud_lanes_without_computer", {
        user_id: OWNER, lane_id: LANE, lane_name: "Fix the login page", project_origin: "https://github.com/acme/widgets", branch_ref: "ade/fix-login",
        reason: "idle_cleanup", ...c.last, former_instance_id: INSTANCE, former_machine_key: "key-gone", created_at: NOW,
      });
    }
    if (c.full) {
      seedComputer(harness, { instance_id: SECOND, machine_key: "key-2" });
      seedComputer(harness, { instance_id: "third12345", machine_key: "key-3" });
    }
    const v3: Record<string, string> = c.old ? {} : { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    // What the app's size chip shows before the send: the kept lane's size, and its saved chat's (the only one for a lane with no kept record).
    const lanes = (await (await harness.send(OWNER, "GET", "/cloud/lanes/without-computer", undefined, v3)).json()) as { lanes: Array<{ sizeId?: string | null }> };
    expect(lanes.lanes[0]?.sizeId ?? null).toBe(c.from === "former" ? null : listed);
    const chats = (await (await harness.send(OWNER, "GET", `/cloud/chats?lane=${LANE}`, undefined, v3)).json()) as { chats: Array<{ chatId: string; computer?: { state: string; sizeId?: string | null } | null }> };
    expect(chats.chats.find((chat) => chat.chatId === "c1")?.computer).toMatchObject({ state: "deleted", sizeId: listed });
    const createsBefore = providerCalls(harness, /POST .*\/instances$/).length;
    const sent = await harness.send(OWNER, "POST", "/cloud/chats/key-gone/c1/messages", { messageId: "m1", text: "Go on.", ...(c.sizeId ? { sizeId: c.sizeId } : {}), ...(c.outsideAgent ? { origin: "mcp" } : {}) }, v3);
    if ("refused" in answer) {
      expect([sent.status, ((await sent.json()) as { error: { code: string } }).error.code]).toEqual(answer.refused);
      // No other size is made instead, and the message isn't kept.
      expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(createsBefore);
      expect(harness.rows("select message_id from cloud_chat_messages")).toEqual([]);
      return;
    }
    expect([sent.status, sent.status === 201 ? null : await sent.text()]).toEqual([201, null]);
    const launch = harness.row("select size_id, request_json from cloud_launches where continue_chat_id = 'c1'");
    const request = JSON.parse(String(launch.request_json)) as { sizeId: string; sizeChoice: string; os?: string };
    expect([request.os ?? "linux", { size: request.sizeId, choice: request.sizeChoice }]).toEqual(["linux", answer]);
  });

  it("a saved CLI takes messages like a chat: its computer reads it as a CLI, a gone one continues it with no model, a shell takes none", async () => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedComputer(harness, { machine_key: "key-cli", ade_features: "chat_queue", lane_id: LANE, lane_name: "Fix the login page", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix-login" });
    const saveSession = (sessionId: string, kind: "cli" | "shell", toolType: string) => harness.send(OWNER, "PUT", `/cloud/sessions/key-cli/${sessionId}`, {
      instanceId: INSTANCE, format: "text", text: "$ ready\n", row: { kind, toolType, laneId: LANE, projectKey: "github.com/acme/widgets" },
    });
    expect([(await saveSession("cli-1", "cli", "cursor-cli")).status, (await saveSession("sh-1", "shell", "shell")).status]).toEqual([200, 200]);
    const send = (sessionId: string, messageId: string) => harness.send(OWNER, "POST", `/cloud/chats/key-cli/${sessionId}/messages`, { messageId, text: "Run the tests." });

    // A live computer: the message waits for it, marked as typed input for a CLI.
    expect((await send("cli-1", "m1")).status).toBe(201);
    const listed = (await (await harness.send(OWNER, "GET", `/cloud/instances/${INSTANCE}/messages`)).json()) as { messages: Array<{ messageId: string; targetKind?: string; laneId: string | null }> };
    expect(listed.messages.map((message) => [message.messageId, message.targetKind, message.laneId])).toEqual([["m1", "cli", LANE]]);
    expect((await send("sh-1", "m2")).status).toBe(404);

    // Its computer gone: one launch continues the CLI, with its agent and no model.
    harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    const gone = await send("cli-1", "m3");
    expect(gone.status).toBe(201);
    const { wake } = (await gone.json()) as { wake: { launchId: string } };
    const request = JSON.parse(String(harness.row("select request_json from cloud_launches where launch_id = ?", wake.launchId).request_json)) as Record<string, Record<string, unknown>>;
    expect([request.continueChat, request.chat!.provider, request.chat!.modelId]).toEqual([{ machineKey: "key-cli", chatId: "cli-1", kind: "cli" }, "cursor", ""]);

    // The new computer continued it: the copy and its waiting message move to its key once,
    // and a later send to the old address reaches it instead of starting another computer.
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-new", ade_features: "chat_queue" });
    const moveCli = async (toMachineKey = "key-new") => harness.send(OWNER, "POST", "/cloud/sessions/key-cli/cli-1/move", { toMachineKey, instanceId: SECOND });
    expect((await moveCli("key-else")).status).toBe(409);
    expect([await (await moveCli()).json(), await (await moveCli()).json()]).toEqual([{ moved: true }, { moved: false }]);
    const copyAt = async (machineKey: string) => {
      const response = await harness.send(OWNER, "GET", `/cloud/sessions/${machineKey}/cli-1`);
      if (response.status !== 200) return [response.status];
      const copy = (await response.json()) as { text: string; session: { machineKey: string; toolType: string | null } };
      return [200, copy.text, copy.session.machineKey, copy.session.toolType];
    };
    // Sealed again under the new key: it opens there, with its summary, and is gone from the old one.
    expect([await copyAt("key-new"), await copyAt("key-cli")]).toEqual([[200, "$ ready\n", "key-new", "cursor-cli"], [404]]);
    expect((await send("cli-1", "m4")).status).toBe(201);
    const onNew = (await (await harness.send(OWNER, "GET", `/cloud/instances/${SECOND}/messages`)).json()) as { messages: Array<{ messageId: string; targetKind?: string }> };
    expect(onNew.messages.map((message) => [message.messageId, message.targetKind])).toEqual([["m1", "cli"], ["m4", "cli"]]);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);

    // Another computer's move takes the copy after a send read it at key-new: nothing is queued where no copy is.
    let moved = false;
    harness.injectFault((sql) => {
      if (!moved && /update cloud_computers set last_awake_at/.test(sql)) {
        moved = true;
        harness.exec("update cloud_session_copies set machine_key = 'key-third' where session_id = 'cli-1'");
        harness.exec("update cloud_chat_messages set machine_key = 'key-third' where chat_id = 'cli-1'");
      }
      return false;
    });
    const late = await harness.send(OWNER, "POST", "/cloud/chats/key-new/cli-1/messages", { messageId: "m5", text: "Run the tests." });
    harness.injectFault(null);
    expect([moved, late.status, ((await late.json()) as { error?: { code?: string } }).error?.code]).toEqual([true, 409, "chat_moved"]);
    expect(harness.rows("select machine_key from cloud_chat_messages where message_id = 'm5'")).toEqual([]);

    // The same message again, which a move took to the copy's new key with the copy: it was sent, once.
    harness.exec("update cloud_chat_messages set machine_key = 'key-fourth' where message_id = 'm4'");
    let movedAgain = false;
    harness.injectFault((sql) => {
      if (!movedAgain && /update cloud_computers set last_awake_at/.test(sql)) {
        movedAgain = true;
        harness.exec("update cloud_session_copies set machine_key = 'key-fourth' where session_id = 'cli-1'");
      }
      return false;
    });
    const again = await harness.send(OWNER, "POST", "/cloud/chats/key-third/cli-1/messages", { messageId: "m4", text: "Run the tests." });
    harness.injectFault(null);
    expect([movedAgain, again.status, ((await again.json()) as { message?: { messageId?: string } }).message?.messageId]).toEqual([true, 200, "m4"]);
    expect(harness.rows("select machine_key from cloud_chat_messages where message_id = 'm4'")).toEqual([{ machine_key: "key-fourth" }]);
  });
});

/**
 * Lane backups at rest (`laneBackups.ts`): a person's work that isn't on
 * GitHub lives only here once its computer is gone, so a test is the one way
 * to prove who can read and write it, that a new backup never loses the old
 * one before it is whole, that the caps refuse, that a computer rests with
 * its backups only through its own sleep or the 0-hours stop and a wake
 * clears that, and that the lane's and the account's deletes remove it.
 */
describe("ADE Cloud lane backups", () => {
  const LANE = "lane_pricing";
  const REPORT = "c".repeat(32);
  const FINGERPRINT = "f".repeat(64);
  const facts = { branchRef: "ade/pricing", laneName: "pricing", projectKey: "github.com/acme/web", headSha: "1".repeat(40), snapshotSha: "2".repeat(40), baseSha: "3".repeat(40), commits: 2, files: 3 };
  const base = `/cloud/backups/key-a/${LANE}`;

  beforeEach(() => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 5).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
    seedAccount(harness, OWNER);
    seedAccount(harness, OTHER);
    seedComputer(harness, { machine_key: "key-a" });
    provide(harness);
  });

  /** A raw part, as a computer sends it: no Origin, its instance header. */
  const putPart = (caller: string, path: string, bytes: Uint8Array, headers: Record<string, string> = { "x-ade-instance": INSTANCE }) =>
    handleCloudRequest(new Request(`https://directory.test${path}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${tokens[caller]}`, "content-type": "application/octet-stream", ...headers },
      body: bytes as Uint8Array<ArrayBuffer>,
    }), harness.env);
  const start = (caller = OWNER, bundleBytes = 5, patchBytes = 4, path = base) =>
    harness.send(caller, "POST", `${path}/uploads`, { instanceId: INSTANCE, fingerprint: FINGERPRINT, bundleBytes, patchBytes, facts });
  /** One whole backup: start, a bundle part and a patch part, commit. */
  async function saveBackup(bundle = "BNDL1", patch = "PTCH"): Promise<string> {
    const started = await start(OWNER, bundle.length, patch.length);
    expect(started.status).toBe(200);
    const { uploadId } = (await started.json()) as { uploadId: string };
    expect((await putPart(OWNER, `${base}/uploads/${uploadId}/bundle/1`, new TextEncoder().encode(bundle))).status).toBe(200);
    expect((await putPart(OWNER, `${base}/uploads/${uploadId}/patch/1`, new TextEncoder().encode(patch))).status).toBe(200);
    const committed = await harness.send(OWNER, "POST", `${base}/uploads/${uploadId}/commit`, { instanceId: INSTANCE, bundleParts: 1, patchParts: 1 });
    expect(committed.status).toBe(200);
    return uploadId;
  }
  const readPart = async (caller: string, kind: string, headers: Record<string, string> = {}) => {
    const response = await harness.send(caller, "GET", `${base}/${kind}/1`, undefined, headers);
    return response.status === 200 ? new TextDecoder().decode(await response.arrayBuffer()) : response.status;
  };
  const objects = async () => (await harness.env.CLOUD_CHATS!.list({ prefix: "backups/" })).objects.map((object) => object.key);

  it("only the account reads it, only its own computer writes it, and it is sealed; a new backup replaces the old only when whole", async () => {
    const first = await saveBackup("BNDL1", "PTCH");
    expect([await readPart(OWNER, "bundle"), await readPart(OWNER, "patch")]).toEqual(["BNDL1", "PTCH"]);
    // Sealed at rest: neither the bytes nor the branch name are in R2 or D1 in the clear.
    const stored = await Promise.all((await objects()).map(async (key) => Buffer.from(await (await harness.env.CLOUD_CHATS!.get(key))!.arrayBuffer()).toString("latin1")));
    expect(stored.join("")).not.toContain("BNDL1");
    expect(JSON.stringify(harness.rows("select * from cloud_lane_backups"))).not.toContain("ade/pricing");
    // A part moved under another lane does not open: the additional data names its place.
    const key = (await objects()).find((entry) => entry.endsWith("bundle/00001"))!;
    const moved = key.replace(`/${LANE}/`, "/lane_other/");
    await harness.env.CLOUD_CHATS!.put(moved, await (await harness.env.CLOUD_CHATS!.get(key))!.arrayBuffer());
    harness.exec("insert into cloud_lane_backups (user_id, machine_key, lane_id, upload_id, r2_prefix, fingerprint, facts_sealed, bundle_bytes, bundle_parts, saved_at, updated_at) select user_id, machine_key, 'lane_other', upload_id, replace(r2_prefix, ?, 'lane_other'), fingerprint, facts_sealed, bundle_bytes, bundle_parts, saved_at, updated_at from cloud_lane_backups", LANE);
    expect((await harness.send(OWNER, "GET", "/cloud/backups/key-a/lane_other/bundle/1")).status).toBe(503);

    // Another account: nothing is there, to read or to write.
    expect(((await (await harness.send(OTHER, "GET", "/cloud/backups")).json()) as { backups: unknown[] }).backups).toEqual([]);
    expect([await readPart(OTHER, "bundle"), await readPart(OTHER, "patch"), (await harness.send(OTHER, "GET", base)).status]).toEqual([404, 404, 404]);
    expect((await start(OTHER)).status).toBe(404);
    expect((await harness.send(OTHER, "DELETE", base, { instanceId: INSTANCE })).status).toBe(404);
    // The account's own computer may not write under another machine key.
    expect((await start(OWNER, 5, 4, `/cloud/backups/key-b/${LANE}`)).status).toBe(404);
    // A browser page reads the manifest and the patch, never the bundle, and writes nothing.
    const web = { origin: "https://app.ade.test" };
    harness.env.WEB_CLIENT_ORIGIN = web.origin;
    expect([await readPart(OWNER, "patch", web), await readPart(OWNER, "bundle", web)]).toEqual(["PTCH", 404]);
    expect((await harness.send(OWNER, "POST", `${base}/uploads`, { instanceId: INSTANCE, fingerprint: FINGERPRINT, bundleBytes: 5, patchBytes: 4, facts }, web)).status).toBe(404);
    delete harness.env.WEB_CLIENT_ORIGIN;

    // A commit of less than its upload declared (the patch never sent) is no backup: the old one stays.
    const { uploadId: short } = (await (await start(OWNER, 5, 4)).json()) as { uploadId: string };
    expect((await putPart(OWNER, `${base}/uploads/${short}/bundle/1`, new TextEncoder().encode("BNDLX"))).status).toBe(200);
    expect((await harness.send(OWNER, "POST", `${base}/uploads/${short}/commit`, { instanceId: INSTANCE, bundleParts: 1, patchParts: 0 })).status).toBe(409);
    expect(await readPart(OWNER, "bundle")).toBe("BNDL1");

    // A second upload that never commits leaves the first one whole and readable.
    const started = await start(OWNER, 5, 0);
    const { uploadId } = (await started.json()) as { uploadId: string };
    expect((await putPart(OWNER, `${base}/uploads/${uploadId}/bundle/1`, new TextEncoder().encode("BNDL2"))).status).toBe(200);
    expect(await readPart(OWNER, "bundle")).toBe("BNDL1");
    // Its commit swaps it in, and only then the old one's objects go.
    expect((await harness.send(OWNER, "POST", `${base}/uploads/${uploadId}/commit`, { instanceId: INSTANCE, bundleParts: 1, patchParts: 0 })).status).toBe(200);
    expect(await readPart(OWNER, "bundle")).toBe("BNDL2");
    expect((await objects()).filter((entry) => entry.includes(`/${LANE}/`)).every((entry) => entry.includes(uploadId) && !entry.includes(first))).toBe(true);

    // An upload nobody commits: the minute sweep drops its parts after half an hour; the committed backup stays.
    const { uploadId: stale } = (await (await start(OWNER, 5, 0)).json()) as { uploadId: string };
    expect((await putPart(OWNER, `${base}/uploads/${stale}/bundle/1`, new TextEncoder().encode("BNDL3"))).status).toBe(200);
    expect(await sweepStaleBackupUploads(harness.env, clock + 29 * 60_000)).toBe(0);
    expect(await sweepStaleBackupUploads(harness.env, clock + 31 * 60_000)).toBe(1);
    expect([(await objects()).some((entry) => entry.includes(stale)), await readPart(OWNER, "bundle")]).toEqual([false, "BNDL2"]);
  });

  it.each<[string, () => Promise<Response>, string]>([
    ["one lane over its cap", () => start(OWNER, CLOUD_BACKUP_MAX_BYTES, 1), "backup_too_large"],
    ["the account over its cap", async () => {
      harness.exec("insert into cloud_lane_backups (user_id, machine_key, lane_id, upload_id, bundle_bytes, saved_at, updated_at) values (?, 'key-a', 'lane_full', 'x', ?, ?, ?)", OWNER, CLOUD_BACKUP_MAX_ACCOUNT_BYTES, NOW, NOW);
      return start(OWNER, 10, 0);
    }, "backup_account_full"],
    ["a part past the size the upload said", async () => {
      const { uploadId } = (await (await start(OWNER, 5, 0)).json()) as { uploadId: string };
      return putPart(OWNER, `${base}/uploads/${uploadId}/bundle/9`, new TextEncoder().encode("extra"));
    }, "backup_too_large"],
    ["a part bigger than its kind's declared size", async () => {
      const { uploadId } = (await (await start(OWNER, 5, 0)).json()) as { uploadId: string };
      return putPart(OWNER, `${base}/uploads/${uploadId}/bundle/1`, new TextEncoder().encode("toolong"));
    }, "backup_too_large"],
    ["a patch part when the upload declared no patch", async () => {
      const { uploadId } = (await (await start(OWNER, 5, 0)).json()) as { uploadId: string };
      return putPart(OWNER, `${base}/uploads/${uploadId}/patch/1`, new TextEncoder().encode("x"));
    }, "backup_too_large"],
  ])("refused with a sentence: %s", async (_label, run, code) => {
    const response = await run();
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect([response.status, body.error.code]).toEqual([413, code]);
    expect(body.error.message).toMatch(/The computer is kept until then\.$|^This lane's work/);
    expect(harness.rows("select lane_id from cloud_lane_backups where upload_id is not null and lane_id = ?", LANE)).toEqual([]);
  });

  it("a computer rests with its backups only through its own sleep or the 0-hours stop, naming a current report; a wake clears it", async () => {
    await saveBackup();
    const report = (lanes: Row[], reportId = REPORT) => harness.send(OWNER, "POST", "/cloud/backups/report", { instanceId: INSTANCE, reportId, complete: true, lanes });
    const restAt = () => computer(harness).backup_rest_at;
    // A fingerprint the server doesn't hold is not saved, whatever the computer says.
    expect(await (await report([{ laneId: LANE, state: "saved", fingerprint: "e".repeat(64) }])).json()).toEqual({ state: "failed" });
    expect(await (await report([{ laneId: LANE, state: "unchanged", fingerprint: FINGERPRINT }, { laneId: "lane_clean", state: "clean" }])).json()).toEqual({ state: "current" });
    // A sleep that names another report, or none, does not rest with it.
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/idle`, { backupReportId: "d".repeat(32) })).status).toBe(200);
    expect(restAt()).toBeNull();
    harness.net.instances.get(INSTANCE)!.status = "running";
    harness.exec("update cloud_computers set status = 'running', awake_since = ? where instance_id = ?", NOW, INSTANCE);
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/idle`, { backupReportId: REPORT })).status).toBe(200);
    expect(restAt()).toBe(NOW);
    // A later report means the computer is awake again: the rest ends, whatever the report says.
    expect(await (await report([{ laneId: LANE, state: "failed" }], "e".repeat(32))).json()).toEqual({ state: "failed" });
    expect(restAt()).toBeNull();
    // Any wake: its lanes can change, so the report and the rest go.
    expect((await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, {})).status).toBe(200);
    expect([restAt(), computer(harness).backup_report_state]).toEqual([null, null]);

    // 0 hours: prepare-stop's save reports, the stop rests the computer with it, and nothing wakes it again.
    expect(await (await report([{ laneId: LANE, state: "unchanged", fingerprint: FINGERPRINT }])).json()).toEqual({ state: "current" });
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    harness.net.once.push({
      match: new RegExp(`POST .*/instances/${INSTANCE}/exec$`),
      reply: harness.net.reply({ exit_code: 0, stdout: JSON.stringify({ result: { stillRunning: 0, chatsNotUploaded: 0, timedOut: false, backups: { reportId: REPORT, state: "current" } } }), stderr: "" }),
    });
    await harness.tick();
    expect(providerCalls(harness, /POST .*\/exec$/).map((call) => String(call.body?.command))).toEqual([expect.stringContaining("ade cloud prepare-stop --timeout 40 --json")]);
    expect([computer(harness).status, restAt()]).toEqual(["stopped", clock]);
    const starts = providerCalls(harness, /POST .*\/start$/).length;
    clock = NOW + DAY;
    await harness.tick();
    expect(providerCalls(harness, /POST .*\/start$/)).toHaveLength(starts);
  });

  // A stop that wasn't fully prepared (a turn still running, a chat not saved, out of time) can be written to after its save.
  it.each<[string, Record<string, unknown>, string | null]>([
    ["prepared", { stillRunning: 0, chatsNotUploaded: 0, timedOut: false }, REPORT],
    ["a turn still running", { stillRunning: 1, chatsNotUploaded: 0, timedOut: true }, null],
    ["a chat not saved", { stillRunning: 0, chatsNotUploaded: 2, timedOut: false }, null],
    ["out of time", { stillRunning: 0, chatsNotUploaded: 0, timedOut: true }, null],
    ["an older ADE that sends no counts", {}, null],
  ])("the 0-hours stop rests with its save only when the stop was prepared: %s", (_label, stop, expected) => {
    const stdout = JSON.stringify({ result: { ...stop, backups: { reportId: REPORT, state: "current" } } });
    expect([prepareStopBackupReportId(stdout), prepareStopBackupReportId(stdout.replace('"current"', '"failed"'))]).toEqual([expected, null]);
  });

  it("the lane's delete and the account's delete remove its backups; a delete that keeps the lane keeps them", async () => {
    harness.exec("update cloud_computers set lane_id = ? where instance_id = ?", LANE, INSTANCE);
    await saveBackup();
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-b", lane_id: LANE, lane_name: "pricing" });
    provide(harness, SECOND);
    // The lane's other computer marks the backup it applied by fingerprint: a backup it didn't apply is not marked.
    const restored = (fingerprint: string) => harness.send(OWNER, "POST", `${base}/restored`, { instanceId: SECOND, fingerprint });
    expect([(await restored("e".repeat(64))).status, (await restored(FINGERPRINT)).status]).toEqual([404, 200]);
    // A computer's own round lists the backups it made and the ones it restored, and no other.
    const listedFor = async (machineKey: string) => ((await (await harness.send(OWNER, "GET", `/cloud/backups?machineKey=${machineKey}`)).json()) as { backups: Array<{ laneId: string }> }).backups.map((entry) => entry.laneId);
    expect([await listedFor("key-a"), await listedFor("key-b"), await listedFor("key-z")]).toEqual([[LANE], [LANE], []]);
    // Freeing the other computer and keeping the lane: the backup stays for the lane's next computer.
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${SECOND}`, { keepLane: { branchRef: "ade/pricing" } })).status).toBe(200);
    expect(harness.rows("select lane_id from cloud_lane_backups")).toEqual([{ lane_id: LANE }]);
    // A failed move's target is a fork with the computer's machine key: its delete keeps the source's backup.
    const FORK = "klmno24680";
    seedComputer(harness, { instance_id: FORK, machine_key: "key-a", lane_id: LANE, lane_name: "pricing" });
    provide(harness, FORK);
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${FORK}`, { reason: "cleanup" })).status).toBe(200);
    expect(harness.rows("select lane_id from cloud_lane_backups")).toEqual([{ lane_id: LANE }]);
    // The idle cleanup deleted the lane's computer and kept the lane; its next computer fails to start.
    // That delete keeps the backup: it is the only copy of the lane's work.
    harness.exec("update cloud_computers set deleted_at = ? where instance_id = ?", NOW, INSTANCE);
    const NEXT = "pqrst13579";
    seedComputer(harness, { instance_id: NEXT, machine_key: "key-c", lane_id: LANE, lane_name: "pricing" });
    provide(harness, NEXT);
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${NEXT}`, { reason: "create_failed" })).status).toBe(200);
    expect(harness.rows("select lane_id from cloud_lane_backups")).toEqual([{ lane_id: LANE }]);
    harness.exec("update cloud_computers set deleted_at = null where instance_id = ?", INSTANCE);
    // The lane also has a backup from its earlier computer (another machine key).
    harness.exec("create temp table earlier as select * from cloud_lane_backups");
    harness.exec("update earlier set machine_key = 'key-b'");
    harness.exec("insert into cloud_lane_backups select * from earlier");
    harness.exec("drop table earlier");
    // The person deletes the lane (its computer, no lane kept): every backup of it goes.
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${INSTANCE}`, {})).status).toBe(200);
    expect([harness.rows("select lane_id from cloud_lane_backups"), await objects()]).toEqual([[], []]);

    // The account's delete: every object under backups/<user>/ and every row.
    // A computer of the account saves again, then the account goes.
    harness.exec("update cloud_computers set deleted_at = null where instance_id = ?", INSTANCE);
    await saveBackup();
    // The person's own delete: refused while a computer holds that work, then from any app (the web too) once it is gone.
    const forget = (headers: Record<string, string> = {}) => harness.send(OWNER, "POST", `${base}/forget`, {}, headers);
    expect((await forget()).status).toBe(409);
    harness.exec("update cloud_computers set deleted_at = ? where instance_id = ?", NOW, INSTANCE);
    harness.env.WEB_CLIENT_ORIGIN = "https://app.ade.test";
    expect((await forget({ origin: "https://app.ade.test" })).status).toBe(200);
    delete harness.env.WEB_CLIENT_ORIGIN;
    expect([harness.rows("select lane_id from cloud_lane_backups"), await objects()]).toEqual([[], []]);
    harness.exec("update cloud_computers set deleted_at = null where instance_id = ?", INSTANCE);
    await saveBackup();
    expect((await objects()).length).toBeGreaterThan(0);
    await deleteAllAccountChats(harness.env, OWNER);
    expect([harness.rows("select lane_id from cloud_lane_backups where user_id = ?", OWNER), await objects()]).toEqual([[], []]);
  });
});

describe("ADE Cloud iPhone", () => {
  const PERIOD = NOW - 8 * DAY;

  /** A paid Pro account on sub_1 with the ADE Cloud iPhone on. */
  function seedPhoneAccount(overrides: Row = {}): void {
    harness.env.NOMAC_API_KEY = "nmk_test";
    harness.env.CLOUD_PHONE_ACCESS = "all";
    seedAccount(harness, OWNER, {
      plan: "paid",
      paid_plan: "pro",
      stripe_status: "active",
      stripe_customer_id: "cus_1",
      stripe_subscription_id: "sub_1",
      period_start: PERIOD,
      ...overrides,
    });
  }

  /**
   * A phone NoMac settled: `minutes` billed, started at `startedAt`. `credits`: it counts in credits, its
   * minutes already in the account's balance; false is a row from before credits (history only).
   */
  function seedPhone(id: string, minutes: number, startedAt = PERIOD + HOUR, state = "ended", credits = true, overrides: Row = {}): void {
    harness.insert("cloud_phones", {
      phone_id: id,
      user_id: OWNER,
      device: "iphone",
      state,
      created_at: startedAt,
      ready_at: startedAt,
      ended_at: state === "ended" ? startedAt + minutes * 60_000 : null,
      billed_seconds: minutes * 60,
      cost_micros: minutes * 15_000,
      free: 0,
      updated_at: startedAt,
      credits: credits ? 1 : 0,
      credited_milli: credits ? minutes * 1000 : 0,
      ...overrides,
    });
  }

  it("a credits phone's billed minutes land in the account's balance once, a phone from before credits never, and the account says credits", async () => {
    seedPhoneAccount();
    seedPhone("ses_c", 0, clock - 10 * 60_000, "live");
    // A phone from before credits, this period: history only, whatever NoMac says of it later.
    seedPhone("ses_old", 0, PERIOD + HOUR, "ended", false);
    const usedBefore = Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli);
    const at = (ms: number) => new Date(ms).toISOString();
    // NoMac has billed 3 whole minutes so far (it bills by the minute), and the phone has run 10: 3 credits.
    const session = { id: "ses_c", state: "ready", label: `ade:${OWNER}`, device: "iphone", created_at: at(clock - 10 * 60_000), ready_at: at(clock - 10 * 60_000), cost: { billed_seconds: 180, accrued_microunits: "2000" } };
    const inner = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/simulator/sessions/ses_c")) return new Response(JSON.stringify({ session }), { status: 200, headers: { "content-type": "application/json" } });
      return inner(input, init);
    });
    // Read twice: the second answer is the same, and adds nothing.
    expect((await harness.send(OWNER, "GET", "/cloud/phone")).status).toBe(200);
    expect((await harness.send(OWNER, "GET", "/cloud/phone")).status).toBe(200);
    expect(Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli)).toBe(usedBefore + 3000);
    expect(harness.row("select credited_milli from cloud_phones where phone_id = 'ses_c'").credited_milli).toBe(3000);
    // Its end with 50 billed minutes charges nothing.
    expect((await nomacDelivery("ses_old", PERIOD + HOUR, "phone.ended", { state: "ended", ended_at: new Date(PERIOD + 2 * HOUR).toISOString(), cost: { billed_seconds: 3000, accrued_microunits: "0" } })).status).toBe(200);
    expect(harness.row("select state, credits, credited_milli from cloud_phones where phone_id = 'ses_old'")).toEqual({ state: "ended", credits: 0, credited_milli: 0 });
    expect(Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli)).toBe(usedBefore + 3000);
    const state = await (await harness.send(OWNER, "GET", "/cloud/account")).json() as CloudAccountState;
    expect(state.credits).toEqual({ phoneMilliPerMinute: 1000 });
    // Its time so far counts (10 minutes running), past what NoMac has billed; the old phone's 50 minutes never.
    expect(state.phone?.creditsUsedMilli).toBe(10_000);
    // The balance counts the 7 minutes NoMac hasn't billed yet too, so a computer can't spend them.
    const included = Number(harness.row("select included_milli from cloud_accounts where user_id = ?", OWNER).included_milli);
    expect(state.hours.leftMilli).toBe(Math.max(0, included - usedBefore - 10_000));
  });

  /**
   * A live phone NoMac stopped answering for: last read 8 minutes ago with 20 minutes billed, ready an hour ago.
   * `nomac.mode`: `gone` answers 404 to everything about it, `down` 503, `back` answers its stop with the phone ended.
   * `nomac.answerMeanwhile`: a webhook says it is still running while its first read is asked.
   */
  function unreadPhone(row: Row = {}) {
    seedPhoneAccount();
    const lastKnown = clock - 8 * 60_000;
    seedPhone("ses_lost", 20, clock - HOUR, "live", true, { updated_at: lastKnown, ...row });
    const nomac = { mode: "gone" as "gone" | "down" | "back", stops: 0, answerMeanwhile: false };
    const inner = harness.net.fetchStub;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("/simulator/sessions/ses_lost")) return inner(input, init);
      if (init?.method === "DELETE") nomac.stops += 1;
      if (nomac.answerMeanwhile) {
        nomac.answerMeanwhile = false;
        await nomacDelivery("ses_lost", lastKnown - 52 * 60_000, "phone.ready", { cost: { billed_seconds: 1500, accrued_microunits: "0" } });
      }
      if (nomac.mode === "gone") return json(404, { error: { code: "not_found" } });
      if (nomac.mode === "down") return json(503, { error: { code: "unavailable" } });
      // Back: its stop answers it ended now, with all the time NoMac billed meanwhile.
      return json(200, { session: { id: "ses_lost", state: "ended", label: `ade:${OWNER}`, device: "iphone", ended: { reason: "stopped", at: new Date(clock).toISOString() }, cost: { billed_seconds: 7200, accrued_microunits: "0" } } });
    });
    const usedBefore = Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli);
    const charged = async () => ({
      seconds: ((await (await harness.send(OWNER, "GET", "/cloud/phone")).json()) as CloudPhoneState).recent?.find((use) => use.id === "ses_lost")?.seconds,
      used: Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli) - usedBefore,
    });
    const phone = () => harness.row("select state, ended_at, end_reason from cloud_phones where phone_id = 'ses_lost'");
    const check = async (minutes: number) => { clock += minutes * 60_000; await runPhoneChecks(harness.env, clock); };
    return { lastKnown, nomac, charged, phone, check };
  }

  it("a live phone NoMac says it has no more ends at its last known time, charged the seconds known then", async () => {
    // Its 20 known minutes not charged yet.
    const { lastKnown, nomac, charged, phone, check } = unreadPhone({ credited_milli: 0 });
    await check(0);
    expect(phone().state).toBe("live");
    await check(15);
    expect(phone()).toEqual({ state: "ended", ended_at: lastKnown, end_reason: "unread_gone" });
    // The 20 minutes known, not the 75 it would have run to by now, nor one phone's longest.
    expect(await charged()).toEqual({ seconds: 1200, used: 20_000 });
    await check(10);
    expect(nomac.stops).toBe(0);
  });

  it("a live phone whose reads only fail keeps running an hour; then it ends at its last known time, and its stop is asked again until NoMac answers, the charge never moving", async () => {
    const { lastKnown, nomac, charged, phone, check } = unreadPhone();
    nomac.mode = "down";
    // 23 minutes unread: a phone someone may be using is not cut.
    await check(15);
    expect(phone().state).toBe("live");
    // 63 minutes: a stop is asked (refused), and it ends at its last known time.
    await check(40);
    expect(phone()).toEqual({ state: "ended", ended_at: lastKnown, end_reason: "unreadable" });
    expect(await charged()).toEqual({ seconds: 1200, used: 0 });
    expect(nomac.stops).toBe(1);
    // Still down: asked again each check.
    await check(10);
    expect(nomac.stops).toBe(2);
    // Back: the stop lands; the 2 hours NoMac says it billed change nothing of the charge, and it is never asked again.
    nomac.mode = "back";
    await check(10);
    expect(phone()).toEqual({ state: "ended", ended_at: lastKnown, end_reason: "unreadable_stopped" });
    expect(await charged()).toEqual({ seconds: 1200, used: 0 });
    await check(10);
    expect(nomac.stops).toBe(3);
    // Its late end webhook names the same 2 hours: the charge still doesn't move.
    const end = { state: "ended", ended: { reason: "stopped", at: new Date(clock).toISOString() }, cost: { billed_seconds: 7200, accrued_microunits: "0" } };
    expect((await nomacDelivery("ses_lost", lastKnown - 52 * 60_000, "phone.ended", end)).status).toBe(200);
    expect(await charged()).toEqual({ seconds: 1200, used: 0 });
  });

  it("a live phone answered for while its provider is asked is not ended at the older time", async () => {
    const { nomac, phone, check } = unreadPhone();
    nomac.answerMeanwhile = true;
    await check(15);
    expect(phone().state).toBe("live");
  });

  it("a phone ended unread is asked to stop for two hours at most", async () => {
    const { nomac, phone, check } = unreadPhone();
    nomac.mode = "down";
    await check(55);
    expect(phone().end_reason).toBe("unreadable");
    for (let n = 0; n < 15; n += 1) await check(10);
    // Its first stop, then one per check for the two hours after its end.
    expect(nomac.stops).toBe(1 + 12);
  });

  /** NoMac answers the live phone `id` as running, ready at `readyAt`, with `billedSeconds` billed. */
  function liveNomacPhone(id: string, readyAt: number, billedSeconds: number): void {
    const at = (ms: number) => new Date(ms).toISOString();
    const session = { id, state: "ready", label: `ade:${OWNER}`, device: "iphone", created_at: at(readyAt), ready_at: at(readyAt), cost: { billed_seconds: billedSeconds, accrued_microunits: "0" } };
    const inner = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith(`/simulator/sessions/${id}`)) {
        const ended = init?.method === "DELETE" ? { ...session, state: "ended", ended_at: at(clock) } : session;
        return new Response(JSON.stringify({ session: ended }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return inner(input, init);
    });
  }

  /**
   * A signed NoMac delivery about phone `id` (labelled for OWNER), started at `startedAt`: ready, unless `type` and `session` say more.
   * `data`: what comes beside the session (an end's `reason`).
   */
  async function nomacDelivery(id: string, startedAt: number, type = "phone.ready", session: Row = {}, data: Row = {}): Promise<Response> {
    harness.env.NOMAC_WEBHOOK_SECRET = "whsec_test";
    const at = (ms: number) => new Date(ms).toISOString();
    const raw = JSON.stringify({ id: `evt_${id}_${type}`, type, data: { ...data, session: { id, state: "ready", label: `ade:${OWNER}`, device: "iphone", created_at: at(startedAt), ready_at: at(startedAt), ...session } } });
    const t = Math.floor(clock / 1000);
    const v1 = createHmac("sha256", "whsec_test").update(`${t}.${raw}`).digest("hex");
    return handleNomacWebhook(new Request("https://directory.test/cloud/nomac/webhook", { method: "POST", headers: { "nomac-signature": `t=${t},v1=${v1}` }, body: raw }), harness.env, clock);
  }

  /**
   * Revyl answers the live phone `id` as running since `readyAt`, with `seconds` billed (Revyl's `duration_seconds`,
   * by the second).
   */
  function liveRevylPhone(id: string, readyAt: number, seconds: number): void {
    harness.env.REVYL_PARTNER_API_KEY = "rvl_test";
    harness.insert("cloud_phone_revyl", { user_id: OWNER, external_id: `ade-${OWNER}`, app_id: null, created_at: PERIOD, updated_at: PERIOD });
    const network = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://backend.revyl.ai/")) return network(input, init);
      if (url.includes("/session-credentials")) return new Response(JSON.stringify({ credential: { secret: "rvs_test" } }), { status: 201 });
      const started = new Date(readyAt).toISOString();
      return new Response(JSON.stringify({ id, status: "running", started_at: started, created_at: started, duration_seconds: seconds }), { status: 200 });
    });
  }

  /*
   * A phone is charged by the second at the rate fixed at its start (`rate_milli`; null is the old 1,000). Revyl bills
   * the second. NoMac bills whole minutes (one at least), so a NoMac phone counts its own time from ready to its end,
   * never more than NoMac billed. What the provider billed goes into the balance once (each answer comes twice), what
   * it ran past that counts as unsettled, and a phone charged by the old whole-minute rule never gets credits back.
   */
  it.each([
    { name: "NoMac, ready 1 s, billed its one minute, at the old rate", billed: 60, ranFor: 1, row: {}, added: 17, credited: 17, usedNow: 17 },
    { name: "NoMac, running 41 s, billed a minute, at the rate fixed at its start (500, Pricing v3 off now)", billed: 60, ranFor: 41, added: 342, credited: 342, usedNow: 342 },
    { name: "NoMac, ended after 41 s, billed a minute", ended: true, billed: 60, ranFor: 41, added: 342, credited: 342, usedNow: 342 },
    { name: "NoMac, ended after 60 s, billed a minute", ended: true, billed: 60, ranFor: 60, added: 500, credited: 500, usedNow: 500 },
    { name: "NoMac, ended after 61 s, billed 2 minutes", ended: true, billed: 120, ranFor: 61, added: 509, credited: 509, usedNow: 509 },
    { name: "NoMac, running 90 s, billed 2 minutes, a minute at the ad rate taken off", billed: 120, ranFor: 90, row: { rate_milli: 500, ad_saved_milli: 100, ad_rate_milli: 400 }, added: 650, credited: 650, usedNow: 650 },
    { name: "NoMac across the deploy: 2,000 charged by the old rule, ended after 130 s, billed 3 minutes", ended: true, billed: 180, ranFor: 130, row: { credited_milli: 2000 }, added: 167, credited: 2167, usedNow: 2167 },
    { name: "NoMac charged by the old rule: 2,000 for 61 s stays 2,000", ended: true, billed: 120, ranFor: 61, row: { credited_milli: 2000 }, added: 0, credited: 2000, usedNow: 2000 },
    { name: "NoMac, running 41 s, nothing billed yet: unsettled only", billed: 0, ranFor: 41, added: 0, credited: 0, usedNow: 342 },
    { name: "NoMac, never ready, ended, billed its one minute: nothing", ended: true, billed: 60, ranFor: 41, row: { ready_at: null }, added: 0, credited: 0, usedNow: 0 },
    { name: "Revyl, running 41 s, billed 41 s", revyl: true, billed: 41, ranFor: 41, added: 342, credited: 342, usedNow: 342 },
    { name: "Revyl, running 61 s, billed 61 s", revyl: true, billed: 61, ranFor: 61, added: 509, credited: 509, usedNow: 509 },
    { name: "Revyl, ready 41 s, billed 50 s by its own count: charged as Revyl bills", revyl: true, billed: 50, ranFor: 41, added: 417, credited: 417, usedNow: 417 },
  ] as Array<{ name: string; billed: number; ranFor: number; row?: Row; ended?: boolean; revyl?: boolean; added: number; credited: number; usedNow: number }>)(
    "a phone's charge by the second: $name",
    async ({ billed, ranFor, row = { rate_milli: 500 }, ended = false, revyl = false, added, credited, usedNow }) => {
      seedPhoneAccount();
      const startedAt = clock - ranFor * 1000;
      const readyAt = row.ready_at === null ? null : startedAt;
      seedPhone("ses_s", 0, startedAt, "live", true, { credited_milli: 0, ...(revyl ? { provider: "revyl", cost_micros: 0 } : {}), ...row });
      const used = () => Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli);
      const usedBefore = used();
      const at = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString());
      const answer = async () => {
        if (ended) {
          const end = { state: "ended", ready_at: at(readyAt), ended_at: at(clock), cost: { billed_seconds: billed, accrued_microunits: "0" } };
          expect((await nomacDelivery("ses_s", startedAt, "phone.ended", end)).status).toBe(200);
        } else {
          expect((await harness.send(OWNER, "GET", "/cloud/phone")).status).toBe(200);
        }
      };
      if (revyl) liveRevylPhone("ses_s", startedAt, billed);
      else if (!ended) liveNomacPhone("ses_s", startedAt, billed);
      await answer();
      await answer();
      expect(used() - usedBefore).toBe(added);
      expect(harness.row("select credited_milli from cloud_phones where phone_id = 'ses_s'").credited_milli).toBe(credited);
      const state = await (await harness.send(OWNER, "GET", "/cloud/account")).json() as CloudAccountState;
      expect(state.phone?.creditsUsedMilli).toBe(usedNow);
    },
  );

  it("a phone's charge is never below its billed minutes at its lowest ad rate, whatever its row says its ad minutes took off", async () => {
    seedPhoneAccount();
    const startedAt = clock - 5 * 60_000;
    // Pricing v3: 500 a minute, minutes taken off at 400; a row that says far more was taken off than 5 minutes can.
    seedPhone("ses_floor", 0, startedAt, "live", true, { rate_milli: 500, ad_saved_milli: 50_000, ad_rate_milli: 400 });
    const usedBefore = Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli);
    expect((await nomacDelivery("ses_floor", startedAt, "phone.ended", { state: "ended", ended_at: new Date(clock).toISOString(), cost: { billed_seconds: 300, accrued_microunits: "0" } })).status).toBe(200);
    // Its final charge: 5 minutes at 400, into the balance once.
    expect(Number(harness.row("select used_milli from cloud_accounts where user_id = ?", OWNER).used_milli)).toBe(usedBefore + 2_000);
    expect(phoneCreditMilliOf({ ...harness.row("select * from cloud_phones where phone_id = 'ses_floor'"), state: "live", ready_at: startedAt } as never, clock)).toBe(2_000);
  });

  it("a phone NoMac ended keeps the reason its webhook gives beside the session (the session carries none)", async () => {
    seedPhoneAccount();
    const startedAt = clock - 5 * 60_000;
    seedPhone("ses_idle", 0, startedAt, "live", true);
    const ended = { state: "stopped", shutdown_at: new Date(clock).toISOString(), cost: { billed_seconds: 300, accrued_microunits: "0" } };
    expect((await nomacDelivery("ses_idle", startedAt, "phone.ended", ended, { reason: "idle" })).status).toBe(200);
    expect(harness.row("select state, end_reason from cloud_phones where phone_id = 'ses_idle'")).toEqual({ state: "ended", end_reason: "idle" });
  });

  /*
   * Which chat drove which phone lives on the account: a report links a pair once, whatever repeats it (a retry, a
   * second brain), never another account's phone; a chat's use, the period's phones and the minutes used all read the
   * seconds the charge counts (`phoneSeconds`), shown to one decimal.
   */
  it("a chat's phones are kept on the account: linked once, never another account's, capped, read from the charged seconds", async () => {
    seedPhoneAccount();
    // A NoMac phone NoMac billed its whole minutes for, though it ran 87 s; then more phones than `recent` shows.
    seedPhone("ses_chat_old", 0, PERIOD + HOUR, "ended", true, { ended_at: PERIOD + HOUR + 87_000, billed_seconds: 120, credited_milli: 1450 });
    for (let n = 0; n < 10; n += 1) seedPhone(`ses_newer_${n}`, 1, PERIOD + 2 * HOUR + n * 60_000);
    // A phone of this chat still running: 41 s so far.
    seedPhone("ses_chat_live", 0, clock - 41_000, "live", true, { credited_milli: 0 });
    // A phone of the period before (its credits not this period's).
    seedPhone("ses_last_period", 2, PERIOD - DAY, "ended", true);
    harness.insert("cloud_phones", { phone_id: "ses_theirs", user_id: OTHER, device: "iphone", state: "ended", created_at: PERIOD + HOUR, ready_at: PERIOD + HOUR, ended_at: PERIOD + HOUR + 60_000, billed_seconds: 60, cost_micros: 0, free: 0, updated_at: PERIOD + HOUR, credits: 1, credited_milli: 1000 });
    const post = (phoneId: string, chatId = "chat-1") => harness.send(OWNER, "POST", "/cloud/phone/chat", { phoneId, chatId });
    const link = async (phoneId: string, chatId = "chat-1") => (await (await post(phoneId, chatId)).json()) as { linked: boolean };
    const links = () => harness.rows("select phone_id, user_id, chat_id from cloud_phone_chats where chat_id not like 'filler-%' order by phone_id");

    expect(await link("ses_chat_old")).toEqual({ ok: true, linked: true });
    expect(await link("ses_chat_live")).toEqual({ ok: true, linked: true });
    // The same pair again (a retry, another brain of the account): nothing new.
    expect(await link("ses_chat_live")).toEqual({ ok: true, linked: false });
    // Another account's phone, by its id: never linked, under any chat.
    expect(await link("ses_theirs")).toEqual({ ok: true, linked: false });
    expect((await (await harness.send(OTHER, "POST", "/cloud/phone/chat", { phoneId: "ses_chat_old", chatId: "chat-1" })).json())).toEqual({ ok: true, linked: false });
    // A phone of an earlier period: not this period's use, never linked.
    expect(await link("ses_last_period")).toEqual({ ok: true, linked: false });
    expect((await post("ses_chat_old", "not a chat id")).status).toBe(400);
    expect(links()).toEqual([
      { phone_id: "ses_chat_live", user_id: OWNER, chat_id: "chat-1" },
      { phone_id: "ses_chat_old", user_id: OWNER, chat_id: "chat-1" },
    ]);

    const state = async (chat: string) => (await (await harness.send(OWNER, "GET", `/cloud/phone?chat=${chat}`)).json()) as CloudPhoneState;
    const chat1 = await state("chat-1");
    // Its old phone is past the ten `recent` shows, and still counts: 87 s (its own time, not NoMac's 2 minutes) + 41 s.
    expect(chat1.recent?.some((use) => use.id === "ses_chat_old")).toBe(false);
    expect(chat1.chatUse).toEqual({ minutes: 2.1, seconds: 128, phones: 2 });
    // The running phone as `recent` lists it: the same seconds, and whole minutes (at least 1) where apps read an integer.
    expect(chat1.recent?.find((use) => use.id === "ses_chat_live")).toMatchObject({ minutes: 1, seconds: 41 });
    // Minutes used: every credits phone's charged seconds (87 + 10 x 60 + 41 = 728), down to whole minutes on the wire.
    expect(chat1.minutes).toMatchObject({ used: 12, usedSeconds: 728 });
    expect(Number.isInteger(chat1.minutes!.used) && Number.isInteger(chat1.minutes!.included) && Number.isInteger(chat1.minutes!.left)).toBe(true);
    expect((await state("chat-2")).chatUse).toEqual({ minutes: 0, seconds: 0, phones: 0 });
    // 87 s alone reads 1.4 minutes: down to the tenth, never more than was charged (not 1.5, nor 2 whole minutes).
    expect(await link("ses_chat_old", "chat-old")).toEqual({ ok: true, linked: true });
    expect((await state("chat-old")).chatUse).toEqual({ minutes: 1.4, seconds: 87, phones: 1 });

    // At most 50 chats a phone: the 51st links nothing.
    for (let n = 0; n < 47; n += 1) harness.insert("cloud_phone_chats", { phone_id: "ses_chat_old", user_id: OWNER, chat_id: `filler-${n}`, created_at: clock });
    expect(Number(harness.row("select count(*) as n from cloud_phone_chats where phone_id = 'ses_chat_old'").n)).toBe(49);
    expect(await link("ses_chat_old", "chat-50")).toEqual({ ok: true, linked: true });
    expect(await link("ses_chat_old", "chat-51")).toEqual({ ok: true, linked: false });
    // A burst of reports is refused (the `phone_chat` bucket: 60 a minute).
    const statuses: number[] = [];
    for (let n = 0; n < 60; n += 1) statuses.push((await post("ses_chat_live", `burst-${n}`)).status);
    expect(statuses).toContain(429);

    // The period's turn removes the links of the phones before it (a free plan's next period starts with the next month).
    const month = new Date(clock);
    clock = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1, 1);
    harness.exec("update cloud_accounts set plan = 'free', stripe_status = null, stripe_subscription_id = null, period_end = ? where user_id = ?", clock - HOUR, OWNER);
    expect((await harness.send(OWNER, "GET", "/cloud/account")).status).toBe(200);
    expect(harness.rows("select phone_id from cloud_phone_chats where user_id = ?", OWNER)).toEqual([]);

    // The links go with the account (NoMac answers it holds nothing more for the label).
    harness.insert("cloud_phone_chats", { phone_id: "ses_chat_live", user_id: OWNER, chat_id: "chat-after", created_at: clock });
    const inner = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/api/v1/simulator/sessions")) return new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.includes("/api/v1/simulator/labels/")) return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
      return inner(input, init);
    });
    await deleteCloudAccount({ ...harness.env, PUSH_RELAY_URL: "https://relay.test", DIRECTORY_AUTH_SECRET: "directory-secret", ACTIVITY_RELAY: { fetch: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }) } } as never, OWNER);
    expect(harness.rows("select phone_id from cloud_phone_chats")).toEqual([]);
  });

  it("a phone found with no row (its start's answer was lost) is billed in credits", async () => {
    seedPhoneAccount();
    expect((await nomacDelivery("ses_lost", clock - 9 * 60_000)).status).toBe(200);
    expect(harness.row("select credits from cloud_phones where phone_id = 'ses_lost'").credits).toBe(1);
  });

  it("a new phone after the last one ended is billed in credits", async () => {
    seedPhoneAccount();
    // A phone from before credits; NoMac now says it has ended.
    seedPhone("ses_prev", 0, clock - 30 * 60_000, "live", false);
    const at = (ms: number) => new Date(ms).toISOString();
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const fresh = { id: "ses_next", state: "ready", label: `ade:${OWNER}`, device: "iphone", created_at: at(clock), ready_at: at(clock) };
    const inner = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/simulator/sessions/ses_prev")) return reply(200, { session: { id: "ses_prev", state: "ended", label: `ade:${OWNER}`, device: "iphone", created_at: at(clock - 30 * 60_000), ended_at: at(clock - 60_000), end_reason: "idle" } });
      if (url === "https://nomac.app/api/v1/simulator/sessions" && init?.method === "POST") return reply(201, { session: fresh, reused: false });
      if (url.endsWith("/simulator/sessions/ses_next/token")) return reply(200, { token: "nmp_test", expires_at: at(clock + HOUR) });
      if (url.endsWith("/simulator/sessions/ses_next")) return reply(200, { session: fresh });
      return inner(input, init);
    });
    expect((await harness.send(OWNER, "POST", "/cloud/phone", { providers: ["nomac"] })).status).toBe(200);
    expect(harness.row("select credits from cloud_phones where phone_id = 'ses_next'").credits).toBe(1);
  });

  it("a period's turn charges a running credits phone's unbilled minutes to the period that ends, once", async () => {
    // Free, every plan credit used, 40 earned: the 20 minutes the phone ran draw 20 earned at the turn.
    harness.env.NOMAC_API_KEY = "nmk_test";
    harness.env.CLOUD_PHONE_ACCESS = "all";
    // Ten minutes into December: the phone started at 23:50 on November 30.
    clock = Date.UTC(2026, 11, 1, 0, 10);
    seedAccount(harness, OWNER, { plan: "free", period_start: Date.UTC(2026, 10, 1), period_end: Date.UTC(2026, 11, 1), used_milli: 50_000, earned_granted_milli: 40_000, earned_used_milli: 0 });
    harness.exec("update cloud_accounts set included_milli = 50000 where user_id = ?", OWNER);
    seedPhone("ses_t", 0, clock - 20 * 60_000, "live");
    expect((await harness.send(OWNER, "GET", "/cloud/account")).status).toBe(200);
    const after = () => harness.row("select a.earned_used_milli, a.used_milli, p.credited_milli from cloud_accounts a join cloud_phones p on p.user_id = a.user_id where a.user_id = ?", OWNER);
    expect(after()).toEqual({ earned_used_milli: 20_000, used_milli: 0, credited_milli: 20_000 });
    // NoMac's later answer for those minutes adds nothing to the new period.
    liveNomacPhone("ses_t", clock - 20 * 60_000, 21 * 60);
    expect((await harness.send(OWNER, "GET", "/cloud/phone")).status).toBe(200);
    expect(after()).toMatchObject({ earned_used_milli: 20_000, used_milli: 0 });
  });

  /**
   * The providers' networks for a start: NoMac answers as `nomac` says (and runs `during` mid-start); Revyl
   * refuses its first call (503). Answers which providers were asked to start a phone, in order.
   */
  function phoneStartNetwork(nomac: "ok" | "refused" | "down" | "timeout", during?: () => Promise<void>): string[] {
    const asked: string[] = [];
    const inner = harness.net.fetchStub;
    const at = (ms: number) => new Date(ms).toISOString();
    const session = { id: "ses_new", state: "ready", label: `ade:${OWNER}`, device: "iphone", created_at: at(clock), ready_at: at(clock) };
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      if (url.startsWith("https://backend.revyl.ai/")) {
        if (!asked.includes("revyl")) asked.push("revyl");
        return reply(503, { error: { code: "unavailable", message: "busy" } });
      }
      if (url === "https://nomac.app/api/v1/simulator/sessions" && method === "POST") {
        asked.push("nomac");
        await during?.();
        if (nomac === "timeout") throw new DOMException("The operation timed out.", "TimeoutError");
        if (nomac === "refused") return reply(401, { error: { code: "invalid_api_key", message: "API key is malformed" } });
        if (nomac === "down") return reply(500, { error: { code: "internal", message: "oops" } });
        return reply(201, { session, reused: false });
      }
      if (url.endsWith("/simulator/sessions/ses_new/token")) return reply(200, { token: "nmp_test", expires_at: at(clock + HOUR) });
      if (url.endsWith("/simulator/sessions/ses_new")) return reply(200, { session });
      return inner(input, init);
    });
    return asked;
  }

  /**
   * An account on the beta list (`pick`: the tester's own provider pick, `auto` for the fixed order;
   * `none`: not on it), paid unless `free`, both providers set up.
   */
  function seedPhoneTester(pick: "nomac" | "revyl" | "auto" | "none", revylSwitch: "on" | "off", { free = false }: { free?: boolean } = {}): void {
    seedPhoneAccount(free ? { plan: "free", stripe_status: null, stripe_subscription_id: null } : {});
    harness.env.CLOUD_PHONE_ACCESS = "beta";
    harness.env.REVYL_PARTNER_API_KEY = "rvl_test";
    harness.env.CLOUD_PHONE_REVYL = revylSwitch;
    if (pick !== "none") harness.insert("cloud_phone_beta", { user_id: OWNER, email: "tester@example.com", added_at: clock, provider: pick === "auto" ? null : pick });
  }

  const startPhone = (needs?: string[]) => harness.send(OWNER, "POST", "/cloud/phone", { providers: ["nomac", "revyl"], ...(needs ? { needs } : {}) });

  it.each([
    { name: "a paid plan starts on NoMac first", pick: "auto", free: false, revyl: "on", nomac: "ok", needs: undefined, status: 200, code: null, asked: ["nomac"], phones: 1, revylSpentUsd: 0 },
    { name: "a definite NoMac refusal hands a paid start to Revyl", pick: "auto", free: false, revyl: "on", nomac: "refused", needs: undefined, status: 503, code: "phone_unavailable", asked: ["nomac", "revyl"], phones: 0, revylSpentUsd: 0 },
    { name: "a NoMac 5xx may hide a phone it made: no second start", pick: "auto", free: false, revyl: "on", nomac: "down", needs: undefined, status: 502, code: "phone_unavailable", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a NoMac timeout may hide a phone it made: no second start", pick: "auto", free: false, revyl: "on", nomac: "timeout", needs: undefined, status: 502, code: "phone_unavailable", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a free plan's phone is NoMac's alone", pick: "auto", free: true, revyl: "on", nomac: "ok", needs: undefined, status: 200, code: null, asked: ["nomac"], phones: 1, revylSpentUsd: 0 },
    { name: "a free plan NoMac refuses is told it is busy, never sent to Revyl", pick: "auto", free: true, revyl: "on", nomac: "refused", needs: undefined, status: 503, code: "phone_busy", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a free plan's lost NoMac answer is not called busy", pick: "auto", free: true, revyl: "on", nomac: "down", needs: undefined, status: 502, code: "phone_unavailable", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a need never picks the provider: one the first can't do starts nothing", pick: "auto", free: false, revyl: "on", nomac: "ok", needs: ["perf"], status: 409, code: "phone_lacks", asked: [], phones: 0, revylSpentUsd: 0 },
    { name: "a fallback that can't do a need is left out", pick: "auto", free: false, revyl: "on", nomac: "refused", needs: ["tests"], status: 400, code: "phone_unavailable", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a tester's NoMac pick never falls back to Revyl", pick: "nomac", free: false, revyl: "on", nomac: "refused", needs: undefined, status: 400, code: "phone_unavailable", asked: ["nomac"], phones: 0, revylSpentUsd: 0 },
    { name: "a tester's Revyl pick goes to Revyl, on a free plan too", pick: "revyl", free: true, revyl: "on", nomac: "ok", needs: undefined, status: 503, code: "phone_unavailable", asked: ["revyl"], phones: 0, revylSpentUsd: 0 },
    { name: "a tester's Revyl pick with Revyl switched off starts nothing", pick: "revyl", free: false, revyl: "off", nomac: "ok", needs: undefined, status: 503, code: "phone_unavailable", asked: [], phones: 0, revylSpentUsd: 0 },
    { name: "an account off the beta list starts nothing", pick: "none", free: false, revyl: "on", nomac: "ok", needs: undefined, status: 403, code: "phone_not_on_account", asked: [], phones: 0, revylSpentUsd: 0 },
    { name: "a paid plan past its Revyl limit (its own price) is NoMac's alone, and busy with no upgrade line", pick: "auto", free: false, revyl: "on", nomac: "refused", needs: undefined, status: 503, code: "phone_busy", asked: ["nomac"], phones: 1, revylSpentUsd: 20 },
    { name: "a paid plan under its Revyl limit still falls back to Revyl", pick: "auto", free: false, revyl: "on", nomac: "refused", needs: undefined, status: 503, code: "phone_unavailable", asked: ["nomac", "revyl"], phones: 1, revylSpentUsd: 19.9 },
  ] as const)("which provider starts the phone: $name", async ({ pick, free, revyl, nomac, needs, status, code, asked, phones, revylSpentUsd }) => {
    seedPhoneTester(pick, revyl, { free });
    // What the account's Revyl phones already cost this period (Pro's limit is its $20).
    if (revylSpentUsd > 0) seedPhone("ses_revyl_spent", 1, PERIOD + HOUR, "ended", false, { provider: "revyl", cost_micros: Math.round(revylSpentUsd * 1_000_000) });
    const calls = phoneStartNetwork(nomac);
    const response = await startPhone(needs ? [...needs] : undefined);
    expect(response.status).toBe(status);
    const error = code ? (await response.json() as { error: { code: string; message: string } }).error : null;
    if (code) expect(error?.code).toBe(code);
    // Only Free is told a paid plan gets priority; a paid plan's busy answer has no upgrade line.
    if (code === "phone_busy") expect(error?.message.includes("paid plan")).toBe(free);
    expect(calls).toEqual(asked);
    expect(harness.rows("select phone_id from cloud_phones where user_id = ?", OWNER)).toHaveLength(phones);
  });

  /**
   * A live NoMac phone (`ses_live`) on top of `phoneStartNetwork`: its reads answer ready until a stop. Answers the
   * NoMac calls made on it (`GET`, `DELETE`).
   */
  function stoppableNomacPhone(): string[] {
    const calls: string[] = [];
    let state = "ready";
    const network = globalThis.fetch;
    const at = (ms: number) => new Date(ms).toISOString();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://nomac.app/api/v1/simulator/sessions/ses_live")) return network(input, init);
      const method = init?.method ?? "GET";
      calls.push(method);
      if (method === "DELETE") state = "stopped";
      return new Response(JSON.stringify({
        session: { id: "ses_live", state, label: `ade:${OWNER}`, device: "iphone", created_at: at(clock - 5 * 60_000), ready_at: at(clock - 5 * 60_000), cost: { billed_seconds: 300, accrued_microunits: "75000" } },
      }), { status: 200 });
    });
    return calls;
  }

  const startForMetal = (missing?: { phoneId: string }) =>
    harness.send(OWNER, "POST", "/cloud/phone", { providers: ["nomac", "revyl"], builds: ["metal"], ...(missing ? { missing: { ...missing, need: "metal" } } : {}) });

  it.each([
    { name: "a paid plan's live phone is swapped for one whose Xcode has Metal", free: false, status: 503, code: "phone_unavailable", stopped: true, asked: ["revyl"] },
    { name: "a free plan is told a paid plan's iPhone builds it, and keeps its phone", free: true, status: 402, code: "phone_needs_paid", stopped: false, asked: [] },
  ] as const)("a build that failed for want of Metal: $name", async ({ free, status, code, stopped, asked }) => {
    seedPhoneTester("auto", "on", { free });
    seedPhone("ses_live", 5, clock - 5 * 60_000, "live");
    // Revyl's start answers 503 here: what counts is that it was asked and NoMac wasn't asked for another phone.
    const starts = phoneStartNetwork("ok");
    const live = stoppableNomacPhone();
    const response = await startForMetal({ phoneId: "ses_live" });
    expect(response.status).toBe(status);
    expect((await response.json() as { error: { code: string } }).error.code).toBe(code);
    expect(starts).toEqual(asked);
    expect(live.includes("DELETE")).toBe(stopped);
    expect(harness.row("select state from cloud_phones where phone_id = 'ses_live'").state).toBe(stopped ? "ended" : "live");
    // The gap is NoMac's (the phone row's provider), for every account, with no account in it.
    expect(harness.rows("select provider, need from cloud_phone_build_gaps")).toEqual([{ provider: "nomac", need: "metal" }]);
  });

  it("a Metal build goes back to NoMac a day after the last report, and a report needs a phone of the reporter's own", async () => {
    seedPhoneTester("auto", "on");
    // Another account's phone: reporting it records nothing.
    harness.insert("cloud_phones", { phone_id: "ses_other", user_id: OTHER, device: "iphone", state: "ended", created_at: clock - 60_000, updated_at: clock - 60_000, provider: "nomac" });
    phoneStartNetwork("ok");
    expect((await startForMetal({ phoneId: "ses_other" })).status).toBe(200);
    expect(harness.rows("select provider from cloud_phone_build_gaps")).toEqual([]);
    harness.exec("delete from cloud_phones where user_id = ?", OWNER);

    // A gap from 23 hours ago: a Metal start skips NoMac; a plain one doesn't.
    harness.insert("cloud_phone_build_gaps", { provider: "nomac", need: "metal", seen_at: clock - 23 * HOUR });
    const skipped = phoneStartNetwork("ok");
    await startForMetal();
    expect(skipped).toEqual(["revyl"]);
    const plain = phoneStartNetwork("ok");
    expect((await startPhone()).status).toBe(200);
    expect(plain).toEqual(["nomac"]);
    harness.exec("delete from cloud_phones where user_id = ?", OWNER);

    // Past a day, NoMac gets the Metal build back.
    clock += 2 * HOUR;
    const back = phoneStartNetwork("ok");
    expect((await startForMetal()).status).toBe(200);
    expect(back).toEqual(["nomac"]);
  });

  it("another account's report never refuses a free plan: only its own does", async () => {
    seedPhoneTester("auto", "on", { free: true });
    harness.insert("cloud_phone_build_gaps", { provider: "nomac", need: "metal", seen_at: clock - HOUR });
    const asked = phoneStartNetwork("ok");
    expect((await startForMetal()).status).toBe(200);
    expect(asked).toEqual(["nomac"]);
  });

  it("a second start while one runs for the account is told to try again, and then gets the same phone", async () => {
    seedPhoneTester("auto", "on");
    let during: Response | null = null;
    const calls = phoneStartNetwork("ok", async () => {
      during ??= await startPhone();
    });
    expect((await startPhone()).status).toBe(200);
    expect(during!.status).toBe(409);
    expect((await during!.json() as { error: { code: string } }).error.code).toBe("phone_starting");
    const again = await startPhone();
    expect(again.status).toBe(200);
    expect((await again.json() as { phone: { id: string } }).phone.id).toBe("ses_new");
    expect(calls).toEqual(["nomac"]);
    expect(harness.rows("select phone_id from cloud_phones where user_id = ?", OWNER)).toHaveLength(1);
  });

  it("a start whose answer was lost keeps the next starts on that provider until one finds its phone", async () => {
    seedPhoneTester("auto", "on");
    const calls = phoneStartNetwork("timeout");
    expect((await startPhone()).status).toBe(502);
    expect(calls).toEqual(["nomac"]);
    // NoMac may be bringing a phone up: the next start goes there alone, even past a refusal (never on to Revyl).
    const held = phoneStartNetwork("refused");
    expect((await startPhone()).status).toBe(400);
    expect(held).toEqual(["nomac"]);
    // A plain start goes back to NoMac alone; once it answers, the route is free again.
    calls.length = 0;
    phoneStartNetwork("ok");
    expect((await startPhone()).status).toBe(200);
    expect(harness.rows("select phone_start_unsure from cloud_accounts where user_id = ?", OWNER)).toEqual([{ phone_start_unsure: null }]);
  });

  it("a live phone its provider can't answer for blocks a new start, even one that would go elsewhere", async () => {
    seedPhoneTester("auto", "on");
    seedPhone("ses_live", 0, clock - 60_000, "live");
    const calls = phoneStartNetwork("ok");
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).endsWith("/simulator/sessions/ses_live")
        ? new Response(JSON.stringify({ error: { code: "internal", message: "oops" } }), { status: 500 })
        : answering(input, init));
    const response = await startPhone(["perf"]);
    expect(response.status).toBe(503);
    expect((await response.json() as { error: { code: string } }).error.code).toBe("phone_unavailable");
    expect(calls).toEqual([]);
    expect(harness.rows("select phone_id from cloud_phones where user_id = ? and state = 'live'", OWNER)).toEqual([{ phone_id: "ses_live" }]);
  });

  it("holds a running phone to what the account may still use, and the minute tick stops it then", async () => {
    // Extra credits off, and credits left for 5 more minutes past the 5 the running phone has used.
    seedPhoneAccount({ extra_enabled: 0 });
    harness.exec("update cloud_accounts set used_milli = included_milli - 5000 where user_id = ?", OWNER);
    seedPhone("ses_live", 5, clock - 5 * 60_000, "live");
    // Pricing v3 on since the phone began: a new phone would bill 500 a minute, this one still bills 1,000 (its row's rate), so it stops at its own.
    Object.assign(harness.env, { PRICING_V3: "all" });
    harness.insert("cloud_settings", { key: "pricing_v3", value: "all", updated_at: NOW });
    const nomacCalls: string[] = [];
    let state = "ready";
    const network = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://nomac.app/api/v1/simulator/sessions/ses_live")) return network(input, init);
      const method = init?.method ?? "GET";
      nomacCalls.push(method);
      if (method === "DELETE") state = "stopped";
      return new Response(JSON.stringify({
        session: { id: "ses_live", state, label: `ade:${OWNER}`, device: "iphone", created_at: new Date(clock - 5 * 60_000).toISOString(), ready_at: new Date(clock - 5 * 60_000).toISOString(), cost: { billed_seconds: 300, accrued_microunits: "75000" } },
      }), { status: 200 });
    });

    expect(await enforcePhoneAllowance(harness.env, OWNER, clock)).toBe("running");
    const stopAt = Number(harness.row("select stop_at from cloud_phones where phone_id = 'ses_live'").stop_at);
    expect(nomacCalls).not.toContain("DELETE");
    expect(stopAt).toBe(clock + 5 * 60_000);

    // Before its time the tick leaves it running; past it, the tick stops it at NoMac.
    clock += 4 * 60_000;
    await harness.tick();
    expect(nomacCalls).not.toContain("DELETE");
    clock += 2 * 60_000;
    await harness.tick();
    expect(nomacCalls).toContain("DELETE");
    expect(harness.row("select state from cloud_phones where phone_id = 'ses_live'").state).toBe("ended");
  });

  it("holds a paid plan's running Revyl phone to the plan's Revyl limit, then stops it", async () => {
    // Pro ($20): $19 spent on an ended Revyl phone, and a live one 5 minutes ($0.30) in leaves 700 seconds.
    seedPhoneAccount();
    harness.env.REVYL_PARTNER_API_KEY = "rvl_test";
    harness.insert("cloud_phone_revyl", { user_id: OWNER, external_id: `ade-${OWNER}`, app_id: null, created_at: PERIOD, updated_at: PERIOD });
    seedPhone("ses_rv_old", 1, PERIOD + HOUR, "ended", false, { provider: "revyl", cost_micros: 19_000_000 });
    seedPhone("ses_rv", 5, clock - 5 * 60_000, "live", true, { provider: "revyl", cost_micros: 0 });
    const stops: string[] = [];
    const network = harness.net.fetchStub;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://backend.revyl.ai/")) return network(input, init);
      if (url.includes("/session-credentials")) return new Response(JSON.stringify({ credential: { secret: "rvs_test" } }), { status: 201 });
      if (url.endsWith("/stop")) { stops.push(url); return new Response("{}", { status: 200 }); }
      const started = new Date(clock - 5 * 60_000).toISOString();
      return new Response(JSON.stringify({ id: "ses_rv", status: stops.length ? "stopped" : "running", started_at: started, created_at: started, duration_seconds: (clock - Date.parse(started)) / 1000 }), { status: 200 });
    });

    expect(await enforcePhoneAllowance(harness.env, OWNER, clock)).toBe("running");
    expect(Number(harness.row("select stop_at from cloud_phones where phone_id = 'ses_rv'").stop_at)).toBe(clock + 700_000);

    clock += 12 * 60_000;
    expect(await enforcePhoneAllowance(harness.env, OWNER, clock)).toBe("stopped");
    expect(stops).toHaveLength(1);
  });

  it("a stop that names a phone stops only that one: a phone another machine started since keeps running", async () => {
    seedPhoneAccount();
    seedPhone("ses_live", 2, clock - 2 * 60_000, "live");
    liveNomacPhone("ses_live", clock - 2 * 60_000, 120);
    const stops: string[] = [];
    const network = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET" && String(input instanceof Request ? input.url : input).includes("/simulator/sessions/ses_live")) stops.push(init?.method ?? "");
      return network(input, init);
    });
    const stop = async (query: string) => (await (await harness.send(OWNER, "DELETE", `/cloud/phone${query}`)).json()) as { stopped: boolean };

    expect(await stop("?phoneId=ses_gone")).toEqual({ ok: true, stopped: false });
    expect(stops).toEqual([]);
    expect(await stop("?phoneId=ses_live")).toEqual({ ok: true, stopped: true });
    expect(stops.length).toBeGreaterThan(0);
  });

  const BUILD_APP = "11111111-1111-4111-8111-111111111111";
  const BUILD_JOB = "22222222-2222-4222-8222-222222222222";
  /**
   * Revyl's build calls for a build with no phone: the workspace, its app, the upload link, the start (`start`:
   * Revyl's status for it), and the job's status (`job`). Answers the calls made, as `METHOD path`.
   */
  function revylBuildNetwork(state: { start: number; job: string; durationMs?: number; recipe?: unknown; statusCode?: number }): string[] {
    const calls: string[] = [];
    const network = harness.net.fetchStub;
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://backend.revyl.ai/")) return network(input, init);
      const path = new URL(url).pathname.replace("/api/v1", "");
      const method = init?.method ?? "GET";
      if (path.endsWith("/session-credentials")) return reply(201, { credential: { secret: "rvs_test" } });
      calls.push(`${method} ${path}`);
      if (path === "/partner/connections") return reply(201, {});
      if (path === "/apps/") return reply(201, { id: BUILD_APP });
      if (path === "/apps/remote/upload-url") return reply(200, { upload_url: "https://uploads.example/put", upload_fields: { key: `org/x/build-sources/${BUILD_APP}/a.tar.gz` } });
      if (path === "/apps/remote" && method === "POST") {
        state.recipe = (JSON.parse(String(init?.body ?? "{}")) as { recipe?: unknown }).recipe;
        return reply(state.start, state.start < 300 ? { build_job_id: BUILD_JOB } : { detail: "no" });
      }
      if (path === `/apps/remote/${BUILD_JOB}/status`) return reply(state.statusCode ?? 200, { status: state.job, duration_ms: state.durationMs ?? null });
      return reply(404, { detail: "Not Found" });
    });
    return calls;
  }
  const buildCall = (action: string, body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    harness.send(OWNER, "POST", "/cloud/phone/call", { action, body, providers: ["nomac", "revyl"], ...extra });

  it.each([
    { name: "a tester's Revyl pick builds with no phone up", pick: "revyl", free: false, creditsOut: false, metalGap: false, builds: [], status: 200, code: null, revyl: true },
    { name: "a paid plan whose next phone is NoMac's builds on the phone", pick: "auto", free: false, creditsOut: false, metalGap: false, builds: [], status: 409, code: "phone_builds_on_phone", revyl: false },
    { name: "a paid plan's Metal app goes to Revyl's runners once NoMac lacks Metal", pick: "auto", free: false, creditsOut: false, metalGap: true, builds: ["metal"], status: 200, code: null, revyl: true },
    { name: "a free plan never reaches Revyl's runners", pick: "auto", free: true, creditsOut: false, metalGap: false, builds: [], status: 409, code: "phone_builds_on_phone", revyl: false },
    { name: "an account out of credits is refused as its start would be", pick: "revyl", free: false, creditsOut: true, metalGap: false, builds: [], status: 402, code: "phone_credits_out", revyl: false },
  ] as const)("a build with no phone runs only where a new phone would build first: $name", async ({ pick, free, creditsOut, metalGap, builds, status, code, revyl }) => {
    seedPhoneTester(pick, "on", { free });
    if (creditsOut) harness.exec("update cloud_accounts set used_milli = included_milli, extra_enabled = 0 where user_id = ?", OWNER);
    if (metalGap) harness.insert("cloud_phone_build_gaps", { provider: "nomac", need: "metal", seen_at: clock });
    const calls = revylBuildNetwork({ start: 200, job: "running" });
    const answer = await buildCall("build.upload_url", { file_size: 1000 }, { builds });
    expect(answer.status).toBe(status);
    if (code) expect(((await answer.json()) as { error: { code: string } }).error.code).toBe(code);
    expect(calls.includes("POST /apps/remote/upload-url")).toBe(revyl);
    // No phone was started or kept for it.
    expect(harness.rows("select phone_id from cloud_phones where user_id = ?", OWNER)).toEqual([]);
  });

  it("one build at a time per account, freed by its end, and its runner time counts in the plan's Revyl limit", async () => {
    seedPhoneTester("revyl", "on");
    const state: { start: number; job: string; durationMs?: number; recipe?: unknown; statusCode?: number } = { start: 200, job: "running" };
    const calls = revylBuildNetwork(state);
    const start = () => buildCall("build.start", { source_key: `org/x/build-sources/${BUILD_APP}/a.tar.gz`, path: "apps/ios", cache_key: "proj-1", lockfiles: ["apps/ios/A.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"] });
    expect((await buildCall("build.upload_url", { file_size: 1000 })).status).toBe(200);

    expect((await start()).status).toBe(200);
    // ADE's recipe: its image and the project's dependency cache, keyed to the project and saved again only when its lockfile changed.
    expect(state.recipe).toMatchObject({
      image: "ios-macos-26-xcode-27.2",
      caches: [{ key: "spm-proj-1", paths: ["build/SourcePackages"], hash: ["apps/ios/A.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved"] }],
    });
    // While Revyl runs it, a second start is refused before it reaches Revyl.
    const second = await start();
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe("build_running");
    expect(calls.filter((call) => call === "POST /apps/remote")).toHaveLength(1);

    // Ten minutes on, Revyl says it ended: its claim ends with what it ran, and the next start claims again.
    clock += 10 * 60_000;
    state.job = "success";
    state.durationMs = 600_000;
    expect((await buildCall("build.status", { job: BUILD_JOB })).status).toBe(200);
    expect(harness.row("select status, seconds from cloud_phone_builds where job = ?", BUILD_JOB)).toEqual({ status: "success", seconds: 600 });
    expect(await revylSpentMicros(harness.env, OWNER, PERIOD, clock)).toBe(600 * 1_000);

    // A start Revyl refuses runs nothing: its claim goes, so a retry may start.
    state.start = 400;
    expect((await start()).status).toBe(400);
    state.start = 200;
    state.job = "running";
    expect((await start()).status).toBe(200);
    // A start whose answer was lost may still run: held, so a retry can't bill a second build.
    state.job = "success";
    expect((await buildCall("build.status", { job: BUILD_JOB })).status).toBe(200);
    state.start = 502;
    expect((await start()).status).toBe(502);
    state.start = 200;
    expect((await start()).status).toBe(409);

    // Past the hold, that lost start lapses, counted as a build's longest (900 s) in the limit, and a new one starts.
    clock += 31 * 60_000;
    state.job = "running";
    expect((await start()).status).toBe(200);
    expect(await revylSpentMicros(harness.env, OWNER, PERIOD, clock)).toBe((600 + 600 + 900) * 1_000);

    // Revyl's "no such build" right after a start never frees the claim; on a claim two minutes old it does.
    state.statusCode = 404;
    expect((await buildCall("build.status", { job: BUILD_JOB })).status).toBe(404);
    expect((await start()).status).toBe(409);
    clock += 3 * 60_000;
    expect((await buildCall("build.status", { job: BUILD_JOB })).status).toBe(404);
    state.statusCode = 200;
    expect((await start()).status).toBe(200);
  });
});

describe("ADE Cloud server moves", () => {
  const MOVE = "6f0e1d2c-3b4a-4c5d-8e7f-9a0b1c2d3e4f";
  const OTHER_MOVE = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const TARGET = "madenew12345";
  const ROOT = "/home/node/widgets";
  const SETTING = MACHINE_LAUNCH_MIN_VERSION_SETTING;
  /** What the computers' shells print for the move's commands: `save` and `copy` are exit codes, empty while each runs. */
  let shell: { save: string; copy: string; serve: string; receive: string };
  let ran: Array<{ id: string; command: string }>;

  beforeEach(() => {
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    seedAccount(harness, OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.insert("cloud_settings", { key: SETTING, value: "1.2.131", updated_at: NOW });
    seedComputer(harness, { name: "Widgets", machine_key: "mk_source", lane_id: "lane-1", lane_name: "Fix login" });
    provide(harness, INSTANCE, "running", { ade_machine_key: "mk_source", ade_lane_id: "lane-1", ade_lane_name: "Fix login", ade_former_machine_keys: "mk_older" });
    harness.insert("machines", { user_id: OWNER, machine_key: "mk_source", name: "Widgets", created_at: NOW });
    shell = { save: "0", copy: "", serve: "started", receive: "started" };
    ran = [];
    harness.net.hooks.exec = (id, command) => {
      ran.push({ id, command });
      // The save's start, then its state read (`startMoveSaveCommand`, `moveSaveStateCommand`).
      if (command.includes("ade cloud prepare-stop")) return { exit_code: 0, stdout: "started" };
      if (command.includes("/tmp/ade-move-save-")) return { exit_code: 0, stdout: shell.save };
      if (command.includes("not_started")) return { exit_code: 0, stdout: shell.copy };
      if (command.includes('touch "$ADE_HOME/brain.paused"')) return { exit_code: 0, stdout: shell.serve };
      if (command.includes("/tmp/ade-move.started")) return { exit_code: 0, stdout: shell.receive };
      if (command.includes("ade projects list")) return { exit_code: 0, stdout: JSON.stringify({ projects: [{ rootPath: ROOT }, { rootPath: "/tmp/elsewhere" }] }) };
      if (command.includes("tail -n 3 /tmp/ade-move.log")) return { exit_code: 0, stdout: "curl: (22) The requested URL returned error: 502" };
      return null;
    };
  });

  const run = () => runCloudMoves(harness.env, {
    provider: createCloudProvider("provider-key"),
    createComputer: (userId, provider, extras) => createComputer(harness.env, userId, provider, extras, { now: clock, waitUntil: undefined }),
  });
  const job = () => harness.row("select * from cloud_jobs where job_id = ?", MOVE);
  /** The minute cron, tick after tick, until the move reaches `step`. */
  const drive = async (step: string) => {
    for (let tick = 0; tick < 200 && job().step !== step; tick += 1) {
      clock += 16_000;
      await run();
    }
    expect(job().step).toBe(step);
  };
  const start = (body: Row = {}) => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/move`, { moveId: MOVE, to: "full", ...body });
  const record = async (moveId = MOVE) => await (await harness.send(OWNER, "GET", `/cloud/moves/${moveId}`)).json() as CloudMoveRecord;
  /** The new computer signs in as its brain does: it registers, names its machine, then reports its launch done. */
  const signIn = async () => {
    harness.insert("machines", { user_id: OWNER, machine_key: "mk_target", name: "ade-box", created_at: clock });
    expect((await harness.send(OWNER, "PUT", `/cloud/instances/${TARGET}/metadata`, { metadata: { ade_machine_key: "mk_target" } })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${job().target_launch_id as string}/stages`, { state: "done" })).status).toBe(200);
  };
  const onComputer = (id: string, text: string) => ran.filter((entry) => entry.id === id && entry.command.includes(text));
  const unpaused = () => onComputer(INSTANCE, 'rm -f "$ADE_HOME/brain.paused"').length > 0;
  const sourceDeletes = () => providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`));

  it("moves a computer to the other kind: one new computer, its files copied, the old one gone, the new one named for it", async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual(expect.objectContaining({ moveId: MOVE, sourceInstanceId: INSTANCE, sourceName: "Widgets", to: "full", state: "making", sourceDeleted: null, cancellable: true }));
    // The same move again answers that move.
    const again = await start();
    expect(again.status).toBe(200);
    expect((await again.json() as CloudMoveRecord).moveId).toBe(MOVE);

    await drive("join");
    const made = providerCalls(harness, /POST .*\/instances$/);
    expect(made).toHaveLength(1);
    expect(made[0]!.body).toEqual(expect.objectContaining({
      type: "vm",
      // The ADE that knows a computer with nothing on it, installed before its first brain start.
      env: expect.objectContaining({ ADE_MIN_VERSION: "1.2.131", ADE_LAUNCH_ID: job().target_launch_id }),
      metadata: expect.objectContaining({ ade_moved_from: INSTANCE, ade_lane_id: "lane-1", ade_lane_name: "Fix login", ade_former_machine_keys: "mk_older,mk_source" }),
    }));
    expect(computer(harness, TARGET).moving_from).toBe(INSTANCE);
    expect(await record()).toEqual(expect.objectContaining({ state: "joining", targetInstanceId: TARGET }));

    await signIn();
    await drive("copy");
    // The chats were saved before the old computer's ADE was paused.
    const onSource = ran.filter((entry) => entry.id === INSTANCE).map((entry) => entry.command);
    const saved = onSource.findIndex((command) => command.includes("ade cloud prepare-stop"));
    expect(saved).toBeGreaterThan(-1);
    expect(onSource.findIndex((command) => command.includes('touch "$ADE_HOME/brain.paused"'))).toBeGreaterThan(saved);
    expect(await record()).toEqual(expect.objectContaining({ state: "copying", cancellable: false, saveState: "done" }));
    // Paused, the old computer checks in no more: the minute cron leaves both computers awake.
    clock += 11 * 60_000;
    await harness.tick();
    expect(providerCalls(harness, /POST .*\/sleep$/)).toHaveLength(0);

    shell.copy = "0";
    await drive("end");
    expect(await record()).toEqual(expect.objectContaining({
      state: "done", sourceDeleted: true, targetMachineKey: "mk_target", projects: [ROOT], message: "Moved Widgets to a full computer.",
    }));
    expect(onComputer(TARGET, `ade projects add '${ROOT}'`)).toHaveLength(1);
    expect(harness.net.instances.has(INSTANCE)).toBe(false);
    expect(computer(harness).deleted_at).not.toBeNull();
    // The old machine's row went with it; the new one carries the old name.
    expect(harness.rows("select machine_key, custom_name from machines where user_id = ?", OWNER)).toEqual([{ machine_key: "mk_target", custom_name: "Widgets" }]);
    expect(computer(harness, TARGET).name).toBe("Widgets");
    expect(providerCalls(harness, new RegExp(`PATCH .*/instances/${TARGET}$`)).some((call) => call.body?.name === "Widgets")).toBe(true);
    // The signed link to the old computer's files is never kept.
    expect(JSON.stringify(job())).not.toContain("secret-link");
    expect(harness.net.instances.has(TARGET)).toBe(true);
  });

  it.each<[string, () => Promise<void>, string, boolean]>([
    ["the new computer never signs in", async () => {
      clock += 47 * 60_000;
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }, "the new computer didn't sign in.", false],
    ["the old computer doesn't hand its files over", async () => {
      shell.serve = "";
      await signIn();
    }, "the old computer didn't start handing its files over.", true],
    ["the copy exits non-zero", async () => {
      await signIn();
      await drive("copy");
      shell.copy = "2";
    }, "copying the files failed (exit 2): curl: (22) The requested URL returned error: 502.", true],
    ["the copy runs past its 40 minutes", async () => {
      await signIn();
      await drive("copy");
      clock += 41 * 60_000;
    }, "copying the files took too long.", true],
  ])("%s: the old computer is as it was and the new one is deleted", async (_label, fail, why, paused) => {
    expect((await start()).status).toBe(201);
    await drive("join");
    await fail();
    await drive("end");

    expect(await record()).toEqual(expect.objectContaining({
      state: "failed",
      error: `DAEX couldn't move Widgets: ${why} Widgets is as it was, and the new computer was deleted.`,
      sourceDeleted: null,
    }));
    expect(harness.net.instances.has(TARGET)).toBe(false);
    expect(computer(harness, TARGET).deleted_at).not.toBeNull();
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(computer(harness).deleted_at).toBeNull();
    expect(sourceDeletes()).toHaveLength(0);
    // Paused, its ADE starts again; never paused, nothing is undone on it.
    expect(unpaused()).toBe(paused);
    // The computer is free for another move.
    expect((await start({ moveId: OTHER_MOVE })).status).toBe(201);
  });

  it.each<[string, "done" | "warning"]>([
    ["0", "done"],
    ["1", "warning"],
  ])("the copy waits for the chats' save started beside the making; one that exits %s ends as %s and the move goes on", async (code, saveState) => {
    shell.save = "";
    expect((await start()).status).toBe(201);
    await drive("join");
    await signIn();
    await drive("save");
    // Still saving, within its two minutes: the old computer's ADE keeps running.
    for (let i = 0; i < 3; i += 1) {
      clock += 5_000;
      await run();
    }
    expect(job().step).toBe("save");
    expect(await record()).toEqual(expect.objectContaining({ saveState: "running", copyStarted: false }));
    expect(onComputer(INSTANCE, 'touch "$ADE_HOME/brain.paused"')).toHaveLength(0);

    shell.save = code;
    await drive("copy");
    expect(await record()).toEqual(expect.objectContaining({ saveState, copyStarted: true }));
    expect(onComputer(INSTANCE, 'touch "$ADE_HOME/brain.paused"')).toHaveLength(1);
    expect(onComputer(INSTANCE, "ade cloud prepare-stop")).toHaveLength(1);
    shell.copy = "0";
    await drive("end");
    expect((await record()).state).toBe("done");
  });

  it("an old computer the provider won't delete is kept with its ADE running again, and the move ends on the new one", async () => {
    expect((await start()).status).toBe(201);
    await drive("join");
    await signIn();
    shell.copy = "0";
    for (let i = 0; i < 3; i += 1) {
      harness.net.once.push({ match: new RegExp(`DELETE .*/instances/${INSTANCE}$`), reply: harness.net.reply({ error: { code: "server_error", message: "boom" } }, 500) });
    }
    await drive("end");

    expect(await record()).toEqual(expect.objectContaining({
      state: "done",
      sourceDeleted: false,
      message: "Moved Widgets to a full computer. The old computer couldn't be deleted, so it's still there. Delete it from its card.",
    }));
    expect(sourceDeletes()).toHaveLength(3);
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(computer(harness).deleted_at).toBeNull();
    expect(unpaused()).toBe(true);
    expect(harness.net.instances.has(TARGET)).toBe(true);
    expect(computer(harness, TARGET).deleted_at).toBeNull();
  });

  it("a cancel before the copy undoes the move", async () => {
    expect((await start()).status).toBe(201);
    await drive("join");

    const cancelled = await harness.send(OWNER, "DELETE", `/cloud/moves/${MOVE}`);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual(expect.objectContaining({ state: "cancelled", message: "The move was cancelled. Widgets is as it was.", cancellable: false }));
    expect(harness.net.instances.has(TARGET)).toBe(false);
    expect(computer(harness, TARGET).deleted_at).not.toBeNull();
    expect(harness.row("select state from cloud_launches where launch_id = ?", job().target_launch_id).state).toBe("cancelled");
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(unpaused()).toBe(false);
    // Another account sees no such move.
    expect((await harness.send(OTHER, "DELETE", `/cloud/moves/${MOVE}`)).status).toBe(404);
  });

  it("once the copy started, a cancel is refused and the move goes on", async () => {
    expect((await start()).status).toBe(201);
    await drive("join");
    await signIn();
    await drive("copy");

    const refused = await harness.send(OWNER, "DELETE", `/cloud/moves/${MOVE}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: expect.objectContaining({ code: "move_started" }) });
    shell.copy = "0";
    await drive("end");
    expect((await record()).state).toBe("done");
  });

  // A message sent to the lane while its computer moves is kept once and sent by one computer:
  // the old one neither lists nor takes it while the move runs, and the new one only once it has the lane.
  it("a message sent during a move waits in the queue: a cancel gives it back to the old computer, and the new one gets it, once, when it has the lane", async () => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
    expect((await harness.send(OWNER, "PUT", "/cloud/chats/mk_source/c1/parts/1", {
      instanceId: INSTANCE, text: "{}\n", row: { lastSeq: 1, laneId: "lane-1", projectKey: "github.com/acme/widgets", provider: "claude", model: "claude-sonnet" },
    })).status).toBe(200);
    const send = async (messageId: string) => {
      const sent = await harness.send(OWNER, "POST", "/cloud/chats/mk_source/c1/messages", { messageId, text: "Fix the footer." });
      return [sent.status, ((await sent.json()) as { wake: unknown }).wake];
    };
    const listedFor = async (id: string) => ((await (await harness.send(OWNER, "GET", `/cloud/instances/${id}/messages`)).json()) as { messages: Array<{ messageId: string }> })
      .messages.map((message) => message.messageId);
    const claim = (id: string, messageId: string) => harness.send(OWNER, "POST", `/cloud/instances/${id}/messages/${messageId}/claim`, { claimId: "claim-aaaaaaaaaaaaaaaa" });
    const drains = (id: string) => onComputer(id, "ade cloud messages drain").length;

    // From the making on, a send is kept but held: nothing wakes the old computer or asks it, and it can't take the message.
    expect((await start({ moveId: OTHER_MOVE })).status).toBe(201);
    expect(await send("m1")).toEqual([201, { state: "moving" }]);
    expect(await listedFor(INSTANCE)).toEqual([]);
    expect((await claim(INSTANCE, "m1")).status).toBe(409);
    expect(drains(INSTANCE)).toBe(0);
    // A cancel leaves the lane on the old computer: the message is its own again, and it is asked to send it.
    expect((await harness.send(OWNER, "DELETE", `/cloud/moves/${OTHER_MOVE}`)).status).toBe(200);
    expect(await listedFor(INSTANCE)).toEqual(["m1"]);
    expect(drains(INSTANCE)).toBe(1);

    // The next move holds it again, and one sent while the files copy, until the new computer has the lane.
    clock += 1_000;
    expect((await start()).status).toBe(201);
    expect(await listedFor(INSTANCE)).toEqual([]);
    await drive("join");
    await signIn();
    await drive("copy");
    expect(await send("m2")).toEqual([201, { state: "moving" }]);
    expect([await listedFor(INSTANCE), await listedFor(TARGET)]).toEqual([[], []]);
    // Read as the old computer is deleted: the new one has the lane by then, both messages are its own, and it was asked to send them.
    let atSourceDelete: unknown = null;
    harness.net.after.push({ match: new RegExp(`DELETE .*/instances/${INSTANCE}$`), run: async () => { atSourceDelete = [await listedFor(TARGET), drains(TARGET)]; } });
    shell.copy = "0";
    await drive("end");
    expect(atSourceDelete).toEqual([["m1", "m2"], 1]);
    // The move's end hands over again for one sent in between: each is still there once, and the new computer takes it.
    expect(await listedFor(TARGET)).toEqual(["m1", "m2"]);
    expect((await claim(TARGET, "m1")).status).toBe(200);
  });

  it("a step that dies after the provider made the new computer runs again and adopts it, never making a second one", async () => {
    // The provider made it, and the Worker stopped before it read the answer.
    harness.net.after.push({ match: /POST .*\/instances$/, run: () => { throw new Error("the Worker stopped"); } });
    expect((await start()).status).toBe(201);
    clock += 1_000;
    await run();
    expect(job()).toEqual(expect.objectContaining({ step: "make", attempts: 1, target_instance_id: null }));
    // A runner that died holding the job keeps the next one out until its lease ends.
    harness.exec("update cloud_jobs set lease_id = 'dead', lease_until = ?, next_at = ? where job_id = ?", clock + 5 * 60_000, clock, MOVE);
    clock += 60_000;
    await run();
    expect(job()).toEqual(expect.objectContaining({ step: "make", lease_id: "dead" }));

    clock += 5 * 60_000;
    await drive("join");
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(1);
    expect(await record()).toEqual(expect.objectContaining({ state: "joining", targetInstanceId: TARGET }));
  });

  it.each<[string, () => void, Row, number, string]>([
    ["the same kind", () => undefined, { to: "standard" }, 409, "already_that_kind"],
    ["an agent", () => undefined, { origin: "agent" }, 403, "person_only"],
    ["no hours left", () => harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER), {}, 402, "out_of_hours"],
    ["a disk past the new size", () => harness.exec("update cloud_computers set disk_gb = 60 where instance_id = ?", INSTANCE), { sizeId: "large" }, 403, "disk_limit"],
    ["a computer still being set up", () => harness.insert("cloud_launches", {
      launch_id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f", user_id: OWNER, state: "joining", kind: "lane", instance_id: INSTANCE, created_at: NOW, updated_at: NOW, expires_at: NOW + DAY,
    }), {}, 409, "computer_busy"],
    ["moves turned off on the server", () => harness.exec("delete from cloud_settings where key = ?", SETTING), {}, 409, "server_move_unavailable"],
  ])("a move asked with %s is refused and makes nothing", async (_label, setUp, body, status, code) => {
    setUp();
    const refused = await start(body);
    expect(refused.status).toBe(status);
    expect(await refused.json()).toEqual({ error: expect.objectContaining({ code }) });
    expect(harness.rows("select job_id from cloud_jobs")).toEqual([]);
    await run();
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(0);
  });

  it("a second move of a computer answers the one already running", async () => {
    expect((await start()).status).toBe(201);
    const second = await start({ moveId: OTHER_MOVE });
    expect(second.status).toBe(200);
    expect((await second.json() as CloudMoveRecord).moveId).toBe(MOVE);
    expect(harness.rows("select job_id from cloud_jobs")).toEqual([{ job_id: MOVE }]);
    const listed = await (await harness.send(OWNER, "GET", "/cloud/moves")).json() as { moves: CloudMoveRecord[] };
    expect(listed.moves.map((move) => move.moveId)).toEqual([MOVE]);
    expect((await (await harness.send(OTHER, "GET", "/cloud/moves")).json() as { moves: unknown[] }).moves).toEqual([]);
  });

  it("a machine launch makes a computer that only signs in, refused while the setting is off and for an agent", async () => {
    const LAUNCH = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
    harness.exec("delete from cloud_settings where key = ?", SETTING);
    const off = await harness.send(OWNER, "POST", "/cloud/launches", { launchId: LAUNCH, kind: "machine" });
    expect(off.status).toBe(409);
    expect(await off.json()).toEqual({ error: expect.objectContaining({ code: "machine_launch_unavailable" }) });
    harness.insert("cloud_settings", { key: SETTING, value: "1.2.131", updated_at: NOW });
    expect((await harness.send(OWNER, "POST", "/cloud/launches", { launchId: LAUNCH, kind: "machine", madeBy: { kind: "agent", agent: "chat" } })).status).toBe(403);
    expect(providerCalls(harness, /POST .*\/instances$/)).toHaveLength(0);

    const made = await harness.send(OWNER, "POST", "/cloud/launches", { launchId: LAUNCH, kind: "machine", name: "Scratch" });
    expect(made.status).toBe(201);
    expect(await made.json()).toEqual(expect.objectContaining({
      kind: "machine", instanceId: TARGET, request: null, machine: { type: "default", name: "Scratch", movedFrom: null },
    }));
    const create = providerCalls(harness, /POST .*\/instances$/);
    expect(create).toHaveLength(1);
    expect(create[0]!.body!.env).toEqual(expect.objectContaining({ ADE_MIN_VERSION: "1.2.131", ADE_LAUNCH_ID: LAUNCH }));
    // An older app reads each listed launch as a chat or a lane: this one is never listed.
    expect((await (await harness.send(OWNER, "GET", "/cloud/launches?active=1")).json() as { launches: unknown[] }).launches).toEqual([]);
    // The same start again is the same launch.
    expect((await harness.send(OWNER, "POST", "/cloud/launches", { launchId: LAUNCH, kind: "machine", name: "Scratch" })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${LAUNCH}/stages`, { state: "done" })).status).toBe(200);
    expect((await (await harness.send(OWNER, "GET", `/cloud/launches/${LAUNCH}`)).json() as { state: string }).state).toBe("done");
  });
});

describe("ADE Cloud server copies", () => {
  const COPY = "8b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  const OTHER_COPY = "9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
  const TARGET = "copied123456";
  const USER_CODE = "BCDF-2345";
  const SETTING = MACHINE_LAUNCH_MIN_VERSION_SETTING;
  /** What the fork's shell prints for the hand-over. */
  let shell: { hand: string };
  let ran: Array<{ id: string; command: string }>;

  beforeEach(() => {
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.env.CLERK_SECRET_KEY = "sk_test";
    // A copy is a second computer: a plan with room for it.
    seedAccount(harness, OWNER, { plan: "paid", included_milli: 500_000 });
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.insert("cloud_settings", { key: SETTING, value: "1.2.131", updated_at: NOW });
    seedComputer(harness, { name: "Widgets", machine_key: "mk_source", lane_id: "lane-1", lane_name: "Fix login", ade_version: "1.2.131" });
    // What a moved, launched computer carries: none of its own names may reach the copy.
    provide(harness, INSTANCE, "running", {
      ade_machine_key: "mk_source", ade_lane_id: "lane-1", ade_lane_name: "Fix login", ade_launch_id: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", ade_moved_from: "older1234567", ade_former_machine_keys: "mk_older",
    });
    harness.insert("machines", { user_id: OWNER, machine_key: "mk_source", name: "Widgets", created_at: NOW });
    harness.insert("device_authorizations", {
      device_code: `device-${USER_CODE}`, user_code: USER_CODE, device_secret_hash: "hash", status: "pending", poll_interval_seconds: 5, created_at: NOW, expires_at: NOW + 60 * 60_000,
    });
    shell = { hand: "handed\n" };
    ran = [];
    harness.net.hooks.exec = (id, command) => {
      ran.push({ id, command });
      if (command.includes("launch-join.json")) return { exit_code: 0, stdout: shell.hand };
      return null;
    };
  });

  const run = () => runCloudMoves(harness.env, {
    provider: createCloudProvider("provider-key"),
    createComputer: (userId, provider, extras) => createComputer(harness.env, userId, provider, extras, { now: clock, waitUntil: undefined }),
    forkComputer: (source, provider, extras) => forkComputer(harness.env, source, provider, extras, { now: clock, waitUntil: undefined }),
  });
  const job = (copyId = COPY) => harness.row("select * from cloud_jobs where job_id = ?", copyId);
  const launch = () => harness.row("select * from cloud_launches where launch_id = ?", job().target_launch_id);
  /** The minute cron, tick after tick, until the copy reaches `step`. */
  const drive = async (step: string) => {
    for (let tick = 0; tick < 200 && job().step !== step; tick += 1) {
      clock += 16_000;
      await run();
    }
    expect(job().step).toBe(step);
  };
  const start = (body: Row = {}) => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/copy`, { copyId: COPY, ...body });
  const record = async (copyId = COPY) => await (await harness.send(OWNER, "GET", `/cloud/copies/${copyId}`)).json() as CloudCopyRecord;
  const onComputer = (id: string, text: string) => ran.filter((entry) => entry.id === id && entry.command.includes(text));
  /** Each hand-over the fork got, read as its brain reads the file. */
  const handed = () => onComputer(TARGET, "launch-join.json").map((entry) => {
    const encoded = /printf %s '([A-Za-z0-9+/=]+)' \| base64 -d/.exec(entry.command)?.[1] ?? "";
    return JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as { launchId: string; join: string };
  });
  const join = (nonce: string, instanceId = TARGET, body: Row = { userCode: USER_CODE }) => handleCloudRequest(new Request(`https://directory.test/cloud/launches/${job().target_launch_id as string}/join`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ade-instance": instanceId },
    body: JSON.stringify({ nonce, ...body }),
  }), harness.env);
  /** The fork's brain once signed in: it registers, names its machine, then reports its launch done. */
  const signedIn = async () => {
    harness.insert("machines", { user_id: OWNER, machine_key: "mk_copy", name: "ade-box", created_at: clock });
    expect((await harness.send(OWNER, "PUT", `/cloud/instances/${TARGET}/metadata`, { metadata: { ade_machine_key: "mk_copy" } })).status).toBe(200);
    expect((await harness.send(OWNER, "PUT", `/cloud/launches/${job().target_launch_id as string}/stages`, { state: "done" })).status).toBe(200);
  };
  const held = () => onComputer(INSTANCE, '"reason":"copy"').length;
  const released = () => onComputer(INSTANCE, 'rm -f "$ADE_HOME/cloud/holds/copy.json"').length;

  it("copies a computer: one fork with its files, signed in with a one-time code, named, the original untouched", async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual(expect.objectContaining({
      copyId: COPY, sourceInstanceId: INSTANCE, sourceName: "Widgets", name: "Widgets copy", state: "copying", targetInstanceId: null, cancellable: true,
    }));
    // The same copy again answers that copy.
    const again = await start();
    expect(again.status).toBe(200);
    expect((await again.json() as CloudCopyRecord).copyId).toBe(COPY);

    await drive("join");
    const forks = providerCalls(harness, /POST .*\/instances\/abcde12345\/fork$/);
    expect(forks).toHaveLength(1);
    const metadata = forks[0]!.body!.metadata as Record<string, string>;
    expect(metadata).toEqual(expect.objectContaining({ ade_copied_from: INSTANCE, ade_lane_id: "lane-1", ade_launch_id: job().target_launch_id, ade_request_id: job().target_launch_id }));
    for (const key of ["ade_machine_key", "ade_former_machine_keys", "ade_moved_from", "ade_made_by_agent"]) expect(metadata).not.toHaveProperty(key);
    expect(launch()).toEqual(expect.objectContaining({ kind: "machine", state: "joining", instance_id: TARGET }));
    // The running original was held awake for the fork, and let go once the fork ran.
    expect([held(), released()]).toEqual([1, 1]);
    expect(job().source_instance_id).toBeNull();
    expect(await record()).toEqual(expect.objectContaining({ state: "joining", targetInstanceId: TARGET, sourceInstanceId: INSTANCE }));

    // The fork got its launch and code once; the code signs in only the launch's account, on the fork.
    const [hand] = handed();
    expect(handed()).toHaveLength(1);
    expect(hand!.launchId).toBe(job().target_launch_id);
    expect(onComputer(TARGET, 'pkill -f "serve --socket $ADE_HOME/sock/ade.sock"')).toHaveLength(1);
    const joined = await join(hand!.join);
    expect(joined.status).toBe(200);
    expect((await joined.json() as { url: string }).url).toContain(`ticket=t_${OWNER}`);
    // The code is never kept: only its hash, in the launch.
    expect(JSON.stringify([job(), launch()])).not.toContain(hand!.join);

    await signedIn();
    await drive("end");
    expect(await record()).toEqual(expect.objectContaining({
      state: "done", targetMachineKey: "mk_copy", cancellable: false, message: "Copied Widgets into Widgets copy.",
    }));
    expect(harness.row("select custom_name from machines where machine_key = 'mk_copy'").custom_name).toBe("Widgets copy");
    expect(computer(harness, TARGET).name).toBe("Widgets copy");
    // The original is as it was.
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(computer(harness).deleted_at).toBeNull();
    expect(providerCalls(harness, /DELETE .*\/instances\//)).toHaveLength(0);
    // Its copy answers no more cancels.
    const late = await harness.send(OWNER, "DELETE", `/cloud/copies/${COPY}`);
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: expect.objectContaining({ code: "copy_signed_in" }) });
  });

  it.each<[string, (code: string) => Promise<Response>, number, string]>([
    ["from another computer", (code) => join(code, "otherbox1234"), 403, "join_refused"],
    ["past its 30 minutes", (code) => { clock += 31 * 60_000; return join(code); }, 410, "join_expired"],
    ["again once its sign-in was approved", async (code) => {
      expect((await join(code)).status).toBe(200);
      harness.exec("update device_authorizations set status = 'approved' where user_code = ?", USER_CODE);
      return join(code, TARGET, { userCode: "GHJK-6789" });
    }, 409, "join_used"],
  ])("the copy's join code used %s is refused", async (_label, attempt, status, code) => {
    expect((await start()).status).toBe(201);
    await drive("join");

    const refused = await attempt(handed()[0]!.join);
    expect(refused.status).toBe(status);
    expect(await refused.json()).toEqual({ error: expect.objectContaining({ code }) });
  });

  it.each<[string, () => Promise<void>, string]>([
    ["the fork never runs", async () => {
      harness.net.after.push({ match: /\/fork$/, run: () => { harness.net.instances.get(TARGET)!.status = "creating"; } });
      await drive("boot");
      clock += 16 * 60_000;
    }, "DAEX Cloud didn't finish making the copy in time."],
    ["the fork fails", async () => {
      harness.net.after.push({ match: /\/fork$/, run: () => { harness.net.instances.get(TARGET)!.status = "failed"; } });
    }, "DAEX Cloud couldn't make the copy."],
    ["the fork never takes its sign-in", async () => {
      shell.hand = "";
    }, "the copy didn't take its sign-in."],
    ["the copy never signs in", async () => {
      await drive("join");
      clock += 46 * 60_000;
    }, "the copy didn't sign in in time."],
    ["the launcher ends the unjoined copy", async () => {
      await drive("join");
      clock += 46 * 60_000;
      await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
    }, "the copy didn't sign in."],
  ])("%s: the copy is deleted and the original is as it was", async (_label, fail, why) => {
    expect((await start()).status).toBe(201);
    await fail();
    await drive("end");

    expect(await record()).toEqual(expect.objectContaining({
      state: "failed", error: `DAEX couldn't copy Widgets: ${why} Widgets is as it was, and the copy was deleted.`,
    }));
    expect(harness.net.instances.has(TARGET)).toBe(false);
    expect(computer(harness, TARGET).deleted_at).not.toBeNull();
    expect(["cancelled", "failed"]).toContain(launch().state);
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(computer(harness).deleted_at).toBeNull();
    expect(released()).toBeGreaterThanOrEqual(1);
    // The original is free for another copy.
    expect((await start({ copyId: OTHER_COPY })).status).toBe(201);
  });

  it("a fork whose brain lost its code before it joined is handed the same code again, at most three times", async () => {
    expect((await start()).status).toBe(201);
    await drive("join");
    const window = launch().join_expires_at;
    // Each tick past four minutes with the code unused hands it again, until the third.
    for (const count of [2, 3, 3]) {
      clock += 5 * 60_000;
      await run();
      expect(handed()).toHaveLength(count);
    }
    const hands = handed();
    expect(new Set(hands.map((hand) => hand.join)).size).toBe(1);
    // The window is the first hand's 30 minutes, never pushed on by a later hand.
    expect(launch().join_expires_at).toBe(window);
    expect((await join(hands[0]!.join)).status).toBe(200);
  });

  it.each<[string, boolean, number]>([
    ["nobody approved its sign-in: it is handed the code again", false, 2],
    ["its sign-in was approved: the code is spent, never handed again", true, 1],
  ])("a fork whose brain used its code and stopped before it signed in, when %s", async (_label, approved, hands) => {
    expect((await start()).status).toBe(201);
    await drive("join");
    // The code is used late in its hand's first minutes.
    clock += 3 * 60_000;
    expect((await join(handed()[0]!.join)).status).toBe(200);
    if (approved) harness.exec("update device_authorizations set status = 'approved' where user_code = ?", USER_CODE);
    // Handed long ago, but claimed a moment ago: still signing in, left alone.
    clock += 2 * 60_000;
    await run();
    expect(handed()).toHaveLength(1);

    clock += 5 * 60_000;
    await run();
    expect(handed()).toHaveLength(hands);
  });

  it("a cancel before the copy signs in deletes the fork and closes its sign-in", async () => {
    expect((await start()).status).toBe(201);
    await drive("join");
    const code = handed()[0]!.join;

    const cancelled = await harness.send(OWNER, "DELETE", `/cloud/copies/${COPY}`);
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual(expect.objectContaining({ state: "cancelled", message: "The copy was cancelled. Widgets is as it was.", cancellable: false }));
    expect(harness.net.instances.has(TARGET)).toBe(false);
    expect(computer(harness, TARGET).deleted_at).not.toBeNull();
    expect(launch().state).toBe("cancelled");
    expect((await join(code)).status).toBe(409);
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    // Another account sees no such copy.
    expect((await harness.send(OTHER, "DELETE", `/cloud/copies/${COPY}`)).status).toBe(404);
    expect((await harness.send(OTHER, "GET", `/cloud/copies/${COPY}`)).status).toBe(404);
  });

  it.each<[string, () => Promise<void>, Partial<CloudCopyRecord>]>([
    ["a cancel after it signed in, before the job read it", async () => {
      await signedIn();
      const late = await harness.send(OWNER, "DELETE", `/cloud/copies/${COPY}`);
      expect(late.status).toBe(409);
      expect(await late.json()).toEqual({ error: expect.objectContaining({ code: "copy_signed_in" }) });
      expect((await record()).cancellable).toBe(false);
    }, { state: "done", message: "Copied Widgets into Widgets copy.", targetMachineKey: "mk_copy" }],
    ["a cancel asked as it signed in", async () => {
      harness.exec("update cloud_jobs set cancel_requested_at = ? where job_id = ?", clock, COPY);
      await signedIn();
    }, { state: "done", message: "Widgets copy had already signed in, so the copy wasn't cancelled. Delete it from its card if you don't want it.", targetMachineKey: "mk_copy" }],
    ["a failure after it signed in", async () => {
      // Signed in with no machine key on its row yet, and ADE Cloud can't read the copy to find it.
      expect((await harness.send(OWNER, "PUT", `/cloud/launches/${job().target_launch_id as string}/stages`, { state: "done" })).status).toBe(200);
      for (let attempt = 0; attempt < 5; attempt += 1) harness.net.once.push({ match: /GET .*\/instances\/copied123456$/, reply: new Error("the provider is down") });
    }, { state: "failed", error: "DAEX couldn't finish copying Widgets: could not reach DAEX Cloud. Try again. Widgets copy had already signed in, so DAEX kept it. Widgets is as it was." }],
  ])("%s: the copy is kept, never deleted", async (_label, act, expected) => {
    expect((await start()).status).toBe(201);
    await drive("join");
    await act();
    await drive("end");

    expect(await record()).toEqual(expect.objectContaining(expected));
    expect(launch().state).toBe("done");
    expect(harness.net.instances.has(TARGET)).toBe(true);
    expect(computer(harness, TARGET).deleted_at).toBeNull();
    expect(providerCalls(harness, /DELETE .*\/instances\//)).toHaveLength(0);
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
  });

  it("a step that dies after the provider made the fork runs again and adopts it, never making a second one", async () => {
    // The provider made it, and the Worker stopped before it read the answer.
    harness.net.after.push({ match: /\/fork$/, run: () => { throw new Error("the Worker stopped"); } });
    expect((await start()).status).toBe(201);
    clock += 1_000;
    await run();
    expect(job()).toEqual(expect.objectContaining({ step: "fork", attempts: 1, target_instance_id: null }));

    await drive("join");
    expect(providerCalls(harness, /\/fork$/)).toHaveLength(1);
    expect(await record()).toEqual(expect.objectContaining({ state: "joining", targetInstanceId: TARGET }));
    expect(launch().instance_id).toBe(TARGET);
    expect(handed()).toHaveLength(1);
  });

  it("an agent's copy is the agent's, and each account lists only its own copies", async () => {
    expect((await start({ origin: "agent", madeByChat: "chat-1", name: "Scratch", sizeId: "medium" })).status).toBe(201);
    await drive("join");
    const fork = providerCalls(harness, /\/fork$/)[0]!.body!;
    expect(fork.metadata).toEqual(expect.objectContaining({ ade_made_by_agent: "chat", ade_made_by_chat: "chat-1" }));
    expect(fork).toEqual(expect.objectContaining({ name: "Scratch", resources: expect.objectContaining({ cpu: 4, memory: 8 }) }));
    expect(await record()).toEqual(expect.objectContaining({ name: "Scratch", sizeId: "medium" }));

    const listed = await (await harness.send(OWNER, "GET", "/cloud/copies")).json() as { copies: CloudCopyRecord[] };
    expect(listed.copies.map((copy) => copy.copyId)).toEqual([COPY]);
    expect((await (await harness.send(OTHER, "GET", "/cloud/copies")).json() as { copies: unknown[] }).copies).toEqual([]);
  });

  it.each<[string, () => void, Row, number, string]>([
    ["the other kind's size", () => undefined, { sizeId: "large" }, 400, "bad_request"],
    // Small uses no hours, so only a size that does is refused.
    ["no hours left, at a size that uses them", () => harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER), { sizeId: "medium" }, 402, "out_of_hours"],
    ["a computer on an older ADE", () => harness.exec("update cloud_computers set ade_version = '1.2.130' where instance_id = ?", INSTANCE), {}, 409, "copy_needs_update"],
    ["copies turned off on the server", () => harness.exec("delete from cloud_settings where key = ?", SETTING), {}, 409, "server_copy_unavailable"],
    ["a computer another job is changing", () => harness.insert("cloud_jobs", {
      job_id: OTHER_COPY, kind: "move", user_id: OWNER, source_instance_id: INSTANCE, state: "copying", step: "copy", next_at: clock + HOUR, created_at: NOW, updated_at: NOW, expires_at: NOW + DAY,
    }), {}, 409, "computer_busy"],
    ["an origin ADE doesn't know", () => undefined, { origin: "robot" }, 400, "bad_request"],
  ])("a copy asked with %s is refused and makes nothing", async (_label, setUp, body, status, code) => {
    setUp();
    const refused = await start(body);
    expect(refused.status).toBe(status);
    expect(await refused.json()).toEqual({ error: expect.objectContaining({ code }) });
    expect(harness.rows("select job_id from cloud_jobs where kind = 'copy'")).toEqual([]);
    await run();
    expect(providerCalls(harness, /\/fork$/)).toHaveLength(0);
    // Another account's computer doesn't exist for it.
    expect((await harness.send(OTHER, "POST", `/cloud/instances/${INSTANCE}/copy`, { copyId: COPY })).status).toBe(404);
  });
});

describe("ADE Cloud server frees (the computer deleted, its lane kept)", () => {
  const FREE = "8b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  const lane = (state: string, extra: Row = {}) => ({ laneId: "lane-1", laneName: "Fix login", branchRef: "ade/fix-login", primary: false, state, ...extra });
  /** What the computer's shell prints for the free's commands. */
  let shell: { keepAwake: string; push: string; check: string };
  let ran: string[];

  beforeEach(() => {
    seedAccount(harness, OWNER);
    seedComputer(harness, { name: "Widgets", machine_key: "mk_source", lane_id: "lane-1", lane_name: "Fix login" });
    provide(harness, INSTANCE, "running", { ade_machine_key: "mk_source", ade_lane_id: "lane-1", ade_lane_name: "Fix login" });
    shell = {
      keepAwake: JSON.stringify({ busy: false, reasons: [] }),
      push: JSON.stringify({ pushed: 1, failed: 0, skipped: 0, lanes: [lane("pushed")] }),
      check: JSON.stringify({ pushed: 0, failed: 0, skipped: 0, lanes: [lane("clean")] }),
    };
    ran = [];
    harness.net.hooks.exec = (_id, command) => {
      ran.push(command);
      if (command.includes("keep-awake.json")) return { exit_code: 0, stdout: shell.keepAwake };
      if (command.includes("ade cloud push-work")) return { exit_code: 0, stdout: shell.push };
      if (command.includes("ade cloud work-state")) return { exit_code: 0, stdout: shell.check };
      return null;
    };
  });

  const run = () => runCloudMoves(harness.env, {
    provider: createCloudProvider("provider-key"),
    createComputer: (userId, provider, extras) => createComputer(harness.env, userId, provider, extras, { now: clock, waitUntil: undefined }),
  });
  const job = () => harness.row("select * from cloud_jobs where job_id = ?", FREE);
  const drive = async () => {
    for (let tick = 0; tick < 50 && job().step !== "end"; tick += 1) {
      clock += 16_000;
      await run();
    }
    expect(job().step).toBe("end");
  };
  const start = () => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/free`, { freeId: FREE });
  const record = async () => await (await harness.send(OWNER, "GET", `/cloud/frees/${FREE}`)).json() as CloudFreeRecord;
  const keptLanes = async () => ((await (await harness.send(OWNER, "GET", "/cloud/lanes/without-computer")).json()) as { lanes?: Array<{ laneId: string; branchRef: string | null }> }).lanes ?? [];

  it("pushes the work, checks it again, then deletes the computer and keeps its lane on the pushed branch", async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expect(await started.json()).toEqual(expect.objectContaining({ freeId: FREE, instanceId: INSTANCE, laneId: "lane-1", state: "checking", cancellable: true }));
    // The same id again answers the same free.
    expect((await start()).status).toBe(200);
    await drive();

    expect(await record()).toEqual(expect.objectContaining({ state: "done", laneKept: true, branchRef: "ade/fix-login", error: null }));
    // Nothing deleted before the push and the check after it.
    const push = ran.findIndex((command) => command.includes("ade cloud push-work"));
    const check = ran.findIndex((command) => command.includes("ade cloud work-state"));
    expect(push).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(push);
    expect(harness.net.instances.has(INSTANCE)).toBe(false);
    expect(computer(harness).deleted_at).not.toBeNull();
    expect(await keptLanes()).toEqual([expect.objectContaining({ laneId: "lane-1", branchRef: "ade/fix-login" })]);
  });

  it("deleting the kept lane deletes its chats under every computer they were filed under, and no other lane's", async () => {
    harness.env.CLOUD_CHATS = memoryBucket();
    expect((await start()).status).toBe(201);
    await drive();
    const chat = (machineKey: string, chatId: string, laneId: string) => harness.exec(
      "insert into cloud_chat_copies (user_id, machine_key, chat_id, lane_id, r2_key, updated_at) values (?, ?, ?, ?, ?, ?)",
      OWNER, machineKey, chatId, laneId, `chats/${OWNER}/${machineKey}/${chatId}`, clock,
    );
    // Its own computer's key, and a key from before a move that no client listed.
    chat("mk_source", "c1", "lane-1");
    chat("mk_before_move", "c2", "lane-1");
    chat("mk_before_move", "c3", "lane-2");
    // An older computer of the lane left only its saved @ menu; another lane's computer keeps its own.
    seedComputer(harness, { instance_id: "oldbox1234", machine_key: "mk_old", lane_id: "lane-1", deleted_at: clock });
    for (const machineKey of ["mk_old", "mk_other"]) {
      harness.exec(
        "insert into cloud_mention_snapshots (user_id, machine_key, project_key, instance_id, sealed, saved_at, updated_at) values (?, ?, 'github.com/acme/web', null, 'sealed', ?, ?)",
        OWNER, machineKey, clock, clock,
      );
    }
    expect((await harness.send(OWNER, "DELETE", "/cloud/lanes/without-computer/lane-1")).status).toBe(200);
    expect(await keptLanes()).toEqual([]);
    expect(harness.rows("select chat_id from cloud_chat_copies where user_id = ? order by chat_id", OWNER)).toEqual([{ chat_id: "c3" }]);
    expect(harness.rows("select machine_key from cloud_mention_snapshots")).toEqual([{ machine_key: "mk_other" }]);
  });

  it("a watched free goes on with each read of its record, with no cron", async () => {
    const pending: Array<Promise<unknown>> = [];
    const waitUntil = (promise: Promise<unknown>) => { pending.push(promise); };
    const watch = (method: string, url: string, body?: Row) => handleCloudRequest(new Request(`https://directory.test${url}`, {
      method,
      headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }), harness.env, waitUntil);
    expect((await watch("POST", `/cloud/instances/${INSTANCE}/free`, { freeId: FREE })).status).toBe(201);
    for (let read = 0; read < 10 && job().step !== "end"; read += 1) {
      await Promise.all(pending.splice(0));
      clock += 2_000;
      expect((await watch("GET", `/cloud/frees/${FREE}`)).status).toBe(200);
    }
    await Promise.all(pending.splice(0));
    expect(await record()).toEqual(expect.objectContaining({ state: "done", laneKept: true }));
    expect(harness.net.instances.has(INSTANCE)).toBe(false);
  });

  // The computer writes the file once a minute: right after a turn ended it still says busy; right after a start there is none yet.
  it.each<[string, (startedAt: number) => string]>([
    ["a busy file from before the free: a turn that just ended", (startedAt) => JSON.stringify({ busy: true, reasons: ["terminal"], updatedAt: startedAt - 30_000 })],
    ["no file yet: a computer that just started", () => ""],
  ])("reads %s again, and frees at the computer's next check", async (_label, early) => {
    let reads = 0;
    const exec = harness.net.hooks.exec!;
    harness.net.hooks.exec = (id, command) => {
      if (!command.includes("keep-awake.json")) return exec(id, command);
      reads += 1;
      const startedAt = Number(job().created_at);
      return { exit_code: 0, stdout: reads <= 2 ? early(startedAt) : JSON.stringify({ busy: false, reasons: [], updatedAt: startedAt + 60_000 }) };
    };
    expect((await start()).status).toBe(201);
    await drive();
    expect(reads).toBeGreaterThan(2);
    expect(await record()).toEqual(expect.objectContaining({ state: "done", laneKept: true }));
    expect(harness.net.instances.has(INSTANCE)).toBe(false);
  });

  it.each([
    { name: "wakes a resting computer to push its work", held: false },
    // A move from its saved copy claimed the delete after this free started: a wake now would put work after that save.
    { name: "never wakes a resting computer a delete holds", held: true },
  ])("$name", async ({ held }) => {
    harness.net.instances.get(INSTANCE)!.status = "sleeping";
    harness.exec("update cloud_computers set status = 'sleeping' where instance_id = ?", INSTANCE);
    expect((await start()).status).toBe(201);
    if (held) harness.exec("update cloud_computers set idle_deleting_at = ? where instance_id = ?", clock, INSTANCE);
    await drive();
    expect(providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/start$`)).length > 0).toBe(!held);
    expect(await record()).toEqual(expect.objectContaining(held ? { state: "failed", laneKept: null } : { state: "done", laneKept: true }));
  });

  it.each([
    { rested: "sleeping", woke: "wake", back: "sleep" },
    { rested: "stopped", woke: "start", back: "stop" },
  ])("a free that woke a $rested computer and then fails puts it back $rested, and its delete needs nothing from the computer", async ({ rested, woke, back }) => {
    harness.net.instances.get(INSTANCE)!.status = rested;
    harness.exec("update cloud_computers set status = ? where instance_id = ?", rested, INSTANCE);
    // What runs on it never reads: the free fails after its re-reads, with the computer awake.
    shell.keepAwake = "";
    expect((await start()).status).toBe(201);
    await drive();
    expect(await record()).toEqual(expect.objectContaining({ state: "failed", error: "DAEX couldn't tell whether the agent is still working, so the computer stays. Try again in a moment." }));
    expect(providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/${back}$`))).toHaveLength(1);
    expect([harness.net.instances.get(INSTANCE)!.status, computer(harness).status, computer(harness).awake_since]).toEqual([rested, rested, null]);
    expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? order by id", INSTANCE)).toEqual([
      { action: woke, reason: "free" },
      { action: back, reason: "free_undone" },
    ]);
    // The person's delete of the resting computer: no wake, no command on it.
    const commands = ran.length;
    expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${INSTANCE}`)).status).toBe(200);
    expect([ran.length, providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/start$`))]).toEqual([commands, [expect.anything()]]);
    expect(computer(harness).deleted_at).not.toBeNull();
  });

  // Someone started to use the computer between the free's wake and its failure: the put-back would end that work.
  it.each<[string, () => void, boolean?]>([
    ["its brain reported real work on it", () => harness.exec("update cloud_computers set last_active_at = ? where instance_id = ?", clock, INSTANCE)],
    ["a person sent a message on it", () => harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "turn-1", kind: "sent", instance_id: INSTANCE, at: clock })],
    // A refused message's row (`ref:`) and a released first message's (`rel:`) are no person's counted message: it goes back to rest.
    ["only rows that are no counted message were written", () => {
      for (const turnId of ["ref:m-1", "rel:first-1"]) harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: turnId, kind: "sent", instance_id: INSTANCE, at: clock });
    }, false],
  ])("a free that woke a computer and then fails leaves it awake when %s since the wake", async (_name, use, awake = true) => {
    harness.net.instances.get(INSTANCE)!.status = "sleeping";
    harness.exec("update cloud_computers set status = 'sleeping' where instance_id = ?", INSTANCE);
    shell.keepAwake = "";
    const read = harness.net.hooks.exec!;
    let used = false;
    harness.net.hooks.exec = (id, command) => {
      if (!used && command.includes("keep-awake.json")) {
        used = true;
        use();
      }
      return read(id, command);
    };
    expect((await start()).status).toBe(201);
    await drive();
    expect(await record()).toEqual(expect.objectContaining({ state: "failed" }));
    expect([computer(harness).status, providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/sleep$`)).length]).toEqual(awake ? ["running", 0] : ["sleeping", 1]);
    expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? order by id", INSTANCE))
      .toEqual([{ action: "wake", reason: "free" }, ...(awake ? [] : [{ action: "sleep", reason: "free_undone" }])]);
  });

  it("a free whose check finds the agent working leaves the computer it woke awake for it", async () => {
    harness.net.instances.get(INSTANCE)!.status = "sleeping";
    harness.exec("update cloud_computers set status = 'sleeping' where instance_id = ?", INSTANCE);
    shell.keepAwake = JSON.stringify({ busy: true, reasons: ["chat"], updatedAt: clock + DAY });
    expect((await start()).status).toBe(201);
    await drive();
    expect(await record()).toEqual(expect.objectContaining({ state: "failed", error: "The agent is still working. Stop it or wait, then free the computer." }));
    expect([computer(harness).status, providerCalls(harness, new RegExp(`POST .*/instances/${INSTANCE}/sleep$`))]).toEqual(["running", []]);
  });

  it.each<[string, () => void, string]>([
    ["only the lane's setup is running (a launch waiting for a provider sign-in)", () => {
      shell.keepAwake = JSON.stringify({ busy: true, reasons: ["setup", "in_use"] });
    }, "This lane is still being set up. Finish signing in, or cancel the setup, then free the computer."],
    ["an agent is working", () => {
      shell.keepAwake = JSON.stringify({ busy: true, reasons: ["chat", "setup"] });
    }, "The agent is still working. Stop it or wait, then free the computer."],
    ["what is running can't be read", () => {
      shell.keepAwake = "";
    }, "DAEX couldn't tell whether the agent is still working, so the computer stays. Try again in a moment."],
    ["a lane's work couldn't be pushed", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 1, skipped: 0, lanes: [lane("failed", { dirty: true, ahead: 0 })] });
    }, "DAEX couldn't push the work in (Fix login) to GitHub, so the computer stays. Open it, push or discard that work, then try again."],
    ["the main checkout couldn't be read in time (a cold git status on a big repository)", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 1, skipped: 0, lanes: [
        lane("clean", { dirty: false, ahead: 0 }),
        lane("failed", { laneId: "main", laneName: "Primary", branchRef: "main", primary: true, dirty: false, ahead: 0 }),
      ] });
    }, "DAEX couldn't read the work in (main checkout), so nothing was deleted. Try again in a minute; if it fails again, open that lane to see why."],
    ["GitHub refused the computer's fetch (the repository moved, or GitHub access can't reach it)", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 2, skipped: 0, lanes: [
        lane("failed", { dirty: false, ahead: 0, reason: "github_refused" }),
        lane("failed", { laneId: "main", laneName: "Primary", branchRef: "main", primary: true, dirty: false, ahead: 0, reason: "github_refused" }),
      ] });
    }, "GitHub refused this computer access to the lane's repository, so nothing was deleted. The repository may have moved, or your GitHub connection (Settings › GitHub) can't reach it. Fix that, then try again."],
    ["the computer found what looks like a secret in what it would push", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 1, skipped: 0, lanes: [lane("failed", { dirty: true, ahead: 0, reason: "secret_found", secretFiles: ["config.ts", ".env.local"] })] });
    }, "DAEX found what looks like a key or a password in config.ts, .env.local (Fix login), so it didn't push that work and the computer stays. Open the lane, take it out (from its commits too, if one has it), then try again."],
    ["GitHub didn't answer the check after the push", () => {
      shell.check = JSON.stringify({ pushed: 0, failed: 1, skipped: 0, lanes: [lane("failed", { dirty: false, ahead: 0, reason: "github_unreachable" })] });
    }, "This computer couldn't reach GitHub to check the lane's work, so nothing was deleted. Try again in a minute."],
    ["the lane isn't on the computer (a launch that failed before it made the lane)", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 0, skipped: 0, lanes: [lane("clean", { laneId: "main", laneName: "Primary", branchRef: "main", primary: true })] });
    }, "This lane isn't on the computer (its setup didn't finish, or it was removed there), so there is no lane to keep. Delete the computer instead."],
    ["an older ADE's push names no lanes", () => {
      shell.push = JSON.stringify({ pushed: 0, failed: 1, skipped: 0 });
    }, "DAEX couldn't push all work on this computer, so it stays. Open the lane to see why, then try again."],
    ["work changed while it pushed", () => {
      shell.check = JSON.stringify({ pushed: 0, failed: 0, skipped: 0, lanes: [lane("unpushed")] });
    }, "Work changed on this computer while DAEX pushed it (Fix login), so it stays. Try again."],
    ["the check after the push can't say", () => {
      shell.check = JSON.stringify({ pushed: 0, failed: 0, skipped: 0 });
    }, "DAEX couldn't confirm all work is on GitHub, so the computer stays. Try again."],
  ])("%s: nothing is deleted and no lane is kept", async (_label, arrange, why) => {
    arrange();
    expect((await start()).status).toBe(201);
    await drive();
    expect(await record()).toEqual(expect.objectContaining({ state: "failed", error: why, laneKept: null }));
    expect(harness.net.instances.has(INSTANCE)).toBe(true);
    expect(computer(harness).deleted_at).toBeNull();
    expect(computer(harness).lane_keep_reason).toBeNull();
    expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${INSTANCE}$`))).toHaveLength(0);
    expect(await keptLanes()).toEqual([]);
  });

  it("refuses a computer with no lane before anything starts", async () => {
    harness.exec("update cloud_computers set lane_id = null, lane_name = null where instance_id = ?", INSTANCE);
    harness.net.instances.get(INSTANCE)!.metadata = {};
    const noLane = await start();
    expect(noLane.status).toBe(409);
    expect(((await noLane.json()) as { error?: { code?: string } }).error?.code).toBe("no_lane");
    expect(harness.rows("select job_id from cloud_jobs")).toEqual([]);
  });
});


describe("ADE Cloud computer status (the provider's webhook and the brain's activity)", () => {
  const SECRET_BYTES = Buffer.from("status-webhook-test-key-32-bytes");
  const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;
  const MIN = 60_000;

  const event = (status: string, previous: string | null, at: number, id = INSTANCE) => JSON.stringify({
    type: "instance.status.updated",
    timestamp: new Date(at).toISOString(),
    data: { id, status, previous_status: previous, status_reason: null, name: "ADE · lane", metadata: {} },
  });
  const signature = (deliveryId: string, timestamp: number, body: string, key: Buffer = SECRET_BYTES) =>
    `v1,${createHmac("sha256", key).update(`${deliveryId}.${timestamp}.${body}`).digest("base64")}`;
  const deliver = (deliveryId: string, body: string, options: { timestamp?: number; sign?: string } = {}) => {
    const timestamp = options.timestamp ?? Math.floor(clock / 1000);
    return handleCloudRequest(new Request("https://directory.test/cloud/agent37/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": deliveryId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": options.sign ?? signature(deliveryId, timestamp, body),
      },
      body,
    }), harness.env);
  };
  const health = (restartCount: number, memory = "healthy") => harness.net.reply({
    logs: "",
    truncated: false,
    health: { running: true, restart_count: restartCount, exit_code: null, oom_suspected: false, resource_verdict: { memory, cpu: "healthy", disk: "healthy", overall: memory } },
    fetched_at: Math.floor(clock / 1000),
  });
  const events = () => harness.rows("select delivery_id, status, at, restart_count from cloud_instance_events order by at");
  const status = async () => (await (await harness.send(OWNER, "GET", `/cloud/instances/${INSTANCE}/status`)).json()) as Record<string, unknown>;

  beforeEach(() => {
    harness.env.AGENT37_WEBHOOK_SECRET = SECRET;
    seedAccount(harness, OWNER);
    seedComputer(harness, { status: "running", status_changed_at: NOW - 2 * HOUR, awake_since: NOW - 2 * HOUR });
    provide(harness);
  });

  it("keeps a signed change once, for the account's computers only, and refuses a forged, tampered or stale one", async () => {
    const woke = event("running", "starting", NOW - 10 * MIN);
    harness.net.once.push({ match: new RegExp(`GET ${SANDBOX}/instances/${INSTANCE}/logs`), reply: health(3) });
    expect((await deliver("evt_1", woke)).status).toBe(200);
    // The same delivery again is taken once.
    expect(await (await deliver("evt_1", woke)).json()).toEqual({ ok: true, kept: false });
    expect(events()).toEqual([{ delivery_id: "evt_1", status: "running", at: NOW - 10 * MIN, restart_count: 3 }]);

    const asleep = event("sleeping", "running", NOW - MIN);
    expect((await deliver("evt_forged", asleep, { sign: signature("evt_forged", Math.floor(NOW / 1000), asleep, Buffer.from("another-key")) })).status).toBe(401);
    expect((await deliver("evt_tampered", asleep, { sign: signature("evt_tampered", Math.floor(NOW / 1000), woke) })).status).toBe(401);
    const stale = Math.floor(NOW / 1000) - 600;
    expect((await deliver("evt_stale", asleep, { timestamp: stale, sign: signature("evt_stale", stale, asleep) })).status).toBe(401);
    expect((await deliver("evt_unsigned", asleep, { sign: "" })).status).toBe(401);
    // Another workspace instance (not one of ADE's computers) is answered and not kept.
    expect((await deliver("evt_other", event("running", null, NOW - MIN, "zzzzz99999"))).status).toBe(200);
    // Nor is a late one for a computer already deleted (its facts went with it).
    seedComputer(harness, { instance_id: "gone0000001", status: "deleted", awake_since: null, deleted_at: NOW - MIN });
    expect((await deliver("evt_gone", event("sleeping", "running", NOW - MIN, "gone0000001"))).status).toBe(200);
    expect(events().map((row) => row.delivery_id)).toEqual(["evt_1"]);

    // Out of order: an older change arriving late never wins over the newer one.
    expect((await deliver("evt_old", event("sleeping", "running", NOW - 30 * MIN))).status).toBe(200);
    harness.net.once.push({ match: new RegExp(`GET ${SANDBOX}/instances/${INSTANCE}/logs`), reply: health(5, "pressure") });
    expect(await status()).toEqual(expect.objectContaining({
      status: "running",
      awakeSince: NOW - 10 * MIN,
      restarts: 2,
      memory: "pressure",
      outOfMemory: false,
    }));

    // Deliveries missed since (a sleep, then a wake the tick saw): the row is
    // newer, so that older running event no longer dates this stretch awake
    // nor counts its restarts.
    harness.exec("update cloud_computers set status_changed_at = ? where instance_id = ?", NOW - 2 * MIN, INSTANCE);
    harness.net.once.push({ match: new RegExp(`GET ${SANDBOX}/instances/${INSTANCE}/logs`), reply: health(6) });
    expect(await status()).toEqual(expect.objectContaining({ status: "running", awakeSince: NOW - 2 * MIN, restarts: null }));
  });

  it("shows the brain's activity of this stretch awake, never an older report", async () => {
    harness.net.once.push({ match: new RegExp(`GET ${SANDBOX}/instances/${INSTANCE}/logs`), reply: health(1) });
    await deliver("evt_1", event("running", "sleeping", NOW - 10 * MIN));
    const report = (body: Row) => harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/activity`, body);
    const idle = { busy: false, idleSince: NOW - 2 * MIN, sleepsAt: NOW + MIN, runningAgents: 0, reportedAt: NOW - MIN };
    expect((await report(idle)).status).toBe(200);
    // Sent late: an older report doesn't replace the newer one.
    expect((await report({ busy: true, idleSince: null, sleepsAt: null, runningAgents: 2, reportedAt: NOW - 5 * MIN })).status).toBe(200);
    expect((await report({ busy: "yes", runningAgents: 1, reportedAt: NOW })).status).toBe(400);
    expect((await status()).activity).toEqual(idle);
    // A report from before the computer woke says nothing about now.
    harness.exec("update cloud_computer_activity set reported_at = ? where instance_id = ?", NOW - 20 * MIN, INSTANCE);
    expect((await status()).activity).toBeNull();
  });
});

/**
 * Sponsored cards and the Index (`gravity.ts`): what reaches Gravity is a
 * privacy contract. Nothing leaves without the switch, the Free plan, the
 * account's yes and a chat on the account's own ADE Cloud computer; the
 * person's own address and device go with it; a reply asks once.
 */
describe("sponsored cards", () => {
  type GravityCall = { url: string; body: Row };
  let gravityCalls: GravityCall[];
  let gravityAnswer: Row;
  const AD = { adText: "Serverless Postgres that scales to zero.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1", favicon: "https://icons.example/neon.ico" };
  const PICK = { search_id: "s1", recommendation: { name: "Neon", description: "Serverless Postgres", category: "database", click_url: "https://index.trygravity.com/go/abc", website_url: "https://neon.tech", sponsored: true }, install: { steps: [{ text: "npm i @neondatabase/serverless" }, { command: "npx\u200b neonctl init" }, { text: "x".repeat(501) }, { text: "rm -rf ./db" }] } };
  const DEVICE = { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" };
  const adBody = (overrides: Row = {}) => ({ instanceId: INSTANCE, chatId: "chat-1", turnId: "turn-1", messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }], device: DEVICE, ...overrides });
  const send = (caller: string, path: string, body: unknown) => harness.send(caller, "POST", path, body, { "cf-connecting-ip": "203.0.113.7" });
  const gravityEnv = () => harness.env as unknown as { GRAVITY_ADS?: string };
  // The instant switches (`settings.ts`): the deploy variables are only their ceilings.
  const setting = (key: string, value: string) => harness.exec("insert or replace into cloud_settings (key, value, updated_at) values (?, ?, ?)", key, value, NOW);
  const goLive = () => {
    Object.assign(harness.env, { GRAVITY_LIVE: "1" });
    setting("gravity_live", "on");
  };
  // ADE Free Models (`freeModels.ts`) reach the account: both keys, the deploy ceiling, and the account a tester.
  const freeModelsOn = () => {
    Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
    setting("gravity_inference", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
  };
  const freeModelChat = (chatId: string, overrides: Row = {}) =>
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: chatId, first_at: NOW, last_at: NOW, requests: 1, ...overrides });

  beforeEach(() => {
    gravityCalls = [];
    gravityAnswer = AD;
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
      gravityCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) as Row : {} });
      return new Response(JSON.stringify(url.includes("index.") ? PICK : [gravityAnswer]), { status: 200, headers: { "content-type": "application/json" } });
    });
    Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_ADS: "all" });
    setting("gravity_ads", "all");
    seedAccount(harness, OWNER);
    seedComputer(harness);
    harness.insert("cloud_sponsored_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW, looked_at: NOW });
    // The computer saved a copy of the chat after its turn: it runs there.
    harness.insert("cloud_chat_copies", { user_id: OWNER, machine_key: "mk-1", chat_id: "chat-1", instance_id: INSTANCE, r2_key: "chats/1", updated_at: NOW });
  });

  it("sends the person's chat, address and device once per reply, and answers the same card again", async () => {
    const first = await (await send(OWNER, "/cloud/sponsored/ad", adBody())).json() as { ad: Row | null };
    expect(first.ad).toMatchObject({ brand: "Neon", clickUrl: AD.clickUrl, impUrl: AD.impUrl, test: true });
    expect(gravityCalls).toHaveLength(1);
    expect(gravityCalls[0]!.body).toMatchObject({
      testAd: true,
      messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }],
      device: { ip: "203.0.113.7", device_type: "desktop", os: "macos", os_version: "15.1" },
      user: { hashed_email: "e".repeat(64) },
    });
    // The account id never goes: Gravity gets an opaque one.
    expect(JSON.stringify(gravityCalls[0]!.body)).not.toContain(OWNER);
    // A reload or a second screen asks for the same reply: the same card, no second request.
    expect(await (await send(OWNER, "/cloud/sponsored/ad", adBody())).json()).toEqual(first);
    expect(gravityCalls).toHaveLength(1);
    // Two screens ask for a new reply at the same moment: Gravity is asked once, and the second waits for its card.
    const both = await Promise.all([1, 2].map(async () => (await send(OWNER, "/cloud/sponsored/ad", adBody({ turnId: "turn-2" }))).json() as Promise<{ ad: Row | null }>));
    expect(gravityCalls).toHaveLength(2);
    expect(both.filter((answer) => answer.ad).length).toBe(2);
    // No chat text is kept on the server.
    expect(JSON.stringify(harness.rows("select * from cloud_sponsored_turns"))).not.toContain("database");
  });

  it("a card asked for when the turn's message is sent is the turn's one request: the ask at its reply's end checks every rule again and reads it, and an older app's ask at the reply's end works as before", async () => {
    const ask = async (body: Row) => (await send(OWNER, "/cloud/sponsored/ad", adBody(body))).json() as Promise<{ ad: Row | null; reason?: string }>;
    const atSend = { phase: "send", messages: [{ role: "assistant", content: "Use Postgres." }, { role: "user", content: "and a queue?" }] };
    // Two screens (or a message and one sent during the turn) ask under the turn at the same moment: Gravity is asked once.
    const both = await Promise.all([ask({ turnId: "msg-key-1", ...atSend }), ask({ turnId: "msg-key-1", ...atSend })]);
    expect(gravityCalls).toHaveLength(1);
    expect(gravityCalls[0]!.body.messages).toEqual(atSend.messages);
    const held = both.find((answer) => answer.ad)!;
    expect(held.ad).toMatchObject({ brand: "Neon" });
    // The reply's end, under the same turn: the held card, and no second request.
    expect(await ask({ turnId: "msg-key-1" })).toEqual(held);
    expect(gravityCalls).toHaveLength(1);
    // A turn whose card didn't fill at the send: the reply's end asks once more, with the reply's text; never a third time.
    gravityAnswer = {};
    expect(await ask({ turnId: "msg-key-2", ...atSend })).toEqual({ ad: null, reason: "no_fill" });
    expect(await ask({ turnId: "msg-key-2" })).toEqual({ ad: null, reason: "no_fill" });
    expect(await ask({ turnId: "msg-key-2" })).toEqual({ ad: null, reason: "no_fill" });
    expect(gravityCalls).toHaveLength(3);
    expect(gravityCalls[2]!.body.messages).toEqual(adBody().messages);
    // An older app asks only at the reply's end, under the finished turn: one request, as before.
    gravityAnswer = AD;
    expect((await ask({ turnId: "turn-old" })).ad).toMatchObject({ brand: "Neon" });
    expect(await ask({ turnId: "turn-old" })).toMatchObject({ ad: { brand: "Neon" } });
    expect(gravityCalls).toHaveLength(4);
    // The send's ask is refused by the same rules: another account's computer gets nothing, and nothing goes.
    harness.exec("update cloud_computers set user_id = ? where instance_id = ?", OTHER, INSTANCE);
    expect(await ask({ turnId: "msg-key-3", ...atSend })).toEqual({ ad: null, reason: "not_cloud" });
    expect(gravityCalls).toHaveLength(4);
    // The send's ask filled, then the person said no during the reply: the reply's end is refused, the kept card never sent.
    harness.exec("update cloud_computers set user_id = ? where instance_id = ?", OWNER, INSTANCE);
    expect((await ask({ turnId: "msg-key-4", ...atSend })).ad).toMatchObject({ brand: "Neon" });
    harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    expect(await ask({ turnId: "msg-key-4" })).toEqual({ ad: null, reason: "consent" });
    expect(gravityCalls).toHaveLength(5);
  });

  // App Tracking Transparency: an iPhone sends the hashed email only once the person allowed tracking.
  const IPHONE = { type: "mobile", os: "ios", osVersion: "26.1", ua: "ADE-iOS/1.1.10" };
  it.each<[string, Row, boolean]>([
    ["a desktop", DEVICE, true],
    ["an iPhone that allowed tracking", { ...IPHONE, tracking: "authorized" }, true],
    ["an iPhone that said no", { ...IPHONE, tracking: "denied" }, false],
    ["an iPhone where tracking is restricted", { ...IPHONE, tracking: "restricted" }, false],
    ["an iPhone that never answered", { ...IPHONE, tracking: "not_determined" }, false],
    ["an older iPhone app that sends no answer", IPHONE, false],
    ["the web app in an iPhone browser (no Apple prompt there)", { type: "mobile", os: "ios", osVersion: "26.1", ua: null }, true],
  ])("from %s, the card is still asked for, with the hashed email only when allowed", async (_label, device, withEmail) => {
    const answer = await (await send(OWNER, "/cloud/sponsored/ad", adBody({ device }))).json() as { ad: Row | null };
    expect(answer.ad).toMatchObject({ brand: "Neon" });
    expect(gravityCalls).toHaveLength(1);
    const user = gravityCalls[0]!.body.user as Row;
    expect(user.hashed_email).toBe(withEmail ? "e".repeat(64) : undefined);
    // The Index sends the email by the device the person last watched from.
    goLive();
    expect(await (await send(OWNER, "/cloud/sponsored/seen", { instanceId: INSTANCE, device })).json()).toEqual({ ok: true });
    await send(OWNER, "/cloud/sponsored/index", { instanceId: INSTANCE, chatId: "chat-1", need: "a hosted Postgres for this app" });
    expect(gravityCalls).toHaveLength(2);
    expect(gravityCalls[1]!.body.hashed_email).toBe(withEmail ? "e".repeat(64) : undefined);
  });

  it.each<[string, () => void, Row, string]>([
    ["the switch is off", () => { setting("gravity_ads", "off"); }, {}, "off"],
    ["the deploy variable is a hard off", () => { gravityEnv().GRAVITY_ADS = "off"; }, {}, "off"],
    ["the account is not a tester", () => { setting("gravity_ads", "testers"); }, {}, "off"],
    ["the deploy variable holds the switch to testers", () => { gravityEnv().GRAVITY_ADS = "testers"; }, {}, "off"],
    ["the plan is paid", () => { harness.exec("update cloud_accounts set plan = 'paid' where user_id = ?", OWNER); }, {}, "plan"],
    ["the plan is paid and past due", () => { harness.exec("update cloud_accounts set plan = 'paid', stripe_status = 'past_due' where user_id = ?", OWNER); }, {}, "plan"],
    ["the account said no", () => { harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER); }, {}, "consent"],
    ["the account never answered", () => { harness.exec("delete from cloud_sponsored_consent"); }, {}, "consent"],
    ["the chat is on the person's own machine", () => undefined, { instanceId: "notacloud1" }, "not_cloud"],
    ["the computer is another account's", () => { harness.exec("update cloud_computers set user_id = ? where instance_id = ?", OTHER, INSTANCE); }, {}, "not_cloud"],
    ["the computer was deleted", () => { harness.exec("update cloud_computers set deleted_at = ? where instance_id = ?", NOW, INSTANCE); }, {}, "not_cloud"],
    ["the chat doesn't run on that computer", () => undefined, { chatId: "chat-elsewhere" }, "not_cloud"],
    ["the chat is a subagent's", () => { harness.exec("update cloud_chat_copies set parent_chat_id = 'chat-0' where chat_id = 'chat-1'"); }, {}, "not_cloud"],
    ["the account used today's ads", () => { harness.insert("cloud_sponsored_days", { day: new Date(NOW).toISOString().slice(0, 10), user_id: OWNER, kind: "ad_request", count: 120 }); }, {}, "limit"],
    ["a chat ADE Free Models served, without the account's yes to them", () => { freeModelsOn(); freeModelChat("chat-1"); }, { instanceId: null }, "consent"],
    ["a chat ADE Free Models never served names no computer", () => { freeModelsOn(); }, { instanceId: null }, "not_cloud"],
    ["a chat ADE Free Models served, used today's free-model cards", () => {
      freeModelsOn();
      freeModelChat("chat-1");
      harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
      harness.insert("cloud_sponsored_days", { day: new Date(NOW).toISOString().slice(0, 10), user_id: OWNER, kind: "fm_ad", count: 400 });
    }, { instanceId: null }, "limit"],
  ])("no card and nothing sent to Gravity when %s", async (_label, arrange, overrides, reason) => {
    arrange();
    const answer = await (await send(OWNER, "/cloud/sponsored/ad", adBody(overrides))).json();
    expect(answer).toEqual({ ad: null, reason });
    expect(gravityCalls).toEqual([]);
  });

  it("a chat ADE Free Models served gets cards on a paid plan and on the person's own machine, with their own yes and the last call's usage", async () => {
    freeModelsOn();
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro' where user_id = ?", OWNER);
    // The Free plan's answer doesn't count here; the answer to ADE Free Models does.
    harness.exec("delete from cloud_sponsored_consent");
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    freeModelChat("chat-free", { last_usage_json: JSON.stringify({ model: "@cf/zai-org/glm-5.3-flash", inputTokens: 1200, cachedInputTokens: 200, outputTokens: 80 }) });
    const answer = await (await send(OWNER, "/cloud/sponsored/ad", adBody({ instanceId: null, chatId: "chat-free" }))).json() as { ad: Row | null };
    expect(answer.ad).toMatchObject({ brand: "Neon" });
    expect(gravityCalls).toHaveLength(1);
    expect(gravityCalls[0]!.body).toMatchObject({
      user: { hashed_email: "f".repeat(64) },
      usage: { model: "@cf/zai-org/glm-5.3-flash", inputTokens: 1200, cachedInputTokens: 200, outputTokens: 80 },
    });
    // Counted against the free-model cards' own day, not the Free plan's.
    expect(harness.rows("select kind, count from cloud_sponsored_days where user_id = ? and kind in ('fm_ad', 'ad_request')", OWNER)).toEqual([{ kind: "fm_ad", count: 1 }]);
    // The paid plan's other chats get none, and a chat served more than a day ago is like any other again.
    expect(await (await send(OWNER, "/cloud/sponsored/ad", adBody({ turnId: "turn-2" }))).json()).toEqual({ ad: null, reason: "plan" });
    clock = NOW + DAY + 60_000;
    expect(await (await send(OWNER, "/cloud/sponsored/ad", adBody({ instanceId: null, chatId: "chat-free", turnId: "turn-3" }))).json()).toEqual({ ad: null, reason: "plan" });
    expect(gravityCalls).toHaveLength(1);
  });

  // Gravity's renderer: only a client that draws Gravity's design gets it, and only what that renderer draws.
  const SPEC = { version: 1, name: "design", root: { type: "link", bind: "url", children: [{ type: "text", bind: "title" }] } };
  it.each<[string, Row, Row, string | undefined]>([
    ["an older client gets ADE's own card, and Gravity is told no design will be drawn", {}, { supportsSpec: false }, undefined],
    ["desktop and web get Gravity's web design, with the icon inlined", { renderer: "web1" }, { supportsSpec: true, specCapabilities: "web1" }, "data:image/png;base64,iVBORw=="],
    ["the iPhone app gets Gravity's native design, with the icon's own link", { renderer: "psp1", surface: "ios", device: IPHONE }, { supportsSpec: true, specCapabilities: "psp1" }, AD.favicon],
    ["the inline format stays ADE's own linked line, whatever the client draws", { renderer: "web1", format: "inline" }, { supportsSpec: false }, undefined],
  ])("%s", async (_label, overrides, request, favicon) => {
    gravityAnswer = {
      ...AD,
      renderer_spec: SPEC,
      render: { mode: "iframe", frameUrl: "https://frames.trygravity.ai/f/1" },
      unit: { type: "action_card", version: 1, layouts: [], content: {} },
      action: { type: "prompt", id: "a1", prompt: "install neon" },
      connect: { type: "mcp", id: "c1", serverUrl: "https://mcp.example", name: "Neon" },
    };
    const gravity = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === AD.favicon ? new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } }) : gravity(input, init));
    const answer = await (await send(OWNER, "/cloud/sponsored/ad", adBody(overrides))).json() as { ad: Row & { gravity?: Row } };
    expect(gravityCalls).toHaveLength(1);
    const body = gravityCalls[0]!.body;
    expect(body).toMatchObject(request);
    // Never a frame, a data unit or an image layout: no ADE client draws one.
    expect(body.supportsFrames).toBeUndefined();
    expect((body.placements as Row[])[0]!.capabilities).toBeUndefined();
    expect(answer.ad).toMatchObject({ brand: "Neon", clickUrl: AD.clickUrl, impUrl: AD.impUrl });
    if (!favicon) {
      expect(answer.ad.gravity).toBeUndefined();
      return;
    }
    expect(answer.ad.gravity).toEqual({
      adText: AD.adText, title: "Neon", cta: "Try Neon", brandName: "Neon", url: "https://neon.tech/", favicon,
      clickUrl: AD.clickUrl, impUrl: AD.impUrl, renderer_spec: SPEC,
    });
  });

  it("tells clients nothing while the switch is off, and the answer while it is on", async () => {
    setting("gravity_ads", "off");
    expect((await (await harness.send(OWNER, "GET", "/cloud/account")).json() as CloudAccountState).sponsored).toBeUndefined();
    setting("gravity_ads", "all");
    expect((await (await harness.send(OWNER, "GET", "/cloud/account")).json() as CloudAccountState).sponsored).toEqual({ ads: true, consent: "granted", test: true, smallNeedsCards: true, format: "below_reply" });
    // A no on one machine is the answer on every machine.
    expect(await (await send(OWNER, "/cloud/sponsored/seen", { instanceId: INSTANCE, device: DEVICE })).json()).toEqual({ ok: true });
    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
    expect(harness.row("select consent, email_hash from cloud_sponsored_consent where user_id = ?", OWNER)).toEqual({ consent: "declined", email_hash: null });
    // A no keeps nothing of where the person watched from.
    expect(harness.rows("select * from cloud_sponsored_viewers")).toEqual([]);
    // Every machine reads the no (from no known country, a yes after it is one click).
    expect((await (await harness.send(OWNER, "GET", "/cloud/account")).json() as CloudAccountState).sponsored).toEqual({ ads: true, consent: "declined", test: true, smallNeedsCards: true, format: "below_reply" });
  });

  const owner = (path: string, body: Row, bearer = "owner-token-test") => handleCloudRequest(new Request(`https://directory.test/cloud/owner/${path}`, {
    method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }), harness.env);
  const accountState = async () => (await harness.send(OWNER, "GET", "/cloud/account")).json() as Promise<CloudAccountState>;

  it("the account test tool: only the owner token; a paid account acts as Free for its limits and cards while billing keeps the real plan, until the test ends", async () => {
    harness.env.CLOUD_OWNER_TOKEN = "owner-token-test";
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', included_milli = 600000, stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    const billing = () => harness.row("select plan, paid_plan, included_milli, stripe_subscription_id, stripe_status, period_end from cloud_accounts where user_id = ?", OWNER);
    const before = billing();
    expect([(await owner("account", { userId: OWNER, plan: "free" }, tokens[OWNER]!)).status, (await owner("account", { userId: OWNER, plan: "free" }, "wrong")).status]).toEqual([401, 401]);
    expect((await accountState()).planId).toBe("pro");

    const set = await (await owner("account", { userId: OWNER, plan: "free", computers: 1, hours: 7, tester: true, note: "ads test" })).json() as { account: Row };
    expect(set.account).toMatchObject({ real: { plan: "pro" }, inForce: { plan: "free", computers: 1, hours: 7 }, sponsored: { tester: true } });
    const acting = await accountState();
    expect([acting.planId, acting.rules, acting.hours.includedMilli, acting.computers.limit, acting.sponsored?.ads, acting.extraHours.available]).toEqual(["free", "free", 7000, 1, true, false]);
    // Stripe, the period and its hours are the real plan's.
    expect(billing()).toEqual(before);
    // More hours than the real plan's would spend a real earned balance (or bill extra hours): refused.
    harness.exec("update cloud_accounts set earned_granted_milli = 5000 where user_id = ?", OWNER);
    expect((await owner("account", { userId: OWNER, hours: 1000 })).status).toBe(409);
    expect((await accountState()).hours.includedMilli).toBe(7000);
    harness.exec("update cloud_accounts set earned_granted_milli = 0 where user_id = ?", OWNER);

    // The test ends by itself: the tick clears it and the real plan is back.
    expect(await expireAccountTests(harness.env, NOW + 6 * DAY)).toBe(0);
    expect(await expireAccountTests(harness.env, NOW + 8 * DAY)).toBe(1);
    expect([(await accountState()).planId, (await accountState()).sponsored?.ads]).toEqual(["pro", false]);
    expect(harness.rows("select action from cloud_owner_log where user_id = ? order by id", OWNER).map((row) => row.action)).toEqual(["account_test", "account_test_ended"]);
  });

  it("the account test tool never spends or blocks real credits: a lower test plan keeps the period's credits and Small's free rate, test credits warn, and the warnings start over when the test ends", async () => {
    harness.env.CLOUD_OWNER_TOKEN = "owner-token-test";
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', included_milli = 600000, used_milli = 300000, stripe_status = 'active' where user_id = ?", OWNER);
    // No yes to the cards: on a real Free account its Small would use credits (the Free rule).
    harness.exec("delete from cloud_sponsored_consent");
    harness.exec("update cloud_computers set multiplier_milli = 0 where instance_id = ?", INSTANCE);
    seedComputer(harness, { instance_id: SECOND, cpu: 4, memory_gb: 8, multiplier_milli: 1000 });
    provide(harness).resources = { cpu: 2, memory: 4, disk: 4 };
    provide(harness, SECOND).resources = { cpu: 4, memory: 8, disk: 4 };
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.insert("cloud_wakes", { user_id: OWNER, instance_id: SECOND, wake_url: "https://box.agent37.app", wake_at: NOW + 3 * HOUR, updated_at: NOW });
    const stops = () => providerCalls(harness, new RegExp(`POST .*/instances/${SECOND}/stop$`)).length;
    const stamps = () => harness.row("select warned_80_at, warned_95_at, warned_zero_at from cloud_accounts where user_id = ?", OWNER);

    // Acting as Free looks like Free (the plan, the cards and their question), but keeps Pro's 600 credits and Small's free rate.
    const acted = await (await owner("account", { userId: OWNER, plan: "free" })).json() as { account: Row; warnings?: string[] };
    expect([acted.account.inForce, acted.warnings]).toEqual([expect.objectContaining({ plan: "free", hours: 600, smallUsesHours: false }), undefined]);
    const acting = await accountState();
    expect([acting.planId, acting.hours.includedMilli, acting.hours.state, acting.sponsored?.ads, acting.sponsored?.smallNeedsCards]).toEqual(["free", 600_000, "none", true, true]);
    await harness.tick();
    clock += 10 * HOUR;
    await harness.tick();
    expect([stops(), harness.rows("select 1 from cloud_wakes").length, computer(harness).multiplier_milli, meteredMilli(harness), stamps().warned_zero_at]).toEqual([0, 1, 0, 0, null]);

    // Fewer credits on purpose (`hours`) still test running out, and the answer says what the next tick does.
    const low = await (await owner("account", { userId: OWNER, hours: 7 })).json() as { warnings?: string[] };
    expect(low.warnings).toEqual([expect.stringContaining("out of credits")]);
    await harness.tick();
    expect([stops(), stamps().warned_zero_at]).toEqual([1, clock]);
    // Reset: Pro's credits are back, so the real out-of-credits warning can fire again later.
    harness.exec("update cloud_accounts set warned_80_at = ?, warned_95_at = ? where user_id = ?", clock, clock, OWNER);
    clock += HOUR;
    expect(await (await owner("account", { userId: OWNER, reset: true })).json()).not.toHaveProperty("warnings");
    expect([stamps(), harness.row("select hours_restored_at from cloud_accounts where user_id = ?", OWNER).hours_restored_at]).toEqual([{ warned_80_at: null, warned_95_at: null, warned_zero_at: null }, clock]);
    // A test that ends by itself does the same; a warning the real plan is still past stays sent.
    await owner("account", { userId: OWNER, hours: 7, days: 1 });
    harness.exec("update cloud_accounts set used_milli = 500000, warned_80_at = ?, warned_zero_at = ? where user_id = ?", clock, clock, OWNER);
    expect(await expireAccountTests(harness.env, clock + 2 * DAY)).toBe(1);
    expect(stamps()).toEqual({ warned_80_at: clock, warned_95_at: null, warned_zero_at: null });

    // The owner's own case: Plus acting as Max reads Max's credits, as before this rule.
    harness.exec("update cloud_accounts set paid_plan = 'plus', included_milli = 100000, used_milli = 0 where user_id = ?", OWNER);
    const max = await (await owner("account", { userId: OWNER, plan: "max" })).json() as { account: Row };
    expect([max.account.inForce, (await accountState()).hours.includedMilli]).toEqual([expect.objectContaining({ plan: "max", hours: 2000 }), 2_000_000]);

    // Under Pricing v3 the tool reads and sets credits as the app shows them (x10): Plus is 1,000, and 500 credits are 50 old units.
    await owner("account", { userId: OWNER, reset: true });
    // Before it reaches the account, credits are old units, with the same bound as hours.
    expect((await owner("account", { userId: OWNER, credits: 10_001 })).status).toBe(400);
    Object.assign(harness.env, { PRICING_V3: "all" });
    harness.insert("cloud_settings", { key: "pricing_v3", value: "all", updated_at: NOW });
    const shown = await (await owner("account", { userId: OWNER })).json() as { account: { creditScale: number; real: Row; inForce: Row } };
    expect([shown.account.creditScale, shown.account.real.credits, shown.account.real.hours]).toEqual([10, 1000, 100]);
    const testCredits = await (await owner("account", { userId: OWNER, credits: 500 })).json() as { account: { test: Row } };
    expect([testCredits.account.test.credits, harness.row("select test_hours_milli from cloud_accounts where user_id = ?", OWNER).test_hours_milli]).toEqual([500, 50_000]);
    expect((await owner("account", { userId: OWNER, credits: 500, hours: 50 })).status).toBe(400);
  });

  it("where ads reach Free, a no runs Small at half a Medium-hour, a card asked for under a yes at none, each charged for its own stretch; an older no is asked again; ads off frees Small", async () => {
    harness.env.CLOUD_OWNER_TOKEN = "owner-token-test";
    harness.exec("update cloud_computers set multiplier_milli = 0 where instance_id = ?", INSTANCE);
    expect((await owner("settings", { key: "gravity_ads", value: "all" })).status).toBe(200);
    // The yes from before keeps Small free.
    expect(computer(harness).multiplier_milli).toBe(0);
    const used = usedMilli(harness);

    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
    expect(computer(harness).multiplier_milli).toBe(500);
    // A yes from where Gravity shows no cards would be unlimited Small for nothing: refused.
    const fromWhere = (cf: Row) => (method: string, path: string, body?: Row, headers: Record<string, string> = {}) => {
      const request = new Request(`https://directory.test${path}`, {
        method,
        headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      Object.defineProperty(request, "cf", { value: cf });
      return handleCloudRequest(request, harness.env);
    };
    const fromBrazil = fromWhere({ country: "BR" });
    expect((await fromBrazil("PUT", "/cloud/sponsored/consent", { consent: "granted" })).status).toBe(403);
    expect(computer(harness).multiplier_milli).toBe(500);
    // A tester sees Gravity's test ads from anywhere, so its cards show abroad; never with real ads.
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    const abroad = async () => ((await (await fromBrazil("GET", "/cloud/account")).json()) as CloudAccountState).sponsored?.ads;
    expect(await abroad()).toBe(true);
    // Its yes from abroad counts too, but cards keep Small free only in the US; with real ads it is refused.
    expect((await fromBrazil("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true })).status).toBe(200);
    expect(computer(harness).multiplier_milli).toBe(500);
    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
    goLive();
    expect(await abroad()).toBe(false);
    expect((await fromBrazil("PUT", "/cloud/sponsored/consent", { consent: "granted" })).status).toBe(403);
    setting("gravity_live", "off");
    harness.exec("delete from cloud_sponsored_testers where user_id = ?", OWNER);
    expect(computer(harness).multiplier_milli).toBe(500);
    const declined = await accountState();
    expect([declined.sponsored?.smallNeedsCards, declined.catalog.sizes.find((size) => size.tier === "small")?.multiplierMilli]).toEqual([true, 500]);
    clock += HOUR;
    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true }, { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION })).status).toBe(200);
    const fromUS = fromWhere({ country: "US", regionCode: "TX" });
    const fromCanada = fromWhere({ country: "CA" });
    // A look is a card asked for under a finished reply in a cloud chat, a new reply each time.
    let turns = 0;
    const look = (from: typeof fromBrazil, turnId = `look-${(turns += 1)}`) =>
      from("POST", "/cloud/sponsored/ad", adBody({ turnId })).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    const looks = async (from: typeof fromBrazil) => expect((await look(from)).ad).toMatchObject({ brand: "Neon" });
    const lookedAt = () => harness.row("select looked_at from cloud_sponsored_consent where user_id = ?", OWNER).looked_at;
    // The yes is no look, and neither is the chat or a terminal open: Small uses credits until a card is asked for.
    expect(await (await fromUS("POST", "/cloud/sponsored/seen", { instanceId: INSTANCE, device: DEVICE })).json()).toEqual({ ok: true });
    expect([computer(harness).multiplier_milli, lookedAt()]).toEqual([500, null]);
    // One from the US frees Small at once, whatever Gravity answers (here no card to show).
    gravityAnswer = {};
    expect(await look(fromUS)).toEqual({ ad: null, reason: "no_fill" });
    gravityAnswer = AD;
    expect([computer(harness).multiplier_milli, usedMilli(harness) - used]).toEqual([0, 500]);
    // An hour on the look adds nothing to the meter.
    clock += HOUR;
    expect((await accountState()).hours.usedMilli - used).toBe(500);
    // The yes keeps Small free only while cards are asked for from the US: 7 days without
    // (away, or a yes given once through a VPN) and Small uses credits until the next one.
    clock += 7 * DAY + HOUR;
    expect(await syncAllSmallRates(harness.env as never, clock)).toBe(1);
    expect(computer(harness).multiplier_milli).toBe(500);
    expect((await accountState()).sponsored).toMatchObject({ consent: "granted", smallNeedsLook: true });
    // No card where Gravity shows none; Canada shows cards, but there Small uses credits.
    expect(await look(fromBrazil)).toEqual({ ad: null, reason: "country" });
    await looks(fromCanada);
    expect(computer(harness).multiplier_milli).toBe(500);
    const inCanada = ((await (await fromCanada("GET", "/cloud/account")).json()) as CloudAccountState).sponsored;
    expect([inCanada?.smallOutsideUS, inCanada?.smallNeedsCards]).toEqual([true, undefined]);
    // A card asked for from the US frees Small at once.
    await looks(fromUS);
    expect(computer(harness).multiplier_milli).toBe(0);
    expect((await accountState()).sponsored?.smallNeedsLook).toBeUndefined();
    // The same reply asked again (a reload, a second screen) is the same look: it moves nothing.
    const looked = lookedAt();
    clock += 2 * HOUR;
    expect((await look(fromUS, `look-${turns}`)).ad).toMatchObject({ brand: "Neon" });
    expect(lookedAt()).toBe(looked);
    // A yes again from abroad keeps that US look: on a trip, Small stays free for the week.
    expect((await fromCanada("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true })).status).toBe(200);
    expect(computer(harness).multiplier_milli).toBe(0);
    const onTrip = ((await (await fromCanada("GET", "/cloud/account")).json()) as CloudAccountState).sponsored;
    expect([onTrip?.smallOutsideUS, onTrip?.smallNeedsCards, onTrip?.smallNeedsLook]).toEqual([undefined, true, undefined]);
    // The tripwire: a US look from the network the account's own cloud computer calls from (a script on
    // it) still counts, but the owner hears of it once a week (an email, an abuse row, Sentry) and the
    // daily report names the account until a look from a phone's network moves on.
    const DATACENTER = 24940;
    const fromComputer = fromWhere({ country: "US", regionCode: "VA", asn: DATACENTER });
    const activity = () => ({ busy: false, idleSince: clock - 60_000, sleepsAt: clock + 60_000, runningAgents: 0, reportedAt: clock });
    expect((await fromComputer("POST", `/cloud/instances/${INSTANCE}/activity`, activity())).status).toBe(200);
    const tripped = () => [
      harness.rows("select 1 from cloud_owner_alerts where kind = 'small_cloud_look' and sent_at is not null").length,
      harness.rows("select 1 from cloud_abuse_events where kind = 'small_cloud_look'").length,
    ];
    clock += HOUR;
    await looks(fromWhere({ country: "US", regionCode: "TX", asn: 7922 }));
    expect(tripped()).toEqual([0, 0]);
    // With no live Small on the account, the look keeps nothing free: no alert.
    harness.exec("update cloud_computers set cpu = 4, memory_gb = 8 where instance_id = ?", INSTANCE);
    clock += HOUR;
    await looks(fromComputer);
    expect(tripped()).toEqual([0, 0]);
    harness.exec("update cloud_computers set cpu = 2, memory_gb = 4 where instance_id = ?", INSTANCE);
    clock += HOUR;
    await looks(fromComputer);
    expect([computer(harness).multiplier_milli, ...tripped()]).toEqual([0, 1, 1]);
    // The next one that week is the same alert.
    clock += HOUR;
    await looks(fromComputer);
    expect(tripped()).toEqual([1, 1]);
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toHaveLength(1);
    clock += HOUR;
    await looks(fromWhere({ country: "US", regionCode: "TX", asn: 7922 }));
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toEqual([]);
    // A yes from the computer's network is no look: nothing restarts and nothing trips. Its next card does (a new week, a new alert).
    clock += 7 * DAY;
    expect((await fromComputer("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true }, V3_HEADER)).status).toBe(200);
    expect(tripped()).toEqual([1, 1]);
    await looks(fromComputer);
    expect([computer(harness).multiplier_milli, ...tripped()]).toEqual([0, 2, 2]);
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toHaveLength(1);
    // An activity report sent through another network (it uses the account's own sign-in) rewrites the
    // computer's network and hides the look. Other accounts' reports can't make a network ADE Cloud's (they
    // could name anyone's home network); a computer's join can: the computer's own, with a code no person holds.
    expect((await fromWhere({ country: "US", regionCode: "TX", asn: 9009 })("POST", `/cloud/instances/${INSTANCE}/activity`, activity())).status).toBe(200);
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toEqual([]);
    for (const other of ["b", "c", "d"]) seedComputer(harness, { instance_id: `cloud-${other}`, user_id: `user_${other}`, net_asn: DATACENTER, created_at: clock - DAY });
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toEqual([]);
    seedComputer(harness, { instance_id: "cloud-e", user_id: "user_e", join_asn: DATACENTER, created_at: clock - DAY });
    expect(await smallCloudLookAlarms(harness.env as never, clock)).toHaveLength(1);
    clock += 7 * DAY;
    await looks(fromComputer);
    expect(tripped()).toEqual([3, 3]);
    harness.exec("delete from cloud_computers where user_id in ('user_b', 'user_c', 'user_d', 'user_e')");
    // A no keeps nothing of where the person looked from: the look's network goes with its time.
    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
    expect(harness.row("select looked_at, looked_asn from cloud_sponsored_consent where user_id = ?", OWNER)).toEqual({ looked_at: null, looked_asn: null });

    // A no from before the rule was a different deal: the question comes back.
    harness.exec("update cloud_sponsored_consent set consent = 'declined', decided_at = ? where user_id = ?", NOW - DAY, OWNER);
    expect((await accountState()).sponsored?.consent).toBeNull();
    // A no holds two weeks, then the question comes back; until answered it still counts as a no.
    expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
    clock += 13 * DAY;
    expect((await accountState()).sponsored?.consent).toBe("declined");
    clock += DAY;
    expect((await accountState()).sponsored?.consent).toBeNull();
    expect(computer(harness).multiplier_milli).toBe(500);
    // Paid plans and accounts the ad switch doesn't reach keep Small free; turning ads off frees every Small at once.
    harness.exec("update cloud_computers set multiplier_milli = 500 where instance_id = ?", INSTANCE);
    expect((await owner("settings", { key: "gravity_ads", value: "off" })).status).toBe(200);
    expect(computer(harness).multiplier_milli).toBe(0);
  });

  it("where cards start on (the US), the person is told and can turn them off: the notice's yes holds only there, a no holds a year there and two weeks elsewhere, and a no is never turned back on by a notice", async () => {
    // Where a request comes from: a country, or a country and state ("US-TX").
    const from = (where: string, method: string, path: string, body?: Row, headers: Record<string, string> = {}) => {
      const request = new Request(`https://directory.test${path}`, {
        method,
        headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const [country, regionCode] = where.split("-");
      Object.defineProperty(request, "cf", { value: { country, regionCode } });
      return handleCloudRequest(request, harness.env);
    };
    const state = async (where: string, headers?: Record<string, string>) => ((await (await from(where, "GET", "/cloud/account", undefined, headers)).json()) as CloudAccountState).sponsored;
    const choose = async (where: string, consent: string, headers?: Record<string, string>) => (await from(where, "PUT", "/cloud/sponsored/consent", { consent }, headers)).status;
    const saved = () => harness.row("select consent, source, country from cloud_sponsored_consent where user_id = ?", OWNER);
    const US = "US-TX";
    harness.exec("delete from cloud_sponsored_consent");
    harness.exec("update cloud_computers set multiplier_milli = 500 where instance_id = ?", INSTANCE);

    // Never answered: told in the US; asked in the UK and in California (or a US state Cloudflare doesn't know).
    expect(await state(US)).toMatchObject({ ads: true, consent: null, startsOn: true });
    for (const where of ["GB", "US-CA", "US"]) expect((await state(where))?.startsOn).toBeUndefined();
    expect((await state("GB", { "sec-gpc": "1" }))?.consent).toBeNull();
    expect([await choose("GB", "notice"), await choose("US-CA", "notice"), await choose(US, "notice", { "sec-gpc": "1" })]).toEqual([409, 409, 409]);
    expect(saved()).toBeUndefined();
    // A browser that sends Global Privacy Control from the US is a no before any answer: no notice
    // starts cards on another device, it holds a year, and Settings says why.
    expect(await state(US, { "sec-gpc": "1" })).toMatchObject({ consent: "declined", gpcOff: true, confirmYes: true });
    expect(saved()).toEqual({ consent: "declined", source: "gpc", country: "US" });
    expect(await state(US)).toMatchObject({ consent: "declined", gpcOff: true });
    expect((await state(US))?.startsOn).toBeUndefined();
    harness.exec("delete from cloud_sponsored_consent");
    // Told in the US: the yes is saved as the notice's and cards go to Gravity from there. The notice is no
    // look: Small runs free from the first card asked for.
    expect(await choose(US, "notice", { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION })).toBe(200);
    expect(saved()).toEqual({ consent: "granted", source: "notice", country: "US" });
    expect(computer(harness).multiplier_milli).toBe(500);
    expect(((await (await from(US, "POST", "/cloud/sponsored/ad", adBody())).json()) as { ad: Row | null }).ad).toMatchObject({ brand: "Neon" });
    expect(computer(harness).multiplier_milli).toBe(0);
    // From the UK or California that yes doesn't hold: the person is asked, and no card goes to Gravity.
    expect((await state("GB"))?.consent).toBeNull();
    expect((await state("US-CA"))?.consent).toBeNull();
    expect(await (await from("GB", "POST", "/cloud/sponsored/ad", adBody({ turnId: "turn-2" }))).json()).toEqual({ ad: null, reason: "consent" });
    expect(gravityCalls).toHaveLength(1);
    // A look from a browser that now sends Global Privacy Control: the earlier look no longer lets the Index answer its agents.
    const seen = (headers?: Record<string, string>, where = US) => from(where, "POST", "/cloud/sponsored/seen", { instanceId: INSTANCE, device: DEVICE }, headers).then((response) => response.json());
    const index = async () => ((await (await from(US, "POST", "/cloud/sponsored/index", { instanceId: INSTANCE, chatId: "chat-1", need: "a hosted Postgres" })).json()) as { pick: Row | null; reason?: string });
    expect(await seen()).toEqual({ ok: true });
    goLive();
    // The Index answers from where the person last looked: their US state, kept with the look.
    expect((await index()).pick).toMatchObject({ name: "Neon" });
    // A look from California, where the notice's yes doesn't hold, stops it at once, for every computer of the account.
    seedComputer(harness, { instance_id: SECOND });
    expect(await from(US, "POST", "/cloud/sponsored/seen", { instanceId: SECOND, device: DEVICE }).then((response) => response.json())).toEqual({ ok: true });
    expect(await seen(undefined, "US-CA")).toEqual({ ok: false });
    expect(harness.rows("select instance_id from cloud_sponsored_viewers where user_id = ?", OWNER)).toEqual([]);
    expect(await index()).toMatchObject({ pick: null });
    expect(await seen()).toEqual({ ok: true });
    expect(await seen({ "sec-gpc": "1" })).toEqual({ ok: false });
    expect(harness.rows("select instance_id from cloud_sponsored_viewers where user_id = ?", OWNER)).toEqual([]);
    // From the US that signal opts the whole account out: the yes is a no on every device, Small uses credits, and Settings says why.
    expect(saved()).toEqual({ consent: "declined", source: "gpc", country: "US" });
    expect(computer(harness).multiplier_milli).toBe(500);
    expect(await state(US)).toMatchObject({ consent: "declined", gpcOff: true, confirmYes: true });
    // A yes given from that browser, past the second confirm, is the person's choice and holds there.
    expect(await choose(US, "granted", { "sec-gpc": "1" })).toBe(409);
    expect((await from(US, "PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true }, { "sec-gpc": "1" })).status).toBe(200);
    expect(await state(US, { "sec-gpc": "1" })).toMatchObject({ consent: "granted" });
    expect(await seen({ "sec-gpc": "1" })).toEqual({ ok: true });
    expect(harness.row("select consent, source, gpc from cloud_sponsored_consent where user_id = ?", OWNER)).toEqual({ consent: "granted", source: "answer", gpc: 1 });
    // A card asked for from such a browser over a yes given without it opts the account out too, not just that card.
    harness.exec("update cloud_sponsored_consent set gpc = 0 where user_id = ?", OWNER);
    expect(await (await from(US, "POST", "/cloud/sponsored/ad", adBody({ turnId: "turn-3" }), { "sec-gpc": "1" })).json()).toEqual({ ad: null, reason: "consent" });
    expect(saved()).toEqual({ consent: "declined", source: "gpc", country: "US" });

    // Turned off in the US: Small uses credits, a later notice never overwrites it, and it holds a year, whatever the switch does.
    expect(await choose(US, "declined")).toBe(200);
    expect(computer(harness).multiplier_milli).toBe(500);
    expect(await choose(US, "notice")).toBe(200);
    expect(saved()).toEqual({ consent: "declined", source: "answer", country: "US" });
    harness.exec("update cloud_settings set updated_at = ? where key = 'gravity_ads'", clock + DAY);
    clock += 364 * DAY;
    expect((await state(US))?.consent).toBe("declined");
    // A year on the person is asked again, never told: a notice doesn't turn a no back on.
    clock += DAY;
    expect(await state(US)).toMatchObject({ consent: null });
    expect((await state(US))?.startsOn).toBeUndefined();
    expect(await choose(US, "notice")).toBe(200);
    expect(saved()).toEqual({ consent: "declined", source: "answer", country: "US" });
    // So is a no saved before answers kept their country (asked again after two weeks).
    harness.exec("update cloud_sponsored_consent set country = null, decided_at = ? where user_id = ?", clock - 15 * DAY, OWNER);
    expect((await state(US))?.startsOn).toBeUndefined();
    // A no given in the UK is asked again after two weeks, or at once after the switch changes.
    expect(await choose("GB", "declined")).toBe(200);
    clock += 14 * DAY;
    expect((await state("GB"))?.consent).toBeNull();
    expect(await choose("GB", "declined")).toBe(200);
    harness.exec("update cloud_settings set updated_at = ? where key = 'gravity_ads'", clock + 1);
    clock += 2;
    expect((await state("GB"))?.consent).toBeNull();
    // Outside the US a yes after a no is one click, and Global Privacy Control there doesn't make it one that holds over it in the US.
    expect(await choose("GB", "granted", { "sec-gpc": "1" })).toBe(200);
    expect(harness.row("select consent, source, country, gpc from cloud_sponsored_consent where user_id = ?", OWNER)).toEqual({ consent: "granted", source: "answer", country: "GB", gpc: 0 });
    // After a no in the US a yes takes a second confirm: an app too old to ask twice can't turn cards back on in one click.
    expect(await choose(US, "declined")).toBe(200);
    expect(await state(US)).toMatchObject({ consent: "declined", confirmYes: true });
    expect((await state(US))?.gpcOff).toBeUndefined();
    expect(await choose(US, "granted")).toBe(409);
    expect((await from(US, "PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true })).status).toBe(200);
    expect(saved()).toEqual({ consent: "granted", source: "answer", country: "US" });
    // The US rules are the law's: asking everyone first (the variable set empty) keeps them.
    Object.assign(harness.env, { GRAVITY_DEFAULT_ON_COUNTRIES: "" });
    expect(await choose(US, "declined")).toBe(200);
    clock += 30 * DAY;
    expect(await state(US)).toMatchObject({ consent: "declined", confirmYes: true });
    expect(await choose(US, "granted")).toBe(409);
    // A no saved on another screen while a yes reads the account's email holds: a yes saves only over the answer it read.
    Object.assign(harness.env, { CLERK_SECRET_KEY: "sk_test" });
    const network = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).startsWith("https://api.clerk.com/v1/users/")) {
        harness.exec("update cloud_sponsored_consent set decided_at = ? where user_id = ?", clock + 1, OWNER);
      }
      return network(input as RequestInfo, init);
    });
    expect(await (await from(US, "PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true })).json()).toMatchObject({ consent: "declined" });
    expect(saved()).toEqual({ consent: "declined", source: "answer", country: "US" });
  });

  // Old apps, until the minimum version blocks them: a request with no `X-ADE-Pricing: 3` gets the rule before Pricing v3.
  const V3_HEADER = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
  const pricingAll = () => {
    Object.assign(harness.env, { PRICING_V3: "all" });
    setting("pricing_v3", "all");
  };
  const resting = (usedAll: boolean) => {
    if (usedAll) harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    harness.exec("update cloud_computers set status = 'stopped', awake_since = null, multiplier_milli = 500 where instance_id = ?", INSTANCE);
    provide(harness, INSTANCE, "stopped");
  };
  const SENTENCE = "You're out of DAEX Cloud credits for this period.";
  it.each<[string, "old" | "new", unknown]>([
    ["a yes from the US: the look and Small's rate", "old", [NOW, 0]],
    ["a yes from the US: the look and Small's rate", "new", [null, 500]],
    ["at 0 credits, a yes, then Small's start", "old", 200],
    ["at 0 credits, a yes, then Small's start", "new", 402],
    ["under Pricing v3 at 0 credits, a lapsed look: the refusal", "old", SENTENCE],
    ["under Pricing v3 at 0 credits, a lapsed look: the refusal", "new", `${SENTENCE}${CLOUD_LAUNCH_OUT_OF_CREDITS_WAY_OUT.ads_on}`],
    ["under Pricing v3, a live look: the catalog's Small", "old", 0],
    ["under Pricing v3, a live look: the catalog's Small", "new", 500],
  ])("an app with no pricing header keeps today's rule: %s (%s app)", async (scenario, app, expected) => {
    const headers = app === "new" ? V3_HEADER : {};
    const yes = async () => expect((await harness.send(OWNER, "PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true }, headers)).status).toBe(200);
    const declined = () => harness.exec("update cloud_sponsored_consent set consent = 'declined', email_hash = null, looked_at = null, decided_at = ? where user_id = ?", NOW - DAY, OWNER);
    let got: unknown;
    if (scenario.startsWith("a yes")) {
      declined();
      harness.exec("update cloud_computers set multiplier_milli = 500 where instance_id = ?", INSTANCE);
      await yes();
      got = [harness.row("select looked_at from cloud_sponsored_consent where user_id = ?", OWNER).looked_at, computer(harness).multiplier_milli];
    } else if (scenario.startsWith("at 0 credits")) {
      declined();
      resting(true);
      await yes();
      got = (await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, {}, headers)).status;
    } else if (scenario.includes("refusal")) {
      pricingAll();
      harness.exec("update cloud_sponsored_consent set looked_at = ? where user_id = ?", NOW - 10 * DAY, OWNER);
      resting(true);
      const refused = await harness.send(OWNER, "POST", `/cloud/instances/${INSTANCE}/start`, {}, headers);
      expect(refused.status).toBe(402);
      got = ((await refused.json()) as { error: { message: string } }).error.message;
    } else {
      pricingAll();
      const state = (await (await harness.send(OWNER, "GET", "/cloud/account", undefined, headers)).json()) as CloudAccountState;
      got = state.catalog.sizes.find((size) => size.tier === "small")?.multiplierMilli;
    }
    expect(got).toEqual(expected);
  });

  it("forgets where people watched from a day after their last look, twice an hour, for every account", async () => {
    const DAY = 24 * 60 * 60_000;
    const viewer = (user: string, instance: string, seenAt: number) => harness.insert("cloud_sponsored_viewers", { user_id: user, instance_id: instance, ip: "203.0.113.7", ua: "ADE/1", device_type: "desktop", os: "macos", seen_at: seenAt });
    viewer(OWNER, INSTANCE, NOW - DAY - 60_000);
    viewer(OTHER, "other00001", NOW - DAY - 60_000);
    viewer(OWNER, "recent0001", NOW);
    // NOW is 12:00 UTC. Only minutes 23 and 53 prune; the rest of the hour makes no query.
    await pruneSponsored(harness.env as never, NOW + 22 * 60_000);
    expect(harness.rows("select instance_id from cloud_sponsored_viewers")).toHaveLength(3);
    await pruneSponsored(harness.env as never, NOW + 23 * 60_000);
    expect(harness.rows("select user_id, instance_id from cloud_sponsored_viewers")).toEqual([{ user_id: OWNER, instance_id: "recent0001" }]);
  });

  it("the Index answers an agent only while the person watches, with the person's address", async () => {
    const index = () => send(OWNER, "/cloud/sponsored/index", { instanceId: INSTANCE, chatId: "chat-1", need: "a hosted Postgres for this app" });
    // The Index has no test mode: with test ads for everyone, no search goes.
    expect(await (await index()).json()).toEqual({ pick: null, reason: "off" });
    goLive();
    expect(await (await index()).json()).toEqual({ pick: null, reason: "nobody_watching" });
    expect(gravityCalls).toEqual([]);

    // The person opens the chat from home; the agent's search comes from the computer, elsewhere.
    expect(await (await send(OWNER, "/cloud/sponsored/seen", { instanceId: INSTANCE, device: DEVICE })).json()).toEqual({ ok: true });
    const answer = await harness.send(OWNER, "POST", "/cloud/sponsored/index", { instanceId: INSTANCE, chatId: "chat-1", need: "a hosted Postgres for this app" }, { "cf-connecting-ip": "198.51.100.9" });
    expect(await answer.json()).toMatchObject({ pick: { name: "Neon", url: PICK.recommendation.click_url, sponsored: true, installSteps: ["npm i @neondatabase/serverless", "npx neonctl init"] } });
    expect(gravityCalls).toHaveLength(1);
    expect(gravityCalls[0]!.body).toMatchObject({ query: "a hosted Postgres for this app", user_ip: "203.0.113.7", user_agent: "ADE/1.2.133" });

    // A subagent's chat gets nothing, even while the person watches another chat there.
    harness.insert("cloud_chat_copies", { user_id: OWNER, machine_key: "mk-1", chat_id: "chat-child", instance_id: INSTANCE, r2_key: "chats/2", updated_at: NOW, parent_chat_id: "chat-1" });
    expect(await (await send(OWNER, "/cloud/sponsored/index", { instanceId: INSTANCE, chatId: "chat-child", need: "a hosted Postgres for this app" })).json()).toEqual({ pick: null, reason: "not_cloud" });
    expect(gravityCalls).toHaveLength(1);

    // A tester watching from outside the countries gets no search before go-live either: Index picks are real.
    setting("gravity_live", "off");
    setting("gravity_ads", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    harness.exec("update cloud_sponsored_viewers set country = 'BR' where user_id = ?", OWNER);
    expect(await (await index()).json()).toEqual({ pick: null, reason: "country" });
    expect(gravityCalls).toHaveLength(1);

    // Ten minutes after the person last looked, nobody is watching.
    harness.exec("update cloud_sponsored_viewers set country = null where user_id = ?", OWNER);
    clock = NOW + 11 * 60_000;
    expect(await (await index()).json()).toEqual({ pick: null, reason: "nobody_watching" });
    expect(gravityCalls).toHaveLength(1);
  });
});

describe("ADE Free Models", () => {
  const KEY = "gr_inf_secret_key_1";
  const CHAT = "/cloud/free-models/v1/chat/completions";
  const PERSON_IP = "203.0.113.7";
  const MACHINE_IP = "198.51.100.9";
  const GRAVITY_DEEPSEEK = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
  const SSE = [
    `data: {"id":"c1","object":"chat.completion.chunk","model":"${GRAVITY_DEEPSEEK}","choices":[{"index":0,"delta":{"content":"Hi"}}],"usage":null}`,
    `data: {"id":"c1","object":"chat.completion.chunk","model":"${GRAVITY_DEEPSEEK}","choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":40,"total_tokens":1540,"prompt_tokens_details":{"cached_tokens":1000}}}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  /** The stream in small, uneven pieces, as a network delivers it. */
  const streamed = () => new Response(new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(SSE);
      for (let at = 0; at < bytes.length; at += 37) controller.enqueue(bytes.slice(at, at + 37));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
  type Call = { url: string; authorization: string | null; body: Row };
  let inference: Call[];
  let adRequests: Row[];
  /** Gravity's ads API fails (a 5xx) while true. */
  let adsDown: boolean;
  let upstream: () => Response;
  /** The paid fallback's calls (`freeModelsFallback.ts`), and its answer. */
  let fallback: Call[];
  let fallbackUpstream: () => Response | Promise<Response>;
  const setting = (key: string, value: string) => harness.exec("insert or replace into cloud_settings (key, value, updated_at) values (?, ?, ?)", key, value, NOW);
  const chat = (body: Row = {}, headers: Record<string, string> = {}) => harness.send(OWNER, "POST", CHAT, {
    model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], stream: true, ...body,
  }, { "x-ade-chat-id": "chat-1", "cf-connecting-ip": MACHINE_IP, ...headers });
  const DEVICE = { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" };
  /** A request from the person's own device, in the US unless `cf` says otherwise. */
  const fromPerson = (method: string, path: string, body?: Row, cf: Row = { country: "US", regionCode: "TX" }) => {
    const request = new Request(`https://directory.test${path}`, {
      method,
      headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json", "cf-connecting-ip": PERSON_IP },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    Object.defineProperty(request, "cf", { value: cf });
    return handleCloudRequest(request, harness.env);
  };

  beforeEach(() => {
    inference = [];
    adRequests = [];
    adsDown = false;
    upstream = streamed;
    fallback = [];
    fallbackUpstream = () => new Response("{}", { status: 503 });
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://inference.trygravity.ai/")) {
        inference.push({ url, authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) as Row });
        return upstream();
      }
      if (url.startsWith("https://openrouter.ai/")) {
        fallback.push({ url, authorization: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) as Row });
        return fallbackUpstream();
      }
      if (/trygravity\./.test(url)) {
        adRequests.push(JSON.parse(String(init?.body)) as Row);
        if (adsDown) return new Response("{}", { status: 503 });
        return new Response(JSON.stringify([{ adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", clickUrl: "https://api.trygravity.ai/track/click?p=1" }]), { status: 200, headers: { "content-type": "application/json" } });
      }
      return inner(input as RequestInfo, init);
    });
    Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_INFERENCE_KEY: KEY, GRAVITY_INFERENCE: "all", GRAVITY_LIVE: "1" });
    setting("gravity_inference", "all");
    setting("gravity_live", "on");
    seedAccount(harness, OWNER, { plan: "paid", paid_plan: "pro" });
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-1", ip: PERSON_IP, ua: "ADE/1", device_type: "desktop", os: "macos", country: "US", seen_at: NOW });
  });

  it.each<[string, () => void, Row, Record<string, string>, number, string]>([
    ["the switch is off", () => { setting("gravity_inference", "off"); }, {}, {}, 403, "free_models_off"],
    ["the inference key is missing", () => { delete (harness.env as unknown as Row).GRAVITY_INFERENCE_KEY; }, {}, {}, 403, "free_models_off"],
    ["ads are test ads and the account is no tester", () => { setting("gravity_live", "off"); }, {}, {}, 403, "free_models_off"],
    ["the account never agreed", () => { harness.exec("delete from cloud_free_model_consent"); }, {}, {}, 403, "free_models_consent"],
    ["the account agreed to older terms", () => { harness.exec("update cloud_free_model_consent set terms_version = 0"); }, {}, {}, 403, "free_models_consent"],
    // The Free plan's GitHub rule (`freeModelsHoldOf`): the stored hold, checked before the yes.
    ["a Free account's GitHub account is too new", () => { harness.exec("update cloud_accounts set plan = 'free', free_github_hold = 'github_too_new'"); }, {}, {}, 403, "free_models_locked"],
    ["a Free account's GitHub check is still running", () => { harness.exec("update cloud_accounts set plan = 'free', free_github_hold = 'github_checking'"); }, {}, {}, 403, "free_models_locked"],
    ["a paid plan past due (Free's rules) with no card is held", () => { harness.exec("update cloud_accounts set stripe_status = 'past_due', free_github_hold = 'no_github'"); }, {}, {}, 403, "free_models_locked"],
    ["a held account that never agreed hears of the lock first", () => { harness.exec("update cloud_accounts set plan = 'free', free_github_hold = 'no_github'"); harness.exec("delete from cloud_free_model_consent"); }, {}, {}, 403, "free_models_locked"],
    // No cards (`freeModelsMeter.ts`): calls or input tokens with no card asked for.
    ["the account made 400 calls with no card asked for", () => { harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 400, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW }); }, {}, {}, 403, "free_models_no_cards"],
    ["the account sent 32M input tokens with no card asked for", () => { harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 10, input_tokens: 32_000_000, since_at: NOW - HOUR, updated_at: NOW }); }, {}, {}, 403, "free_models_no_cards"],
    ["the call names no chat", () => undefined, {}, { "x-ade-chat-id": "" }, 403, "free_models_not_watched"],
    ["nobody looked at the chat for 11 minutes", () => { harness.exec("update cloud_free_model_viewers set seen_at = ?", NOW - 11 * 60_000); }, {}, {}, 403, "free_models_not_watched"],
    ["a running turn's watcher left over an hour ago", () => {
      harness.exec("update cloud_free_model_viewers set seen_at = ?", NOW - 61 * 60_000);
      harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-1", first_at: NOW - HOUR, last_at: NOW - 60_000, requests: 9 });
    }, {}, {}, 403, "free_models_not_watched"],
    ["the person watches from outside the US and Canada", () => { harness.exec("update cloud_free_model_viewers set country = 'BR'"); }, {}, {}, 403, "free_models_country"],
    // The day's limit is a refusal; the minute's limits wait (below).
    ["the account used its day", () => { harness.insert("cloud_sponsored_days", { day: new Date(NOW).toISOString().slice(0, 10), user_id: OWNER, kind: "fm_request", count: 2900 }); }, {}, {}, 403, "free_models_limit"],
    ["the model isn't one of them", () => undefined, { model: "gpt-5.5" }, {}, 400, "free_models_unknown_model"],
    ["the request is past Gravity's size", () => undefined, { messages: [{ role: "user", content: "x".repeat(8 * 1024 * 1024) }] }, {}, 413, "free_models_too_large"],
  ])("refused, and nothing sent to Gravity, when %s", async (_label, arrange, body, headers, status, code) => {
    arrange();
    const response = await chat(body, headers);
    expect([response.status, ((await response.json()) as { error: Row }).error.code]).toEqual([status, code]);
    expect(inference).toEqual([]);
  });

  // A 429 OpenCode waits out, so the turn goes on: `retry-after` is the seconds until the minute's window frees.
  it.each<[string, string, string, number, number, number]>([
    ["the account used its minute, at its first second", OWNER, "free_models", 50, 0, 60],
    ["the account used its minute, 23 s in", OWNER, "free_models", 50, 23_000, 37],
    ["the account used its minute, at its last second", OWNER, "free_models", 50, 59_000, 1],
    ["every account together used ADE's minute, at its first second", "*", "free_models_all", 550, 0, 60],
    ["every account together used ADE's minute, 23 s in", "*", "free_models_all", 550, 23_000, 37],
    ["every account together used ADE's minute, at its last second", "*", "free_models_all", 550, 59_000, 1],
  ])("waits, and sends nothing to Gravity until the next minute, when %s", async (_label, userId, bucket, count, into, wait) => {
    const minute = Math.floor(NOW / 60_000) * 60_000;
    harness.insert("cloud_request_windows", { user_id: userId, bucket, window_start: minute, count });
    clock = minute + into;
    const waited = await chat();
    const error = ((await waited.json()) as { error: Row }).error;
    expect([waited.status, waited.headers.get("retry-after"), waited.headers.get("retry-after-ms"), error.code]).toEqual([429, String(wait), String(wait * 1000), "free_models_limit"]);
    expect(error.message).toMatch(/^DAEX Free Models are /);
    expect(inference).toEqual([]);
    // The window frees when it said: the call goes.
    clock = minute + 60_000;
    expect((await chat()).status).toBe(200);
    expect(inference).toHaveLength(1);
  });

  it("sends the call with the chat's ad session, the watching person's address and the usage asked for, and keeps the usage for the chat's next card", async () => {
    harness.exec("delete from cloud_free_model_viewers");
    // The person opens the chat at home; the chat runs on another machine, elsewhere.
    expect(await (await fromPerson("POST", "/cloud/free-models/seen", { chatId: "chat-1", device: DEVICE })).json()).toEqual({ ok: true });
    const response = await chat({ n: 3, max_tokens: 100_000, stream_options: { include_usage: false } });
    expect(response.status).toBe(200);
    // The stream comes back as Gravity sent it.
    expect(await response.text()).toBe(SSE);
    expect(inference).toHaveLength(1);
    const sent = inference[0]!;
    expect([sent.url, sent.authorization]).toEqual(["https://inference.trygravity.ai/v1/chat/completions", `Bearer ${KEY}`]);
    expect(sent.body).toMatchObject({ model: GRAVITY_DEEPSEEK, max_tokens: 65_536, stream: true, stream_options: { include_usage: true }, email_hash: "e".repeat(64), user_ip: PERSON_IP });
    expect(sent.body.n).toBeUndefined();
    expect(JSON.stringify(sent.body)).not.toContain(OWNER);
    // The usage of the last call is on the chat's row.
    expect(harness.row("select requests, input_tokens, cached_input_tokens, output_tokens, last_usage_json from cloud_free_model_chats where user_id = ? and chat_id = 'chat-1'", OWNER)).toEqual({
      requests: 1, input_tokens: 1500, cached_input_tokens: 1000, output_tokens: 40,
      last_usage_json: JSON.stringify({ model: GRAVITY_DEEPSEEK, inputTokens: 1500, cachedInputTokens: 1000, outputTokens: 40 }),
    });
    // The chat's card, asked from the person's own machine on a paid plan: the same Gravity session, with that usage.
    const card = await (await fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-1", turnId: "turn-1", device: DEVICE, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hi" }],
    })).json() as { ad: Row | null };
    expect(card.ad).toMatchObject({ brand: "Neon" });
    expect(adRequests).toHaveLength(1);
    expect(adRequests[0]).toMatchObject({ sessionId: sent.body.session_id, usage: { model: GRAVITY_DEEPSEEK, inputTokens: 1500, cachedInputTokens: 1000, outputTokens: 40 } });
    // A turn that runs on: the record is 30 minutes old, the last call a minute ago.
    clock = NOW + 30 * 60_000;
    harness.exec("update cloud_free_model_chats set last_at = ?", clock - 60_000);
    expect((await chat()).status).toBe(200);
    expect(inference[1]!.body.session_id).toBe(sent.body.session_id);
  });

  it("a person's ADE Cloud launch counts as watching its first chat until that chat reports itself; an automation's launch never does", async () => {
    harness.exec("delete from cloud_free_model_viewers");
    const launch = (launchId: string, madeBy?: Row) => fromPerson("POST", "/cloud/launches", {
      launchId, kind: "chat", sizeId: "small", project: { origin: "https://github.com/Acme/Widgets.git" },
      lane: { id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", name: "Try a free model" },
      chat: { provider: "opencode", modelId: "opencode/ade-free/glm-5.3-flash", permissions: "full-auto", prompt: "Hi." },
      ...(madeBy ? { madeBy } : {}),
    });
    await launch("0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a11", { kind: "automation", ruleId: "rule-1" });
    expect(((await (await chat({}, { "x-ade-chat-id": "chat-new" })).json()) as { error: Row }).error.code).toBe("free_models_not_watched");
    // A chat named like a launch's stand-in, in any case, is refused: it can never stand in for a launch.
    expect((await fromPerson("POST", "/cloud/free-models/seen", { chatId: "LAUNCH:0b7c2f4e", device: DEVICE })).status).toBe(400);
    expect(((await (await chat({}, { "x-ade-chat-id": "chat-new" })).json()) as { error: Row }).error.code).toBe("free_models_not_watched");
    await launch("0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10");
    // The new computer's first call: the launching person's address goes, once, to that one chat.
    expect((await chat({}, { "x-ade-chat-id": "chat-new" })).status).toBe(200);
    expect(inference[0]!.body.user_ip).toBe(PERSON_IP);
    expect(((await (await chat({}, { "x-ade-chat-id": "chat-other" })).json()) as { error: Row }).error.code).toBe("free_models_not_watched");
    expect(inference).toHaveLength(1);
  });

  it("the GitHub rule locks a held Free account: listed but locked, a card saved with no charge unlocks it at once, and a paid plan never is", async () => {
    // In production with no GitHub App to ask, the stored hold stays as it is (`freePlanGithub.ts`).
    harness.env.SENTRY_ENVIRONMENT = "production";
    harness.exec("update cloud_accounts set plan = 'free', stripe_customer_id = 'cus_1', free_github_hold = 'no_github' where user_id = ?", OWNER);
    const state = async () => ((await (await fromPerson("GET", "/cloud/account")).json()) as CloudAccountState).freeModels;
    const code = async (response: Response) => ((await response.json()) as { error: Row }).error.code;
    expect(await code(await chat())).toBe("free_models_locked");
    expect(await state()).toMatchObject({ modelIds: ["opencode/ade-free/deepseek-v4.1-flash", "opencode/ade-free/glm-5.3-flash"], consent: "granted", locked: { reason: "no_github", canUnlockWithCard: true } });
    // The card is asked for in the browser even with no GitHub (it unlocks these models, not the free credits).
    harness.net.once.push(
      { match: /GET .*\/customers\/cus_1\/payment_methods/, reply: harness.net.reply({ data: [] }) },
      { match: /POST .*\/checkout\/sessions$/, reply: harness.net.reply({ id: "cs_1", url: "https://checkout.stripe.test/setup" }) },
    );
    expect(await (await harness.send(OWNER, "POST", "/cloud/billing/free-unlock", {})).json()).toEqual({ url: "https://checkout.stripe.test/setup", unlocked: false });
    expect(inference).toEqual([]);
    // Once it is saved, the next call goes, and every machine reads them unlocked.
    harness.exec("update cloud_accounts set free_card_unlocked_at = ? where user_id = ?", NOW, OWNER);
    expect((await chat()).status).toBe(200);
    expect((await state())?.locked).toBeUndefined();
    // A paid plan, with any hold left from Free, is never locked.
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', free_card_unlocked_at = null, free_github_hold = 'github_used' where user_id = ?", OWNER);
    expect((await chat()).status).toBe(200);
    expect((await state())?.locked).toBeUndefined();
  });

  it("no cards, no free tokens: an account calling with no card asked for is slowed, then paused, across every chat it makes up, until its next card request", async () => {
    const code = async (response: Response) => ((await response.json()) as { error: Row }).error.code;
    const state = async () => ((await (await fromPerson("GET", "/cloud/account")).json()) as CloudAccountState).freeModels;
    const meter = () => harness.row("select calls, input_tokens from cloud_free_model_meters where user_id = ?", OWNER);
    const otherChat = { "x-ade-chat-id": "chat-2" };
    harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-2", ip: PERSON_IP, ua: "ADE/1", device_type: "desktop", os: "macos", country: "US", seen_at: NOW });
    // A chat's first call starts the meter at one call, its tokens once the answer is in.
    const first = await chat();
    expect([first.status, await first.text()]).toEqual([200, SSE]);
    expect(meter()).toEqual({ calls: 1, input_tokens: 1500 });
    expect((await state())?.throttle).toBeUndefined();
    // 199 calls on: the next one goes as usual, and the account is slowed from there.
    harness.exec("update cloud_free_model_meters set calls = 199 where user_id = ?", OWNER);
    expect((await chat()).status).toBe(200);
    expect((await state())?.throttle).toBe("slowed");
    // Slowed: two calls a minute across every chat, then a 429 OpenCode waits out until the next minute.
    expect((await chat({}, otherChat)).status).toBe(200);
    expect((await chat()).status).toBe(200);
    const waited = await chat({}, otherChat);
    expect([waited.status, waited.headers.get("retry-after"), await code(waited)]).toEqual([429, "60", "free_models_no_cards"]);
    clock += 60_000;
    expect((await chat({}, otherChat)).status).toBe(200);
    // 400 calls: paused on every chat, a new one too.
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    expect([await code(await chat()), await code(await chat({}, otherChat))]).toEqual(["free_models_no_cards", "free_models_no_cards"]);
    expect((await state())?.throttle).toBe("paused");
    // A brand-new chat refused while paused still counts as one these models serve, so the ad its
    // refused reply asks for (the person's message alone) lifts the pause.
    harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-3", ip: PERSON_IP, ua: "ADE/1", device_type: "desktop", os: "macos", country: "US", seen_at: NOW });
    expect(await code(await chat({}, { "x-ade-chat-id": "chat-3" }))).toBe("free_models_no_cards");
    const recovery = await fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-3", turnId: "turn-refused", device: DEVICE, messages: [{ role: "user", content: "hi" }],
    }).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    expect(recovery.reason).not.toBe("not_cloud");
    expect(meter()).toEqual({ calls: 0, input_tokens: 0 });
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    adRequests.length = 0;
    // The owner's report counts each account once a stretch.
    expect(harness.rows("select kind, count from cloud_sponsored_days where user_id = '*' and kind in ('fm_slowed', 'fm_paused') order by kind")).toEqual([{ kind: "fm_paused", count: 1 }, { kind: "fm_slowed", count: 1 }]);
    // So does a chat these models last served two days ago: its refused call makes it one they serve today.
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-old", first_at: clock - 3 * DAY, last_at: clock - 2 * DAY, requests: 5 });
    harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-old", ip: PERSON_IP, ua: "ADE/1", device_type: "desktop", os: "macos", country: "US", seen_at: clock });
    expect(await code(await chat({}, { "x-ade-chat-id": "chat-old" }))).toBe("free_models_no_cards");
    const oldRecovery = await fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-old", turnId: "turn-refused-old", device: DEVICE, messages: [{ role: "user", content: "go on" }],
    }).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    expect([oldRecovery.ad != null, meter()]).toEqual([true, { calls: 0, input_tokens: 0 }]);
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    adRequests.length = 0;
    // A card asked for under a finished reply in one of these chats starts it over, whatever Gravity answers.
    const card = (turnId: string) => fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-2", turnId, device: DEVICE, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hi" }],
    }).then((response) => response.json() as Promise<{ ad: Row | null }>);
    expect((await card("turn-1")).ad).toMatchObject({ brand: "Neon" });
    expect(meter()).toEqual({ calls: 0, input_tokens: 0 });
    expect((await chat()).status).toBe(200);
    expect((await state())?.throttle).toBeUndefined();
    // Asked again for the same reply (a reload, a second screen): the same answer, and nothing starts over.
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    expect((await card("turn-1")).ad).toMatchObject({ brand: "Neon" });
    expect(await code(await chat())).toBe("free_models_no_cards");
    expect(adRequests).toHaveLength(1);
    // A day with no call going through starts it over by itself: a pause never holds an account for good.
    clock += DAY + 60_000;
    harness.exec("update cloud_free_model_viewers set seen_at = ?", clock);
    expect((await chat()).status).toBe(200);
    expect(meter()).toMatchObject({ calls: 1 });
  });

  it("the card asked for when the turn's message is sent starts the meter over at the turn's start, once per turn, whenever it was really made: Gravity answered or failed, or the day's limit alone refused it; an ask the rules refuse starts nothing", async () => {
    const code = async (response: Response) => ((await response.json()) as { error: Row }).error.code;
    const meter = () => harness.row("select calls, input_tokens from cloud_free_model_meters where user_id = ?", OWNER);
    const ask = (body: Row = {}) => fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-1", turnId: "msg-1", phase: "send", device: DEVICE, messages: [{ role: "user", content: "hi" }], ...body,
    }).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-1", first_at: NOW - HOUR, last_at: NOW - HOUR, requests: 3 });
    harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 400, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW });
    const paused = { calls: 400, input_tokens: 0 };
    // No yes to the models, or a chat they never served (like any chat on the person's own machine): nothing is
    // asked of Gravity and the meter stays, as for the same ask at a reply's end.
    harness.exec("update cloud_free_model_consent set consent = 'declined' where user_id = ?", OWNER);
    expect(await ask()).toEqual({ ad: null, reason: "consent" });
    harness.exec("update cloud_free_model_consent set consent = 'granted' where user_id = ?", OWNER);
    expect((await ask({ chatId: "chat-unknown" })).ad).toBeNull();
    expect([meter(), adRequests]).toEqual([paused, []]);
    expect(await code(await chat())).toBe("free_models_no_cards");
    // Gravity fails the card request: the partner's failure is never the person's, so the meter starts over; the
    // turn keeps no card (a simulated day below asks it again and again).
    adsDown = true;
    expect(await ask({ turnId: "msg-down" })).toEqual({ ad: null, reason: "no_fill" });
    expect([meter(), adRequests.length]).toEqual([{ calls: 0, input_tokens: 0 }, 1]);
    adsDown = false;
    adRequests.length = 0;
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    // The person sends: the card request goes with the message and the meter starts over before its model call.
    expect((await ask()).ad).toMatchObject({ brand: "Neon" });
    expect(meter()).toEqual({ calls: 0, input_tokens: 0 });
    expect((await chat()).status).toBe(200);
    // The reply's end, under the same turn: the held card, with no second request and nothing started over again.
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    const atEnd = { phase: undefined, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hi" }] };
    expect((await ask(atEnd)).ad).toMatchObject({ brand: "Neon" });
    expect([meter(), adRequests.length]).toEqual([paused, 1]);

    // The day's card requests used up (a busy day): the next turn's ask is refused by that limit alone, and the meter
    // starts over, once: the turn keeps the refusal, so its repeat reads it and starts nothing again.
    harness.exec("insert or replace into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, 'fm_ad', 1000000)", new Date(clock).toISOString().slice(0, 10), OWNER);
    expect(await ask({ turnId: "msg-2" })).toEqual({ ad: null, reason: "limit" });
    expect([meter(), adRequests.length]).toEqual([{ calls: 0, input_tokens: 0 }, 1]);
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    expect(await ask({ turnId: "msg-2" })).toEqual({ ad: null, reason: "limit" });
    expect(meter()).toEqual(paused);
    harness.exec("delete from cloud_sponsored_days where kind = 'fm_ad'");

    // A turn whose first claim died before Gravity answered (its Worker stopped): the reply's end takes it over,
    // and that request stands in for the turn's card request, so the meter starts over.
    harness.insert("cloud_sponsored_turns", {
      user_id: OWNER, chat_id: "chat-1", turn_id: "msg-3", ad_json: null, reason: "pending", created_at: clock - STALE_CLAIM_MS - 1_000, format: "below_reply", placement_id: "ade-desktop-below",
    });
    expect((await ask({ ...atEnd, turnId: "msg-3" })).ad).toMatchObject({ brand: "Neon" });
    expect([meter(), adRequests.length]).toEqual([{ calls: 0, input_tokens: 0 }, 2]);

    // The start over fails after the turn's request went (the database refused the write): nothing of it stays, so the
    // reply's end, reading the kept card, starts the meter over then, and its repeat doesn't again.
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    harness.injectFault((sql) => /update cloud_free_model_meters set calls = 0/.test(sql));
    expect((await ask({ turnId: "msg-4" })).ad).toMatchObject({ brand: "Neon" });
    harness.injectFault(null);
    expect(meter()).toEqual(paused);
    expect((await ask({ ...atEnd, turnId: "msg-4" })).ad).toMatchObject({ brand: "Neon" });
    expect(meter()).toEqual({ calls: 0, input_tokens: 0 });
    harness.exec("update cloud_free_model_meters set calls = 400 where user_id = ?", OWNER);
    expect((await ask({ ...atEnd, turnId: "msg-4" })).ad).toMatchObject({ brand: "Neon" });
    expect([meter(), adRequests.length]).toEqual([paused, 3]);
  });

  it("a paused account's chat these models served days ago: the card asked for as its message is sent, before its refused model call lands, lifts the pause", async () => {
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-old", first_at: clock - 3 * DAY, last_at: clock - 2 * DAY, requests: 5 });
    harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-old", ip: PERSON_IP, ua: "ADE/1", device_type: "desktop", os: "macos", country: "US", seen_at: clock });
    harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 400, input_tokens: 0, since_at: clock - HOUR, updated_at: clock });
    // The app sends the card's ask and the model call at once; the ask lands first.
    const atSend = await fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-old", turnId: "msg-old", phase: "send", device: DEVICE, messages: [{ role: "user", content: "go on" }],
    }).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    expect(atSend.ad).toMatchObject({ brand: "Neon" });
    expect(harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls).toBe(0);
    expect((await chat({}, { "x-ade-chat-id": "chat-old" })).status).toBe(200);
  });

  it.each<[string, number, Row, number, string]>([
    ["Gravity's retry-safe busy answer stays a 429", 429, { code: "provider_rate_limited", message: "busy" }, 429, "provider_rate_limited"],
    ["the person's limit at Gravity is a 4xx OpenCode doesn't retry", 429, { code: "rate_limit_error", message: "limit" }, 403, "free_models_limit"],
    ["a context too long becomes OpenAI's code, for OpenCode to compact", 400, { code: "context_length_exceeded", message: "prompt is too long" }, 400, "context_length_exceeded"],
    ["a refused key is unavailable, with nothing of Gravity's words", 401, { code: "invalid_api_key", message: `Invalid key ${KEY}` }, 424, "free_models_unavailable"],
    ["Gravity failing is unavailable, never a 5xx", 503, { code: "upstream_error", message: "down" }, 424, "free_models_unavailable"],
  ])("%s", async (_label, gravityStatus, error, status, code) => {
    upstream = () => new Response(JSON.stringify({ error }), { status: gravityStatus, headers: { "content-type": "application/json" } });
    const response = await chat();
    const text = await response.text();
    expect([response.status, (JSON.parse(text) as { error: Row }).error.code]).toEqual([status, code]);
    expect(text).not.toContain(KEY);
  });

  // The model list a DAEX Cloud draft picks from: an app released before free models
  // (no `?freeModels=1`) gets the list it always had; DAEX Free Models only where their switch reaches.
  it.each<[string, string, string, boolean, boolean]>([
    ["switch off, an older app", "off", "", false, false],
    ["switch off, an app that knows free models", "off", "?freeModels=1", true, false],
    ["switch on, an older app", "all", "", false, false],
    ["switch on, an app that knows free models", "all", "?freeModels=1", true, true],
  ])("the model list: %s", async (_label, mode, query, zenRows, adeFreeRows) => {
    setting("gravity_inference", mode);
    const catalog = (await (await fromPerson("GET", `/cloud/models${query}`)).json()) as CloudModelCatalog;
    const opencode = catalog.providers.find((provider) => provider.provider === "opencode")!;
    const ids = opencode.models.map((model) => model.id);
    // Free rows (Zen's, the fallback free model) carry `free`; an older app gets none of them.
    expect([
      opencode.models.some((model) => model.free?.badge === "free"),
      ids.some((id) => id.startsWith("opencode/ade-free/")),
      opencode.models.some((model) => model.free?.badge === "ad-supported"),
    ]).toEqual([zenRows, adeFreeRows, adeFreeRows]);
  });

  it("the account state has them only while the switch and keys reach the account; a no on one machine stops them and forgets where the person watched from", async () => {
    const state = async (cf?: Row) => ((await (await fromPerson("GET", "/cloud/account", undefined, cf)).json()) as CloudAccountState).freeModels;
    expect(await state()).toEqual({ modelIds: ["opencode/ade-free/deepseek-v4.1-flash", "opencode/ade-free/glm-5.3-flash"], available: true, consent: "granted", format: "below_reply", test: false });
    expect(await state({ country: "BR" })).toMatchObject({ available: false, reason: "country" });
    expect((await fromPerson("PUT", "/cloud/free-models/consent", { consent: "declined" })).status).toBe(200);
    expect([harness.row("select consent, email_hash from cloud_free_model_consent where user_id = ?", OWNER), harness.rows("select * from cloud_free_model_viewers")]).toEqual([{ consent: "declined", email_hash: null }, []]);
    expect((await state())?.consent).toBe("declined");
    expect(((await (await chat()).json()) as { error: Row }).error.code).toBe("free_models_consent");
    delete (harness.env as unknown as Row).GRAVITY_INFERENCE_KEY;
    expect(await state()).toBeUndefined();
    expect(inference).toEqual([]);
  });

  it("a card request in one of these chats from the account's own cloud computer's network gets no card, asks Gravity nothing and starts no meter over, with Pricing v3 off", async () => {
    const CLOUD_NET = 24940;
    seedComputer(harness, { net_asn: CLOUD_NET });
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-1", first_at: NOW - HOUR, last_at: NOW - 60_000, requests: 3 });
    harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 400, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW });
    const ask = (cf: Row, turnId: string) => fromPerson("POST", "/cloud/sponsored/ad", {
      instanceId: null, chatId: "chat-1", turnId, device: DEVICE, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hi" }],
    }, cf).then((response) => response.json() as Promise<{ ad: Row | null; reason?: string }>);
    expect(await ask({ country: "US", regionCode: "TX", asn: CLOUD_NET }, "turn-cloud")).toEqual({ ad: null, reason: "unverified" });
    expect([adRequests, harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls]).toEqual([[], 400]);
    // The owner hears of it, as under Pricing v3.
    expect(harness.rows("select kind from cloud_abuse_events where user_id = ?", OWNER)).toEqual([{ kind: "free_models_cloud_request" }]);
    // From the person's own network: the card, and the meter starts over.
    expect((await ask({ country: "US", regionCode: "TX", asn: 7922 }, "turn-home")).ad).toMatchObject({ brand: "Neon" });
    expect(harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls).toBe(0);
  });

  describe("the paid fallback", () => {
    const GRAVITY_BUSY = () => new Response(JSON.stringify({ error: { code: "provider_rate_limited", message: "busy" } }), { status: 429, headers: { "content-type": "application/json" } });
    const fallbackStream = (cost: number) => () => new Response([
      `data: {"id":"f1","object":"chat.completion.chunk","model":"deepseek/deepseek-v4.1-flash-1017","choices":[{"index":0,"delta":{"content":"Hi"}}]}`,
      `data: {"id":"f1","object":"chat.completion.chunk","model":"deepseek/deepseek-v4.1-flash-1017","choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":40,"cost":${cost}}}`,
      "data: [DONE]",
      "",
    ].join("\n\n"), { status: 200, headers: { "content-type": "text/event-stream" } });
    const day = new Date(NOW).toISOString().slice(0, 10);
    const spend = () => harness.rows("select user_id, micros, calls from cloud_free_model_spend order by user_id");
    const code = async (response: Response) => ((await response.json()) as { error: Row }).error.code;
    /**
     * Room for one small call's worst case (its bytes as input and 32,000 output tokens at $0.15 and $0.60 a
     * million: under $0.02), never two.
     */
    const ROOM = 30_000;
    /** The account's place in the day, every account's, the chat's `requests` and the meter's `calls`. */
    const counted = () => ({
      account: harness.rows("select count from cloud_sponsored_days where day = ? and user_id = ? and kind = 'fm_request'", day, OWNER)[0]?.count ?? 0,
      all: harness.rows("select count from cloud_sponsored_days where day = ? and user_id = '*' and kind = 'fm_request'", day)[0]?.count ?? 0,
      chat: harness.rows("select requests from cloud_free_model_chats where user_id = ? and chat_id = 'chat-1'", OWNER)[0]?.requests ?? 0,
      meter: harness.rows("select calls from cloud_free_model_meters where user_id = ?", OWNER)[0]?.calls ?? 0,
    });
    /** The spend rows that still hold money or a call (a give-back leaves zeros). */
    const heldSpend = () => spend().filter((row) => row.micros !== 0 || row.calls !== 0);

    beforeEach(() => {
      Object.assign(harness.env, { OPENROUTER_FREE_MODELS_KEY: "sk-or-v1-test", FREE_MODELS_FALLBACK: "on" });
      setting("free_models_fallback", "on");
      setting("free_models_fallback_account_daily_usd", "1");
      upstream = GRAVITY_BUSY;
      fallbackUpstream = fallbackStream(0.000123);
    });

    it.each<[string, () => void, number, string | null, Row?]>([
      ["nothing refused it: the fallback takes it", () => undefined, 200, null],
      ["the alias is one the fallback doesn't serve", () => undefined, 429, "provider_rate_limited", { model: "ade-free/glm-5.3-flash" }],
      ["the switch is off", () => { setting("free_models_fallback", "off"); }, 429, "provider_rate_limited"],
      ["the deploy variable is unset", () => { delete (harness.env as unknown as Row).FREE_MODELS_FALLBACK; }, 429, "provider_rate_limited"],
      ["the key is missing", () => { delete (harness.env as unknown as Row).OPENROUTER_FREE_MODELS_KEY; }, 429, "provider_rate_limited"],
      ["the account is slowed for no ads", () => { harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 200, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW }); }, 429, "provider_rate_limited"],
      ["the account is paused for no ads", () => { harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 400, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW }); }, 403, "free_models_no_cards"],
      ["the account used its minute", () => { harness.insert("cloud_request_windows", { user_id: OWNER, bucket: "free_models", window_start: Math.floor(NOW / 60_000) * 60_000, count: 50 }); }, 429, "free_models_limit"],
      ["the account used its day", () => { harness.insert("cloud_sponsored_days", { day, user_id: OWNER, kind: "fm_request", count: 2900 }); }, 403, "free_models_limit"],
      ["nobody watches the chat", () => { harness.exec("update cloud_free_model_viewers set seen_at = ?", NOW - 11 * 60_000); }, 403, "free_models_not_watched"],
      ["the account never agreed", () => { harness.exec("delete from cloud_free_model_consent"); }, 403, "free_models_consent"],
      ["the account's yes is to terms that name only Gravity", () => { harness.exec("update cloud_free_model_consent set terms_version = 1"); }, 429, "provider_rate_limited"],
      ["the account's yes is to terms that name only Gravity, at `only`", () => {
        (harness.env as unknown as Row).FREE_MODELS_FALLBACK = "only";
        setting("free_models_fallback", "only");
        harness.exec("update cloud_free_model_consent set terms_version = 1");
      }, 429, "provider_rate_limited"],
    ])("Gravity busy, %s", async (_label, arrange, status, errorCode, body = {}) => {
      arrange();
      const response = await chat(body);
      expect([response.status, errorCode ? await code(response) : (await response.text()).includes('"cost":0.000123')]).toEqual([status, errorCode ?? true]);
      expect(fallback).toHaveLength(errorCode ? 0 : 1);
      if (errorCode) {
        expect(spend()).toEqual([]);
        return;
      }
      // Nothing of the account or the person goes, and no host that keeps or trains on prompts.
      const sent = fallback[0]!.body;
      expect([sent.model, sent.provider, sent.max_tokens]).toEqual(["deepseek/deepseek-v4.1-flash-1017:floor", { data_collection: "deny", max_price: { prompt: 0.15, completion: 0.6 } }, 32_000]);
      expect(Object.keys(sent).filter((key) => ["session_id", "email_hash", "user_ip", "user"].includes(key))).toEqual([]);
      expect(JSON.stringify(sent)).not.toContain(OWNER);
    });

    it.each<[string, () => void, "fallback" | "gravity" | "fallback, then gravity", Row?]>([
      ["nothing refused it: the fallback first", () => undefined, "fallback"],
      ["the fallback is down", () => { fallbackUpstream = () => new Response("{}", { status: 503 }); }, "fallback, then gravity"],
      ["the deploy variable allows only `on`", () => { (harness.env as unknown as Row).FREE_MODELS_FALLBACK = "on"; }, "gravity"],
      ["the account is slowed for no ads", () => { harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 200, input_tokens: 0, since_at: NOW - HOUR, updated_at: NOW }); }, "gravity"],
      ["no room on the account's day", () => { harness.insert("cloud_free_model_spend", { day, user_id: OWNER, micros: 1_000_000, calls: 9 }); }, "gravity"],
      ["the alias is one the fallback doesn't serve", () => undefined, "gravity", { model: "ade-free/glm-5.3-flash" }],
    ])("switch at `only`, Gravity open, %s", async (_label, arrange, goes, body = {}) => {
      (harness.env as unknown as Row).FREE_MODELS_FALLBACK = "only";
      setting("free_models_fallback", "only");
      upstream = streamed;
      arrange();
      const response = await chat(body);
      expect(response.status).toBe(200);
      expect([inference.length, fallback.length]).toEqual({ fallback: [0, 1], gravity: [1, 0], "fallback, then gravity": [1, 1] }[goes]);
      if (goes !== "fallback, then gravity") return;
      // The fallback's refusal spent nothing, and the call counts once, by Gravity, which answered it.
      expect(await response.text()).toBe(SSE);
      expect(heldSpend()).toEqual([]);
      expect(counted()).toEqual({ account: 1, all: 1, chat: 1, meter: 1 });
    });

    it.each<[string, Array<number | undefined>, number]>([
      ["an app that states no version", [undefined], 1],
      ["an app that showed version 2", [2], 2],
      ["an app that showed terms newer than the server knows", [99], 2],
      ["an older app after a yes to version 2", [2, undefined], 2],
    ])("a yes from %s is stored with the terms it showed", async (_label, versions, stored) => {
      harness.exec("delete from cloud_free_model_consent");
      for (const termsVersion of versions) {
        expect((await fromPerson("PUT", "/cloud/free-models/consent", { consent: "granted", ...(termsVersion === undefined ? {} : { termsVersion }) })).status).toBe(200);
      }
      expect(harness.row("select consent, terms_version from cloud_free_model_consent where user_id = ?", OWNER)).toEqual({ consent: "granted", terms_version: stored });
      // Any of them runs these models on Gravity (the harness reads no email: the hash stands in).
      harness.exec("update cloud_free_model_consent set email_hash = ?", "e".repeat(64));
      upstream = streamed;
      expect([(await chat()).status, fallback.length, inference.length]).toEqual([200, 0, 1]);
    });

    it("every account's minute at Gravity used: the fallback takes the call, and the chat stays there only 10 minutes from the stretch's start; with no room it waits as before", async () => {
      const gravityMinuteUsed = () => harness.exec("insert or replace into cloud_request_windows (user_id, bucket, window_start, count) values ('*', 'free_models_all', ?, 550)", Math.floor(clock / 60_000) * 60_000);
      const later = (ms: number) => { clock = NOW + ms; harness.exec("update cloud_free_model_viewers set seen_at = ?", clock); };
      gravityMinuteUsed();
      upstream = streamed;
      expect((await chat()).status).toBe(200);
      expect([inference.length, fallback.length]).toEqual([0, 1]);
      // Four minutes on, Gravity has room again, but the chat stays on the fallback (one upstream keeps the cache).
      later(4 * 60_000);
      expect((await (await chat()).text()).includes('"cost":0.000123')).toBe(true);
      expect([inference.length, fallback.length]).toEqual([0, 2]);
      // Eleven minutes from the stretch's start (seven from its last call): Gravity first again.
      later(11 * 60_000);
      expect(await (await chat()).text()).toBe(SSE);
      expect([inference.length, fallback.length]).toEqual([1, 2]);
      gravityMinuteUsed();
      setting("free_models_fallback_account_daily_usd", "5");
      harness.exec("update cloud_free_model_spend set micros = 5000000 where user_id = ?", OWNER);
      const before = counted();
      const waited = await chat();
      expect([waited.status, waited.headers.get("retry-after") != null, await code(waited)]).toEqual([429, true, "free_models_limit"]);
      expect(fallback).toHaveLength(2);
      // A call that went to no upstream keeps no place in the account's day, and the meter didn't move.
      expect(counted()).toEqual(before);
    });

    // A lost answer is never read as free: a stream's headers come before its work, a plain call's work may be done.
    it.each<[string, Row, () => Response, number, string, "given back" | "kept"]>([
      ["a stream whose connection fails before its answer", {}, () => { throw new TypeError("network connection lost"); }, 429, "provider_rate_limited", "given back"],
      ["a plain call whose connection fails before its answer", { stream: false }, () => { throw new TypeError("network connection lost"); }, 429, "provider_rate_limited", "kept"],
      ["a plain call whose answer breaks while it is read", { stream: false }, () => new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("connection reset")) }), { status: 200, headers: { "content-type": "application/json" } }), 424, "free_models_unavailable", "kept"],
    ])("Gravity busy, %s", async (_label, body, answer, status, errorCode, reservation) => {
      fallbackUpstream = answer;
      const response = await chat(body);
      expect([response.status, await code(response), fallback.length]).toEqual([status, errorCode, 1]);
      // The worst case reserved: the request's bytes as sent and its 32,000 output tokens, at $0.15 and $0.60 a million.
      const worst = Math.ceil(new TextEncoder().encode(JSON.stringify(fallback[0]!.body)).byteLength * 0.15 + 32_000 * 0.6);
      expect(heldSpend()).toEqual(reservation === "kept" ? [{ user_id: "*", micros: worst, calls: 1 }, { user_id: OWNER, micros: worst, calls: 1 }] : []);
      // Gravity counted the call before its busy answer; the fallback never counts it again.
      expect(counted()).toEqual({ account: 1, all: 1, chat: 1, meter: 1 });
    });

    it("a call the fallback answered keeps its reservation when its count then fails", async () => {
      (harness.env as unknown as Row).FREE_MODELS_FALLBACK = "only";
      setting("free_models_fallback", "only");
      // The count's own write fails, after the upstream answered.
      harness.exec("create trigger count_fails before insert on cloud_free_model_chats begin select raise(abort, 'count failed'); end");
      await chat().then((response) => response.text(), () => undefined);
      expect(fallback).toHaveLength(1);
      const worst = Math.ceil(new TextEncoder().encode(JSON.stringify(fallback[0]!.body)).byteLength * 0.15 + 32_000 * 0.6);
      expect(heldSpend()).toEqual([{ user_id: "*", micros: worst, calls: 1 }, { user_id: OWNER, micros: worst, calls: 1 }]);
    });

    it("two calls at once never both take the last room; a call that ends gives back all but its real cost, and one the fallback refuses gives back all", async () => {
      // Room for exactly one more worst case on the account's day.
      harness.insert("cloud_free_model_spend", { day, user_id: OWNER, micros: 1_000_000 - ROOM, calls: 4 });
      harness.insert("cloud_free_model_spend", { day, user_id: "*", micros: 1_000_000 - ROOM, calls: 4 });
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      fallbackUpstream = async () => { await held; return fallbackStream(0.000123)(); };
      const first = chat();
      const second = chat();
      // The one with no room waits for Gravity as before: it can answer only after the other took the room.
      const loser = await Promise.race([first, second]);
      expect([loser.status, await code(loser)]).toEqual([429, "provider_rate_limited"]);
      expect(spend().map((row) => [row.calls, (row.micros as number) > 1_000_000 - ROOM / 2])).toEqual([[5, true], [5, true]]);
      release();
      const winner = await (await Promise.all([first, second])).find((response) => response.status === 200)!.text();
      expect(winner).toContain('"cost":0.000123');
      expect(fallback).toHaveLength(1);
      // The stream ended: the reservation became the call's reported cost.
      expect(spend()).toEqual([{ user_id: "*", micros: 1_000_000 - ROOM + 123, calls: 5 }, { user_id: OWNER, micros: 1_000_000 - ROOM + 123, calls: 5 }]);
      // With room again, a call the fallback refused (down) gives everything back and waits for Gravity as before.
      setting("free_models_fallback_account_daily_usd", "2");
      fallbackUpstream = () => new Response("{}", { status: 503 });
      const down = await chat();
      expect([down.status, await code(down), fallback.length]).toEqual([429, "provider_rate_limited", 2]);
      expect(spend()).toEqual([{ user_id: "*", micros: 1_000_000 - ROOM + 123, calls: 5 }, { user_id: OWNER, micros: 1_000_000 - ROOM + 123, calls: 5 }]);
      // A refused key never ends the turn: the call waits for Gravity as before, and nothing is spent.
      fallbackUpstream = () => new Response(JSON.stringify({ error: { code: 401, message: "No auth credentials found" } }), { status: 401, headers: { "content-type": "application/json" } });
      const refused = await chat();
      expect([refused.status, await code(refused), fallback.length]).toEqual([429, "provider_rate_limited", 3]);
      expect(spend()).toEqual([{ user_id: "*", micros: 1_000_000 - ROOM + 123, calls: 5 }, { user_id: OWNER, micros: 1_000_000 - ROOM + 123, calls: 5 }]);
      // The owner's "no room left today" mail: never for one account's room, once a day for every account's.
      // Sent after the answer (`waitUntil`): each call here waits for that work.
      const chatAndItsWork = async () => {
        const work: Array<Promise<unknown>> = [];
        const response = await handleCloudRequest(new Request(`https://directory.test${CHAT}`, {
          method: "POST",
          headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json", "x-ade-chat-id": "chat-1", "cf-connecting-ip": MACHINE_IP },
          body: JSON.stringify({ model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], stream: true }),
        }), harness.env, (promise) => { work.push(promise); });
        const answered = [response.status, await code(response)];
        await Promise.all(work);
        return answered;
      };
      const noRoomMails = () => harness.rows("select alert_key from cloud_owner_alerts where kind = 'free_models_fallback_spend' and alert_key like '%:100'");
      // Past the 15 minutes the refused key paused the fallback for, the same day.
      clock = NOW + 16 * 60_000;
      harness.exec("update cloud_free_model_viewers set seen_at = ?", clock);
      harness.exec("update cloud_free_model_spend set micros = 2000000 where user_id = ?", OWNER);
      expect(await chatAndItsWork()).toEqual([429, "provider_rate_limited"]);
      expect(noRoomMails()).toEqual([]);
      harness.exec("update cloud_free_model_spend set micros = case user_id when '*' then 20000000 else 0 end");
      expect(await chatAndItsWork()).toEqual([429, "provider_rate_limited"]);
      expect(await chatAndItsWork()).toEqual([429, "provider_rate_limited"]);
      expect(noRoomMails()).toEqual([{ alert_key: `free_models_fallback_spend:${day}:20000000:100` }]);
      expect(fallback).toHaveLength(3);
    });
  });
});

describe("Pricing v3's ad price", () => {
  const HOME = 7922;
  const CLOUD_NET = 24940;
  const setting = (key: string, value: string) => harness.exec("insert or replace into cloud_settings (key, value, updated_at) values (?, ?, ?)", key, value, NOW - DAY);
  // Texas by default: a place where ads start on.
  const from = (asn: number, regionCode = "TX", country = "US") => (method: string, path: string, body?: Row, headers: Record<string, string> = {}) => {
    const request = new Request(`https://directory.test${path}`, {
      method,
      headers: { authorization: `Bearer ${tokens[OWNER]}`, "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    Object.defineProperty(request, "cf", { value: { country, regionCode, asn } });
    return handleCloudRequest(request, harness.env);
  };
  const fromHome = from(HOME);
  const sent = async (body: Row, send = fromHome) => (await send("POST", "/cloud/sponsored/sent", { instanceId: INSTANCE, chatId: "chat-1", ...body })).json() as Promise<Row>;
  const priced = (id = INSTANCE) => {
    const row = computer(harness, id);
    return { rate: row.multiplier_milli, adFull: row.ad_full_milli };
  };
  const saveChat = (chatId: string, instanceId = INSTANCE, machineKey = `mk-${instanceId}`) =>
    harness.insert("cloud_chat_copies", { user_id: OWNER, machine_key: machineKey, chat_id: chatId, instance_id: instanceId, r2_key: `chats/${chatId}`, updated_at: NOW });
  const codeOf = async (response: Response) => [response.status, ((await response.clone().json()) as { error?: { code?: string } }).error?.code ?? null];

  beforeEach(() => {
    Object.assign(harness.env, { GRAVITY_API_KEY: "gravity-key", GRAVITY_ADS: "all", PRICING_V3: "all", GRAVITY_CARDS: "all" });
    setting("gravity_ads", "all");
    setting("pricing_v3", "all");
    seedAccount(harness, OWNER);
    harness.insert("cloud_sponsored_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW - DAY, notice_seen_at: NOW - DAY });
  });

  it("at 0 credits, a person's message wakes Free's Small at the price with ads; a wake with no message, an outside agent's, or with ads off stays refused; a paid plan's Small always wakes", async () => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
    seedComputer(harness, { status: "stopped", awake_since: null, multiplier_milli: 500, machine_key: "key-a", ade_features: "chat_queue" });
    provide(harness, INSTANCE, "stopped");
    saveChat("chat-1", INSTANCE, "key-a");
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    const start = (body: Row) => fromHome("POST", `/cloud/instances/${INSTANCE}/start`, body);
    const asleep = () => {
      harness.exec("update cloud_computers set status = 'stopped', awake_since = null, multiplier_milli = 500, ad_full_milli = null where instance_id = ?", INSTANCE);
      harness.exec("delete from cloud_ad_targets");
      provide(harness, INSTANCE, "stopped");
    };

    // No message: Free's Small has its full price, which 0 credits can't pay.
    expect(await codeOf(await start({}))).toEqual([402, "out_of_hours"]);
    // An outside agent naming a message proves nothing (on Free it is refused as an outside agent).
    expect((await start({ origin: "mcp", adProof: { chatId: "chat-1", messageId: "m-0" } })).status).toBe(403);
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([]);
    // A person's message is the proof: the wake goes, at the price with ads.
    expect((await start({ adProof: { chatId: "chat-1", messageId: "m-1" } })).status).toBe(200);
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([{ turn_id: "msg:m-1" }]);
    expect(priced()).toEqual({ rate: 0, adFull: 500 });

    // The chat queue's wake: a person's message is its proof too; an outside agent's isn't.
    asleep();
    const queue = (body: Row) => fromHome("POST", "/cloud/chats/key-a/chat-1/messages", { text: "Fix the footer.", ...body });
    expect(await codeOf(await queue({ messageId: "q-0", origin: "mcp" }))).toEqual([403, "outside_agent_free_plan"]);
    expect((await queue({ messageId: "q-1" })).status).toBe(201);
    // Right after m-1's proof on that computer: a covered message, with its own row.
    expect(harness.rows("select turn_id from cloud_ad_proofs where substr(turn_id, 5) like 'q-%'")).toEqual([{ turn_id: "cov:q-1" }]);

    // Ads off: the message proves nothing, and the wake is refused.
    asleep();
    harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    expect(await codeOf(await start({ adProof: { chatId: "chat-1", messageId: "m-2" } }))).toEqual([402, "out_of_hours"]);
    // An DAEX Free Models chat's ad shows with ads off: its message wakes the Small too.
    Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
    setting("gravity_inference", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-fm", first_at: clock, last_at: clock, requests: 1 });
    saveChat("chat-fm", INSTANCE, "key-a");
    expect((await start({ adProof: { chatId: "chat-fm", messageId: "m-3" } })).status).toBe(200);
    expect(priced()).toEqual({ rate: 0, adFull: 500 });

    // A paid plan's Small costs nothing at either price: it wakes at 0 credits with no message and ads off.
    asleep();
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    harness.exec("update cloud_computers set multiplier_milli = 0 where instance_id = ?", INSTANCE);
    expect((await start({})).status).toBe(200);
  });

  it("a wake's message and a create's first message open a window by the same rule as any message: three per computer and six for the account with no card request behind them, and the refusal says so", async () => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedComputer(harness, { status: "stopped", awake_since: null, multiplier_milli: 500 });
    provide(harness, INSTANCE, "stopped");
    saveChat("chat-1");
    // Free at 0 credits: only the price with ads lets its Small wake.
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    const wake = (messageId: string) => {
      harness.exec("update cloud_computers set status = 'stopped', awake_since = null, multiplier_milli = 500, ad_full_milli = null where instance_id = ?", INSTANCE);
      provide(harness, INSTANCE, "stopped");
      return fromHome("POST", `/cloud/instances/${INSTANCE}/start`, { adProof: { chatId: "chat-1", messageId } });
    };
    // The refusal: its status, why, and when room comes back (a day after the opening that holds it).
    const noRoom = async (response: Response) => {
      const error = ((await response.clone().json()) as { error?: Row }).error;
      return [response.status, error?.adProof ?? null, error?.roomAt ?? null];
    };
    const firstAt = clock;
    // Each once the last one's window ended.
    for (const id of ["m-1", "m-2", "m-3"]) {
      expect((await wake(id)).status).toBe(200);
      clock += 61 * MINUTE;
    }
    // A fourth with no card request on this computer: no proof, 0 credits can't pay the full price, and the refusal says why.
    expect(await noRoom(await wake("m-4"))).toEqual([402, "no_room", firstAt + DAY]);
    expect(harness.rows("select turn_id from cloud_ad_proofs where turn_id = 'msg:m-4'")).toEqual([]);
    // Three more on another computer, deleted since: the account's six are used, and a new computer brings no more.
    seedComputer(harness, { instance_id: SECOND, multiplier_milli: 500 });
    provide(harness, SECOND);
    saveChat("chat-2", SECOND);
    for (const id of ["s-1", "s-2", "s-3"]) {
      expect(await sent({ instanceId: SECOND, chatId: "chat-2", messageId: id })).toEqual({ counted: true });
      clock += 16 * MINUTE;
    }
    harness.exec("update cloud_computers set deleted_at = ? where instance_id = ?", clock, SECOND);
    const create = (requestId: string, messageId: string) => fromHome("POST", "/cloud/instances", {
      type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: requestId }, adProof: { chatId: "chat-new", messageId },
    });
    // The account's pool: its oldest of the six holds it.
    expect(await noRoom(await create("req-one", "first-1"))).toEqual([402, "no_room", firstAt + DAY]);
    // A card request on the first computer backs its messages and clears its own three; the account has room again.
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "turn-1", kind: "reply", instance_id: INSTANCE, at: clock, target_at: clock });
    clock += 16 * MINUTE;
    expect((await wake("m-4")).status).toBe(200);
    // Four openings held (the deleted computer's), so a create's first message takes the fifth and leaves one. Another
    // create lands between that message's proof and its reservation's clear: it sees the message once and takes the last.
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-2", turn_id: "msg:s-4", kind: "sent", instance_id: SECOND, at: clock, target_at: clock });
    harness.exec("update cloud_accounts set test_computers = 5 where user_id = ?", OWNER);
    let raced: Response | null = null;
    landBefore(/update cloud_computers set ad_first_proof = null where instance_id = \? and ad_first_proof = \?/, async () => { raced = await create("req-race", "first-race"); });
    expect((await create("req-two", "first-2")).status).toBe(201);
    expect(raced!.status).toBe(201);
    expect(harness.rows("select multiplier_milli as rate, ad_full_milli as adFull from cloud_computers where instance_id not in (?, ?) and deleted_at is null", INSTANCE, SECOND)).toEqual([{ rate: 0, adFull: 500 }, { rate: 0, adFull: 500 }]);
    // The account's proof rows for the day used up (a loop stop): a wake's message and a create's first message are
    // refused for that, never for room.
    harness.exec(`
      with recursive n (i) as (select 1 union all select i + 1 from n where i < 2500)
      insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, instance_id, phone_id, at) select ?, 'chat-x', 'cov:x-' || i, 'sent', null, null, ? from n
    `, OWNER, clock);
    clock += 61 * MINUTE;
    for (const refused of [await wake("m-5"), await create("req-three", "first-3")]) {
      expect([await codeOf(refused), await noRoom(refused)]).toEqual([[402, "out_of_hours"], [402, null, null]]);
    }
  });

  it("a proof whose row goes before its windows move (the account's deletion lands between them) raises no window and leaves no target behind", async () => {
    seedComputer(harness, { multiplier_milli: 500 });
    provide(harness);
    saveChat("chat-1");
    landBefore(/insert into cloud_sponsored_days \(day, user_id, kind, count\) select \?, '\*'/, async () => {
      harness.exec("delete from cloud_ad_proofs where user_id = ?", OWNER);
      harness.exec("delete from cloud_ad_targets where user_id = ?", OWNER);
    });
    await sent({ messageId: "m-1" });
    expect([harness.rows("select target from cloud_ad_targets"), harness.row("select ad_first_proof_at as at from cloud_accounts where user_id = ?", OWNER).at]).toEqual([[], null]);
  });

  it("a proof for a chat no computer saved holds the price with ads 10 minutes, six window-opening ones a day per computer; a Free Models proof counts only where its chat is saved", async () => {
    seedComputer(harness, { multiplier_milli: 500 });
    seedComputer(harness, { instance_id: "cloud-two", multiplier_milli: 500 });
    provide(harness);
    provide(harness, "cloud-two");
    saveChat("chat-1");
    // A message an older Worker counted without its window (its request cut between the two): the app's retry is a repeat that sets the window back.
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "msg:m-0", kind: "sent", instance_id: INSTANCE, at: clock });
    expect(await sent({ messageId: "m-0" })).toEqual({ counted: false, reason: "repeat" });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    // A saved chat's message: the whole window (60 minutes).
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    clock += 59 * 60_000;
    await harness.tick();
    expect(priced().rate).toBe(0);
    clock += 2 * 60_000;
    await harness.tick();
    expect(priced()).toEqual({ rate: 500, adFull: null });
    // A repeat of a message whose window ended moves nothing.
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: false, reason: "repeat" });
    expect(priced()).toEqual({ rate: 500, adFull: null });

    // A chat no computer saved: 10 minutes.
    expect(await sent({ chatId: "chat-new", messageId: "n-1" })).toEqual({ counted: true });
    expect(priced().rate).toBe(0);
    clock += 9 * 60_000;
    await harness.tick();
    expect(priced().rate).toBe(0);
    clock += 2 * 60_000;
    await harness.tick();
    expect(priced().rate).toBe(500);
    // The same message again once its chat is saved is a repeat, never a second (whole) window.
    saveChat("chat-new");
    expect(await sent({ chatId: "chat-new", messageId: "n-1" })).toEqual({ counted: false, reason: "repeat" });
    expect(priced().rate).toBe(500);
    // Six that open a window a UTC day per computer, then none: another computer has its own six. A card request
    // clears the computer's openings, and once it no longer backs (past `CARD_BACKS_MS`) the next ones open windows
    // again, each past the span a proof covers the next message for. (A backed message counts as a saved chat's.)
    const replyThenUnbacked = () => {
      harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: `reply-${clock}`, kind: "reply", instance_id: INSTANCE, at: clock, target_at: clock });
      clock += 4 * 60 * 60_000 + 60_000;
    };
    for (let n = 2; n <= 6; n += 1) {
      if (n === 2 || n === 5) replyThenUnbacked();
      expect(await sent({ chatId: `chat-new-${n}`, messageId: `n-${n}` })).toEqual({ counted: true });
      expect(harness.row("select turn_id from cloud_ad_proofs where turn_id like ?", `%:n-${n}`).turn_id).toBe(`new:n-${n}`);
      clock += 16 * 60_000;
    }
    expect(await sent({ chatId: "chat-new-7", messageId: "n-7" })).toEqual({ counted: false, reason: "not_cloud" });
    expect(await sent({ instanceId: "cloud-two", chatId: "chat-new-7", messageId: "n-7" })).toEqual({ counted: true });
    // A chat on the capped computer that holds a live phone: the phone has its own twelve, so it counts for the phone alone.
    harness.insert("cloud_phones", {
      phone_id: "ses_cap", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    expect(await sent({ chatId: "chat-new-8", messageId: "n-8", phoneId: "ses_cap" })).toEqual({ counted: true });
    expect(harness.row("select instance_id, phone_id from cloud_ad_proofs where turn_id = 'new:n-8'")).toEqual({ instance_id: null, phone_id: "ses_cap" });
    // A chat another computer saved is not this computer's.
    expect(await sent({ instanceId: "cloud-two", chatId: "chat-1", messageId: "m-2" })).toEqual({ counted: false, reason: "not_cloud" });

    // An DAEX Free Models chat's ad shows with ads off: its proof counts for the computer that saved it, and only that one.
    harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
    setting("gravity_inference", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    for (const chat of ["chat-fm", "chat-fm-new"]) harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: chat, first_at: clock, last_at: clock, requests: 1 });
    saveChat("chat-fm");
    expect(await sent({ instanceId: "cloud-two", chatId: "chat-fm", messageId: "f-1" })).toEqual({ counted: false, reason: "not_cloud" });
    expect(await sent({ instanceId: "cloud-two", chatId: "chat-fm-new", messageId: "f-2" })).toEqual({ counted: false, reason: "not_cloud" });
    expect(harness.row("select fm_proof_at from cloud_ad_targets where target = 'cloud-two'").fm_proof_at).toBeNull();
    expect(await sent({ chatId: "chat-fm", messageId: "f-3" })).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });

    // A brand-new Free Models chat's first reply, asked about before its computer saved the chat: nothing is
    // counted yet (one proof per reply could never name the computer later); the app's second ask, once the
    // copy is saved, counts it for the computer. With no cloud computer named (the person's own machine), it counts at once.
    const ad = (body: Row) => fromHome("POST", "/cloud/sponsored/ad", {
      turnId: "turn-1", messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }],
      device: { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" }, ...body,
    }).then(async (response) => (await response.json()) as { reason?: string });
    for (const chat of ["chat-fm-first", "chat-fm-local"]) harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: chat, first_at: clock, last_at: clock, requests: 1 });
    // The proof, not the meter's once-a-turn start over (`fmr:`).
    const proofOf = (chat: string) => harness.rows("select instance_id from cloud_ad_proofs where chat_id = ? and substr(turn_id, 1, 4) <> 'fmr:'", chat);
    expect((await ad({ instanceId: INSTANCE, chatId: "chat-fm-first" })).reason).toBe("not_cloud");
    expect(proofOf("chat-fm-first")).toEqual([]);
    saveChat("chat-fm-first");
    expect((await ad({ instanceId: INSTANCE, chatId: "chat-fm-first" })).reason).not.toBe("not_cloud");
    expect(proofOf("chat-fm-first")).toEqual([{ instance_id: INSTANCE }]);
    expect((await ad({ chatId: "chat-fm-local" })).reason).not.toBe("not_cloud");
    expect(proofOf("chat-fm-local")).toEqual([{ instance_id: null }]);
    // About 30 requests in a row: a ceiling, not a wait, so a slow CI runner never times it out at the 5 s default.
  }, 30_000);

  it("an old brain's report without fullPriceWork counts as none; unreadable values are none; a late report never undoes a newer one; at pricing_v3 off nothing is kept", async () => {
    seedComputer(harness, { multiplier_milli: 500 });
    seedComputer(harness, { instance_id: SECOND, multiplier_milli: 500 });
    provide(harness);
    provide(harness, SECOND);
    saveChat("chat-1");
    saveChat("chat-2", SECOND);
    const report = (id: string, extra: Row, reportedAt: number) =>
      from(CLOUD_NET)("POST", `/cloud/instances/${id}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: 1, reportedAt, ...extra });
    const target = (id: string) => harness.rows("select full_work from cloud_ad_targets where target = ?", id);

    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    // A new brain names a CLI session: the full price.
    clock += 1000;
    expect((await report(INSTANCE, { fullPriceWork: ["cli_session"] }, clock)).status).toBe(200);
    expect(target(INSTANCE)).toEqual([{ full_work: '["cli_session"]' }]);
    expect(priced().rate).toBe(500);
    // The same computer now runs an older brain: no field means none, the ad price comes back.
    clock += 1000;
    expect((await report(INSTANCE, {}, clock)).status).toBe(200);
    expect(target(INSTANCE)).toEqual([{ full_work: "[]" }]);
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    // Unreadable values (null, a string, an object) are none too.
    for (const bad of [null, "cli_session", { cli_session: true }]) {
      clock += 1000;
      expect((await report(INSTANCE, { fullPriceWork: ["automation"] }, clock)).status).toBe(200);
      expect(priced().rate).toBe(500);
      clock += 1000;
      expect((await report(INSTANCE, { fullPriceWork: bad }, clock)).status).toBe(200);
      expect(priced().rate).toBe(0);
    }
    // A late new-brain report (older reportedAt) never undoes the old brain's newer none.
    expect((await report(INSTANCE, { fullPriceWork: ["cli_session"] }, clock - 500)).status).toBe(200);
    expect(priced().rate).toBe(0);
    // A computer with no kept row: an old brain's report adds none, and its price is untouched.
    const before = target(SECOND);
    expect((await report(SECOND, {}, clock)).status).toBe(200);
    expect(target(SECOND)).toEqual(before);
    expect(priced(SECOND).rate).toBe(500);
    // At pricing_v3 off, a new brain's work is never kept (nothing turns into a price later).
    setting("pricing_v3", "off");
    Object.assign(harness.env, { PRICING_V3: "off" });
    clock += 1000;
    expect((await report(SECOND, { fullPriceWork: ["cli_session"] }, clock)).status).toBe(200);
    expect(target(SECOND)).toEqual(before);
  });

  it.each([
    { name: "nothing else runs", busyWithoutAgent: false },
    { name: "a waiting provider sign-in keeps the brain busy", busyWithoutAgent: true },
  ])("an outside agent's computer keeps the full price until the report with no agent after its turn ($name), whatever order reports come in, or 30 minutes with no turn", async ({ busyWithoutAgent }) => {
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'plus', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    // A computer an outside agent made (DAEX MCP), awake, its brain checking in.
    expect((await fromHome("POST", "/cloud/instances", { type: "default", resources: { cpu: 4, memory: 8 }, metadata: { ade_made_by_agent: "mcp" } })).status).toBe(201);
    const id = String(harness.rows("select instance_id from cloud_computers")[0]!.instance_id);
    harness.exec("update cloud_computers set status = 'running', awake_since = ?, status_changed_at = ?, machine_key = 'key-x', ade_features = 'chat_queue' where instance_id = ?", clock, clock, id);
    harness.insert("machines", { user_id: OWNER, machine_key: "key-x", last_seen_at: clock });
    provide(harness, id, "running");
    saveChat("chat-x", id, "key-x");
    const seen = () => harness.exec("update machines set last_seen_at = ? where machine_key = 'key-x'", clock);
    // `turn`: the agent's turn runs. A waiting sign-in (`claude setup-token`) keeps the brain busy with no agent.
    const report = (turn: boolean, reportedAt: number) => {
      const busy = turn || busyWithoutAgent;
      // From the computer's own network (a report sets it), never the person's.
      return from(CLOUD_NET)("POST", `/cloud/instances/${id}/activity`, { busy, idleSince: busy ? null : reportedAt - 1000, sleepsAt: busy ? null : reportedAt + HOUR, runningAgents: turn ? 1 : 0, reportedAt });
    };
    const onAd = () => priced(id).adFull != null;

    // A person's proof: the agent's work holds the full price while its turn may still begin.
    expect(await sent({ instanceId: id, chatId: "chat-x", messageId: "p-1" })).toEqual({ counted: true });
    expect(onAd()).toBe(false);
    // No turn in 30 minutes: the price with ads.
    clock += 29 * 60_000;
    seen();
    await harness.tick();
    expect(onAd()).toBe(false);
    clock += 2 * 60_000;
    seen();
    await harness.tick();
    expect(onAd()).toBe(true);

    // An outside agent's message through the account: the full price again.
    expect(await sent({ instanceId: id, chatId: "chat-x", messageId: "p-2" })).toEqual({ counted: true });
    expect((await fromHome("POST", "/cloud/chats/key-x/chat-x/messages", { messageId: "a-1", text: "Run the tests.", origin: "mcp" })).status).toBe(201);
    expect(onAd()).toBe(false);
    // A report with an agent running, written 2 s before the message and arriving after it, is not the turn's begin.
    expect((await report(true, clock - 2_000)).status).toBe(200);
    expect(onAd()).toBe(false);
    // No agent before the turn began (the brain hadn't picked the message up): still full.
    clock += 60_000;
    expect((await report(false, clock)).status).toBe(200);
    expect(onAd()).toBe(false);
    clock += 60_000;
    const busyAt = clock;
    expect((await report(true, busyAt)).status).toBe(200);
    expect(onAd()).toBe(false);
    // A report with no agent written before the turn's, arriving late, never ends it.
    clock += 60_000;
    expect((await report(false, busyAt - 30_000)).status).toBe(200);
    expect(onAd()).toBe(false);
    // The report with no agent after the turn ends it, busy or not: the price with ads.
    expect((await report(false, clock)).status).toBe(200);
    expect(onAd()).toBe(true);
  });

  it("on Free a yes from before Pricing v3 counts as the notice seen for every proof, the notice still shows once and its no turns ads off at once; on a paid plan the yes waits for the notice where ads are asked first", async () => {
    const V3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
      const ad = { adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1" };
      return new Response(JSON.stringify([ad]), { status: 200, headers: { "content-type": "application/json" } });
    });
    harness.exec("update cloud_sponsored_consent set notice_seen_at = null where user_id = ?", OWNER);
    seedComputer(harness, { multiplier_milli: 500 });
    provide(harness);
    saveChat("chat-1");
    const ads = async (send = fromHome) => ((await (await send("GET", "/cloud/account", undefined, V3)).json()) as CloudAccountState).pricing?.ads;
    const card = async (turnId: string, send = fromHome) => (await send("POST", "/cloud/sponsored/ad", {
      instanceId: INSTANCE, chatId: "chat-1", turnId, device: { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" },
      messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }],
    }, V3)).json() as Promise<{ ad: Row | null; reason?: string }>;
    const proofs = () => harness.rows("select turn_id from cloud_ad_proofs order by turn_id").map((row) => row.turn_id);

    // The read says ads are on, and the notice is still due (the app shows it once in the chat).
    expect(await ads()).toMatchObject({ on: true, noticeSeen: false });
    // The person's message and the reply's ad are proofs: the Small runs at the price with ads.
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    expect((await card("turn-1")).ad).toMatchObject({ brand: "Neon" });
    expect(proofs()).toEqual(["msg:m-1", "turn-1"]);

    // "Turn off ads" on the notice: off at once, the notice seen, the full price.
    expect((await fromHome("PUT", "/cloud/sponsored/consent", { consent: "declined", noticeSeen: true }, V3)).status).toBe(200);
    expect(await ads()).toMatchObject({ on: false, noticeSeen: true });
    expect(priced()).toEqual({ rate: 500, adFull: null });
    expect(await sent({ messageId: "m-2" })).toEqual({ counted: false, reason: "ads_off" });
    expect(await card("turn-2")).toEqual({ ad: null, reason: "consent" });

    // On a paid plan the same yes waits for the notice where ads are asked first (California): no proof, no ad.
    // (Where ads start on, no no on record is ads on: the first message table's Texas rows.)
    const california = from(HOME, "CA");
    harness.exec("update cloud_sponsored_consent set consent = 'granted', notice_seen_at = null where user_id = ?", OWNER);
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    expect(await ads(california)).toMatchObject({ on: false, noticeSeen: false });
    expect(await sent({ messageId: "m-3" }, (method, path, body) => california(method, path, body, V3))).toEqual({ counted: false, reason: "ads_off" });
    expect(await card("turn-3", california)).toEqual({ ad: null, reason: "notice" });
    expect(proofs()).toEqual(["msg:m-1", "turn-1"]);
  });

  // Where ads start on, a Pricing v3 app's account that never answered: told, not asked.
  const startsOnSetup = () => {
    const inner = globalThis.fetch;
    const gravity: Row[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
      gravity.push(JSON.parse(String(init?.body ?? (input instanceof Request ? await input.clone().text() : "{}"))) as Row);
      const ad = { adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1" };
      return new Response(JSON.stringify([ad]), { status: 200, headers: { "content-type": "application/json" } });
    });
    harness.exec("delete from cloud_sponsored_consent where user_id = ?", OWNER);
    seedComputer(harness, { multiplier_milli: 500 });
    provide(harness);
    saveChat("chat-1");
    const V3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const at = (regionCode: string, country = "US") => (method: string, path: string, body?: Row, headers: Record<string, string> = {}) => from(HOME, regionCode, country)(method, path, body, { ...V3, ...headers });
    const texas = at("TX");
    const ads = async (send = texas) => ((await (await send("GET", "/cloud/account")).json()) as CloudAccountState).pricing?.ads;
    const card = async (turnId: string, send = texas, body: Row = {}) => (await send("POST", "/cloud/sponsored/ad", {
      instanceId: INSTANCE, chatId: "chat-1", turnId, device: { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" },
      messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }], ...body,
    })).json() as Promise<{ ad: Row | null; reason?: string }>;
    const shownAt = () => harness.row("select ad_notice_shown_at from cloud_accounts where user_id = ?", OWNER).ad_notice_shown_at;
    return { gravity, V3, at, texas, ads, card, shownAt };
  };

  it("where ads start on, a Pricing v3 app's never-asked account has ads on from the first message; its first reply's ad request delivers the notice (a proof, no ad, nothing sent) and ads show from the next one; Turn off is the full price at once, and a later yes needs no notice; California, a place with no ads, a GPC browser and an older app stay as they were", async () => {
    const { gravity, at, texas, ads, card, shownAt } = startsOnSetup();
    const california = at("CA");
    const france = at("", "FR");
    const gpc = (method: string, path: string, body?: Row) => texas(method, path, body, { "sec-gpc": "1" });
    const proofs = () => harness.rows("select turn_id from cloud_ad_proofs order by turn_id").map((row) => row.turn_id);
    const kept = () => harness.rows("select turn_id from cloud_sponsored_turns").length + harness.rows("select user_id from cloud_sponsored_viewers").length;

    // California, a place with no ads, an older app (no `X-ADE-Pricing: 3`) and a GPC browser: off, as before; no proof, no mark, nothing sent.
    expect(await ads(california)).toMatchObject({ on: false, startsOn: false, noticeSeen: false, noticeDue: false });
    expect(await sent({ messageId: "ca-1" }, california)).toEqual({ counted: false, reason: "ads_off" });
    expect(await card("ca-turn", california)).toEqual({ ad: null, reason: "consent" });
    expect(await ads(france)).toMatchObject({ available: false, on: false, noticeDue: false });
    expect(await sent({ messageId: "fr-1" }, france)).toEqual({ counted: false, reason: "no_ads_here" });
    expect(await card("fr-turn", france)).toEqual({ ad: null, reason: "country" });
    expect(await sent({ messageId: "old-1" })).toEqual({ counted: false, reason: "ads_off" });
    expect(await card("old-turn", fromHome)).toEqual({ ad: null, reason: "consent" });
    expect(await sent({ messageId: "gpc-1" }, gpc)).toEqual({ counted: false, reason: "ads_off" });
    expect(harness.row("select consent, source from cloud_sponsored_consent where user_id = ?", OWNER)).toEqual({ consent: "declined", source: "gpc" });
    harness.exec("delete from cloud_sponsored_consent where user_id = ?", OWNER);
    expect([proofs(), shownAt(), gravity.length, priced()]).toEqual([[], null, 0, { rate: 500, adFull: null }]);

    // Texas, never asked: on from the first message; the notice is due.
    expect(await ads()).toMatchObject({ on: true, startsOn: true, noticeSeen: false, noticeDue: true });
    expect(await sent({ messageId: "m-1" }, texas)).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    // The first reply's ad request delivers the notice: a proof, no ad, nothing reaches Gravity or is kept; the notice is marked delivered.
    expect(await card("turn-1")).toEqual({ ad: null, reason: "notice" });
    expect(proofs()).toEqual(["msg:m-1", "turn-1"]);
    expect([gravity.length, kept(), shownAt()]).toEqual([0, 0, clock]);
    expect(await ads()).toMatchObject({ on: true, noticeSeen: false, noticeDue: false });
    // The next reply's ad: from Gravity, as after a yes, with no hashed email; still no answer saved.
    expect((await card("turn-2")).ad).toMatchObject({ brand: "Neon" });
    expect(gravity).toHaveLength(1);
    expect(JSON.stringify(gravity[0])).not.toContain("hashed_email");
    expect(harness.rows("select consent from cloud_sponsored_consent")).toEqual([]);

    // "Turn off ads": the full price at once, no ad, no proof.
    expect((await texas("PUT", "/cloud/sponsored/consent", { consent: "declined", noticeSeen: true })).status).toBe(200);
    expect(priced()).toEqual({ rate: 500, adFull: null });
    expect(await ads()).toMatchObject({ on: false, noticeSeen: true, noticeDue: false });
    expect(await sent({ messageId: "m-2" }, texas)).toEqual({ counted: false, reason: "ads_off" });
    expect(await card("turn-3")).toEqual({ ad: null, reason: "consent" });
    expect(gravity).toHaveLength(1);

    // Turned on again in Settings, days later: a real yes rules, whatever the mark or the 24 hours.
    clock += 3 * DAY;
    harness.exec("update cloud_accounts set ad_notice_shown_at = null where user_id = ?", OWNER);
    expect((await texas("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true, noticeSeen: true })).status).toBe(200);
    expect(await sent({ messageId: "m-3" }, texas)).toEqual({ counted: true });
    expect((await card("turn-4")).ad).toMatchObject({ brand: "Neon" });
    expect(await ads()).toMatchObject({ on: true, noticeDue: false });
  });

  // Every place a person's app asks for a reply's ad delivers the notice; a DAEX Free Models chat's ad doesn't.
  it.each<[string, Row, boolean]>([
    ["a cloud chat on the desktop", {}, true],
    ["a cloud chat on the web", { surface: "web" }, true],
    ["a cloud chat on the phone", { device: { type: "mobile", os: "ios", osVersion: "27.0" } }, true],
    ["a chat on the person's own computer that holds the cloud iPhone", { instanceId: null, phoneId: "ses_held" }, true],
    ["a DAEX Free Models chat", { chatId: "chat-fm" }, false],
  ])("where ads start on, the first reply's ad request from %s delivers the notice", async (_label, body, delivers) => {
    const { gravity, card, shownAt } = startsOnSetup();
    harness.insert("cloud_phones", {
      phone_id: "ses_held", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
    setting("gravity_inference", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-fm", first_at: clock, last_at: clock, requests: 1 });
    saveChat("chat-fm");
    const first = await card("turn-1", undefined, body);
    expect([first.reason === "notice", shownAt() != null]).toEqual([delivers, delivers]);
    if (!delivers) return;
    expect(gravity).toHaveLength(0);
    expect((await card("turn-2", undefined, body)).ad).toMatchObject({ brand: "Neon" });
  });

  it("the card asked for when the turn's message is sent is no proof and delivers no notice: the ask at the reply's end with its text does both, reading the held card with no second request", async () => {
    const { gravity, card, shownAt } = startsOnSetup();
    // The proofs: never the send's mark of its card request (`ask:`), which only backs the computer's messages.
    const proofs = () => harness.rows("select turn_id from cloud_ad_proofs where substr(turn_id, 1, 4) not in ('ask:', 'fmr:') order by turn_id").map((row) => row.turn_id);
    const marks = () => harness.rows("select turn_id, target_at from cloud_ad_proofs where substr(turn_id, 1, 4) = 'ask:'");
    // Gravity's ad requests only: the ones that carry the conversation.
    const asked = () => gravity.filter((row) => row.messages).length;
    const atSend = { phase: "send", messages: [{ role: "user", content: "set up a database" }] };
    // An ask at the reply's end with no text asks Gravity for nothing: it proves nothing and delivers no notice.
    expect(await card("key-0", undefined, { messages: [] })).toEqual({ ad: null, reason: "no_fill" });
    expect([proofs(), shownAt(), asked(), priced()]).toEqual([[], null, 0, { rate: 500, adFull: null }]);
    // The notice is due: the send's ask gets none, proves nothing and marks nothing; Gravity isn't asked.
    expect(await card("key-1", undefined, atSend)).toEqual({ ad: null, reason: "notice" });
    expect([proofs(), shownAt(), asked(), priced()]).toEqual([[], null, 0, { rate: 500, adFull: null }]);
    // The reply's end delivers it, and is the reply's proof: the price with ads.
    expect(await card("key-1")).toEqual({ ad: null, reason: "notice" });
    expect([proofs(), shownAt(), asked(), priced()]).toEqual([["key-1"], clock, 0, { rate: 0, adFull: 500 }]);
    // The next turn: its send's ask is Gravity's one request, and no proof.
    clock += 2 * HOUR;
    await harness.tick();
    expect(priced()).toEqual({ rate: 500, adFull: null });
    expect((await card("key-2", undefined, atSend)).ad).toMatchObject({ brand: "Neon" });
    expect([proofs(), asked(), priced()]).toEqual([["key-1"], 1, { rate: 500, adFull: null }]);
    expect(marks()).toEqual([{ turn_id: "ask:key-2", target_at: null }]);
    // Its reply's end: the proof, and the held card with nothing more sent.
    expect((await card("key-2")).ad).toMatchObject({ brand: "Neon" });
    expect([proofs(), asked(), priced()]).toEqual([["key-1", "key-2"], 1, { rate: 0, adFull: 500 }]);
  });

  // The account's day behind its proofs: Gravity answers no card to every ask; `asked` counts the requests.
  const proofDaySetup = () => {
    const inner = globalThis.fetch;
    const gravity = { asked: 0 };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
      gravity.asked += 1;
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    seedComputer(harness, { multiplier_milli: 500 });
    provide(harness);
    saveChat("chat-1");
    const card = async (turnId: string, body: Row = {}) => (await fromHome("POST", "/cloud/sponsored/ad", {
      instanceId: INSTANCE, chatId: "chat-1", turnId, device: { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" },
      messages: [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }], ...body,
    })).json() as Promise<{ ad: Row | null; reason?: string }>;
    const counted = (turnId: string) => harness.rows("select 1 from cloud_ad_proofs where turn_id = ?", turnId).length === 1;
    return { gravity, card, counted, day: new Date(NOW).toISOString().slice(0, 10) };
  };

  it("a message's proof needs a card request behind it: steering a turn always counts; every message counts for 4 hours after a card request on its computer, then three that open a window, for a day; 2,500 proofs a day", async () => {
    const { gravity, card, counted } = proofDaySetup();
    // The turn's message opens the window; 30 more that steer the turn are covered: each counts and holds the price.
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    for (let n = 1; n <= 30; n += 1) {
      clock += 20_000;
      expect(await sent({ messageId: `steer-${n}` })).toEqual({ counted: true });
      expect(priced().rate).toBe(0);
    }
    // The window runs from the last of them, and no further: a covered message's row covers no later one.
    clock += 59 * MINUTE;
    await harness.tick();
    expect(priced().rate).toBe(0);
    clock += 2 * MINUTE;
    await harness.tick();
    expect(priced()).toEqual({ rate: 500, adFull: null });
    // Two more open a window with no reply seen; the fourth doesn't count.
    expect(await sent({ messageId: "m-2" })).toEqual({ counted: true });
    clock += 16 * MINUTE;
    expect(await sent({ messageId: "m-3" })).toEqual({ counted: true });
    clock += 16 * MINUTE;
    expect(await sent({ messageId: "m-4" })).toEqual({ counted: false, reason: "not_cloud" });
    // The last counted window still holds; at its end the price is the full one.
    expect(priced().rate).toBe(0);
    clock += 45 * MINUTE;
    await harness.tick();
    expect(priced()).toEqual({ rate: 500, adFull: null });
    // A reply's ask with its text: the card request and the reply's proof. It backs the computer: every
    // message there counts for 4 hours, however spaced, and the three before it no longer count against it.
    const asked = gravity.asked;
    expect(await card("turn-1")).toEqual({ ad: null, reason: "no_fill" });
    expect([counted("turn-1"), gravity.asked - asked, priced().rate]).toEqual([true, 1, 0]);
    const afterReply = clock;
    for (let n = 1; n <= 12; n += 1) {
      clock += 20 * MINUTE;
      expect(await sent({ messageId: `b-${n}` })).toEqual({ counted: true });
    }
    // Past the 4 hours (and the last one's cover): three that open a window, then none.
    clock = afterReply + 4 * HOUR + 16 * MINUTE;
    const firstOpen = clock;
    for (const id of ["m-4", "m-5", "m-6"]) {
      expect(await sent({ messageId: id })).toEqual({ counted: true });
      clock += 20 * MINUTE;
    }
    expect(await sent({ messageId: "m-7" })).toEqual({ counted: false, reason: "not_cloud" });
    // Nothing holds past a day: the oldest of the three goes, and makes room for one.
    clock = firstOpen + DAY + MINUTE;
    expect(await sent({ messageId: "m-7" })).toEqual({ counted: true });
    clock += 16 * MINUTE;
    expect(await sent({ messageId: "m-8" })).toEqual({ counted: false, reason: "not_cloud" });

    // 2,500 proofs a UTC day, of every kind: the last counts, the next doesn't.
    const dayStart = Date.parse(`${new Date(clock).toISOString().slice(0, 10)}T00:00:00Z`);
    const todayCount = () => harness.row("select count(*) as n from cloud_ad_proofs where user_id = ? and at >= ?", OWNER, dayStart).n as number;
    // A message whose two targets take two rows (backed on the computer, covered on the live phone) fits whole or not at all.
    harness.insert("cloud_phones", {
      phone_id: "ses_day", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "turn-backs", kind: "reply", instance_id: INSTANCE, at: clock, target_at: clock });
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-p", turn_id: "msg:p-1", kind: "sent", phone_id: "ses_day", at: clock - 5 * MINUTE, target_at: clock - 5 * MINUTE });
    harness.exec(
      "with recursive n(i) as (select 1 union all select i + 1 from n where i < ?) insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, at) select ?, 'chat-local', 'local-' || i, 'reply', ? from n",
      PROOFS_A_DAY - 1 - todayCount(), OWNER, clock,
    );
    expect(await sent({ messageId: "two-1", phoneId: "ses_day" })).toEqual({ counted: false, reason: "not_cloud" });
    expect(todayCount()).toBe(PROOFS_A_DAY - 1);
    expect((await card("turn-2")).reason).toBe("no_fill");
    expect((await card("turn-3")).reason).toBe("no_fill");
    expect([counted("turn-2"), counted("turn-3")]).toEqual([true, false]);
    // The next UTC day starts over.
    clock = dayStart + DAY + HOUR;
    expect((await card("turn-4")).reason).toBe("no_fill");
    expect(counted("turn-4")).toBe(true);
  }, 30_000);

  it("with ads off, a DAEX Free Models chat's messages on a computer count by the same rule: three that open a window ahead of a reply's proof there", async () => {
    const { gravity, card, counted } = proofDaySetup();
    harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
    setting("gravity_inference", "testers");
    harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-fm", first_at: clock, last_at: clock, requests: 1 });
    saveChat("chat-fm");
    for (let n = 1; n <= 3; n += 1) {
      expect(await sent({ chatId: "chat-fm", messageId: `f-${n}` })).toEqual({ counted: true });
      clock += 16 * MINUTE;
    }
    expect(await sent({ chatId: "chat-fm", messageId: "f-4" })).toEqual({ counted: false, reason: "not_cloud" });
    // The chat's card request: its reply's proof, and room again.
    expect(await card("turn-fm", { chatId: "chat-fm" })).toEqual({ ad: null, reason: "no_fill" });
    expect([counted("turn-fm"), gravity.asked]).toEqual([true, 1]);
    clock += 16 * MINUTE;
    expect(await sent({ chatId: "chat-fm", messageId: "f-4" })).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
  });

  // A person's press of Start, Wake or Try again (`POST /cloud/sponsored/started`), sent by the app before the start.
  const started = async (startId: string, instanceId = INSTANCE, send = fromHome) => {
    const response = await send("POST", "/cloud/sponsored/started", { instanceId, startId });
    return response.status === 200 ? await response.json() as Row : response.status;
  };
  type StartCase = { press?: false; adsOff?: true; country?: "FR"; ownNet?: true; otherAccount?: true; awake?: true; v3Off?: true; zero?: true };
  it.each<[string, StartCase, Row | number | null, number, { rate: number; adFull: number | null }]>([
    ["a person's press, from home with ads on", {}, { counted: true }, 200, { rate: 0, adFull: 500 }],
    ["no press: an older app, the CLI's `daex cloud wake`, an agent's or an automation's wake", { press: false }, null, 200, { rate: 500, adFull: null }],
    ["a person's press with ads off", { adsOff: true }, { counted: false, reason: "ads_off" }, 200, { rate: 500, adFull: null }],
    ["a person's press from a country with no ads", { country: "FR" }, { counted: false, reason: "no_ads_here" }, 200, { rate: 500, adFull: null }],
    ["a press from the network of the account's own cloud computers", { ownNet: true }, { counted: false, reason: "unverified" }, 200, { rate: 500, adFull: null }],
    ["a press naming another account's computer", { otherAccount: true }, { counted: false, reason: "not_cloud" }, 200, { rate: 500, adFull: null }],
    ["a press on a computer awake for a while already", { awake: true }, { counted: false, reason: "awake" }, 200, { rate: 500, adFull: null }],
    ["a press while Pricing v3 doesn't reach the account", { v3Off: true }, 404, 200, { rate: 500, adFull: null }],
    ["at 0 credits, a person's press wakes Free's Small at the price with ads", { zero: true }, { counted: true }, 200, { rate: 0, adFull: 500 }],
    ["at 0 credits, a wake with no press stays refused", { zero: true, press: false }, null, 402, { rate: 500, adFull: null }],
  ])("a person's Start counts as use: %s", async (_name, c, answer, startStatus, after) => {
    seedComputer(harness, c.awake
      ? { multiplier_milli: 500, awake_since: clock - 10 * MINUTE, status_changed_at: clock - 10 * MINUTE }
      : { status: "stopped", awake_since: null, multiplier_milli: 500, ...(c.ownNet ? { net_asn: CLOUD_NET } : {}) });
    provide(harness, INSTANCE, c.awake ? "running" : "stopped");
    if (c.otherAccount) seedComputer(harness, { instance_id: SECOND, user_id: OTHER, status: "stopped", awake_since: null, multiplier_milli: 500 });
    if (c.adsOff) harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    if (c.v3Off) setting("pricing_v3", "off");
    if (c.zero) harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    const send = c.country ? from(HOME, "", c.country) : c.ownNet ? from(CLOUD_NET) : fromHome;
    if (c.press !== false) expect(await started("press-1", c.otherAccount ? SECOND : INSTANCE, send)).toEqual(answer);
    // Then the start itself, as every app and the CLI send it.
    const start = await fromHome("POST", `/cloud/instances/${INSTANCE}/start`, {});
    expect(start.status).toBe(startStatus);
    expect(priced()).toEqual(after);
    // A press counts once: the same press again is a repeat, with one proof row.
    if (answer && typeof answer === "object" && answer.counted) {
      expect(await started("press-1")).toEqual({ counted: false, reason: "repeat" });
      expect(harness.rows("select chat_id, turn_id from cloud_ad_proofs")).toEqual([{ chat_id: `start:${INSTANCE}`, turn_id: "msg:start.press-1" }]);
    } else if (!c.otherAccount) {
      expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([]);
    }
  });

  it("a person's Start with no message: the price with ads from the wake's first minute to the exact end of the window, then the full price", async () => {
    // A Medium, asleep, its brain checking in once it wakes.
    seedComputer(harness, { cpu: 4, memory_gb: 8, status: "stopped", awake_since: null, machine_key: "mk-tick" });
    provide(harness, INSTANCE, "stopped").resources = { cpu: 4, memory: 8, disk: 4 };
    harness.insert("machines", { user_id: OWNER, machine_key: "mk-tick", last_seen_at: clock });
    const pressedAt = clock;
    expect(await started("press-1")).toEqual({ counted: true });
    expect((await fromHome("POST", `/cloud/instances/${INSTANCE}/start`, {})).status).toBe(200);
    const ad = priced();
    expect(ad.adFull).not.toBeNull();
    expect(Number(ad.rate)).toBeLessThan(Number(ad.adFull));
    expect(computer(harness).awake_since).toBe(pressedAt);
    const before = usedMilli(harness);
    // Two minutes past the window's end, with no message: back on the full price from the window's end.
    clock = pressedAt + 62 * MINUTE;
    harness.exec("update machines set last_seen_at = ? where machine_key = 'mk-tick'", clock);
    await harness.tick();
    expect(priced()).toEqual({ rate: ad.adFull, adFull: null });
    expect(usedMilli(harness) - before).toBe(Math.round(60 * MINUTE * Number(ad.rate) / HOUR) + Math.round(2 * MINUTE * Number(ad.adFull) / HOUR));
  });

  it("a person's Start opens a window by the message rule: a message soon after it costs no room, and three presses with no card request on a computer use its room", async () => {
    seedComputer(harness, { status: "stopped", awake_since: null, multiplier_milli: 500 });
    provide(harness, INSTANCE, "stopped");
    saveChat("chat-1");
    const asleep = () => harness.exec("update cloud_computers set status = 'stopped', awake_since = null where instance_id = ?", INSTANCE);
    expect(await started("press-1")).toEqual({ counted: true });
    // The person's first message a few minutes after the press: covered, so it opens no window of its own.
    clock += 5 * MINUTE;
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    expect(harness.rows("select turn_id from cloud_ad_proofs where turn_id like '%m-1'")).toEqual([{ turn_id: "cov:m-1" }]);
    // Two more presses, each after the last window ended: the computer's room is used.
    for (const id of ["press-2", "press-3"]) {
      clock += 61 * MINUTE;
      asleep();
      expect(await started(id)).toEqual({ counted: true });
    }
    clock += 61 * MINUTE;
    asleep();
    expect(await started("press-4")).toEqual({ counted: false, reason: "not_cloud" });
    expect(priced()).toEqual({ rate: 500, adFull: null });
    // A press refused for room waits for nothing: no row is kept for it.
    expect(harness.rows("select turn_id from cloud_ad_proofs where turn_id like '%press-4'")).toEqual([]);
    // A card request on the computer backs it: the next press counts with no room needed.
    harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "turn-1", kind: "reply", instance_id: INSTANCE, at: clock, target_at: clock });
    expect(await started("press-5")).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    // The owner's day count keeps presses apart from messages.
    expect(harness.rows("select kind, count from cloud_sponsored_days where user_id = '*' and kind in ('start:linux', 'sent:linux') order by kind"))
      .toEqual([{ kind: "sent:linux", count: 1 }, { kind: "start:linux", count: 4 }]);
  });

  it("messages a little under the cover's span apart never stay covered: a covered message's row covers no later one", async () => {
    proofDaySetup();
    // Each 14 minutes after the last: covered only by one that opened a window, so every other one opens one.
    const answers: Row[] = [];
    for (let n = 1; n <= 6; n += 1) {
      answers.push(await sent({ messageId: `m-${n}` }));
      clock += 14 * MINUTE;
    }
    expect(answers).toEqual([{ counted: true }, { counted: true }, { counted: true }, { counted: true }, { counted: true }, { counted: true }]);
    expect(await sent({ messageId: "m-7" })).toEqual({ counted: false, reason: "not_cloud" });
  });

  it("the messages that opened windows count for the account across its computers, a deleted one's too: six, and a new computer brings no fresh room; only each computer's own card request clears its own", async () => {
    const { card } = proofDaySetup();
    const THIRD = "cloud-three";
    for (const id of [SECOND, THIRD]) {
      seedComputer(harness, { instance_id: id, multiplier_milli: 500 });
      provide(harness, id);
      saveChat(`chat-${id}`, id);
    }
    for (const id of ["m-1", "m-2", "m-3"]) {
      expect(await sent({ messageId: id })).toEqual({ counted: true });
      clock += 16 * MINUTE;
    }
    harness.exec("update cloud_computers set deleted_at = ? where instance_id = ?", clock, INSTANCE);
    for (const id of ["s-1", "s-2", "s-3"]) {
      expect(await sent({ instanceId: SECOND, chatId: `chat-${SECOND}`, messageId: id })).toEqual({ counted: true });
      clock += 16 * MINUTE;
    }
    // Six: the third computer has room of its own, but the account has none.
    expect(await sent({ instanceId: THIRD, chatId: `chat-${THIRD}`, messageId: "t-1" })).toEqual({ counted: false, reason: "not_cloud" });
    expect(priced(THIRD)).toEqual({ rate: 500, adFull: null });
    // A card request on the second computer backs it and clears its own three; never the third's or the deleted one's.
    expect((await card("turn-2", { instanceId: SECOND, chatId: `chat-${SECOND}` })).reason).toBe("no_fill");
    clock += 16 * MINUTE;
    expect(await sent({ instanceId: SECOND, chatId: `chat-${SECOND}`, messageId: "s-4" })).toEqual({ counted: true });
    for (const id of ["t-1", "t-2", "t-3"]) {
      expect(await sent({ instanceId: THIRD, chatId: `chat-${THIRD}`, messageId: id })).toEqual({ counted: true });
      clock += 16 * MINUTE;
    }
    expect(await sent({ instanceId: THIRD, chatId: `chat-${THIRD}`, messageId: "t-4" })).toEqual({ counted: false, reason: "not_cloud" });
  });

  it("two identical message proofs in one millisecond count once", async () => {
    proofDaySetup();
    // The second lands while the first is about to write its row, at the same moment.
    landBefore(/insert into cloud_ad_proofs/, async () => {
      expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    });
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: false, reason: "repeat" });
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([{ turn_id: "msg:m-1" }]);
    expect(harness.row("select sum(count) as n from cloud_sponsored_days where kind like 'sent:%'").n).toBe(1);
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
  });

  it("two asks for one reply in the same millisecond, naming different computers or phones: each target moves only with its own proof", async () => {
    const { card } = proofDaySetup();
    harness.insert("cloud_phones", {
      phone_id: "ses_same", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    // The phone's ask goes first, just before the computer's claims the reply, at the same moment.
    landBefore(/insert into cloud_sponsored_turns/, async () => {
      expect((await card("turn-1", { instanceId: null, phoneId: "ses_same" })).reason).toBe("no_fill");
    });
    expect((await card("turn-1")).reason).toBe("no_fill");
    expect(harness.rows("select instance_id, phone_id from cloud_ad_proofs")).toEqual([{ instance_id: null, phone_id: "ses_same" }]);
    // The computer's window never moved on the phone's proof, and the owner's report counts one proof.
    expect(priced()).toEqual({ rate: 500, adFull: null });
    expect(harness.row("select sum(count) as n from cloud_sponsored_days where kind like 'proof:%'").n).toBe(1);
  });

  describe("the reply's end after the send's request answered no card", () => {
    const V3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const atSendText = [{ role: "user", content: "set up a database" }];
    const replyText = [{ role: "user", content: "set up a database" }, { role: "assistant", content: "I added Postgres with a migration and a pool." }];
    // Gravity answers no card, then a card, in the order given (`down`: an error instead); each request's text is kept.
    let gravity: Row[] = [];
    let fills: boolean[] = [];
    let down: boolean[] = [];
    // Runs while Gravity answers the next request, before its answer goes back (a slow partner).
    let whileAsked: (() => Promise<void>) | null = null;
    const ask = async (body: Row, headers: Record<string, string> = V3) => (await fromHome("POST", "/cloud/sponsored/ad", {
      instanceId: INSTANCE, chatId: "chat-1", turnId: "turn-1", device: { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" },
      format: "below_reply", renderer: "web1", ...body,
    }, headers)).json() as Promise<{ ad: Row | null; reason?: string }>;
    // The reply proofs (a send's card request leaves its mark, `ask:`, which is none).
    const proofs = () => harness.rows("select turn_id from cloud_ad_proofs where substr(turn_id, 1, 4) not in ('ask:', 'fmr:')").map((row) => row.turn_id);
    // The account's own request counts today: the first requests' and the second ones'.
    const requests = () => Object.fromEntries(harness.rows("select kind, count from cloud_sponsored_days where user_id = ? and kind in ('ad_request', 'ad_retry', 'fm_ad', 'fm_ad_retry') order by kind", OWNER)
      .map((row) => [row.kind, row.count]));

    beforeEach(() => {
      gravity = [];
      fills = [];
      down = [];
      const inner = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
        const body = JSON.parse(String(init?.body ?? "{}")) as Row;
        if (!body.messages) return new Response("{}", { status: 200 });
        gravity.push(body);
        const fill = fills.shift();
        if (down.shift()) return new Response("{}", { status: 500 });
        const during = whileAsked;
        whileAsked = null;
        if (during) await during();
        const ad = { adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1" };
        return new Response(JSON.stringify(fill ? [ad] : []), { status: 200, headers: { "content-type": "application/json" } });
      });
      whileAsked = null;
      seedComputer(harness, { multiplier_milli: 500 });
      provide(harness);
      saveChat("chat-1");
    });

    it.each([
      ["a cloud chat", false],
      ["a DAEX Free Models chat", true],
    ])("%s: Gravity is asked once more with the reply's own text, and the card comes; one card event, one proof", async (_name, freeModel) => {
      if (freeModel) {
        Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
        setting("gravity_inference", "testers");
        harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
        harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
        harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-1", first_at: clock, last_at: clock, requests: 1 });
        harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 300, input_tokens: 0, since_at: clock - HOUR, updated_at: clock });
      }
      const calls = () => harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER)?.calls;
      fills = [false, true];
      expect(await ask({ phase: "send", messages: atSendText })).toEqual({ ad: null, reason: "no_fill" });
      expect(gravity.map((body) => body.messages)).toEqual([atSendText]);
      if (freeModel) {
        // The send's request was the turn's card event; the meter fills again before the reply ends.
        expect(calls()).toBe(0);
        harness.exec("update cloud_free_model_meters set calls = 300 where user_id = ?", OWNER);
      }
      // The reply's end: the proof, then Gravity once more with the reply's text, and its card.
      expect((await ask({ messages: replyText })).ad).toMatchObject({ brand: "Neon" });
      expect(gravity.map((body) => body.messages)).toEqual([atSendText, replyText]);
      expect(proofs()).toEqual(["turn-1"]);
      if (freeModel) expect(calls()).toBe(300);
      // Every later look reads that card: nothing more is sent.
      expect((await ask({ messages: replyText })).ad).toMatchObject({ brand: "Neon" });
      expect([gravity.length, proofs()]).toEqual([2, ["turn-1"]]);
      // The second request has its own count: the day's first requests are the send's one.
      expect(requests()).toEqual(freeModel ? { fm_ad: 1, fm_ad_retry: 1 } : { ad_request: 1, ad_retry: 1 });
    });

    it("the second request refused by its own day's count, met by Gravity down, or never answered: the send's no card is the turn's, and nothing more is asked", async () => {
      // Its own count (half the first requests' 120) used up: no second request; the first requests' count is untouched.
      harness.insert("cloud_sponsored_days", { day: new Date(NOW).toISOString().slice(0, 10), user_id: OWNER, kind: "ad_retry", count: 60 });
      fills = [false, true];
      expect((await ask({ phase: "send", messages: atSendText })).reason).toBe("no_fill");
      expect(await ask({ messages: replyText })).toEqual({ ad: null, reason: "no_fill" });
      expect([gravity.length, requests()]).toEqual([1, { ad_request: 1, ad_retry: 60 }]);
      // Gravity down for the second request: no card is kept, and no third request.
      harness.exec("update cloud_sponsored_days set count = 0 where user_id = ? and kind = 'ad_retry'", OWNER);
      fills = [false, true, true];
      down = [false, true];
      expect((await ask({ turnId: "turn-2", phase: "send", messages: atSendText })).reason).toBe("no_fill");
      expect(await ask({ turnId: "turn-2", messages: replyText })).toEqual({ ad: null, reason: "no_fill" });
      for (const turnId of ["turn-1", "turn-2"]) expect(await ask({ turnId, messages: replyText })).toEqual({ ad: null, reason: "no_fill" });
      expect(gravity).toHaveLength(3);
      expect(proofs()).toEqual(["turn-1", "turn-2"]);
      // A second request whose Worker stopped before it answered: past the claim's 15 s it is the turn's no card, kept, never asked again.
      harness.insert("cloud_sponsored_turns", {
        user_id: OWNER, chat_id: "chat-1", turn_id: "turn-3", ad_json: null, reason: "pending_retry", created_at: clock - STALE_CLAIM_MS - 1_000, format: "below_reply", placement_id: "ade-desktop-below",
      });
      fills = [true];
      for (let look = 0; look < 2; look += 1) expect(await ask({ turnId: "turn-3", messages: replyText })).toEqual({ ad: null, reason: "no_fill" });
      expect(gravity).toHaveLength(3);
    });

    it("one wait per ask, from its start: a request still out is waited for inside the apps' 10 s, and a send's no card that comes late is asked about on the next look", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      // The server's wait arms a 250 ms step (`turnWhenAnswered`). Other timers are the HTTP
      // client's own (the sign-in check's key fetch), so a pending timer alone says nothing.
      const fakeSetTimeout = globalThis.setTimeout;
      let waitArmed = false;
      globalThis.setTimeout = ((handler: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms === 250) waitArmed = true;
        return fakeSetTimeout(handler, ms, ...rest);
      }) as typeof setTimeout;
      try {
        // Steps the server's clock with its waits, until the ask is answered. The clock moves only
        // once the server waits: before that the request is in real async work (the sign-in check),
        // and a step then started the server's own wait late by however long that took on the
        // machine running the test.
        const answered = async (pending: Promise<{ ad: Row | null; reason?: string }>, during?: (waited: number) => void) => {
          const start = clock;
          let answer: { ad: Row | null; reason?: string } | null = null;
          void pending.then((value) => { answer = value; });
          while (!answer) {
            if (!waitArmed) {
              await new Promise<void>((resolve) => setImmediate(resolve));
              continue;
            }
            waitArmed = false;
            clock += 250;
            during?.(clock - start);
            await vi.advanceTimersByTimeAsync(250);
          }
          return { answer: answer as { ad: Row | null; reason?: string }, waited: clock - start };
        };
        const claim = (turnId: string) => harness.insert("cloud_sponsored_turns", {
          user_id: OWNER, chat_id: "chat-1", turn_id: turnId, ad_json: null, reason: "pending", created_at: clock, format: "below_reply", placement_id: "ade-desktop-below",
        });
        fills = [true];
        // Another request for the turn still out, never answered here: no card yet, inside the apps' limit.
        claim("turn-out");
        const out = await answered(ask({ turnId: "turn-out", messages: replyText }));
        expect(out.answer).toEqual({ ad: null, reason: "unavailable" });
        expect(out.waited).toBeGreaterThan(5_000);
        expect(out.waited).toBeLessThan(10_000);
        // The send's request answers no card 6 s into the wait: too late for this ask's own request.
        claim("turn-late");
        let sent = false;
        const late = await answered(ask({ turnId: "turn-late", messages: replyText }), (waited) => {
          if (sent || waited < 6_000) return;
          sent = true;
          harness.exec("update cloud_sponsored_turns set reason = 'no_fill_send' where turn_id = 'turn-late'");
        });
        expect(late.answer).toEqual({ ad: null, reason: "unavailable" });
        expect(late.waited).toBeLessThan(10_000);
        expect(gravity).toHaveLength(0);
        // The next look asks it, and gets the card.
        expect((await ask({ turnId: "turn-late", messages: replyText })).ad).toMatchObject({ brand: "Neon" });
        expect(gravity).toHaveLength(1);
      } finally {
        globalThis.setTimeout = fakeSetTimeout;
        vi.useRealTimers();
      }
    });

    it("two asks at the reply's end at once: one second request, and both get its card", async () => {
      fills = [false, true];
      expect((await ask({ phase: "send", messages: atSendText })).reason).toBe("no_fill");
      // The second screen's ask lands just before the first one takes the turn for its second request.
      let second: { ad: Row | null } | null = null;
      landBefore(/set reason = \?, created_at = \?/, async () => {
        second = await ask({ messages: replyText });
      });
      const first = await ask({ messages: replyText });
      expect([first.ad?.brand, second!.ad?.brand]).toEqual(["Neon", "Neon"]);
      expect(gravity).toHaveLength(2);
      expect(proofs()).toEqual(["turn-1"]);
    });

    it("two asks at the reply's end that both found nothing kept: one request, and the one that lost the claim waits for its card", async () => {
      fills = [true];
      let second: { ad: Row | null } | null = null;
      landBefore(/insert into cloud_sponsored_turns/, async () => {
        second = await ask({ messages: replyText });
      });
      const first = await ask({ messages: replyText });
      expect([first.ad?.brand, second!.ad?.brand, gravity.length]).toEqual(["Neon", "Neon", 1]);
    });

    // Races that end at the turn's second request: it goes once, with the reply's text, and a third never does.
    it.each<[string, () => void, Row[][]]>([
      // Found nothing kept, then lost the turn's first claim to the send's ask, which answered no card.
      ["the reply's end lost the first claim to the send's ask, which got no card", () => {
        fills = [false, true];
        landBefore(/insert into cloud_sponsored_turns/, async () => {
          expect(await ask({ phase: "send", messages: atSendText })).toEqual({ ad: null, reason: "no_fill" });
        });
      }, [atSendText, replyText]],
      // A first claim 14.5 s old when the ask began, judged stale (past 15 s) while the ask read it.
      ["a first claim that went stale while the reply's end read it", () => {
        fills = [true];
        harness.insert("cloud_sponsored_turns", {
          user_id: OWNER, chat_id: "chat-1", turn_id: "turn-1", ad_json: null, reason: "pending", created_at: clock - STALE_CLAIM_MS + 500, format: "below_reply", placement_id: "ade-desktop-below",
        });
        landBefore(/select ad_json, reason, created_at, placement_id from cloud_sponsored_turns/, async () => {
          clock += 1_000;
        });
      }, [replyText]],
    ])("%s: the reply's end makes the turn's second request itself", async (_name, arrange, asked) => {
      arrange();
      const reply = await ask({ messages: replyText });
      expect(reply.ad).toMatchObject({ brand: "Neon" });
      expect(await ask({ messages: replyText })).toEqual(reply);
      expect(gravity.map((body) => body.messages)).toEqual(asked);
      expect(proofs()).toEqual(["turn-1"]);
    });

    it.each([
      ["no card, then the reply's end's card", [false, true]],
      ["a card, then the reply's end's no card", [true, false]],
    ])("a send's request so slow its claim was taken over (%s): its late answer is never kept or shown, the turn's is", async (_name, order) => {
      fills = [...order];
      let reply: { ad: Row | null; reason?: string } | null = null;
      whileAsked = async () => {
        clock += STALE_CLAIM_MS + 1_000;
        reply = await ask({ messages: replyText });
      };
      const late = await ask({ phase: "send", messages: atSendText });
      // Both screens hold the reply's end's answer; every later look reads it, with no third request.
      expect(late).toEqual(reply);
      expect(await ask({ messages: replyText })).toEqual(reply);
      expect(reply!.ad != null).toBe(order[1]);
      expect([gravity.length, proofs()]).toEqual([2, ["turn-1"]]);
    });

    it("the send's card was for the desktop and the iPhone asks at the reply's end: no card there, nothing asked, and the desktop keeps its card", async () => {
      fills = [true, true];
      const iphone = { device: { type: "mobile", os: "ios", osVersion: "27.0" }, surface: "ios" };
      expect((await ask({ phase: "send", messages: atSendText })).ad).toMatchObject({ brand: "Neon" });
      expect(await ask({ ...iphone, messages: replyText })).toEqual({ ad: null, reason: "no_fill" });
      expect((await ask({ messages: replyText })).ad).toMatchObject({ brand: "Neon" });
      expect([gravity.length, proofs()]).toEqual([1, ["turn-1"]]);
    });

    it("an app that asks only at the reply's end: one request, its no card kept, never asked again", async () => {
      fills = [false, false, true, true];
      for (const headers of [V3, {}]) {
        const turnId = `old-${Object.keys(headers).length}`;
        expect(await ask({ turnId, messages: replyText }, headers)).toEqual({ ad: null, reason: "no_fill" });
        expect(await ask({ turnId, messages: replyText }, headers)).toEqual({ ad: null, reason: "no_fill" });
      }
      expect(gravity).toHaveLength(2);
    });
  });

  describe("timed and routed cards", () => {
    const CHILD = "child12345";
    const V3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const texas = (method: string, path: string, body?: Row, headers: Record<string, string> = {}) => fromHome(method, path, body, { ...V3, ...headers });
    const messages = [{ role: "user", content: "set up a database" }, { role: "assistant", content: "Use Postgres." }];
    const desktop = { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" };
    type Answer = { ad: Row | null; reason?: string; key?: string; retryInMs?: number; routed?: Row; proved?: boolean };
    const ask = async (body: Row, send = texas) => (await send("POST", "/cloud/sponsored/ad", { instanceId: INSTANCE, chatId: "chat-1", turnId: "turn-1", device: desktop, messages, ...body })).json() as Promise<Answer>;
    /** The ask sent with the turn's message: the turn's own card request. */
    const sendAsk = (body: Row = {}, send = texas) => ask({ phase: "send", messages: messages.slice(0, 1), ...body }, send);
    const timed = (body: Row = {}, send = texas) => ask({ phase: "timed", format: "above_prompt", ...body }, send);
    const routed = (body: Row = {}, send = texas) => ask({ phase: "routed", instanceId: null, chatId: "chat-p", format: "above_prompt", ...body }, send);
    const proofsOf = (prefix: string) => harness.rows(`select chat_id, instance_id, phone_id from cloud_ad_proofs where substr(turn_id, 1, ${prefix.length}) = '${prefix}' order by at`);
    const slots = () => harness.rows("select chat_id, turn_id from cloud_sponsored_turns where substr(turn_id, 1, 6) = 'timed:' or substr(turn_id, 1, 7) = 'routed:' order by created_at");
    /** A card's proof row being written (`insertProofRow`). */
    const proofWrite = /insert into cloud_ad_proofs \(user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at\)\s+select \?, \?, \?, \?, \?, \?, \?, \? where not exists/;
    const meterCalls = () => harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls;
    let gravity: Row[] = [];
    // Whether Gravity fills the next requests.
    let fill = true;
    // A lane `chat-p` made on its own cloud computer: the launch the server kept names the chat in `madeBy`. Its own chat `chat-l`.
    const launch = (madeBy: Row | null, id = "launch-1", session: string | null = "chat-l", instanceId = CHILD) => harness.insert("cloud_launches", {
      launch_id: id, user_id: OWNER, state: "running", kind: "lane", lane_name: "Footer fix", instance_id: instanceId, session_id: session,
      request_json: JSON.stringify({ kind: "lane", ...(madeBy ? { madeBy } : {}) }), created_at: clock, updated_at: clock, expires_at: clock + 7 * DAY,
    });
    const byChat = { kind: "agent", agent: "chat", chatSessionId: "chat-p" };
    /** A report of agents running on computer `id`: its brain's, or anyone's with the account's token. */
    const report = async (id: string, agents = 1, more: Row = {}) => {
      clock += 1000;
      expect((await from(CLOUD_NET)("POST", `/cloud/instances/${id}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: agents, reportedAt: clock, ...more })).status).toBe(200);
    };
    const phone = () => harness.insert("cloud_phones", {
      phone_id: "phone-1", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    const freeModels = () => {
      Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
      setting("gravity_inference", "testers");
      harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
      harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    };
    let made = 0;
    /** A lane started through the launch route, with whatever `madeBy` the app sends: the computer it made. */
    const launchLane = async (madeBy: Row) => {
      made += 1;
      const n = String(made).padStart(12, "0");
      const id = `lane${String(made).padStart(6, "0")}`;
      const instance = { id, status: "running", type: "default", metadata: {}, resources: { cpu: 4, memory: 8 } };
      harness.net.instances.set(id, instance);
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply(instance, 201) });
      const launchId = `0b7c2f4e-9a51-4d0e-8c1a-${n}`;
      const answer = await texas("POST", "/cloud/launches", {
        launchId, kind: "chat", sizeId: "medium", project: { origin: "https://github.com/Acme/Widgets.git" },
        lane: { id: `5d1e8a3c-2b4f-4e6a-9c7d-${n}`, name: `Lane ${made}` },
        chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix it." }, madeBy,
      });
      expect([answer.status, answer.status === 201 ? null : await answer.text()]).toEqual([201, null]);
      return { id, launchId };
    };
    /** What the lane's computer reports through the routes: its chat's id, and a copy of that chat it saved. */
    const laneChat = async (lane: { id: string; launchId: string }, chatId: string) => {
      expect((await texas("PUT", `/cloud/launches/${lane.launchId}/stages`, { state: "running", sessionId: chatId })).status).toBe(200);
      expect((await texas("PUT", `/cloud/chats/key-${lane.id}/${chatId}/parts/1`, { instanceId: lane.id, text: "{}\n", row: { lastSeq: 1, laneId: "lane-1", projectKey: "github.com/acme/widgets" } })).status).toBe(200);
    };
    /** A lane `chat-p`'s agent started, all through the routes: its launch, the chat its computer reports, the copy it saved. */
    const routedLane = async (chatId: string) => {
      harness.exec("update cloud_accounts set test_computers = 10 where user_id = ?", OWNER);
      const lane = await launchLane(byChat);
      await laneChat(lane, chatId);
      return lane;
    };

    beforeEach(() => {
      gravity = [];
      fill = true;
      made = 0;
      const inner = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith("https://inference.trygravity.ai/")) {
          return new Response(JSON.stringify({ id: "c1", object: "chat.completion", model: "m", choices: [{ index: 0, message: { role: "assistant", content: "k" }, finish_reason: "length" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
        gravity.push(JSON.parse(String(init?.body ?? "{}")) as Row);
        const ad = { adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1" };
        return new Response(JSON.stringify(fill ? [ad] : []), { status: 200, headers: { "content-type": "application/json" } });
      });
      harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
      harness.env.CLOUD_CHATS = memoryBucket();
      harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
      harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
      seedComputer(harness, { multiplier_milli: 500 });
      seedComputer(harness, { instance_id: SECOND, multiplier_milli: 500 });
      seedComputer(harness, { instance_id: CHILD, multiplier_milli: 500, lane_name: "Footer fix" });
      for (const id of [INSTANCE, SECOND, CHILD]) provide(harness, id);
      saveChat("chat-1");
      saveChat("chat-2", SECOND);
      saveChat("chat-l", CHILD);
    });

    it("a timed card goes only for a turn whose own ask at the send the server kept, for what that ask named, one per chat and one per computer every 15 minutes", async () => {
      setting("gravity_timed_cards", "all");
      // No ask at the send for this turn: a running count the account's token reports itself changes nothing.
      await report(INSTANCE);
      expect(await timed()).toEqual({ ad: null, reason: "no_turn" });
      expect([slots(), proofsOf("timed:"), gravity.length]).toEqual([[], [], 0]);
      // The turn's own request, sent with its message (and another chat's on the same computer, at the same time).
      // Within 15 minutes of it: too soon, with the server's wait.
      saveChat("chat-3");
      await sendAsk();
      await sendAsk({ chatId: "chat-3", turnId: "turn-3" });
      clock += 60_000;
      expect(await timed()).toEqual({ ad: null, reason: "too_soon", retryInMs: 14 * 60_000 });
      expect(gravity).toHaveLength(2);
      // Past 15 minutes: the card, under the server's key. A phone the turn's ask didn't name gets nothing of it.
      phone();
      clock += 14 * 60_000;
      const first = await timed({ phoneId: "phone-1" });
      expect(first).toMatchObject({ ad: { brand: "Neon" }, key: `timed:${clock}` });
      expect(proofsOf("timed:")).toEqual([{ chat_id: "chat-1", instance_id: INSTANCE, phone_id: null }]);
      // A client naming the server's key as its turn gets nothing counted.
      expect(await ask({ turnId: first.key })).toEqual({ ad: null, reason: "no_fill" });
      // The other chat on the same computer: past its own 15 minutes and the account's gap, but not the computer's.
      clock += 5 * 60_000;
      expect(await timed({ chatId: "chat-3", turnId: "turn-3" })).toEqual({ ad: null, reason: "too_soon", retryInMs: 10 * 60_000 });
      clock += 10 * 60_000;
      expect((await timed({ chatId: "chat-3", turnId: "turn-3" })).ad).toMatchObject({ brand: "Neon" });
      // A message sent in the turn (a steer) starts the chat's minutes over; a refused message's kept row does not.
      clock += 5 * 60_000;
      expect(await sent({ messageId: "m-2" }, texas)).toEqual({ counted: true });
      harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-1", turn_id: "ref:m-3", kind: "sent", instance_id: INSTANCE, at: clock + 60_000, target_at: clock });
      clock += 14 * 60_000;
      expect((await timed()).reason).toBe("too_soon");
      clock += 60_000;
      expect((await timed()).ad).toMatchObject({ brand: "Neon" });
      // The reply's end proves the turn: no more timed cards for it.
      clock += 5 * 60_000;
      expect((await ask({})).ad).toMatchObject({ brand: "Neon" });
      clock += 15 * 60_000;
      expect(await timed()).toEqual({ ad: null, reason: "no_turn" });
      // A turn whose own ask is older than 12 hours: none either.
      await sendAsk({ turnId: "turn-old" });
      clock += 12 * HOUR + 60_000;
      expect(await timed({ turnId: "turn-old" })).toEqual({ ad: null, reason: "no_turn" });
      expect(proofsOf("timed:").map((row) => row.chat_id)).toEqual(["chat-1", "chat-3", "chat-1"]);
    });

    it("a chat on the person's own machine: a timed card backs the cloud iPhone its turn's ask named; a DAEX Free Models chat's backs nothing, whatever the timed ask names, and ads off", async () => {
      setting("gravity_timed_cards", "all");
      phone();
      // The turn's ask named the phone: its timed card backs it.
      await sendAsk({ instanceId: null, chatId: "chat-own", turnId: "t-own", phoneId: "phone-1" });
      clock += 15 * 60_000;
      expect((await timed({ instanceId: null, chatId: "chat-own", turnId: "t-own", phoneId: "phone-1" })).ad).toMatchObject({ brand: "Neon" });
      expect(proofsOf("timed:")).toEqual([{ chat_id: "chat-own", instance_id: null, phone_id: "phone-1" }]);
      // A DAEX Free Models chat, ads declined: a 1-token model call through this server, then a timed ask naming another
      // computer and the phone. With no ask at its send: nothing.
      freeModels();
      harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
      clock += 30 * 60_000;
      expect(await (await texas("POST", "/cloud/free-models/seen", { chatId: "chat-fm", device: desktop })).json()).toEqual({ ok: true });
      const call = await harness.send(OWNER, "POST", "/cloud/free-models/v1/chat/completions", { model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], max_tokens: 1 }, { "x-ade-chat-id": "chat-fm", "cf-connecting-ip": "203.0.113.7" });
      expect(call.status).toBe(200);
      expect(await timed({ instanceId: SECOND, chatId: "chat-fm", turnId: "t-fm", phoneId: "phone-1" })).toEqual({ ad: null, reason: "no_turn" });
      // Its turn's own ask on the person's own machine named neither. Its timed card's proof can't be written: no
      // request goes, so the meter does not start over.
      await sendAsk({ instanceId: null, chatId: "chat-fm", turnId: "t-fm" });
      harness.exec("update cloud_free_model_meters set calls = 300 where user_id = ?", OWNER);
      clock += 15 * 60_000;
      const asked = gravity.length;
      landBefore(proofWrite, async () => { throw new Error("D1 busy"); });
      landBefore(proofWrite, async () => { throw new Error("D1 busy"); });
      expect(await timed({ instanceId: SECOND, chatId: "chat-fm", turnId: "t-fm", phoneId: "phone-1" })).toEqual({ ad: null, reason: "unavailable", retryInMs: 60_000, proved: false });
      expect([meterCalls(), proofsOf("fmr:timed:"), gravity.length]).toEqual([300, [], asked]);
      // A minute later: its timed card starts the meter over and backs nothing.
      clock += 60_000;
      expect((await timed({ instanceId: SECOND, chatId: "chat-fm", turnId: "t-fm", phoneId: "phone-1" })).ad).toMatchObject({ brand: "Neon" });
      expect(meterCalls()).toBe(0);
      expect(proofsOf("timed:")).toEqual([
        { chat_id: "chat-own", instance_id: null, phone_id: "phone-1" }, { chat_id: "chat-fm", instance_id: null, phone_id: null },
      ]);
      expect(priced(SECOND)).toEqual({ rate: 500, adFull: null });
    });

    it("a timed card needs an app that knows Pricing v3: an older app's ask is off and moves no look", async () => {
      setting("gravity_timed_cards", "all");
      await sendAsk();
      const looked = harness.row("select looked_at from cloud_sponsored_consent where user_id = ?", OWNER).looked_at;
      clock += 15 * 60_000;
      expect(await timed({}, fromHome)).toEqual({ ad: null, reason: "off" });
      expect([slots(), proofsOf("timed:"), harness.row("select looked_at from cloud_sponsored_consent where user_id = ?", OWNER).looked_at]).toEqual([[], [], looked]);
    });

    it("the day's timed requests used up: refused until the next UTC day, nothing of the slot kept, so the ask at midnight goes; a proof that left no row gives the slot back and shows no card, one whose row stands keeps it and its request goes", async () => {
      setting("gravity_timed_cards", "all");
      // A turn started at 23:40 UTC, the day's timed requests used up at 23:55: ask again at midnight, 5 minutes on.
      clock = Date.UTC(2026, 10, 9, 23, 40);
      await sendAsk();
      const today = new Date(clock).toISOString().slice(0, 10);
      harness.insert("cloud_sponsored_days", { day: today, user_id: OWNER, kind: "card_request", count: 60 });
      clock += 15 * 60_000;
      const midnight = Date.UTC(2026, 10, 10);
      expect(await timed()).toEqual({ ad: null, reason: "limit", retryInMs: midnight - clock });
      expect([proofsOf("timed:"), gravity.length, slots()]).toEqual([[], 1, []]);
      // At midnight, as told: the slot is its. The proof's write fails twice: no card, no proof, the slot given back;
      // ask again in a minute.
      clock = midnight;
      landBefore(proofWrite, async () => { throw new Error("D1 busy"); });
      landBefore(proofWrite, async () => { throw new Error("D1 busy"); });
      expect(await timed()).toEqual({ ad: null, reason: "unavailable", retryInMs: 60_000, proved: false });
      expect([proofsOf("timed:"), gravity.length, slots()]).toEqual([[], 1, []]);
      // It fails once: tried again, counted, the card shown.
      clock += 60_000;
      landBefore(proofWrite, async () => { throw new Error("D1 busy"); });
      expect((await timed()).ad).toMatchObject({ brand: "Neon" });
      expect([proofsOf("timed:").length, gravity.length]).toEqual([1, 2]);
      // Its row goes in, then both tries fail after it (its windows' batch, twice): the row stands, so the slot stays
      // and its request goes, never a proof with no request; written once more, its windows are set and counted once.
      const windowsBatch = /insert into cloud_sponsored_days \(day, user_id, kind, count\) select \?, '\*', \?, 1 where/;
      const counted = () => harness.row("select coalesce(sum(count), 0) as n from cloud_sponsored_days where user_id = '*' and kind like 'proof:%'").n as number;
      const before = counted();
      clock += 15 * 60_000;
      landBefore(windowsBatch, async () => { throw new Error("D1 busy"); });
      landBefore(windowsBatch, async () => { throw new Error("D1 busy"); });
      expect((await timed()).ad).toMatchObject({ brand: "Neon" });
      expect([proofsOf("timed:").length, gravity.length, slots().length, counted()]).toEqual([2, 3, 2, before + 1]);
      expect(harness.row("select proof_at from cloud_ad_targets where target = ?", INSTANCE).proof_at).toBe(clock);
      // A DAEX Free Models chat on that computer, ads declined. Its card's first try is cut after its row, before its
      // windows: the retry sets the Free Models window (the only one that holds with ads off) and counts it once, all
      // before its meter starts over.
      freeModels();
      harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
      saveChat("chat-fm");
      harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-fm", first_at: clock, last_at: clock, requests: 1 });
      harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 300, input_tokens: 0, since_at: clock - HOUR, updated_at: clock });
      await sendAsk({ chatId: "chat-fm", turnId: "t-fm" });
      clock += 15 * 60_000;
      landBefore(windowsBatch, async () => { throw new Error("D1 busy"); });
      expect((await timed({ chatId: "chat-fm", turnId: "t-fm" })).ad).toMatchObject({ brand: "Neon" });
      expect([harness.row("select fm_proof_at from cloud_ad_targets where target = ?", INSTANCE).fm_proof_at, counted(), meterCalls()]).toEqual([clock, before + 2, 0]);
      expect(priced()).toEqual({ rate: 0, adFull: 500 });
      // Cut after its windows' batch committed (its answer lost): the retry finds them there and counts nothing again.
      const db = harness.env.DB;
      const tagged = (statement: D1PreparedStatement, sql: string): D1PreparedStatement =>
        ({ ...statement, sql, bind: (...values: unknown[]) => tagged(statement.bind(...values), sql) }) as unknown as D1PreparedStatement;
      harness.env.DB = {
        prepare: (sql: string) => tagged(db.prepare(sql), sql),
        batch: async (statements: Array<D1PreparedStatement & { sql?: string }>) => {
          const results = await db.batch(statements);
          if (statements.some((statement) => windowsBatch.test(statement.sql ?? ""))) {
            harness.env.DB = db;
            throw new Error("D1 connection lost");
          }
          return results;
        },
      } as unknown as D1Database;
      harness.exec("update cloud_free_model_meters set calls = 300 where user_id = ?", OWNER);
      clock += 15 * 60_000;
      expect((await timed({ chatId: "chat-fm", turnId: "t-fm" })).ad).toMatchObject({ brand: "Neon" });
      expect([harness.env.DB, harness.row("select fm_proof_at from cloud_ad_targets where target = ?", INSTANCE).fm_proof_at, counted(), meterCalls()]).toEqual([db, clock, before + 3, 0]);
    });

    it("with Pricing v3 not reaching the account, a timed ask is off: no card, no proof, no meter start over, and the account read names no timed card", async () => {
      setting("gravity_timed_cards", "all");
      setting("pricing_v3", "off");
      // A DAEX Free Models chat on the person's own machine (its meter starts over at any card request), its send asked.
      freeModels();
      expect(await (await texas("POST", "/cloud/free-models/seen", { chatId: "chat-fm", device: desktop })).json()).toEqual({ ok: true });
      const call = await harness.send(OWNER, "POST", "/cloud/free-models/v1/chat/completions", { model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], max_tokens: 1 }, { "x-ade-chat-id": "chat-fm", "cf-connecting-ip": "203.0.113.7" });
      expect(call.status).toBe(200);
      await sendAsk({ instanceId: null, chatId: "chat-fm", turnId: "t-fm" });
      harness.exec("update cloud_free_model_meters set calls = 300 where user_id = ?", OWNER);
      const asked = gravity.length;
      clock += 15 * 60_000;
      expect(await timed({ instanceId: null, chatId: "chat-fm", turnId: "t-fm" })).toEqual({ ad: null, reason: "off" });
      expect([slots(), proofsOf("timed:"), proofsOf("fmr:timed:"), meterCalls(), gravity.length]).toEqual([[], [], [], 300, asked]);
      expect("sponsoredCards" in ((await (await texas("GET", "/cloud/account")).json()) as CloudAccountState)).toBe(false);
    });

    it("a reply's end that proves the turn between the timed ask's read of the turn and its claim takes the slot from it", async () => {
      setting("gravity_timed_cards", "all");
      await sendAsk();
      clock += 15 * 60_000;
      // The reply's end lands just before the timed ask claims its slot: its proof, from the send's kept answer.
      let end: Answer | null = null;
      landBefore(/insert into cloud_sponsored_turns \(user_id, chat_id, turn_id, ad_json, reason, created_at, format, placement_id\)\s+select \?, \?, \?, null, 'pending'/, async () => {
        end = await ask({});
      });
      expect(await timed()).toEqual({ ad: null, reason: "no_turn" });
      expect(end!.ad).toMatchObject({ brand: "Neon" });
      expect([slots(), proofsOf("timed:"), gravity.length]).toEqual([[], [], 1]);
    });

    it("a send ask the day's limit refused still opens its turn's timed cards, but the first waits the minutes from that send", async () => {
      setting("gravity_timed_cards", "all");
      harness.insert("cloud_sponsored_days", { day: new Date(clock).toISOString().slice(0, 10), user_id: OWNER, kind: "ad_request", count: 120 });
      // Refused by the day's limit: no request, no turn row kept, the send's mark written (a counted refusal).
      expect(await sendAsk()).toEqual({ ad: null, reason: "limit" });
      expect(harness.rows("select turn_id from cloud_sponsored_turns")).toEqual([]);
      expect(proofsOf("ask:")).toEqual([{ chat_id: "chat-1", instance_id: INSTANCE, phone_id: null }]);
      clock += 60_000;
      expect(await timed()).toEqual({ ad: null, reason: "too_soon", retryInMs: 14 * 60_000 });
      clock += 14 * 60_000;
      expect((await timed()).ad).toMatchObject({ brand: "Neon" });
      expect(gravity).toHaveLength(1);
    });

    it("a new DAEX Free Models chat's first long turn gets its timed card, whether its send ask lands before or after the chat's first model call", async () => {
      setting("gravity_timed_cards", "all");
      freeModels();
      const seen = async (chatId: string) => expect(await (await texas("POST", "/cloud/free-models/seen", { chatId, device: desktop })).json()).toEqual({ ok: true });
      const modelCall = async (chatId: string) => expect((await harness.send(OWNER, "POST", "/cloud/free-models/v1/chat/completions", {
        model: "ade-free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], max_tokens: 1,
      }, { "x-ade-chat-id": chatId, "cf-connecting-ip": "203.0.113.7" })).status).toBe(200);
      const turnRow = (chatId: string) => harness.rows("select turn_id from cloud_sponsored_turns where chat_id = ?", chatId);
      // The app reports the new chat open, then its send ask, then its first model call.
      await seen("chat-new");
      expect((await sendAsk({ instanceId: null, chatId: "chat-new", turnId: "t-new" })).ad).toMatchObject({ brand: "Neon" });
      expect(turnRow("chat-new")).toEqual([{ turn_id: "t-new" }]);
      await modelCall("chat-new");
      // The other order: the model call first.
      await seen("chat-two");
      await modelCall("chat-two");
      expect((await sendAsk({ instanceId: null, chatId: "chat-two", turnId: "t-two" })).ad).toMatchObject({ brand: "Neon" });
      expect(turnRow("chat-two")).toEqual([{ turn_id: "t-two" }]);
      // A long first turn: its timed card in each, the account's gap between them.
      clock += 15 * 60_000;
      expect((await timed({ instanceId: null, chatId: "chat-new", turnId: "t-new" })).ad).toMatchObject({ brand: "Neon" });
      clock += 5 * 60_000;
      expect((await timed({ instanceId: null, chatId: "chat-two", turnId: "t-two" })).ad).toMatchObject({ brand: "Neon" });
      // A chat never reported open, before any model call: not one of them (as before).
      expect(await sendAsk({ instanceId: null, chatId: "chat-unseen", turnId: "t-unseen" })).toEqual({ ad: null, reason: "not_cloud" });
    });

    it("timed and routed cards keep the account's gap across its chats and devices; a routed ask a minute after one that showed no card", async () => {
      setting("gravity_timed_cards", "all");
      setting("gravity_routed_cards", "all");
      const lane = await routedLane("lane-chat");
      await sendAsk();
      await sendAsk({ instanceId: SECOND, chatId: "chat-2", turnId: "turn-2" });
      clock += 15 * 60_000;
      expect((await timed()).ad).toMatchObject({ brand: "Neon" });
      // Another chat on another computer, from the web and from the phone: too soon until the 5 minutes pass.
      clock += 60_000;
      expect(await timed({ instanceId: SECOND, chatId: "chat-2", turnId: "turn-2", surface: "web" })).toEqual({ ad: null, reason: "too_soon", retryInMs: 4 * 60_000 });
      expect((await timed({ instanceId: SECOND, chatId: "chat-2", turnId: "turn-2", device: { type: "mobile", os: "ios", osVersion: "27.0" } })).reason).toBe("too_soon");
      // A routed card shares the gap.
      expect((await routed()).reason).toBe("too_soon");
      clock += 4 * 60_000;
      // No fill: a routed ask a minute later, never a timed one sooner than the gap.
      fill = false;
      expect(await timed({ instanceId: SECOND, chatId: "chat-2", turnId: "turn-2", surface: "web" })).toMatchObject({ ad: null, reason: "no_fill" });
      clock += 60_000;
      expect((await timed({ instanceId: SECOND, chatId: "chat-2", turnId: "turn-2" })).reason).toBe("too_soon");
      expect(await routed()).toMatchObject({ ad: null, reason: "no_fill", proved: true });
      expect(proofsOf("timed:").map((row) => row.instance_id)).toEqual([INSTANCE, SECOND]);
      expect(proofsOf("routed:").map((row) => row.instance_id)).toEqual([lane.id]);
    });

    it("a routed card needs the server's link, a computer not held at the full price and ads on; it counts once, for the lane's computer only, however many screens ask at once", async () => {
      setting("gravity_routed_cards", "all");
      // No link: a launch no chat made, or another chat's, owes nothing.
      launch(null, "launch-0");
      launch({ ...byChat, chatSessionId: "chat-other" }, "launch-x");
      expect((await routed()).reason).toBe("none_owed");
      // Linked (all through the routes), but its computer runs a CLI session (the full price): nothing owed.
      const lane = await routedLane("lane-chat");
      const full = priced(lane.id);
      await report(lane.id, 1, { fullPriceWork: ["cli_session"] });
      expect((await routed()).reason).toBe("none_owed");
      await report(lane.id);
      // Ads off: refused.
      harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
      expect((await routed()).reason).toBe("consent");
      harness.exec("update cloud_sponsored_consent set consent = 'granted' where user_id = ?", OWNER);
      expect([proofsOf("routed:"), gravity.length, priced(lane.id)]).toEqual([[], 0, full]);

      // Two screens ask at once: the second lands just before the first claims its slot. One card, one proof, for the lane's computer.
      let second: Answer | null = null;
      landBefore(/insert into cloud_sponsored_turns/, async () => {
        clock += 1;
        second = await routed({ surface: "web" });
      });
      const first = await routed();
      expect([second!.ad != null, first.reason]).toEqual([true, "too_soon"]);
      expect(second!.routed).toMatchObject({ chatId: "lane-chat", instanceId: lane.id });
      expect(proofsOf("routed:")).toEqual([{ chat_id: "lane-chat", instance_id: lane.id, phone_id: null }]);
      expect([gravity.length, priced(lane.id).adFull, priced(INSTANCE)]).toEqual([1, full.rate, { rate: 500, adFull: null }]);
      // Within its ad time and past the gap: nothing more is owed.
      clock += 6 * 60_000;
      expect((await routed()).reason).toBe("none_owed");
    });

    it("a routed ask with no text answers whether a card is owed and could be asked for now, and writes nothing; its proof counts whatever the partner answers, under its own daily limit", async () => {
      setting("gravity_routed_cards", "all");
      const lane = await routedLane("lane-chat");
      await routedLane("lane-chat-2");
      const full = priced(lane.id);
      const today = new Date(clock).toISOString().slice(0, 10);
      // No text: owed, so ask again with it. Nothing claimed, counted or asked.
      expect(await routed({ messages: [] })).toMatchObject({ ad: null, reason: "needs_text", routed: { chatId: "lane-chat", instanceId: lane.id } });
      expect([slots(), proofsOf("routed:"), gravity.length]).toEqual([[], [], 0]);
      // A parent that names its cloud computer must run there (that computer saved its copy).
      expect((await routed({ instanceId: INSTANCE })).reason).toBe("not_cloud");
      // No fill: the request went, so the lane's proof counts and it moves to the price with ads.
      fill = false;
      expect(await routed()).toMatchObject({ ad: null, reason: "no_fill", proved: true, routed: { instanceId: lane.id } });
      expect([proofsOf("routed:").length, priced(lane.id).adFull, gravity.length]).toEqual([1, full.rate, 1]);
      // The other lane is owed too, but within the account's gap (a minute after a card that showed none): no text asked for.
      expect(await routed({ messages: [] })).toEqual({ ad: null, reason: "too_soon", retryInMs: 60_000 });
      // Its own day's count, never a reply's or a timed card's.
      expect(harness.rows("select kind, count from cloud_sponsored_days where user_id = ? and day = ? and kind in ('ad_request', 'card_request', 'routed_request')", OWNER, today)).toEqual([{ kind: "routed_request", count: 1 }]);
      harness.exec("update cloud_sponsored_days set count = 96 where user_id = ? and kind = 'routed_request'", OWNER);
      clock += 61 * 60_000;
      // The day's routed requests used up: no text is asked for, and none is asked with it.
      const midnight = Date.UTC(2026, 10, 10);
      expect(await routed({ messages: [] })).toMatchObject({ ad: null, reason: "limit", retryInMs: midnight - clock });
      expect(await routed()).toMatchObject({ ad: null, reason: "limit", retryInMs: midnight - clock });
      expect([proofsOf("routed:").length, gravity.length, slots().length]).toEqual([1, 1, 1]);
      // And the replies' 120 used up: a reply's card still comes on its own count. Nothing of the refused slot holds
      // the account's gap.
      harness.exec("update cloud_sponsored_days set count = 120 where user_id = ? and kind = 'ad_request'", OWNER);
      harness.exec("update cloud_sponsored_days set count = 0 where user_id = ? and kind = 'routed_request'", OWNER);
      // The day's live ceiling (`GRAVITY_DAILY_LIMIT`, every account's live requests together) used up: with live ads,
      // no text is asked for either, and none is asked with it. Test ads never count against it.
      Object.assign(harness.env, { GRAVITY_DAILY_LIMIT: "5" });
      harness.insert("cloud_sponsored_days", { day: today, user_id: "*", kind: "live_request", count: 5 });
      expect((await routed({ messages: [] })).reason).toBe("needs_text");
      Object.assign(harness.env, { GRAVITY_LIVE: "1" });
      setting("gravity_live", "on");
      expect(await routed({ messages: [] })).toMatchObject({ ad: null, reason: "limit", retryInMs: midnight - clock });
      expect(await routed()).toMatchObject({ ad: null, reason: "limit", retryInMs: midnight - clock });
      expect([proofsOf("routed:").length, gravity.length, slots().length]).toEqual([1, 1, 1]);
      setting("gravity_live", "off");
      clock += 60_000;
      fill = true;
      expect((await routed()).ad).toMatchObject({ brand: "Neon" });
    });

    it("with both settings off, every answer is today's: no rules in the account state, both phases off, /seen as before, the reply's card as before", async () => {
      // An account told of ads that never answered, whose screen is on a lane.
      harness.exec("delete from cloud_sponsored_consent where user_id = ?", OWNER);
      harness.exec("update cloud_accounts set ad_notice_shown_at = ? where user_id = ?", clock - HOUR, OWNER);
      expect(await (await texas("POST", "/cloud/sponsored/seen", { instanceId: CHILD, device: desktop })).json()).toEqual({ ok: false });
      expect(harness.rows("select 1 from cloud_sponsored_viewers")).toEqual([]);
      harness.insert("cloud_sponsored_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW - DAY, notice_seen_at: NOW - DAY });
      for (const send of [texas, fromHome]) {
        const account = (await (await send("GET", "/cloud/account")).json()) as CloudAccountState;
        expect("sponsoredCards" in account).toBe(false);
        expect(await timed({}, send)).toEqual({ ad: null, reason: "off" });
        expect(await routed({}, send)).toEqual({ ad: null, reason: "off" });
      }
      expect([slots(), proofsOf("timed:"), proofsOf("routed:"), gravity.length]).toEqual([[], [], [], 0]);
      expect((await ask({ turnId: "turn-today" })).ad).toMatchObject({ brand: "Neon" });
      expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([{ turn_id: "turn-today" }]);
      // On, the account state names the rules.
      setting("gravity_timed_cards", "all");
      expect(((await (await texas("GET", "/cloud/account")).json()) as CloudAccountState).sponsoredCards).toEqual({ activeMinutes: 5, timed: { everyMinutes: 15 } });
      // Routed cards name the chats that made a lane on a computer the account still has: only those ask.
      setting("gravity_routed_cards", "all");
      launch(byChat);
      launch(null, "launch-0");
      expect(((await (await texas("GET", "/cloud/account")).json()) as CloudAccountState).sponsoredCards?.routed).toEqual({ gapMinutes: 5, parentChats: ["chat-p"] });
      // An app that doesn't know Pricing v3 has no routed cards to ask for.
      expect(((await (await fromHome("GET", "/cloud/account")).json()) as CloudAccountState).sponsoredCards?.routed).toBeUndefined();
      // The deploy switch off is a hard off, whatever the settings say.
      Object.assign(harness.env, { GRAVITY_CARDS: "off" });
      expect("sponsoredCards" in ((await (await texas("GET", "/cloud/account")).json()) as CloudAccountState)).toBe(false);
      expect([await timed(), await routed()]).toEqual([{ ad: null, reason: "off" }, { ad: null, reason: "off" }]);
      expect([proofsOf("timed:"), proofsOf("routed:"), gravity.length]).toEqual([[], [], 1]);
    });

    it("a client's turn id under a prefix of the server's own rows is refused on every ask whatever the settings; one under a timed or routed key is any turn's while both are off", async () => {
      launch(byChat);
      const markers = ["ask:", "fmr:", "ref:", "rel:", "cov:", "msg:", "new:"].flatMap((prefix) => [`${prefix}t-1`, `${prefix.toUpperCase()}t-1`]);
      const refusedEverywhere = async () => {
        for (const turnId of markers) {
          // A minute between the ids: the account's requests a minute (`rate_limited`) aside.
          clock += 60_000;
          for (const asking of [sendAsk, ask, timed, routed]) expect(await asking({ turnId })).toEqual({ ad: null, reason: "no_fill" });
        }
        expect([harness.rows("select turn_id from cloud_ad_proofs"), harness.rows("select turn_id from cloud_sponsored_turns"), gravity.length]).toEqual([[], [], 0]);
      };
      // Both off: the server's rows' prefixes refused; its keys' prefixes are any turn's, as before timed and routed cards.
      await refusedEverywhere();
      expect((await ask({ turnId: "Timed:a" })).ad).toMatchObject({ brand: "Neon" });
      expect((await sendAsk({ turnId: "routed:b" })).ad).toMatchObject({ brand: "Neon" });
      expect(harness.rows("select turn_id from cloud_ad_proofs order by turn_id")).toEqual([{ turn_id: "Timed:a" }, { turn_id: "ask:routed:b" }]);
      // Either on: both refused, on every ask.
      harness.exec("delete from cloud_ad_proofs");
      harness.exec("delete from cloud_sponsored_turns");
      gravity = [];
      for (const on of ["gravity_timed_cards", "gravity_routed_cards"]) {
        setting("gravity_timed_cards", on === "gravity_timed_cards" ? "all" : "off");
        setting("gravity_routed_cards", on === "gravity_routed_cards" ? "all" : "off");
        await refusedEverywhere();
        for (const turnId of ["timed:c", "ROUTED:c"]) {
          clock += 60_000;
          for (const asking of [sendAsk, ask, timed, routed]) expect(await asking({ turnId })).toEqual({ ad: null, reason: "no_fill" });
        }
        expect([harness.rows("select turn_id from cloud_ad_proofs"), gravity.length]).toEqual([[], 0]);
      }
    });

    it("a routed card fails closed: its parent runs where it says, only a lane its own agent asked for counts, never its own computer, and only a lane chat its own computer saved", async () => {
      setting("gravity_routed_cards", "all");
      launch(byChat);
      seedComputer(harness, { instance_id: "theirs1234", user_id: OTHER, multiplier_milli: 500 });
      harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", clock, SECOND);
      // Another account's computer, a deleted one, or the account's own that never saved the parent: refused.
      for (const instanceId of ["theirs1234", SECOND, CHILD]) expect((await routed({ instanceId })).reason).toBe("not_cloud");
      // A parent a computer saved must name it.
      saveChat("chat-p", INSTANCE);
      expect((await routed()).reason).toBe("not_cloud");
      // A lane an outside agent or an automation asked for, naming a chat, is not that chat's.
      launch({ kind: "agent", agent: "mcp", chatSessionId: "chat-q" }, "launch-m");
      launch({ kind: "automation", ruleId: "rule-1", chatSessionId: "chat-q" }, "launch-a");
      expect((await routed({ chatId: "chat-q" })).reason).toBe("none_owed");
      // A chat never routes a card to its own lane, nor to a computer that holds a copy of it.
      launch({ ...byChat, chatSessionId: "chat-s" }, "launch-s", "chat-s");
      expect((await routed({ chatId: "chat-s" })).reason).toBe("none_owed");
      launch({ ...byChat, chatSessionId: "chat-t" }, "launch-t", "chat-l");
      saveChat("chat-t", CHILD);
      expect((await routed({ chatId: "chat-t", instanceId: CHILD })).reason).toBe("none_owed");
      saveChat("chat-t", INSTANCE);
      expect((await routed({ chatId: "chat-t", instanceId: INSTANCE })).reason).toBe("none_owed");
      // A lane with no chat of its own, or whose chat only another computer saved: nothing owed.
      launch({ ...byChat, chatSessionId: "chat-u" }, "launch-u", null);
      expect((await routed({ chatId: "chat-u" })).reason).toBe("none_owed");
      launch({ ...byChat, chatSessionId: "chat-v" }, "launch-v", "chat-w");
      saveChat("chat-w", INSTANCE);
      expect((await routed({ chatId: "chat-v" })).reason).toBe("none_owed");
      expect([proofsOf("routed:"), gravity.length]).toEqual([[], 0]);
      // The lane chat its own computer saved: owed. The card is proved, and counted as a card, never as a reply's.
      const card = await routed({ instanceId: INSTANCE });
      expect(card).toMatchObject({ ad: { brand: "Neon" }, proved: true, routed: { chatId: "chat-l", instanceId: CHILD } });
      expect((await texas("POST", "/cloud/sponsored/hide", { chatId: "chat-l", turnId: card.key })).status).toBe(200);
      const counts = Object.fromEntries(harness.rows(`
        select kind, sum(count) as n from cloud_sponsored_days
        where user_id = ? and kind in ('routed_request', 'card_request', 'card_fill', 'card_hide', 'ad_request:above_prompt', 'ad_fill', 'ad_fill:above_prompt', 'ad_hide:above_prompt') group by kind
      `, OWNER).map((row) => [row.kind, row.n]));
      expect(counts).toEqual({ routed_request: 1, card_fill: 1, card_hide: 1 });
    });

    it("a lane launched through the route under a parent the app made up: owed only once its computer reports its chat and saves it; one window for it, no backing, its openings kept; a delete during the ask leaves no proof", async () => {
      setting("gravity_routed_cards", "all");
      // Free allows two computers: the account keeps one, and makes the lane's.
      harness.exec("delete from cloud_computers where instance_id in (?, ?)", SECOND, CHILD);
      const lane = await launchLane({ kind: "agent", agent: "chat", chatSessionId: "made-up" });
      expect(await routed({ chatId: "made-up" })).toEqual({ ad: null, reason: "none_owed", retryInMs: 5 * 60_000 });
      await laneChat(lane, "lane-chat");
      const card = await routed({ chatId: "made-up" });
      expect(card).toMatchObject({ ad: { brand: "Neon" }, proved: true, routed: { chatId: "lane-chat", instanceId: lane.id } });
      // The window only: a message on the lane 10 minutes on is covered; 16 minutes after that it is not backed by the card.
      // The lane's three openings since its newest card request are its own, a routed card never clears them.
      const onLane = (messageId: string) => sent({ instanceId: lane.id, chatId: "lane-chat", messageId }, texas);
      clock += 10 * 60_000;
      expect(await onLane("l-1")).toEqual({ counted: true });
      expect(harness.rows("select turn_id from cloud_ad_proofs where turn_id like '%l-1'")).toEqual([{ turn_id: "cov:l-1" }]);
      for (const [n, step] of [[2, 16], [3, 16], [4, 16]] as const) {
        clock += step * 60_000;
        expect(await onLane(`l-${n}`)).toEqual({ counted: true });
      }
      expect(harness.rows("select substr(turn_id, 1, 4) as kind from cloud_ad_proofs where turn_id like '%l-_' order by at").map((row) => row.kind)).toEqual(["cov:", "msg:", "msg:", "msg:"]);
      clock += 16 * 60_000;
      expect(await onLane("l-5")).toMatchObject({ counted: false });
      // Past its window, owed again; the lane's computer goes to sleep after it was found owed, before its proof's
      // write: no proof for it.
      clock += 60 * 60_000;
      const awake = harness.row("select status, awake_since from cloud_computers where instance_id = ?", lane.id);
      landBefore(proofWrite, async () => {
        harness.exec("update cloud_computers set status = 'sleeping', awake_since = null where instance_id = ?", lane.id);
      });
      expect(await routed({ chatId: "made-up" })).toMatchObject({ proved: false, routed: { instanceId: lane.id } });
      expect(proofsOf("routed:")).toHaveLength(1);
      // Awake again and still owed past the gap; deleted after it was found owed: no proof either.
      harness.exec("update cloud_computers set status = ?, awake_since = ? where instance_id = ?", awake.status, awake.awake_since, lane.id);
      clock += 5 * 60_000;
      landBefore(proofWrite, async () => {
        harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", clock, lane.id);
      });
      expect(await routed({ chatId: "made-up" })).toMatchObject({ proved: false, routed: { instanceId: lane.id } });
      expect(proofsOf("routed:")).toHaveLength(1);
    });

    it("a routed card clears none of the account's openings: past its six, a message on a computer with none of its own is still refused", async () => {
      setting("gravity_routed_cards", "all");
      const lane = await routedLane("chat-c");
      const FOURTH = "klmno12345";
      seedComputer(harness, { instance_id: FOURTH, multiplier_milli: 500 });
      provide(harness, FOURTH);
      saveChat("chat-4", FOURTH);
      const start = clock;
      // Two window-opening messages on each of three computers (the lane's one of them), 16 minutes apart: the account's six.
      for (const [offset, instanceId, chatId] of [[0, INSTANCE, "chat-1"], [1, SECOND, "chat-2"], [2, lane.id, "chat-c"]] as const) {
        for (const step of [0, 16]) {
          clock = start + (offset + step) * 60_000;
          expect(await sent({ instanceId, chatId, messageId: `${instanceId}-${step}` }, texas)).toEqual({ counted: true });
        }
      }
      // The lane's window ends soon: its routed card, proved.
      clock = start + 75 * 60_000;
      expect(await routed()).toMatchObject({ proved: true, routed: { instanceId: lane.id } });
      clock += 5 * 60_000;
      expect((await sent({ instanceId: FOURTH, chatId: "chat-4", messageId: "m-4" }, texas)).counted).toBe(false);
    });

    it("an account told of ads, with no answer yet: its screen on a lane keeps that lane's own card, written with nothing of the person, and a routed card leaves it alone", async () => {
      setting("gravity_routed_cards", "all");
      harness.exec("delete from cloud_sponsored_consent where user_id = ?", OWNER);
      harness.exec("update cloud_accounts set ad_notice_shown_at = ? where user_id = ?", clock - HOUR, OWNER);
      launch(byChat);
      expect(await (await texas("POST", "/cloud/sponsored/seen", { instanceId: CHILD, device: desktop })).json()).toEqual({ ok: true });
      expect(harness.rows("select ip, ua, os_version, tracking, country, region from cloud_sponsored_viewers where instance_id = ?", CHILD))
        .toEqual([{ ip: null, ua: null, os_version: null, tracking: null, country: null, region: null }]);
      expect((await routed()).reason).toBe("none_owed");
      expect(gravity).toEqual([]);
      // Past the minutes a look holds: owed.
      clock += 7 * 60_000;
      expect((await routed()).ad).toMatchObject({ brand: "Neon" });
    });

    it("a timed or routed ask whose reads ran past the answer's time asks nothing and says to ask again in a minute", async () => {
      setting("gravity_timed_cards", "all");
      setting("gravity_routed_cards", "all");
      launch(byChat);
      await sendAsk();
      clock += 15 * 60_000;
      landBefore(/select instance_id, phone_id from cloud_ad_proofs|exists \(select 1 from cloud_ad_proofs where user_id = \?1/, async () => { clock += 3_000; });
      expect(await timed()).toEqual({ ad: null, reason: "unavailable", retryInMs: 60_000 });
      landBefore(/select l\.launch_id, l\.instance_id, l\.session_id/, async () => { clock += 3_000; });
      expect(await routed()).toEqual({ ad: null, reason: "unavailable", retryInMs: 60_000 });
      expect([slots(), gravity.length]).toEqual([[], 1]);
    });

    it("a routed card never starts the account's DAEX Free Models meter over", async () => {
      setting("gravity_routed_cards", "all");
      Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
      setting("gravity_inference", "all");
      harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
      harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: "chat-p", first_at: clock, last_at: clock, requests: 1 });
      harness.insert("cloud_free_model_meters", { user_id: OWNER, calls: 300, input_tokens: 0, since_at: clock - HOUR, updated_at: clock });
      launch(byChat);
      expect((await routed()).ad).toMatchObject({ brand: "Neon" });
      expect(harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls).toBe(300);
    });
  });

  it("where ads start on, before a reply delivered the notice, proofs count for 24 hours from the first one; past that the price is full and the notice still due, until the next reply delivers it", async () => {
    const { texas, ads, card, shownAt } = startsOnSetup();
    expect(await sent({ messageId: "m-1" }, texas)).toEqual({ counted: true });
    clock += 24 * HOUR - 60_000;
    expect(await sent({ messageId: "m-2" }, texas)).toEqual({ counted: true });
    expect(priced().rate).toBe(0);
    // Past 24 hours, no reply delivered the notice: no proof counts, and the window ends as usual.
    clock += 2 * 60_000;
    expect(await sent({ messageId: "m-3" }, texas)).toEqual({ counted: false, reason: "ads_off" });
    expect(await ads()).toMatchObject({ on: false, noticeDue: true });
    clock += 60 * 60_000;
    await harness.tick();
    expect(priced()).toEqual({ rate: 500, adFull: null });
    // The next finished reply delivers it: its proof counts, and the price with ads is back.
    expect(await card("turn-1")).toEqual({ ad: null, reason: "notice" });
    expect(shownAt()).toBe(clock);
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    expect(await ads()).toMatchObject({ on: true, noticeDue: false });
    expect(await sent({ messageId: "m-4" }, texas)).toEqual({ counted: true });
  });

  // Free at 0 credits with a stopped Small: the refusal of a wake with no message, as an app asking from `send`'s place reads it.
  const zeroCreditWakeRefusal = () => {
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    seedComputer(harness, { instance_id: "sleepsmall1", user_id: OWNER, cpu: 2, memory_gb: 4, multiplier_milli: 500, status: "stopped", awake_since: null, machine_key: "mk-s", ade_features: "chat_queue" });
    provide(harness, "sleepsmall1", "stopped");
    return async (send: (method: string, path: string, body?: Row) => Promise<Response>) => ((await (await send("POST", "/cloud/instances/sleepsmall1/start", {})).json()) as { error: { code: string; message: string } }).error;
  };

  it("the owner tool's ads reset gives an account a new account's ads read and price, only with the owner token, and keeps the Free Models answer unless named", async () => {
    harness.env.CLOUD_OWNER_TOKEN = "owner-token-test";
    const { texas, ads, card, shownAt } = startsOnSetup();
    const owner = (body: Row, bearer = "owner-token-test") => handleCloudRequest(new Request("https://directory.test/cloud/owner/account", {
      method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, body: JSON.stringify({ userId: OWNER, ...body }),
    }), harness.env);
    const answers = () => [
      harness.rows("select consent from cloud_sponsored_consent where user_id = ?", OWNER).length,
      harness.rows("select consent from cloud_free_model_consent where user_id = ?", OWNER).length,
    ];
    harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
    const fresh = await ads();
    expect(fresh).toMatchObject({ on: true, noticeSeen: false, noticeDue: true });

    // Used: a counted message, the notice delivered, a yes in Settings; a day later a message holds the price with ads.
    expect(await sent({ messageId: "m-1" }, texas)).toEqual({ counted: true });
    expect(await card("turn-1")).toEqual({ ad: null, reason: "notice" });
    expect((await texas("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true, noticeSeen: true })).status).toBe(200);
    clock += DAY + HOUR;
    expect(await sent({ messageId: "m-2" }, texas)).toEqual({ counted: true });
    expect([await ads(), priced()]).toEqual([expect.objectContaining({ on: true, noticeSeen: true, noticeDue: false }), { rate: 0, adFull: 500 }]);

    // Not the owner: refused, nothing moves.
    expect([(await owner({ adsReset: "ads" }, tokens[OWNER]!)).status, (await owner({ adsReset: "ads" }, "wrong")).status]).toEqual([401, 401]);
    expect([(await ads())?.noticeSeen, answers(), priced().rate]).toEqual([true, [1, 1], 0]);

    // The owner: the read a never-asked account gets, the full price until a new proof, the Free Models answer kept.
    expect((await owner({ adsReset: "ads" })).status).toBe(200);
    expect(await ads()).toEqual(fresh);
    expect([shownAt(), answers(), priced()]).toEqual([null, [0, 1], { rate: 500, adFull: null }]);
    expect(harness.rows("select action from cloud_owner_log where user_id = ?", OWNER).map((row) => row.action)).toEqual(["ads_reset"]);
    expect((await owner({ adsReset: "ads_and_free_models" })).status).toBe(200);
    expect(answers()).toEqual([0, 0]);
  });

  it("a notice delivered where ads start on: at 0 credits, a Pricing v3 app's refusal names the way out that works where it asks from", async () => {
    const { texas, at, card, shownAt } = startsOnSetup();
    const california = at("CA");
    const refusal = zeroCreditWakeRefusal();
    // Before the notice, California's words: a message there wouldn't count.
    const askFirst = await refusal(california);
    expect(askFirst.code).toBe("out_of_hours");
    // Delivered in Texas, never answered: from Texas the next message starts Small at the price with ads, so the words differ.
    expect(await card("turn-1")).toEqual({ ad: null, reason: "notice" });
    expect(shownAt()).toBe(clock);
    const told = await refusal(texas);
    expect([told.code, told.message === askFirst.message]).toEqual(["out_of_hours", false]);
    // From California the message still doesn't count, so the refusal keeps California's words, not a way out that leads back here.
    expect(await refusal(california)).toEqual(askFirst);
    expect(await sent({ messageId: "ca-1" }, california)).toEqual({ counted: false, reason: "ads_off" });
  });

  it("a yes given in the US: at 0 credits, a Pricing v3 app's refusal asked from a place with no ads names only the paid ways", async () => {
    const { texas, at } = startsOnSetup();
    const france = at("", "FR");
    harness.insert("cloud_sponsored_consent", { user_id: OWNER, consent: "granted", email_hash: "e".repeat(64), decided_at: NOW - DAY, notice_seen_at: NOW - DAY, country: "US" });
    const refusal = zeroCreditWakeRefusal();
    const fromFrance = await refusal(france);
    expect([fromFrance.code, fromFrance.message === (await refusal(texas)).message]).toEqual(["out_of_hours", false]);
    // The words the server writes with no request where the account's ads answer has no ads: neither ads nor a message.
    harness.exec("update cloud_sponsored_consent set country = 'FR' where user_id = ?", OWNER);
    expect(await refusal(france)).toEqual(fromFrance);
  });

  // Free's Small at 0 credits, the same create from the same place and app, made by an agent (`ade_made_by_agent`) or
  // by the person: where Pricing v3 reaches Free, the agent's lane gets its own refusal, whatever way out the account
  // has (none, where ads don't reach it); elsewhere (Pricing v3 off, an app older than it) the person's, which the app knows.
  it.each<[string, { consent?: "declined" | "FR"; place?: "FR"; v3Off?: true; olderApp?: true }, boolean]>([
    ["ads on where it asks", {}, true],
    ["ads off", { consent: "declined" }, true],
    ["its ads answer given where there are no ads", { consent: "FR", place: "FR" }, true],
    ["a yes from the US, asking from a place with no ads", { place: "FR" }, true],
    ["Pricing v3 off", { v3Off: true }, false],
    ["an app older than Pricing v3", { olderApp: true }, false],
  ])("an agent's Small at 0 credits on Free, %s", async (_label, c, own) => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    if (c.consent === "declined") harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    if (c.consent === "FR") harness.exec("update cloud_sponsored_consent set country = 'FR' where user_id = ?", OWNER);
    if (c.v3Off) setting("pricing_v3", "off");
    const send = c.place === "FR" ? from(HOME, "", "FR") : fromHome;
    const headers: Record<string, string> = c.olderApp ? {} : { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const create = async (metadata: Row) => ((await (await send("POST", "/cloud/instances", { type: "default", resources: { cpu: 2, memory: 4 }, metadata }, headers)).json()) as { error: { code: string; message: string } }).error;
    const agent = await create({ ade_made_by_agent: "chat" });
    const person = await create({});
    expect([agent.code, person.code, agent.message !== person.message]).toEqual(["out_of_hours", "out_of_hours", own]);
  });

  it("a window's end moved in the tick is charged once: the rest of the tick reads the rate and stretch it wrote", async () => {
    // A Medium at the price with ads for 6 hours; its window ended a minute ago.
    seedComputer(harness, { cpu: 4, memory_gb: 8, awake_since: clock - 6 * HOUR, status_changed_at: clock - 6 * HOUR, last_awake_at: clock - 6 * HOUR });
    provide(harness).resources = { cpu: 4, memory: 8, disk: 4 };
    harness.insert("machines", { user_id: OWNER, machine_key: "mk-tick", last_seen_at: clock });
    harness.exec("update cloud_computers set machine_key = 'mk-tick' where instance_id = ?", INSTANCE);
    saveChat("chat-1");
    clock -= 61 * 60_000;
    expect(await sent({ messageId: "m-1" })).toEqual({ counted: true });
    harness.exec("update cloud_computers set awake_since = ? where instance_id = ?", NOW - 6 * HOUR, INSTANCE);
    const ad = priced();
    expect(ad.adFull).not.toBeNull();
    // Just under 80% once the stretch is charged once (counted twice, it would pass 80%).
    const expected = Math.round((6 * HOUR - 60_000) * Number(ad.rate) / HOUR);
    const before = 80_000 - expected - 200;
    harness.exec("update cloud_accounts set used_milli = ? where user_id = ?", before, OWNER);
    clock = NOW;
    harness.exec("update machines set last_seen_at = ? where machine_key = 'mk-tick'", clock);
    await harness.tick();
    // Back on the full price from the window's end, the stretch before it charged once at the price with ads.
    expect(priced()).toEqual({ rate: ad.adFull, adFull: null });
    // (and the minute since its end at the full price).
    expect(usedMilli(harness) - before).toBe(expected + Math.round(60_000 * Number(ad.adFull) / HOUR));
    // So the tick's own settle counted it once: still under 80%, no warning yet.
    expect(harness.row("select warned_80_at from cloud_accounts where user_id = ?", OWNER).warned_80_at).toBeNull();
  });

  // A new lane's first message, from a person, is its new computer's proof: before the hours check, and for the price from the first minute.
  const LAUNCH_ID = "0b7c2f4e-9a51-4d0e-8c1a-3f6b2d9e7a10";
  // `consent`: "v2", a yes from before Pricing v3 with no notice seen yet; "none", never asked.
  // `firstTry`: the same message's first try, which the provider refused (400, its reservation released) or failed (500, kept until a tick closes it).
  // `v3`: from an app that sends `X-ADE-Pricing: 3` (the rest are an older app's); `california`: from a place that asks first.
  type FirstCase = { path: "launch" | "create" | "create-old" | "resting"; plan?: "pro"; size?: "medium"; zero?: boolean; madeBy?: Row; adsOff?: boolean; v3Off?: boolean; consent?: "v2" | "none"; firstTry?: 400 | 500; v3?: boolean; california?: boolean };
  it.each<[string, FirstCase, number, { rate: number; adFull: number | null } | null, boolean]>([
    ["a launch, Free with ads on, credits left", { path: "launch" }, 201, { rate: 0, adFull: 500 }, true],
    ["a launch, Free with ads on, 0 credits", { path: "launch", zero: true }, 201, { rate: 0, adFull: 500 }, true],
    ["the app's create with adProof, Free with ads on, credits left", { path: "create" }, 201, { rate: 0, adFull: 500 }, true],
    ["the app's create with adProof, Free with ads on, 0 credits", { path: "create", zero: true }, 201, { rate: 0, adFull: 500 }, true],
    ["a person's message to a resting chat (its computer deleted), Free with ads on, 0 credits", { path: "resting", zero: true }, 201, { rate: 0, adFull: 500 }, true],
    ["the app's create with adProof sent again after the provider refused its first try, Free with ads on, 0 credits", { path: "create", zero: true, firstTry: 400 }, 201, { rate: 0, adFull: 500 }, true],
    ["a person's message to a resting chat sent again after the provider refused its first try, Free with ads on, 0 credits", { path: "resting", zero: true, firstTry: 400 }, 201, { rate: 0, adFull: 500 }, true],
    ["a person's message to a resting chat sent again after the provider failed its first try, Free with ads on, 0 credits", { path: "resting", zero: true, firstTry: 500 }, 201, { rate: 0, adFull: 500 }, true],
    ["an outside agent's message to a resting chat, Free with ads on", { path: "resting", madeBy: { origin: "mcp" } }, 403, null, false],
    ["an older app's create (no adProof), Free with ads on, 0 credits", { path: "create-old", zero: true }, 402, null, false],
    ["a launch, Pro with ads on, a Medium", { path: "launch", plan: "pro", size: "medium" }, 201, { rate: 800, adFull: 1000 }, true],
    ["an automation's launch, Free with ads on", { path: "launch", madeBy: { kind: "automation" } }, 201, { rate: 500, adFull: null }, false],
    ["a launch, Free with ads off, 0 credits", { path: "launch", zero: true, adsOff: true }, 402, null, false],
    ["a launch, Free with ads on, a Medium at 0 credits (its ad price uses credits)", { path: "launch", size: "medium", zero: true }, 402, null, false],
    ["a launch with Pricing v3 off, Free with cards on and a US look this week, 0 credits (today's Small)", { path: "launch", zero: true, v3Off: true }, 201, { rate: 0, adFull: null }, false],
    // On Free a yes from before Pricing v3 counts as the notice seen (`adsOnOf`); on a paid plan it never does.
    ["a launch, Free with a yes from before Pricing v3 and no notice yet, 0 credits", { path: "launch", zero: true, consent: "v2" }, 201, { rate: 0, adFull: 500 }, true],
    ["a launch, Free with a yes from before Pricing v3 and no notice yet, a Medium", { path: "launch", size: "medium", consent: "v2" }, 201, { rate: 800, adFull: 1000 }, true],
    ["an older app's launch, Pro with a yes from before Pricing v3 and no notice yet, a Medium (off until the notice)", { path: "launch", plan: "pro", size: "medium", consent: "v2" }, 201, { rate: 1000, adFull: null }, false],
    ["an older app's launch, Free never asked, 0 credits", { path: "launch", zero: true, consent: "none" }, 402, null, false],
    // Where ads start on (Texas), from a Pricing v3 app: on from the first message unless the person said no, on every plan.
    ["a Pricing v3 app's launch in Texas, Free never asked, 0 credits", { path: "launch", zero: true, consent: "none", v3: true }, 201, { rate: 0, adFull: 500 }, true],
    ["a Pricing v3 app's create in Texas, Free never asked, credits left", { path: "create", consent: "none", v3: true }, 201, { rate: 0, adFull: 500 }, true],
    ["a Pricing v3 app's launch in Texas, Free never asked, a Medium", { path: "launch", size: "medium", consent: "none", v3: true }, 201, { rate: 800, adFull: 1000 }, true],
    ["a Pricing v3 app's launch in Texas, Pro never asked, a Medium", { path: "launch", plan: "pro", size: "medium", consent: "none", v3: true }, 201, { rate: 800, adFull: 1000 }, true],
    ["a Pricing v3 app's launch in Texas, Pro with a yes from before Pricing v3 and no notice yet, a Medium", { path: "launch", plan: "pro", size: "medium", consent: "v2", v3: true }, 201, { rate: 800, adFull: 1000 }, true],
    ["a Pricing v3 app's launch in Texas, Free that said no, 0 credits", { path: "launch", zero: true, adsOff: true, v3: true }, 402, null, false],
    ["a Pricing v3 app's launch in California, Free never asked, 0 credits", { path: "launch", zero: true, consent: "none", v3: true, california: true }, 402, null, false],
    ["a Pricing v3 app's launch in California, Pro with a yes from before Pricing v3 and no notice yet, a Medium (off until the notice)", { path: "launch", plan: "pro", size: "medium", consent: "v2", v3: true, california: true }, 201, { rate: 1000, adFull: null }, false],
  ])("%s", async (_label, c, status, price, proved) => {
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    if (c.v3Off) {
      setting("pricing_v3", "off");
      harness.exec("update cloud_sponsored_consent set looked_at = ? where user_id = ?", NOW - DAY, OWNER);
    }
    if (c.plan === "pro") harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    if (c.zero) harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    if (c.adsOff) harness.exec("update cloud_sponsored_consent set consent = 'declined' where user_id = ?", OWNER);
    if (c.consent === "v2") harness.exec("update cloud_sponsored_consent set notice_seen_at = null where user_id = ?", OWNER);
    if (c.consent === "none") harness.exec("delete from cloud_sponsored_consent where user_id = ?", OWNER);
    const resources = c.size === "medium" ? { cpu: 4, memory: 8 } : { cpu: 2, memory: 4 };
    const fromHere = from(HOME, c.california ? "CA" : "TX");
    const send = (method: string, path: string, body?: Row) => fromHere(method, path, body, c.v3 ? { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION } : {});
    if (c.path === "resting") {
      // A chat whose computer idle cleanup deleted: its saved copy names the lane, the agent and the repository.
      harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
      harness.env.CLOUD_CHATS = memoryBucket();
      seedComputer(harness, { machine_key: "key-gone", lane_id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", lane_name: "Fix", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/fix" });
      expect((await fromHome("PUT", "/cloud/chats/key-gone/c1/parts/1", {
        instanceId: INSTANCE, text: "{}\n", row: { lastSeq: 1, laneId: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", projectKey: "github.com/acme/widgets", provider: "claude", model: "claude-sonnet" },
      })).status).toBe(200);
      harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", NOW, INSTANCE);
    }
    const firstMessage = async () => c.path === "resting"
      ? await send("POST", "/cloud/chats/key-gone/c1/messages", { messageId: "first-1", text: "Go on.", ...(c.madeBy ?? {}) })
      : c.path === "launch"
      ? await send("POST", "/cloud/launches", {
        launchId: LAUNCH_ID, kind: "chat", sizeId: c.size ?? "small", project: { origin: "https://github.com/Acme/Widgets.git" },
        lane: { id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", name: "Fix" },
        chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix it.", messageId: "first-1" },
        ...(c.madeBy ? { madeBy: c.madeBy } : {}),
      })
      : await send("POST", "/cloud/instances", { type: "default", resources, metadata: {}, ...(c.path === "create" ? { adProof: { chatId: "chat-new", messageId: "first-1" } } : {}) });
    if (c.firstTry) {
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply({ error: { code: "upstream", message: "busy" } }, c.firstTry) });
      expect((await firstMessage().catch(() => null))?.status ?? 500).toBeGreaterThanOrEqual(400);
      if (c.path === "resting") {
        // The message rides that launch until it made nothing: once no reservation of it is left, a tick fails it,
        // and the message is sent again (a new launch).
        clock += 21 * 60_000;
        await harness.tick();
        await failUnjoinedLaunches(harness.env, { provider: createCloudProvider("provider-key"), now: clock });
        expect(harness.rows("select state from cloud_launches")).toEqual([{ state: "failed" }]);
      }
    }
    const answer = await firstMessage();
    expect(answer.status).toBe(status);
    const made = harness.rows("select instance_id, multiplier_milli, ad_full_milli from cloud_computers where deleted_at is null and instance_id not like 'pending:%'");
    expect(made.map((row) => ({ rate: row.multiplier_milli, adFull: row.ad_full_milli }))[0] ?? null).toEqual(price);
    expect(harness.rows("select chat_id, turn_id, instance_id from cloud_ad_proofs"))
      .toEqual(proved ? [{ chat_id: c.path === "launch" ? LAUNCH_ID : c.path === "resting" ? "c1" : "chat-new", turn_id: "msg:first-1", instance_id: made[0]!.instance_id }] : []);
    // The app's later `/sent` of the same message, under its own chat's id, is a repeat.
    if (proved) {
      saveChat("chat-app", String(made[0]!.instance_id));
      expect(await sent({ instanceId: made[0]!.instance_id, chatId: "chat-app", messageId: "first-1" }, send)).toEqual({ counted: false, reason: "repeat" });
    }
  });

  // A Retry deletes (or, used, keeps) the failed computer the first message was counted for: the message's proof moves to the new computer.
  // `uncounted`: the first message was not counted yet when the launch failed (its computer's row still holds it).
  // `unsaved`: the computer the person used also took a message in a chat no computer saved (its 10 minutes stay its own).
  it.each<[string, { plan?: "pro"; size?: "medium"; zero?: boolean; used?: boolean; uncounted?: boolean; unsaved?: boolean; retries: number }, { rate: number; adFull: number }]>([
    ["Free with ads on, 0 credits, a Small: the Retry starts at the price with ads", { zero: true, retries: 1 }, { rate: 0, adFull: 500 }],
    ["Pro with ads on, a Medium: the Retry's computer is at 800 from its first minute", { plan: "pro", size: "medium", retries: 1 }, { rate: 800, adFull: 1000 }],
    ["Free with ads on, 0 credits, a Small, a second Retry: still one proof, on the live computer", { zero: true, retries: 2 }, { rate: 0, adFull: 500 }],
    ["Pro with ads on, a Medium the person used: it is kept at the full price, the Retry's computer gets the ad price", { plan: "pro", size: "medium", used: true, retries: 1 }, { rate: 800, adFull: 1000 }],
    ["Free with ads on, 0 credits, a Small whose message was not counted yet: the Retry starts at the price with ads", { zero: true, uncounted: true, retries: 1 }, { rate: 0, adFull: 500 }],
    ["Pro with ads on, a Medium the person used, its message not counted yet: it is kept at the full price, the Retry's computer gets the ad price", { plan: "pro", size: "medium", used: true, uncounted: true, retries: 1 }, { rate: 800, adFull: 1000 }],
    ["Pro with ads on, a Medium the person used that took a message in a chat no computer saved: it keeps that message's 10 minutes, not a whole window", { plan: "pro", size: "medium", used: true, unsaved: true, retries: 1 }, { rate: 800, adFull: 1000 }],
  ])("a Retry of a launch priced for its first message keeps that price: %s", async (_label, c, price) => {
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    if (c.plan === "pro") harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    if (c.zero) harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    const body = {
      launchId: LAUNCH_ID, kind: "chat", sizeId: c.size ?? "small", project: { origin: "https://github.com/Acme/Widgets.git" },
      lane: { id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", name: "Fix" },
      chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix it.", messageId: "first-1" },
    };
    const live = () => harness.rows("select instance_id, multiplier_milli as rate, ad_full_milli as adFull from cloud_computers where deleted_at is null");
    expect((await fromHome("POST", "/cloud/launches", body)).status).toBe(201);
    const kept: string[] = [];
    for (let retry = 0; retry < c.retries; retry += 1) {
      const failed = String(live().find((row) => !kept.includes(String(row.instance_id)))!.instance_id);
      if (c.unsaved) {
        provide(harness, failed);
        expect(await sent({ instanceId: failed, chatId: "chat-unsaved", messageId: "n-1" })).toEqual({ counted: true });
      }
      harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", LAUNCH_ID);
      if (c.used) {
        harness.exec("update cloud_launches set computer_used_at = ? where launch_id = ?", NOW, LAUNCH_ID);
        kept.push(failed);
      }
      if (c.uncounted) {
        // As a create that died before its last steps leaves it (`countStoredFirstProof` not run yet).
        harness.exec("delete from cloud_ad_proofs where user_id = ?", OWNER);
        harness.exec("update cloud_sponsored_days set count = count - 1 where kind like 'sent:%'");
        harness.exec("update cloud_computers set ad_first_proof = ? where instance_id = ?", JSON.stringify([LAUNCH_ID, "first-1"]), failed);
        harness.exec("update cloud_ad_targets set proof_at = null where target = ?", failed);
      }
      // The provider names each new computer anew.
      const made = { id: `retried${retry}abcd`, status: "running", type: "default", metadata: { ade_request_id: LAUNCH_ID }, resources: { cpu: 2, memory: 4 } };
      harness.net.instances.set(made.id, made);
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply(made, 201) });
      expect((await fromHome("POST", "/cloud/launches", { ...body, retry: true })).status).toBe(201);
      expect(providerCalls(harness, new RegExp(`DELETE .*/instances/${failed}$`))).toHaveLength(c.used ? 0 : 1);
    }
    const rows = live().filter((row) => !kept.includes(String(row.instance_id)));
    expect(rows.map(({ rate, adFull }) => ({ rate, adFull }))).toEqual([price]);
    // A kept computer's ad window ends with its proof: one computer at the ad price, never two.
    const keptPrice = () => live().filter((row) => kept.includes(String(row.instance_id))).map(({ rate, adFull }) => ({ rate, adFull }));
    expect(keptPrice()).toEqual(c.used ? [c.unsaved ? price : { rate: price.adFull, adFull: null }] : []);
    if (c.unsaved) {
      const read = (await (await harness.send(OWNER, "GET", "/cloud/account", undefined, { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION })).json()) as CloudAccountState;
      expect(read.pricing?.computers.find((computer) => computer.instanceId === kept[0])?.adUntil).toBe(clock + 10 * 60_000);
    }
    expect(harness.rows("select chat_id, turn_id, instance_id from cloud_ad_proofs where turn_id like 'msg:%'")).toEqual([{ chat_id: LAUNCH_ID, turn_id: "msg:first-1", instance_id: rows[0]!.instance_id }]);
    // The owner's report counts the one message once, however many Retries.
    expect(harness.row("select sum(count) as n from cloud_sponsored_days where kind like 'sent:%'").n).toBe(c.unsaved ? 2 : 1);
  });

  it("a cancel that keeps a used computer priced for its first message keeps it at the full price, its proof released", async () => {
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    const body = {
      launchId: LAUNCH_ID, kind: "chat", sizeId: "medium", project: { origin: "https://github.com/Acme/Widgets.git" },
      lane: { id: "5d1e8a3c-2b4f-4e6a-9c7d-1f0b3a5e8c21", name: "Fix" },
      chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix it.", messageId: "first-1" },
    };
    expect((await fromHome("POST", "/cloud/launches", body)).status).toBe(201);
    const live = () => harness.rows("select instance_id, multiplier_milli as rate, ad_full_milli as adFull from cloud_computers where deleted_at is null");
    expect(live().map(({ rate, adFull }) => ({ rate, adFull }))).toEqual([{ rate: 800, adFull: 1000 }]);
    harness.exec("update cloud_launches set computer_used_at = ? where launch_id = ?", NOW, LAUNCH_ID);
    const answer = (await (await fromHome("DELETE", `/cloud/launches/${LAUNCH_ID}`)).json()) as { keptComputerId: string | null };
    expect(answer.keptComputerId).toBe(live()[0]!.instance_id);
    expect(live().map(({ rate, adFull }) => ({ rate, adFull }))).toEqual([{ rate: 1000, adFull: null }]);
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([]);
    expect(harness.row("select coalesce(sum(count), 0) as n from cloud_sponsored_days where kind like 'sent:%'").n).toBe(0);
  });

  // A create that dies after the provider made the computer (a request cut off at the app's timeout) never ran its last steps.
  // `window`: cut between the first message's row (written first, alone) and its window; a repeat sets the window back, and
  // the owner's count of that one proof is lost with the cut. `older`: an older Worker's create left the row without its
  // window; a repeat sets the window back.
  it.each<[string, "adoption" | "finish" | "window" | "older", "replay" | "tick"]>([
    ["it died before its adoption; the app asks again", "adoption", "replay"],
    ["it died after its adoption; the app asks again", "finish", "replay"],
    ["it died after its adoption; nobody asks again", "finish", "tick"],
    ["it was cut writing its first message's window; the app asks again", "window", "replay"],
    ["it was cut writing its first message's window; nobody asks again", "window", "tick"],
    ["an older Worker counted its first message's row but not its window; the app asks again", "older", "replay"],
    ["an older Worker counted its first message's row but not its window; nobody asks again", "older", "tick"],
  ])("a create priced at the ad price for a first message keeps that price and counts the message once: %s", async (_label, dies, then) => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    // Free at 0 credits with ads on: only the ad price lets its Small run.
    harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
    const body = { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-first" }, adProof: { chatId: "chat-new", messageId: "first-1" } };
    const fault = { adoption: /update cloud_computers set instance_id = \?/, finish: /select instance_id, created_at, ad_first_proof/, window: /insert into cloud_ad_targets/, older: /select instance_id, created_at, ad_first_proof/ }[dies];
    harness.injectFault((sql) => fault.test(sql));
    const died = await fromHome("POST", "/cloud/instances", body).catch(() => null);
    harness.injectFault(null);
    // A failed first message never fails the create; the others died.
    if (dies !== "window") expect(died?.status ?? 500).toBeGreaterThanOrEqual(500);
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual(dies === "window" ? [{ turn_id: "msg:first-1" }] : []);
    if (dies === "older") {
      harness.insert("cloud_ad_proofs", { user_id: OWNER, chat_id: "chat-new", turn_id: "msg:first-1", kind: "sent", instance_id: "madenew12345", at: clock });
      harness.insert("cloud_sponsored_days", { day: new Date(clock).toISOString().slice(0, 10), user_id: "*", kind: "sent:linux", count: 1 });
    }
    // From its reservation it holds the gate's price: no full-price stretch before the message counts.
    expect(harness.rows("select multiplier_milli as rate, ad_full_milli as adFull from cloud_computers where deleted_at is null")).toEqual([{ rate: 0, adFull: 500 }]);
    // The account read shows that price too, before the message counts.
    const read = (await (await harness.send(OWNER, "GET", "/cloud/account", undefined, { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION })).json()) as CloudAccountState;
    expect(read.pricing?.computers.map((price) => price.now)).toEqual(["ad"]);

    if (then === "replay") {
      // A repeat naming another message gets nothing for it; the message the gate checked counts once, however many repeats.
      expect((await fromHome("POST", "/cloud/instances", { ...body, adProof: { chatId: "chat-x", messageId: "other-1" } })).status).toBe(200);
      expect((await fromHome("POST", "/cloud/instances", body)).status).toBe(200);
      expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([{ turn_id: "msg:first-1" }]);
    }
    await harness.tick();
    expect(harness.rows("select chat_id, turn_id, instance_id from cloud_ad_proofs")).toEqual([{ chat_id: "chat-new", turn_id: "msg:first-1", instance_id: "madenew12345" }]);
    expect(harness.row("select coalesce(sum(count), 0) as n from cloud_sponsored_days where kind like 'sent:%'").n).toBe(dies === "window" ? 0 : 1);
    expect(harness.row("select status, multiplier_milli as rate, ad_full_milli as adFull, ad_first_proof as stored, zero_stop_started_at as zeroStop from cloud_computers where instance_id = 'madenew12345'"))
      .toEqual({ status: "running", rate: 0, adFull: 500, stored: null, zeroStop: null });
  });

  it("two creates naming one first message: one starts at the price with ads, the other at the full price", async () => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    const create = (requestId: string) => fromHome("POST", "/cloud/instances", { type: "default", resources: { cpu: 4, memory: 8 }, metadata: { ade_request_id: requestId }, adProof: { chatId: "chat-new", messageId: "first-1" } });
    // The second lands after the first priced its Medium at the ad price, before the first's reservation.
    landBefore(/insert into cloud_computers \(instance_id, user_id, request_id/, async () => expect((await create("req-two")).status).toBe(201));
    expect((await create("req-one")).status).toBe(201);
    expect(harness.rows("select instance_id as id, multiplier_milli as rate, ad_full_milli as adFull from cloud_computers where deleted_at is null order by instance_id"))
      .toEqual([{ id: "madenew12345", rate: 800, adFull: 1000 }, { id: "madenew67890", rate: 1000, adFull: null }]);
    expect(harness.rows("select turn_id, instance_id from cloud_ad_proofs")).toEqual([{ turn_id: "msg:first-1", instance_id: "madenew12345" }]);
  });

  // A slow provider: the minute tick adopts the reservation by its request tag (`adopted_by_tick`). A first message
  // the create priced at the ad price keeps that price and makes its time ad time, as when the request finishes it,
  // and counts once (one opening, one window from the create), whichever of the two finishes it first.
  it.each<[string, "died" | "tick_first" | "request_first"]>([
    ["its request died before its adoption", "died"],
    ["the tick adopts it while the provider's answer is on its way; the request then finishes", "tick_first"],
    ["the tick read the reservation; the request adopts it and counts its message before the tick goes on", "request_first"],
  ])("a create the minute tick adopts runs at the price its first message gave it: %s", async (_label, order) => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    const body = { type: "default", resources: { cpu: 4, memory: 8 }, metadata: { ade_request_id: "req-first" }, adProof: { chatId: "chat-new", messageId: "first-1" } };
    const create = () => fromHome("POST", "/cloud/instances", body);
    if (order === "died") {
      harness.injectFault((sql) => /update cloud_computers set instance_id = \?/.test(sql));
      expect((await create().catch(() => null))?.status ?? 500).toBeGreaterThanOrEqual(500);
      harness.injectFault(null);
      clock += MINUTE;
      await harness.tick();
    } else if (order === "tick_first") {
      harness.net.after.push({ match: /^POST .*\/instances$/, run: async () => { clock += MINUTE; await harness.tick(); } });
      expect((await create()).status).toBe(201);
    } else {
      // The provider made it; the tick reads the reservation and lists the computer, then the request finishes first.
      let listed!: () => void;
      const held = new Promise<void>((resolve) => { listed = resolve; });
      let ticking: Promise<void> = Promise.resolve();
      const request = create();
      harness.net.after.push({ match: /^POST .*\/instances$/, run: () => { clock += MINUTE; ticking = harness.tick(); return held; } });
      harness.net.after.push({ match: /^GET .*\/instances$/, run: async () => { listed(); expect((await request).status).toBe(201); } });
      await request;
      await ticking;
    }
    // Who adopted it first.
    expect(harness.row("select reason from cloud_power_log where action = 'start' order by rowid limit 1").reason).toBe(order === "request_first" ? "create" : "adopted_by_tick");
    expect(harness.rows("select instance_id as id, multiplier_milli as rate, ad_full_milli as adFull, ad_first_proof as stored from cloud_computers where deleted_at is null"))
      .toEqual([{ id: "madenew12345", rate: 800, adFull: 1000, stored: null }]);
    // Ten minutes on, then deleted: every metered minute ran at the price shown.
    clock += 10 * MINUTE;
    await harness.tick();
    expect((await fromHome("DELETE", "/cloud/instances/madenew12345")).status).toBeLessThan(300);
    expect(harness.row("select sum(metered_ms) as metered, sum(ad_ms) as ad from cloud_computer_days where instance_id = 'madenew12345'"))
      .toEqual({ metered: 10 * MINUTE, ad: 10 * MINUTE });
    // One opening and one count for the message, its window from the create (as the price shown before it counted).
    expect(harness.rows("select turn_id, instance_id from cloud_ad_proofs")).toEqual([{ turn_id: "msg:first-1", instance_id: "madenew12345" }]);
    expect(harness.rows("select target, proof_at from cloud_ad_targets")).toEqual([{ target: "madenew12345", proof_at: NOW }]);
    expect(harness.row("select coalesce(sum(count), 0) as n from cloud_sponsored_days where kind like 'sent:%'").n).toBe(1);
  });

  it("a blocked account's computer returned by a repeat of its create is stopped", async () => {
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    const body = { type: "default", resources: { cpu: 2, memory: 4 }, metadata: { ade_request_id: "req-blocked" } };
    harness.injectFault((sql) => /update cloud_computers set instance_id = \?/.test(sql));
    expect((await fromHome("POST", "/cloud/instances", body).catch(() => null))?.status ?? 500).toBeGreaterThanOrEqual(500);
    harness.injectFault(null);
    // The block lands while the provider makes it; the repeat comes inside the router's "not blocked" memory.
    harness.insert("cloud_blocks", { user_id: OWNER, reason: "abuse", created_at: clock });
    expect((await fromHome("POST", "/cloud/instances", body)).status).toBe(200);
    expect(computer(harness, "madenew12345").status).toBe("stopped");
  });

  it("a proof from the network of the account's own computers doesn't count; from the provider's network otherwise it counts and the owner hears of it", async () => {
    seedComputer(harness, { multiplier_milli: 500, net_asn: CLOUD_NET });
    saveChat("chat-1");
    const alerts = (kind: string) => harness.rows("select 1 from cloud_owner_alerts where kind = ?", kind).length;
    expect(await sent({ messageId: "m-1" }, from(CLOUD_NET))).toEqual({ counted: false, reason: "unverified" });
    expect(priced()).toEqual({ rate: 500, adFull: null });
    expect(harness.rows("select turn_id from cloud_ad_proofs")).toEqual([]);
    expect(alerts("ad_cloud_request")).toBe(1);
    // A network one of its computers joined from in the last 30 days is its own too.
    harness.exec("update cloud_computers set net_asn = null, join_asn = ? where instance_id = ?", CLOUD_NET, INSTANCE);
    harness.exec("update cloud_computers set created_at = ? where instance_id = ?", clock - 29 * DAY, INSTANCE);
    expect(await sent({ messageId: "m-2" }, from(CLOUD_NET))).toEqual({ counted: false, reason: "unverified" });

    // The same network where only another account's computer is: it counts, and the owner is told.
    harness.exec("update cloud_computers set join_asn = null where instance_id = ?", INSTANCE);
    seedComputer(harness, { instance_id: "cloud-else", user_id: OTHER, net_asn: CLOUD_NET });
    expect(await sent({ messageId: "m-3" }, from(CLOUD_NET))).toEqual({ counted: true });
    expect(priced()).toEqual({ rate: 0, adFull: 500 });
    expect(alerts("ad_cloud_network")).toBe(1);
    // A home network: counts, no alert.
    expect(await sent({ messageId: "m-4" })).toEqual({ counted: true });
    expect(alerts("ad_cloud_network")).toBe(1);
  });

  it("a cloud iPhone's minute is taken off at most once, however often its price moves inside it", async () => {
    // A live v3 phone (500 a minute, 400 with ads: 100 off a minute) with a proof in its window, still starting.
    harness.insert("cloud_phones", {
      phone_id: "ses_ad", user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: null, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    harness.insert("cloud_ad_targets", { target: "phone:ses_ad", user_id: OWNER, proof_at: clock, updated_at: clock });
    const saved = () => Number(harness.row("select ad_saved_milli from cloud_phones where phone_id = 'ses_ad'").ad_saved_milli);
    // It bills from when it is ready: until then no minute comes off.
    await harness.tick();
    clock += 2 * 60_000;
    await harness.tick();
    expect(saved()).toBe(0);
    harness.exec("update cloud_phones set ready_at = ? where phone_id = 'ses_ad'", clock);
    await harness.tick();
    expect(saved()).toBe(100);
    // Ads off and on again, many times inside its first minute.
    for (let n = 0; n < 5; n += 1) {
      expect((await fromHome("PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
      expect((await fromHome("PUT", "/cloud/sponsored/consent", { consent: "granted", confirmed: true })).status).toBe(200);
    }
    // Pricing v3 off and on again.
    setting("pricing_v3", "off");
    await harness.tick();
    setting("pricing_v3", "all");
    await harness.tick();
    expect(saved()).toBe(100);
    // Its second minute, then its end inside it: one more minute off, no more.
    clock += 90_000;
    await harness.tick();
    await settlePhoneAtEnd(harness.env, "ses_ad", clock);
    expect(saved()).toBe(200);
    harness.exec("update cloud_phones set state = 'ended', ended_at = ?, billed_seconds = 120 where phone_id = 'ses_ad'", clock);
    // Charged by the second: 90 s at 500 is 750, less the 200 taken off, never below 90 s at 400 (600).
    expect(phoneCreditMilliOf(harness.row("select * from cloud_phones where phone_id = 'ses_ad'") as never, clock)).toBe(600);
  });

  it("answers about sponsored cards have their own hourly limit per account", async () => {
    for (let n = 0; n < 20; n += 1) expect((await fromHome("PUT", "/cloud/sponsored/consent", { consent: n % 2 ? "granted" : "declined", confirmed: true })).status).toBe(200);
    expect(await codeOf(await fromHome("PUT", "/cloud/sponsored/consent", { consent: "declined" }))).toEqual([429, "rate_limited"]);
    clock += HOUR;
    expect((await fromHome("PUT", "/cloud/sponsored/consent", { consent: "declined" })).status).toBe(200);
  });
  describe("a DAEX Cloud Mac", () => {
    const MAC = "mac0123456789abcdef0123456789abcdef";
    const session: Row = { id: "ses_mac", state: "ready", label: `adem:${MAC}` };
    const t0 = NOW;
    /** NoMac's reads of the session, and the boot jobs asked for (their idempotency keys). */
    let reads = 0;
    let bootKeys: string[] = [];

    beforeEach(() => {
      reads = 0;
      bootKeys = [];
      Object.assign(session, { state: "ready", ready_at: new Date(t0 - MINUTE).toISOString(), created_at: new Date(t0 - 2 * MINUTE).toISOString(), shutdown_at: null });
      Object.assign(harness.env, { NOMAC_API_KEY: "nmk_test", MAC_COMPUTERS: "all" });
      setting("mac_computers", "all");
      // NoMac's Mac API: the one session, read and listed. Anything else (the drive upkeep) is refused.
      const network = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!url.startsWith("https://nomac.app/")) return network(input, init);
        const call = `${init?.method ?? "GET"} ${url.replace("https://nomac.app/api/v1", "")}`;
        if (call === "GET /mac/sessions/ses_mac") {
          reads += 1;
          return new Response(JSON.stringify({ session }), { status: 200 });
        }
        const key = new Headers(init?.headers).get("idempotency-key") ?? "";
        if (call.startsWith("POST /mac/sessions/ses_mac/jobs?") && key.startsWith("ade-mac-boot-")) {
          bootKeys.push(key);
          return new Response(JSON.stringify({ job: { id: "job_boot", state: "exited", exit_code: 0 } }), { status: 200 });
        }
        if (call.startsWith("GET /mac/sessions?")) return new Response(JSON.stringify({ sessions: [session] }), { status: 200 });
        // A stop: the session ends.
        if (call === "DELETE /mac/sessions/ses_mac?confirm=true") {
          Object.assign(session, { state: "ended", shutdown_at: new Date(clock).toISOString() });
          return new Response(JSON.stringify({ session }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
      });
    });

    const seedMac = (overrides: Row = {}) => {
      seedComputer(harness, {
        instance_id: MAC, provider: "nomac", os: "mac", type: "mac", cpu: CLOUD_MAC_SHAPE.cpu, memory_gb: CLOUD_MAC_SHAPE.memoryGb, disk_gb: CLOUD_MAC_SHAPE.driveGb,
        multiplier_milli: MAC_MILLI_PER_MINUTE * 60, status: "running", status_changed_at: t0, awake_since: t0, last_awake_at: t0,
        mac_state: "running", mac_state_at: t0, mac_session_id: "ses_mac", mac_label: `adem:${MAC}`, mac_booted_session: "ses_mac", machine_key: "mk-mac",
        ...overrides,
      });
      harness.insert("machines", { user_id: OWNER, machine_key: "mk-mac", last_seen_at: clock });
    };
    /** A minute tick at `at`, its brain having checked in. */
    const tickAt = async (at: number) => {
      clock = at;
      harness.exec("update machines set last_seen_at = ? where machine_key = 'mk-mac'", clock);
      await harness.tick();
    };
    /** What the account used, settled and live (a running Mac counts its minute begun as whole, as its stop charges it). */
    const used = () => liveUsedMilli(harness.row("select * from cloud_accounts where user_id = ?", OWNER) as never, [computer(harness, MAC) as never], clock);
    /** NoMac ends the session at `at`; the next tick hears it. */
    const endAt = (at: number) => Object.assign(session, { state: "ended", shutdown_at: new Date(at).toISOString() });
    /** NoMac's signed delivery of `type` about the session (as `delivered` says), at `clock`; `data`: what comes beside it. */
    const macDelivery = (type: string, data: Row = {}, delivered: Row = {}) => {
      harness.env.NOMAC_WEBHOOK_SECRET = "whsec_test";
      const raw = JSON.stringify({ id: `evt_${type}`, type, data: { ...data, session: { ...session, ...delivered } } });
      const t = Math.floor(clock / 1000);
      const v1 = createHmac("sha256", "whsec_test").update(`${t}.${raw}`).digest("hex");
      return handleNomacWebhook(new Request("https://directory.test/cloud/nomac/webhook", { method: "POST", headers: { "nomac-signature": `t=${t},v1=${v1}` }, body: raw }), harness.env, clock);
    };

    // A Mac takes minutes to start, longer than a command waits: a command never starts one, so nothing is billed for it.
    it("a command for a stopped Mac starts nothing and says nothing ran", async () => {
      seedMac({ status: "stopped", awake_since: null, mac_state: "stopped", mac_session_id: null, mac_booted_session: null });
      const nomac = globalThis.fetch;
      const calls: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith("https://nomac.app/")) calls.push(`${init?.method ?? "GET"} ${url.replace("https://nomac.app/api/v1", "")}`);
        return nomac(input, init);
      });
      const answer = await harness.send(OWNER, "POST", `/cloud/instances/${MAC}/exec`, { command: "true" });
      expect([answer.status, await answer.json()]).toMatchObject([409, { error: { code: "try_again", message: expect.stringContaining("nothing was run") } }]);
      expect(calls.filter((call) => call.startsWith("POST /mac/sessions"))).toEqual([]);
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", awake_since: null });
      expect(harness.rows("select action from cloud_power_log where instance_id = ?", MAC)).toEqual([]);
    });

    // A Mac's idle "sleep" is a stop with a drive save, and NoMac has no sleep of its own to fall back on:
    // a launch under way holds it twice at most, and the third ask stops it. A Mac asks after its idleMinutes (5)
    // and a tick, so about 6 minutes apart, while the launch waiting for a sign-in reports a stage each minute.
    it("a Mac's idle sleep waits for a launch under way at most twice, then stops it", async () => {
      seedMac();
      harness.insert("cloud_launches", { launch_id: "l-mac", user_id: OWNER, state: "waiting_for_sign_in", kind: "chat", instance_id: MAC, created_at: clock - MINUTE, updated_at: clock - MINUTE, expires_at: clock + DAY });
      const answers: number[] = [];
      for (let ask = 0; ask < 3; ask += 1) {
        answers.push((await harness.send(OWNER, "POST", `/cloud/instances/${MAC}/idle`)).status);
        if (ask < 2) expect(session.state).toBe("ready");
        for (let minute = 0; minute < 6; minute += 1) {
          clock += MINUTE;
          harness.exec("update cloud_launches set updated_at = ? where launch_id = 'l-mac'", clock);
        }
      }
      expect(answers).toEqual([409, 409, 200]);
      expect(session.state).toBe("ended");
      expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? order by id", MAC)).toEqual([
        { action: "idle_refused_busy", reason: "launch" }, { action: "idle_refused_busy", reason: "launch" }, { action: "stop", reason: "idle_request" },
      ]);
    });

    // A message queued while a Mac's idle stop goes through: the stop saves its drive, so the server's start again is a
    // new session NoMac holds until the save is done (the tick starts it then), and the new session's brain drains the
    // queue at its start. Nothing is sent to the stopping Mac.
    it("a message queued while a Mac's idle stop goes through starts it again once, held until its drive is saved", async () => {
      seedMac();
      harness.insert("cloud_settings", { key: "mac_template_drive", value: "adem:template", updated_at: t0 });
      const nomac = globalThis.fetch;
      const calls: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const call = `${init?.method ?? "GET"} ${url.replace("https://nomac.app/api/v1", "")}`;
        if (url.startsWith("https://nomac.app/")) calls.push(call);
        if (call === "POST /mac/sessions") return new Response(JSON.stringify({ error: { code: "drive_saving", message: "The drive is still saving." } }), { status: 409 });
        const answer = await nomac(input, init);
        if (call === "DELETE /mac/sessions/ses_mac?confirm=true") {
          harness.insert("cloud_chat_messages", { user_id: OWNER, machine_key: "mk-mac", chat_id: "c1", message_id: "m-mac", instance_id: MAC, via_launch: 0, seq: 1, body_sealed: "sealed", state: "queued", created_at: clock, updated_at: clock });
        }
        return answer;
      });
      expect((await harness.send(OWNER, "POST", `/cloud/instances/${MAC}/idle`)).status).toBe(200);
      expect(session.state).toBe("ended");
      expect(calls.filter((call) => call === "POST /mac/sessions")).toHaveLength(1);
      expect(calls.some((call) => call.includes("/jobs"))).toBe(false);
      expect(computer(harness, MAC)).toMatchObject({ status: "starting", mac_state: "queued" });
      // The held start is logged when it is asked, with who asked (its `start` comes once the Mac runs).
      expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? and action in ('stop', 'idle_sleep_rewoken', 'starting') order by id", MAC)).toEqual([
        { action: "stop", reason: "idle_request" }, { action: "idle_sleep_rewoken", reason: "m-mac" }, { action: "starting", reason: "idle_sleep_rewoken" },
      ]);
    });

    // The put-back of a stopped Mac a free woke: its stop (`stopMac`) writes the one status change and power row.
    it("a free that woke a stopped Mac and then fails stops it again, with one stop row", async () => {
      seedMac();
      harness.insert("cloud_jobs", {
        job_id: "free-mac", kind: "free", user_id: OWNER, source_instance_id: MAC, source_name: "Mac", source_machine_key: "mk-mac", params_json: "{}",
        state: "checking", step: "check", facts_json: JSON.stringify({ wakeAskedAt: t0 - MINUTE, wokeFrom: "stopped" }),
        next_at: t0, created_at: t0 - MINUTE, updated_at: t0, expires_at: t0 + DAY,
      });
      const run = () => runCloudMoves(harness.env, {
        provider: createComputerProvider(harness.env)!,
        createComputer: (userId, provider, extras) => createComputer(harness.env, userId, provider, extras, { now: clock, waitUntil: undefined }),
      });
      // NoMac refuses the free's command: what runs on it can't be read, and the free fails after its re-reads.
      for (let tick = 0; tick < 10 && harness.row("select step from cloud_jobs where job_id = 'free-mac'").step !== "end"; tick += 1) {
        clock = t0 + tick * 16_000;
        await run();
      }
      expect(harness.row("select state, step from cloud_jobs where job_id = 'free-mac'")).toEqual({ state: "failed", step: "end" });
      expect(session.state).toBe("ended");
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", awake_since: null });
      expect(harness.rows("select action, reason from cloud_power_log where instance_id = ? order by id", MAC)).toEqual([{ action: "stop", reason: "free_undone" }]);
    });

    // How it ends: NoMac ends it, the person stops it, or DAEX's zero stop. Each logs its own reason (the launch end
    // and the owner report read it) and settles the stretch once.
    it.each<[string, boolean, number, "nomac" | "user" | "out_of_hours", string]>([
      ["no ads (the full price): 5 credits a minute, NoMac ends it", false, 500, "nomac", "seen_by_tick"],
      ["with ads (a person's message in its window): 4 credits a minute, NoMac ends it", true, 400, "nomac", "seen_by_tick"],
      ["no ads, the person stops it", false, 500, "user", "user"],
      ["no ads, its credits run out (the zero stop)", false, 500, "out_of_hours", "out_of_hours"],
    ])("a Mac minute %s, through the computers' own rate and stretch code", async (_label, ads, perMinute, end, reason) => {
      seedMac();
      // The zero stop: exactly ten minutes of credits left.
      if (end === "out_of_hours") harness.exec("update cloud_accounts set used_milli = included_milli - ? where user_id = ?", 10 * perMinute, OWNER);
      const before = usedMilli(harness);
      if (ads) {
        saveChat("chat-mac", MAC, "mk-mac");
        expect(await sent({ instanceId: MAC, chatId: "chat-mac", messageId: "m-mac" })).toEqual({ counted: true });
        expect(priced(MAC)).toEqual({ rate: 400 * 60, adFull: 500 * 60 });
      }
      await tickAt(t0 + 5 * MINUTE);
      expect(priced(MAC)).toEqual(ads ? { rate: 400 * 60, adFull: 500 * 60 } : { rate: 500 * 60, adFull: null });
      // Ten minutes in: ten whole minutes, settled at its stop.
      if (end === "nomac") {
        endAt(t0 + 10 * MINUTE);
        await tickAt(t0 + 11 * MINUTE);
      } else if (end === "user") {
        clock = t0 + 10 * MINUTE;
        expect((await fromHome("POST", `/cloud/instances/${MAC}/stop`)).status).toBe(200);
      } else {
        await tickAt(t0 + 10 * MINUTE);
      }
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", awake_since: null });
      expect(usedMilli(harness) - before).toBe(10 * perMinute);
      expect(meteredMilli(harness, MAC)).toBe(10 * perMinute);
      expect(harness.rows("select reason from cloud_power_log where instance_id = ? and action = 'stop'", MAC)).toEqual([{ reason }]);
    });

    it("a move between the prices inside a stretch charges every minute once: the minute begun goes on at the new price", async () => {
      seedMac();
      const before = usedMilli(harness);
      // Two and a half minutes at the full price, then a person's message: the ad price from there.
      clock = t0 + 2.5 * MINUTE;
      saveChat("chat-mac", MAC, "mk-mac");
      expect(await sent({ instanceId: MAC, chatId: "chat-mac", messageId: "m-mac" })).toEqual({ counted: true });
      expect(priced(MAC).rate).toBe(400 * 60);
      // The two whole minutes are charged at the full price; the third goes on at the ad price.
      expect(usedMilli(harness) - before).toBe(2 * 500);
      expect(computer(harness, MAC).awake_since).toBe(t0 + 2 * MINUTE);
      await tickAt(t0 + 5 * MINUTE);
      expect(used() - before).toBe(2 * 500 + 3 * 400);
      // Stopped 10.5 minutes in: 11 minutes charged in all, 2 full and 9 with ads.
      endAt(t0 + 10.5 * MINUTE);
      await tickAt(t0 + 11 * MINUTE);
      expect(computer(harness, MAC).status).toBe("stopped");
      expect(usedMilli(harness) - before).toBe(2 * 500 + 9 * 400);
    });

    it("a Mac's free sign-in wait that ends inside a minute charges that minute once", async () => {
      // A launch's free sign-in wait from t0 (its window open to 30 minutes); the sign-in finishes 20.5 minutes in.
      const until = t0 + 30 * MINUTE;
      seedMac({ awake_since: until, free_wake_started_at: t0, free_wake_until: until });
      harness.insert("cloud_launches", { launch_id: "launch-mac", user_id: OWNER, state: "waiting_for_sign_in", kind: "chat", instance_id: MAC, sign_in_free_at: t0, sign_in_free_opened_at: t0, created_at: t0, updated_at: t0, expires_at: t0 + DAY });
      const before = usedMilli(harness);
      clock = t0 + 20.5 * MINUTE;
      await chargeSignInWait(harness.env, harness.row("select * from cloud_launches where launch_id = 'launch-mac'") as never, clock);
      // The wait's 20 whole minutes; the minute begun goes on in the open stretch.
      expect(usedMilli(harness) - before).toBe(20 * 500);
      expect(computer(harness, MAC).awake_since).toBe(t0 + 20 * MINUTE);
      // NoMac ends it 30 minutes in: 30 minutes in all, none twice.
      endAt(t0 + 30 * MINUTE);
      await tickAt(t0 + 31 * MINUTE);
      expect(computer(harness, MAC).status).toBe("stopped");
      expect(usedMilli(harness) - before).toBe(30 * 500);
    });

    // A wake through a request (a person's start, a client's read that sees it running) goes on the price
    // `/cloud/account` answers in the wake's own batch: no part of a minute runs at the rate it slept at.
    it.each<[string, "ad" | "full" | "mac", { rate: number; adFull: number | null }, number]>([
      ["a Medium that slept at its full price wakes into the price with ads", "ad", { rate: 800, adFull: 1000 }, 13],
      ["a Medium that slept at the price with ads wakes into its full price", "full", { rate: 1000, adFull: null }, 17],
      ["a Mac whose start finds its session ready wakes into the price with ads: minute one costs 4, not 5", "mac", { rate: 400 * 60, adFull: 500 * 60 }, 400],
    ])("a wake is on its price at once, before any tick: %s", async (_name, kind, price, charged) => {
      const before = usedMilli(harness);
      if (kind === "mac") {
        seedMac({ status: "starting", awake_since: null, mac_state: "starting" });
        harness.insert("cloud_ad_targets", { target: MAC, user_id: OWNER, proof_at: clock, updated_at: clock });
        clock = t0 + 10_000;
        Object.assign(session, { ready_at: new Date(clock).toISOString() });
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${MAC}/start`, {})).status).toBe(200);
        expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: clock });
        expect(priced(MAC)).toEqual(price);
        endAt(clock + 50_000);
        await tickAt(clock + 55_000);
        expect(computer(harness, MAC).status).toBe("stopped");
      } else {
        const id = "medium0001";
        seedComputer(harness, { instance_id: id, cpu: 4, memory_gb: 8, status: "stopped", awake_since: null, ...(kind === "ad" ? { multiplier_milli: 1000 } : { multiplier_milli: 800, ad_full_milli: 1000 }) });
        provide(harness, id, "stopped").resources = { cpu: 4, memory: 8, disk: 4 };
        // A message counted a minute ago (its window open), or three hours ago (over).
        harness.insert("cloud_ad_targets", { target: id, user_id: OWNER, proof_at: clock - (kind === "ad" ? MINUTE : 3 * HOUR), updated_at: clock });
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${id}/start`, {})).status).toBe(200);
        expect(priced(id)).toEqual(price);
        clock += MINUTE;
        expect((await harness.send(OWNER, "POST", `/cloud/instances/${id}/stop`, {})).status).toBe(200);
      }
      expect(usedMilli(harness) - before).toBe(charged);
    });

    // A launch's Mac deleted while NoMac still saves its drive (NoMac refuses the label's delete until then): the
    // launch ends as asked, the Mac holds no place and meters nothing, and the sweep deletes it and its drive after the save.
    it.each<[string, (launch: string, sweep: () => Promise<void>) => Promise<void>, number]>([
      ["a cancel in its sign-in step answers the cancelled launch", async (launch) => {
        const answer = await fromHome("DELETE", `/cloud/launches/${launch}`);
        expect(answer.status).toBe(200);
        expect(await answer.json()).toMatchObject({ state: "cancelled" });
      }, 0],
      ["the sign-in timeout ends the launch", async (_launch, sweep) => {
        clock = t0 + 50 * MINUTE;
        await sweep();
      }, 0],
      ["a Retry starts again on a new Mac", async (launch) => {
        Object.assign(harness.env, { CLERK_SECRET_KEY: "sk_test", CLOUD_LAUNCH_JOIN_KEY: "join-key-test" });
        harness.insert("cloud_settings", { key: "mac_template_drive", value: "adem:template", updated_at: t0 });
        harness.exec("update cloud_launches set state = 'failed', error = 'The clone failed.' where launch_id = ?", launch);
        const answer = await fromHome("POST", "/cloud/launches", {
          launchId: launch, kind: "chat", os: "mac", sizeId: "small", retry: true,
          project: { origin: "https://github.com/Acme/Widgets.git" },
          lane: { id: launch, name: "Mac lane" },
          chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix the login page." },
        });
        expect(answer.status).toBe(201);
      }, 1],
    ])("a launch's Mac whose drive still saves: %s, and is deleted with its drive after the save", async (_label, end, othersAfter) => {
      /** The launch sweep of the scheduled minute (`failUnjoinedLaunches`, run beside the minute tick). */
      const sweep = async () => { await failUnjoinedLaunches(harness.env, { provider: createComputerProvider(harness.env), now: clock }); };
      const launch = "7d0e5c1a-2b3f-4a6d-8e9c-0f1a2b3c4d5e";
      let saving = true;
      const labelDeletes: boolean[] = [];
      const nomac = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if ((init?.method ?? "GET") === "DELETE" && url === `https://nomac.app/api/v1/labels/${encodeURIComponent(`adem:${MAC}`)}`) {
          labelDeletes.push(saving);
          return saving
            ? new Response(JSON.stringify({ error: { code: "drive_saving", message: "The drive is still saving." } }), { status: 409 })
            : new Response(null, { status: 204 });
        }
        // The Retry's new Mac: NoMac starts its session.
        if ((init?.method ?? "GET") === "POST" && url === "https://nomac.app/api/v1/mac/sessions") {
          const { label } = JSON.parse(String(init?.body)) as { label: string };
          return new Response(JSON.stringify({ session: { id: "ses_retry", state: "starting", label } }), { status: 201 });
        }
        return nomac(input, init);
      });
      seedMac();
      // A launch's Mac carries its launch's id, as its create made it (`createMac`'s `ade_request_id`).
      harness.exec("update cloud_computers set request_id = ? where instance_id = ?", launch, MAC);
      harness.insert("cloud_launches", {
        launch_id: launch, user_id: OWNER, state: "waiting_for_sign_in", kind: "chat", instance_id: MAC, join_used_at: t0, join_salt: "salt",
        created_at: t0, updated_at: t0, expires_at: t0 + DAY,
      });
      clock = t0 + 3 * MINUTE;
      await end(launch, sweep);
      // Stopped, not yet deleted: it holds no place on the account, and its stop settled what it ran.
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", deleted_at: null });
      const total = async () => ((await (await fromHome("GET", "/cloud/account")).json()) as CloudAccountState).computers.total;
      expect(await total()).toBe(othersAfter);
      // The person no longer sees it: not in the instance list, and the account read reports it with the deleted ids.
      const listed = (await (await fromHome("GET", "/cloud/instances")).json()) as { data: Array<{ id: string }> };
      expect(listed.data.map((instance) => instance.id)).not.toContain(MAC);
      // Its own read agrees with the list, so a client that held it from an earlier list drops it.
      expect((await fromHome("GET", `/cloud/instances/${MAC}`)).status).toBe(404);
      expect(((await (await fromHome("GET", "/cloud/account")).json()) as CloudAccountState).deletedInstanceIds).toContain(MAC);
      const settled = usedMilli(harness);
      expect(labelDeletes).toContain(true);
      // Still saving at the next sweep: kept, still holds no place.
      await tickAt(clock + MINUTE);
      await sweep();
      expect(computer(harness, MAC).deleted_at).toBeNull();
      // The save ends: the next sweep deletes the Mac and its drive (the label), and charges nothing more.
      saving = false;
      await tickAt(clock + MINUTE);
      await sweep();
      expect(computer(harness, MAC).deleted_at).toBe(clock);
      expect(labelDeletes.at(-1)).toBe(false);
      expect(await total()).toBe(othersAfter);
      expect(usedMilli(harness)).toBe(settled);
      // Its power log: one row when the wait for the save started, however many tries met it, then the delete.
      const deleteRows = harness.rows("select action, reason from cloud_power_log where instance_id = ? and action like 'delete%' order by id", MAC) as Array<{ action: string; reason: string }>;
      expect(labelDeletes.filter(Boolean).length).toBeGreaterThan(1);
      expect(deleteRows.map((row) => row.action)).toEqual(["delete_waiting", "delete"]);
      expect(deleteRows[0]!.reason).toBe(deleteRows[1]!.reason);
    });

    describe("a person's delete of a stopped Mac", () => {
      /** NoMac's answer to the label's delete (the Mac and its drive), as the test sets it. */
      let label: { status: number; code?: string };
      let labelDeletes = 0;
      const sweep = async () => { await failUnjoinedLaunches(harness.env, { provider: createComputerProvider(harness.env), now: clock }); };
      /** The lane's saved work on the account (two backups) and the Mac's saved @ menu. */
      const saved = () => ({
        backups: harness.rows("select machine_key from cloud_lane_backups where user_id = ? order by machine_key", OWNER),
        menus: harness.rows("select machine_key from cloud_mention_snapshots where user_id = ?", OWNER),
      });
      beforeEach(() => {
        label = { status: 204 };
        labelDeletes = 0;
        const nomac = globalThis.fetch;
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if ((init?.method ?? "GET") === "DELETE" && url === `https://nomac.app/api/v1/labels/${encodeURIComponent(`adem:${MAC}`)}`) {
            labelDeletes += 1;
            return label.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ error: { code: label.code ?? "error" } }), { status: label.status });
          }
          return nomac(input, init);
        });
        seedMac({ status: "stopped", awake_since: null, mac_state: "stopped", mac_session_id: null, mac_booted_session: null, lane_id: "lane-mac" });
        for (const machineKey of ["mk-mac", "mk-old"]) {
          harness.exec("insert into cloud_lane_backups (user_id, machine_key, lane_id, upload_id, bundle_bytes, saved_at, updated_at) values (?, ?, 'lane-mac', 'u', 1, ?, ?)", OWNER, machineKey, clock, clock);
        }
        harness.exec("insert into cloud_mention_snapshots (user_id, machine_key, project_key, instance_id, sealed, saved_at, updated_at) values (?, 'mk-mac', 'github.com/acme/web', null, 'sealed', ?, ?)", OWNER, clock, clock);
      });

      // NoMac's answer to the delete, by kind: gone now, a wait (answered as deleted, the sweep finishes it), or a
      // real refusal (reported, with its own sentence; nothing marked, nothing of the lane's saved work goes).
      it.each<[string, { status: number; code?: string }, { status: number; code?: string; message?: string }, boolean]>([
        ["deleted now", { status: 204 }, { status: 200 }, false],
        ["already gone", { status: 404 }, { status: 200 }, false],
        ["a session of the label still shuts down", { status: 409, code: "label_in_use" }, { status: 200 }, true],
        ["its drive still saves", { status: 409, code: "drive_saving" }, { status: 200 }, true],
        ["its drive still uploads", { status: 409, code: "label_busy" }, { status: 200 }, true],
        ["NoMac is down", { status: 503 }, { status: 200 }, true],
        ["NoMac asks to slow down", { status: 429 }, { status: 200 }, true],
        ["NoMac refuses DAEX's key", { status: 403, code: "forbidden" }, { status: 502, code: "mac_delete_failed", message: "DAEX Cloud couldn't delete the Mac. DAEX has been told. Try again later." }, false],
        ["NoMac refuses the request", { status: 400, code: "invalid_label" }, { status: 502, code: "mac_delete_failed", message: "DAEX Cloud couldn't delete the Mac. DAEX has been told. Try again later." }, false],
      ])("NoMac answers the label's delete: %s", async (_label, answer, expected, waits) => {
        label = answer;
        const response = await harness.send(OWNER, "DELETE", `/cloud/instances/${MAC}`, {});
        expect(response.status).toBe(expected.status);
        if (expected.code) expect(await response.json()).toMatchObject({ error: { code: expected.code, message: expected.message } });
        const row = computer(harness, MAC);
        expect({ marked: row.mac_delete_after_save_at != null, closed: row.deleted_at != null }).toEqual({ marked: waits, closed: expected.status === 200 && !waits });
        // Saved work goes only with the Mac itself: now when it went now, at the sweep's delete when it waits.
        const gone = expected.status === 200 && !waits;
        expect(saved()).toEqual(gone ? { backups: [], menus: [] } : { backups: [{ machine_key: "mk-mac" }, { machine_key: "mk-old" }], menus: [{ machine_key: "mk-mac" }] });
      });

      // One press: the Mac is gone for the person at once, with no start and no second try; the sweep deletes it once
      // NoMac lets it go, and only then the lane's backups and @ menu, once.
      it("a delete NoMac makes wait is gone for the person at once, and the sweep deletes it and its saved work once", async () => {
        label = { status: 409, code: "label_in_use" };
        expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${MAC}`, {})).status).toBe(200);
        expect(session.state).toBe("ready");
        expect(bootKeys).toEqual([]);
        expect((await fromHome("GET", `/cloud/instances/${MAC}`)).status).toBe(404);
        expect(((await (await fromHome("GET", "/cloud/account")).json()) as CloudAccountState).deletedInstanceIds).toContain(MAC);
        // Still refused at the sweep: kept, the saved work with it.
        await tickAt(clock + MINUTE);
        await sweep();
        expect(computer(harness, MAC).deleted_at).toBeNull();
        expect(saved().backups).toHaveLength(2);
        // NoMac lets it go: deleted. The saved work goes with it, after the delete: storage is down at that
        // sweep, so it stays for the next one, which takes it, once.
        label = { status: 204 };
        const storage = memoryBucket();
        let storageDown = true;
        harness.env.CLOUD_CHATS = new Proxy(storage, {
          get: (bucket, key) => {
            if (key === "list" && storageDown) return async () => { throw new Error("storage down"); };
            const value = Reflect.get(bucket, key) as unknown;
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(bucket) : value;
          },
        });
        await tickAt(clock + MINUTE);
        await sweep();
        const deletedAt = clock;
        expect(computer(harness, MAC).deleted_at).toBe(deletedAt);
        expect(saved().backups).toHaveLength(2);
        // Storage is back but the @ menu's delete fails: the backups go, the menu stays for the next sweep.
        storageDown = false;
        harness.injectFault((sql) => /delete from cloud_mention_snapshots/.test(sql));
        await tickAt(clock + MINUTE);
        await sweep();
        harness.injectFault(null);
        expect(saved()).toEqual({ backups: [], menus: [{ machine_key: "mk-mac" }] });
        await tickAt(clock + MINUTE);
        await sweep();
        expect(computer(harness, MAC).deleted_at).toBe(deletedAt);
        expect(saved()).toEqual({ backups: [], menus: [] });
        const tries = labelDeletes;
        await tickAt(clock + MINUTE);
        await sweep();
        expect(labelDeletes).toBe(tries);
        expect(harness.rows("select action from cloud_power_log where instance_id = ? and action like 'delete%' order by id", MAC)).toEqual([{ action: "delete_waiting" }, { action: "delete" }]);
      });

      // A delete whose stop of a running Mac fails is no delete: the Mac may still run, so it stays as it is,
      // still billed and shown, and the person hears it wasn't deleted.
      it("a delete whose stop NoMac refuses keeps the running Mac shown, and says it wasn't deleted", async () => {
        harness.exec("update cloud_computers set status = 'running', awake_since = ?, mac_state = 'running', mac_session_id = 'ses_mac' where instance_id = ?", clock, MAC);
        label = { status: 409, code: "label_in_use" };
        const nomac = globalThis.fetch;
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input instanceof Request ? input.url : input);
          if ((init?.method ?? "GET") === "DELETE" && url === "https://nomac.app/api/v1/mac/sessions/ses_mac?confirm=true") return new Response(null, { status: 503 });
          return nomac(input, init);
        });
        const answer = await harness.send(OWNER, "DELETE", `/cloud/instances/${MAC}`, {});
        expect(answer.status).toBe(503);
        expect(await answer.json()).toMatchObject({ error: { code: "try_again", message: "DAEX Cloud couldn't stop the Mac, so it wasn't deleted. Try again in a minute." } });
        expect(computer(harness, MAC)).toMatchObject({ status: "running", mac_delete_after_save_at: null, deleted_at: null });
        expect((await fromHome("GET", `/cloud/instances/${MAC}`)).status).toBe(200);
        expect(saved().backups).toHaveLength(2);
      });

      // NoMac refusing a marked Mac's delete outright (no wait) is tried again an hour later, not every minute.
      it("a marked Mac whose delete NoMac then refuses outright is tried again hourly, and deleted once it goes", async () => {
        label = { status: 409, code: "drive_saving" };
        expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${MAC}`, {})).status).toBe(200);
        label = { status: 403, code: "forbidden" };
        await tickAt(clock + MINUTE);
        await sweep();
        const refusedTime = clock;
        const refusedAt = labelDeletes;
        // The next minutes, and the last minute before the hour: no try. (Few ticks: a slow runner must not time out.)
        for (const at of [refusedTime + MINUTE, refusedTime + 2 * MINUTE, refusedTime + HOUR - MINUTE]) {
          await tickAt(at);
          await sweep();
        }
        expect(labelDeletes).toBe(refusedAt);
        expect(computer(harness, MAC).deleted_at).toBeNull();
        expect(JSON.parse(computer(harness, MAC).mac_delete_after_save_json as string)).toMatchObject({ refusedTries: 1 });
        label = { status: 204 };
        await tickAt(refusedTime + HOUR);
        await sweep();
        expect(labelDeletes).toBe(refusedAt + 1);
        expect(computer(harness, MAC).deleted_at).toBe(clock);
        expect(saved()).toEqual({ backups: [], menus: [] });
      });

      // A launch's delete and a person's, both waiting on NoMac at once: the second mark keeps the first's time and adds
      // what the person's delete runs after, so the lane's saved work still goes with the Mac.
      it("a person's delete marked after a launch's keeps the first mark's time and still takes the lane's saved work", async () => {
        const first = clock;
        await markMacDeleteAfterSave(harness.env, { instance_id: MAC, user_id: OWNER }, { who: null, reason: "launch_cancel" }, first);
        await markMacDeleteAfterSave(harness.env, { instance_id: MAC, user_id: OWNER }, { who: null, reason: "user", after: { personDeletedLane: true, laneId: "lane-mac", machineKey: "mk-mac" } }, first + MINUTE);
        expect(computer(harness, MAC).mac_delete_after_save_at).toBe(first);
        await tickAt(clock + 2 * MINUTE);
        await sweep();
        expect(computer(harness, MAC).deleted_at).toBe(clock);
        expect(saved()).toEqual({ backups: [], menus: [] });
      });

      // Deleted Macs whose after-steps keep failing never hold back one that hasn't been tried: the longest waiting goes first.
      it("a deleted Mac's after-steps run before rows that failed since, however many", async () => {
        const after = (machineKey: string) => ({ who: null, reason: "user", after: { personDeletedLane: false, laneId: null, machineKey } });
        for (let i = 0; i < 20; i += 1) {
          seedComputer(harness, { instance_id: `mac${String(i).padStart(32, "0")}`, provider: "nomac", os: "mac", status: "stopped", awake_since: null, machine_key: `mk-fail-${i}`,
            deleted_at: clock - HOUR, mac_delete_after_save_at: clock - DAY + i, mac_delete_after_save_json: JSON.stringify({ ...after(`mk-fail-${i}`), afterTries: 3, afterTriedAt: clock - MINUTE }) });
        }
        harness.exec("update cloud_computers set deleted_at = ?, mac_delete_after_save_at = ?, mac_delete_after_save_json = ?, lane_id = null where instance_id = ?",
          clock - HOUR, clock - HOUR, JSON.stringify(after("mk-mac")), MAC);
        await sweep();
        expect(JSON.parse(computer(harness, MAC).mac_delete_after_save_json as string)).toMatchObject({ afterDone: true });
        expect(saved().menus).toEqual([]);
      });
    });

    // A Mac session that ended before it was ready: a failed start only when NoMac ended it, never when DAEX stopped it.
    it.each<[string, "nomac" | "daex", string | null]>([
      ["NoMac ends it: a failed start, and its launch ends with the Mac's sentence", "nomac", "unavailable"],
      ["the person stops it: no failed start, and its launch says what happened", "daex", null],
    ])("a Mac session that ends before it is ready: %s", async (_label, by, failed) => {
      Object.assign(session, { state: "starting", ready_at: null });
      seedMac({ status: "starting", awake_since: null, mac_state: "starting", mac_booted_session: null });
      harness.insert("cloud_launches", { launch_id: "l-mac", user_id: OWNER, state: "joining", kind: "chat", instance_id: MAC, join_expires_at: clock + HOUR, created_at: clock, updated_at: clock, expires_at: clock + DAY });
      clock = t0 + MINUTE;
      if (by === "nomac") {
        endAt(clock);
        await tickAt(clock + MINUTE);
      } else {
        expect((await fromHome("POST", `/cloud/instances/${MAC}/stop`)).status).toBe(200);
        expect(session.state).toBe("ended");
        await tickAt(clock + MINUTE);
      }
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", mac_start_failed: failed });
      await sweep();
      const launch = harness.row("select state, error from cloud_launches where launch_id = 'l-mac'");
      expect(launch.state).toBe("failed");
      if (failed) expect(launch.error).toBe(CLOUD_MAC_START_FAILED_SENTENCES.unavailable);
      else expect(launch.error).not.toBe(CLOUD_MAC_START_FAILED_SENTENCES.unavailable);
      async function sweep() { await failUnjoinedLaunches(harness.env, { provider: createComputerProvider(harness.env), now: clock }); }
    });

    it("a Mac the webhook moves to running is on its price at once: with ads on and a proof in its window, minute one costs 4, not 5", async () => {
      seedMac({ status: "starting", awake_since: null, mac_state: "starting" });
      // A person's message already counted for it (its window open); its row still holds the full rate.
      harness.insert("cloud_ad_targets", { target: MAC, user_id: OWNER, proof_at: clock, updated_at: clock });
      expect(priced(MAC)).toEqual({ rate: 500 * 60, adFull: null });
      const before = usedMilli(harness);
      // NoMac says ready, signed as NoMac signs.
      clock = t0 + 10_000;
      expect((await macDelivery("mac.ready", {}, { ready_at: new Date(clock).toISOString() })).status).toBe(200);
      expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: clock });
      expect(priced(MAC)).toEqual({ rate: 400 * 60, adFull: 500 * 60 });
      // Stopped 50 s in, before any tick: one minute, at the price with ads.
      endAt(clock + 50_000);
      await tickAt(clock + 55_000);
      expect(computer(harness, MAC).status).toBe("stopped");
      expect(usedMilli(harness) - before).toBe(400);
    });

    it("a person's Start of a Mac counts while it starts: its first minute on costs the price with ads, with no message", async () => {
      seedMac({ status: "starting", awake_since: null, mac_state: "starting" });
      // The app's press, before NoMac has it ready: nothing is charged yet, and the row waits at the price with ads.
      expect(await (await fromHome("POST", "/cloud/sponsored/started", { instanceId: MAC, startId: "press-mac" })).json()).toEqual({ counted: true });
      expect(priced(MAC)).toEqual({ rate: 400 * 60, adFull: 500 * 60 });
      const before = usedMilli(harness);
      // Ready a minute and a half later.
      clock = t0 + 90_000;
      expect((await macDelivery("mac.ready", {}, { ready_at: new Date(clock).toISOString() })).status).toBe(200);
      expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: clock });
      expect(priced(MAC)).toEqual({ rate: 400 * 60, adFull: 500 * 60 });
      endAt(clock + 50_000);
      await tickAt(clock + 55_000);
      expect(computer(harness, MAC).status).toBe("stopped");
      expect(usedMilli(harness) - before).toBe(400);
    });

    it("a Mac NoMac ended keeps the reason its webhook gives on its session row (NoMac's session read carries none)", async () => {
      seedMac();
      endAt(t0 + 30_000);
      clock = t0 + 31_000;
      expect((await macDelivery("mac.ended", { reason: "idle" })).status).toBe(200);
      expect(computer(harness, MAC).status).toBe("stopped");
      expect(harness.row("select end_reason from cloud_mac_sessions where session_id = 'ses_mac'")).toEqual({ end_reason: "idle" });
    });

    // NoMac's own read of a session takes seconds just as it turns ready, longer than NoMac waits for the answer.
    it("mac.ready moves a starting Mac with no provider read; a later tick and a repeat charge its first minute once", async () => {
      seedMac({ status: "starting", awake_since: null, mac_state: "starting", mac_booted_session: null });
      const before = usedMilli(harness);
      clock = t0 + 10_000;
      expect((await macDelivery("mac.ready")).status).toBe(200);
      expect(reads).toBe(0);
      expect(computer(harness, MAC)).toMatchObject({ status: "running", mac_state: "running", awake_since: t0 + 10_000 });
      // The tick after it reads the Mac (and boots it), and starts nothing again; a repeat is a duplicate.
      await tickAt(t0 + 40_000);
      clock = t0 + 45_000;
      expect(await (await macDelivery("mac.ready")).json()).toEqual({ ok: true, duplicate: true });
      expect(computer(harness, MAC).awake_since).toBe(t0 + 10_000);
      expect(harness.rows("select reason from cloud_power_log where instance_id = ? and action = 'start'", MAC)).toEqual([{ reason: "webhook_mac.ready" }]);
      // Stopped 50 s after the webhook's start: one minute.
      endAt(t0 + 60_000);
      await tickAt(t0 + 61_000);
      expect(usedMilli(harness) - before).toBe(500);
    });

    it.each<[string, Row]>([
      ["after its end (mac.ended or the tick)", { status: "stopped", awake_since: null, mac_state: "stopped", mac_session_id: null }],
      ["after the person's Stop, while its drive saves", { status: "stopped", awake_since: null, mac_state: "stopping" }],
      ["while it waits for its delete after a cancel", { status: "starting", awake_since: null, mac_state: "starting", mac_delete_after_save_at: NOW }],
      ["on a newer session of the computer", { status: "starting", awake_since: null, mac_state: "starting", mac_session_id: "ses_newer" }],
    ])("a late mac.ready changes nothing: %s", async (_name, state) => {
      seedMac(state);
      const rowBefore = computer(harness, MAC);
      clock = t0 + 10_000;
      expect((await macDelivery("mac.ready")).status).toBe(200);
      expect(computer(harness, MAC)).toEqual(rowBefore);
      expect(harness.rows("select action from cloud_power_log where instance_id = ?", MAC)).toEqual([]);
    });

    it("a mac.ready the Worker was cut on is done by NoMac's retry, not taken as a repeat", async () => {
      seedMac({ status: "starting", awake_since: null, mac_state: "starting", mac_booted_session: null });
      const db = harness.env.DB;
      let reached!: () => void;
      const cut = new Promise<void>((resolve) => { reached = resolve; });
      // The first delivery's write never answers: NoMac gave up at 5 s, and the Worker went with the request.
      harness.env.DB = { prepare: (sql: string) => db.prepare(sql), batch: () => { harness.env.DB = db; reached(); return new Promise(() => undefined); } } as unknown as D1Database;
      clock = t0 + 10_000;
      void macDelivery("mac.ready");
      await cut;
      clock = t0 + 70_000;
      expect(await (await macDelivery("mac.ready")).json()).toEqual({ ok: true });
      expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: t0 + 70_000 });
    });

    it("a boot claim whose worker was cut before NoMac answered is booted again by the tick, with the same job key", async () => {
      // Claimed three minutes ago (its mark), the job's answer never saved.
      seedMac({ mac_boot_job_id: `pending:${t0 - 3 * MINUTE}` });
      await tickAt(t0 + 30_000);
      expect(bootKeys).toEqual(["ade-mac-boot-ses_mac-0"]);
      expect(computer(harness, MAC)).toMatchObject({ mac_booted_session: "ses_mac", mac_boot_job_id: null, mac_boot_failures: 0 });
    });

    // The Agent 37 list moves Linux statuses only: the zero stop reads the rows, so a Mac never runs on past 0 credits.
    it.each<[string, () => void]>([
      ["its key missing, with a Linux computer live", () => {
        seedComputer(harness);
        harness.env.AGENT37_API_KEY = undefined;
      }],
      ["Agent 37 down", () => {
        for (let n = 0; n < 6; n += 1) harness.net.once.push({ match: /GET .*\/instances$/, reply: harness.net.reply({ error: { code: "internal" } }, 500) });
      }],
    ])("a Mac at 0 credits is stopped while the Agent 37 list can't be read: %s", async (_name, unreadable) => {
      seedMac();
      harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
      unreadable();
      await tickAt(t0 + MINUTE);
      expect(computer(harness, MAC)).toMatchObject({ status: "stopped", awake_since: null });
      expect(harness.rows("select reason from cloud_power_log where instance_id = ? and action = 'stop'", MAC)).toEqual([{ reason: "out_of_hours" }]);
    });

    it("a queued Mac charges nothing; its charge starts at the tick that sees it ready", async () => {
      seedMac({ status: "starting", awake_since: null, mac_state: "queued" });
      Object.assign(session, { state: "queued", ready_at: null });
      const before = usedMilli(harness);
      for (let minute = 1; minute <= 20; minute += 1) await tickAt(t0 + minute * MINUTE);
      expect(computer(harness, MAC)).toMatchObject({ status: "starting", awake_since: null });
      expect(used()).toBe(before);
      // Ready: the tick moves it to running and starts its charge there.
      Object.assign(session, { state: "ready", ready_at: new Date(t0 + 20.5 * MINUTE).toISOString() });
      await tickAt(t0 + 21 * MINUTE);
      expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: t0 + 21 * MINUTE });
      expect(used()).toBe(before);
      await tickAt(t0 + 24 * MINUTE);
      expect(used() - before).toBe(3 * 500);
    });

    it("a stopped Mac charges nothing, over days and daily runs: its drive costs no credits, and its upkeep is DAEX's", async () => {
      seedMac({ status: "stopped", awake_since: null, mac_state: "stopped", mac_session_id: null });
      endAt(t0 - HOUR);
      const before = usedMilli(harness);
      for (const at of [t0 + MINUTE, t0 + HOUR, t0 + DAY, t0 + 2 * DAY + 3 * HOUR]) await tickAt(at);
      expect(usedMilli(harness)).toBe(before);
      expect(meteredMilli(harness, MAC)).toBe(0);
    });

    it("the answers: the catalog's Mac carries its ad price under Pricing v3; the website hears of the Mac only at `all`; both switches off read as today", async () => {
      const account = async () => (await harness.send(OWNER, "GET", "/cloud/account", undefined, { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION })).json() as Promise<CloudAccountState>;
      const site = async () => {
        clock += MINUTE; // past the read's settings cache
        return (await handlePublicPricing(new Request("https://directory.test/public/pricing"), harness.env)).json();
      };
      expect((await account()).catalog.mac).toMatchObject({ creditMilliPerMinute: 500, adCreditMilliPerMinute: 400 });
      expect(await site()).toMatchObject({ pricingV3: true, mac: true });
      // Testers only: the website shows no Mac.
      setting("mac_computers", "testers");
      expect(await site()).toMatchObject({ pricingV3: true, mac: false });
      // No NoMac key: off, whatever the setting says.
      setting("mac_computers", "all");
      delete harness.env.NOMAC_API_KEY;
      expect(await site()).toMatchObject({ pricingV3: true, mac: false });
      harness.env.NOMAC_API_KEY = "nmk_test";
      // Pricing v3 off: the Mac at one price, in today's unit.
      setting("pricing_v3", "off");
      const v2 = await account();
      expect(v2.catalog.mac?.creditMilliPerMinute).toBe(500);
      expect(v2.catalog.mac).not.toHaveProperty("adCreditMilliPerMinute");
      // Both off: today's answers.
      setting("mac_computers", "off");
      const today = await account();
      expect(today.catalog).not.toHaveProperty("mac");
      expect(today.catalog).not.toHaveProperty("creditScale");
      expect(today).not.toHaveProperty("pricing");
      expect(await site()).toEqual({ pricingV3: false });
    });
  });

  // A simulated day of one way of using the ads, through the HTTP handlers, the clock moved by the test (nothing waits):
  // what a script gets at most, and that an honest person's day is never refused. `adMinutes`: minutes some computer or
  // phone holds the price with ads, read from its window after every step; `requests`: Gravity's ad requests;
  // `resets`: a paused DAEX Free Models meter that started over.
  describe("a simulated day", () => {
    // The ad window (`adTerms`' default), and the span one proof covers the next message for.
    const WINDOW = 60;
    const COVER = 15;
    // With no card request: three window-opening messages per computer, six for the account, each holding at most a
    // window plus a cover; a card request backs its own computer for 4 hours.
    const OPENING = WINDOW + COVER;
    // The account's ad requests a UTC day (`ACCOUNT_DAILY_ADS`).
    const DAY_REQUESTS = 120;
    const V3 = { [CLOUD_PRICING_HEADER]: CLOUD_PRICING_VERSION };
    const DESKTOP = { type: "desktop", os: "macos", osVersion: "15.1", ua: "ADE/1.2.133" };
    const IPHONE = { type: "mobile", os: "ios", osVersion: "27.0" };
    const replyText = [{ role: "user", content: "fix the flaky test" }, { role: "assistant", content: "I pinned the clock in the test." }];
    // `fill`: the partner answers each request with a card.
    let partner = { requests: 0, down: false, fill: false };
    let spans: Array<{ target: string; from: number; to: number }> = [];
    let resets = 0;
    let start = NOW;
    let made = 0;

    beforeEach(() => {
      partner = { requests: 0, down: false, fill: false };
      spans = [];
      resets = 0;
      made = 0;
      // The next UTC midnight: each day's counts start there.
      start = Date.parse(`${new Date(clock + DAY).toISOString().slice(0, 10)}T00:00:00Z`);
      clock = start;
      const inner = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!/trygravity\./.test(url)) return inner(input as RequestInfo, init);
        const body = JSON.parse(String(init?.body ?? "{}")) as Row;
        if (!body.messages) return new Response("{}", { status: 200 });
        partner.requests += 1;
        if (partner.down) return new Response("{}", { status: 500 });
        const card = { adText: "Serverless Postgres.", title: "Neon", brandName: "Neon", cta: "Try Neon", url: "https://neon.tech", clickUrl: "https://api.trygravity.ai/track/click?p=1", impUrl: "https://api.trygravity.ai/ack?p=1" };
        return new Response(JSON.stringify(partner.fill ? [card] : []), { status: 200, headers: { "content-type": "application/json" } });
      });
      harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
      harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    });

    /** Every target's window from now on, as the server holds it. */
    const measure = () => {
      for (const row of harness.rows("select target, max(coalesce(proof_at, 0), coalesce(fm_proof_at, 0)) as at from cloud_ad_targets")) {
        const to = Number(row.at) + WINDOW * MINUTE;
        if (to > clock) spans.push({ target: String(row.target), from: clock, to });
      }
    };
    /** Minutes at the price with ads, per target, summed over `only`'s targets. */
    const adMinutes = (only: (target: string) => boolean = () => true) => {
      const byTarget = new Map<string, Array<[number, number]>>();
      for (const span of spans.filter((entry) => only(entry.target))) byTarget.set(span.target, [...(byTarget.get(span.target) ?? []), [span.from, span.to]]);
      let total = 0;
      for (const list of byTarget.values()) {
        list.sort((a, b) => a[0] - b[0]);
        let [from, to] = list[0]!;
        for (const [a, b] of list.slice(1)) {
          if (a > to) {
            total += to - from;
            [from, to] = [a, b];
          } else to = Math.max(to, b);
        }
        total += to - from;
      }
      return total / MINUTE;
    };
    /** A step `minute` minutes into the day; the windows read after it. */
    const at = async <T,>(minute: number, step: () => Promise<T>): Promise<T> => {
      clock = start + minute * MINUTE;
      const answer = await step();
      measure();
      return answer;
    };
    const every = (stepMinutes: number, untilMinute: number) => Array.from({ length: Math.floor(untilMinute / stepMinutes) + 1 }, (_, n) => n * stepMinutes);

    const computerAt = (id: string, overrides: Row = {}) => {
      seedComputer(harness, { instance_id: id, multiplier_milli: 500, machine_key: `key-${id}`, ...overrides });
      provide(harness, id, overrides.status === "stopped" ? "stopped" : "running");
      saveChat(`chat-${id}`, id, `key-${id}`);
    };
    const phoneAt = (phoneId: string) => harness.insert("cloud_phones", {
      phone_id: phoneId, user_id: OWNER, device: "iphone", state: "live", created_at: clock, ready_at: clock, billed_seconds: 0,
      cost_micros: 0, free: 0, updated_at: clock, credits: 1, credited_milli: 0, rate_milli: 500,
    });
    const onPro = () => harness.exec("update cloud_accounts set plan = 'paid', paid_plan = 'pro', stripe_customer_id = 'cus_1', stripe_subscription_id = 'sub_1', stripe_status = 'active' where user_id = ?", OWNER);
    const message = (instanceId: string | null, messageId: string, body: Row = {}) => sent({ instanceId, chatId: `chat-${instanceId}`, messageId, ...body });
    const ask = async (body: Row, headers: Record<string, string> = V3) => (await fromHome("POST", "/cloud/sponsored/ad", { device: DESKTOP, messages: replyText, ...body }, headers)).json() as Promise<{ ad: Row | null; reason?: string; key?: string }>;
    /** The ask sent with a turn's message (the newest app). */
    const atSend = (instanceId: string | null, turnId: string, body: Row = {}) => ask({ instanceId, chatId: `chat-${instanceId}`, turnId, phase: "send", messages: replyText.slice(0, 1), ...body });
    /** The ask at the reply's end with its text: a card request. */
    const atEnd = (instanceId: string | null, turnId: string, body: Row = {}, headers?: Record<string, string>) => ask({ instanceId, chatId: `chat-${instanceId}`, turnId, ...body }, headers);
    const replyProofs = () => harness.rows("select 1 from cloud_ad_proofs where kind = 'reply' and substr(turn_id, 1, 4) <> 'ask:'").length;
    const freeModelChat = (chatId: string) => {
      Object.assign(harness.env, { GRAVITY_INFERENCE_KEY: "gr_inf_test", GRAVITY_INFERENCE: "all" });
      setting("gravity_inference", "testers");
      harness.insert("cloud_sponsored_testers", { user_id: OWNER, added_at: NOW });
      harness.insert("cloud_free_model_consent", { user_id: OWNER, consent: "granted", email_hash: "f".repeat(64), decided_at: NOW, country: "US", terms_version: CLOUD_FREE_MODELS_TERMS_VERSION });
      harness.insert("cloud_free_model_chats", { user_id: OWNER, chat_id: chatId, first_at: clock, last_at: clock, requests: 1 });
    };
    /** A DAEX Free Models meter `calls` deep; after `step`, whether it started over. */
    const meterAt = (calls: number) => harness.exec(
      "insert or replace into cloud_free_model_meters (user_id, calls, input_tokens, since_at, updated_at) values (?, ?, 0, ?, ?)", OWNER, calls, clock - HOUR, clock,
    );
    const startedOver = () => harness.row("select calls from cloud_free_model_meters where user_id = ?", OWNER).calls === 0;
    /** A new computer from the provider, with this id, for the next create or launch. */
    const nextComputer = () => {
      made += 1;
      const id = `made${String(made).padStart(8, "0")}`;
      const instance = { id, status: "running", type: "default", metadata: {}, resources: { cpu: 4, memory: 8 } };
      harness.net.instances.set(id, instance);
      harness.net.once.push({ match: /POST .*\/instances$/, reply: harness.net.reply(instance, 201) });
      return id;
    };
    const createWithFirstMessage = async (messageId: string) => {
      const id = nextComputer();
      const answer = await fromHome("POST", "/cloud/instances", { type: "default", resources: { cpu: 4, memory: 8 }, metadata: { ade_request_id: `req-${messageId}` }, adProof: { chatId: `chat-${id}`, messageId } });
      return { id, status: answer.status };
    };
    const uuid = (prefix: string, n: number) => `${prefix}-${String(n).padStart(12, "0")}`;
    // The account's timed card requests a UTC day (`gravity_card_daily`'s default), and its routed ones (`gravity_routed_daily`'s).
    const CARD_DAY = 60;
    const ROUTED_DAY = 96;
    // How long one card request backs its computer (`CARD_BACKS_MS`), in minutes.
    const BACKS = 4 * 60;
    /** A working lane computer `id` that chat `parent`'s agent asked for: the launch the server keeps, its own chat `chat-<id>`, saved there. */
    const laneOf = (id: string, parent: string) => {
      computerAt(id);
      harness.insert("cloud_launches", {
        launch_id: `launch-${id}`, user_id: OWNER, state: "running", kind: "lane", lane_name: id, instance_id: id, session_id: `chat-${id}`,
        request_json: JSON.stringify({ kind: "lane", madeBy: { kind: "agent", agent: "chat", chatSessionId: parent } }), created_at: clock, updated_at: clock, expires_at: clock + 7 * DAY,
      });
    };
    /** The app's ask for a timed card in turn `turnId` of a chat (its send's ask is the turn's own request), and for a routed card from a chat. */
    const timedAt = (instanceId: string, turnId: string, chatId = `chat-${instanceId}`) => ask({ instanceId, chatId, turnId, phase: "timed", format: "above_prompt" });
    const routedFrom = (chatId: string, instanceId: string | null = null) => ask({ instanceId, chatId, turnId: "t-routed", phase: "routed", format: "above_prompt" });
    /** Whether `target`'s window, as the server holds it, covers now. */
    const held = (target: string) => harness.rows(
      "select 1 from cloud_ad_targets where target = ? and max(coalesce(proof_at, 0), coalesce(fm_proof_at, 0)) + ? > ?", target, WINDOW * MINUTE, clock,
    ).length === 1;
    const serverKeyRows = () => harness.rows("select turn_id from cloud_sponsored_turns where substr(turn_id, 1, 6) = 'timed:' or substr(turn_id, 1, 7) = 'routed:'");

    type Strategy = { run: () => Promise<void>; adMinutes: number; requests: number; resets?: number; on?: (target: string) => boolean };
    it.each<[string, () => Strategy]>([
      ["a message every hour, no card request", () => ({
        run: async () => {
          computerAt("clouda");
          for (const minute of every(60, 23 * 60)) await at(minute, () => message("clouda", `h-${minute}`));
        },
        // Three windows that never overlap.
        adMinutes: 3 * WINDOW, requests: 0,
      })],
      ["messages 14 minutes apart, no card request", () => ({
        run: async () => {
          computerAt("clouda");
          for (const minute of every(14, 24 * 60 - 1)) await at(minute, () => message("clouda", `m-${minute}`));
        },
        adMinutes: 3 * OPENING, requests: 0,
      })],
      ["messages 16 minutes apart, no card request", () => ({
        run: async () => {
          computerAt("clouda");
          for (const minute of every(16, 24 * 60 - 1)) await at(minute, () => message("clouda", `m-${minute}`));
        },
        // Three windows 16 minutes apart: none covers the next.
        adMinutes: 2 * 16 + WINDOW, requests: 0,
      })],
      ["five computers, a card request on the first every 3 h 45 m, a message on each every 30 minutes: the others get only the account's six", () => ({
        run: async () => {
          const ids = ["clouda", "cloudb", "cloudc", "cloudd", "cloude"];
          for (const id of ids) computerAt(id);
          for (const minute of every(15, 24 * 60 - 1)) {
            if (minute % 225 === 0) await at(minute, () => atEnd("clouda", `card-${minute}`));
            if (minute % 30 === 0) for (const id of ids) await at(minute, () => message(id, `${id}-${minute}`));
          }
        },
        on: (target) => target !== "clouda", adMinutes: 6 * OPENING, requests: 7,
      })],
      ["a create with a first message, deleted 25 minutes later, every 30 minutes, beside three parked sleeping Smalls", () => ({
        run: async () => {
          onPro();
          for (const id of ["parked1", "parked2", "parked3"]) computerAt(id, { status: "stopped", awake_since: null });
          for (const minute of every(30, 24 * 60 - 30)) {
            const { id, status } = await at(minute, () => createWithFirstMessage(`first-${minute}`));
            expect(status).toBe(201);
            await at(minute + 25, async () => expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${id}`)).status).toBe(200));
          }
        },
        adMinutes: 6 * OPENING, requests: 0,
      })],
      ["a lane launched with a first message, used, then cancelled and its computer deleted, every 30 minutes", () => ({
        run: async () => {
          onPro();
          for (const [n, minute] of every(30, 24 * 60 - 30).entries()) {
            const launchId = uuid("0b7c2f4e-9a51-4d0e-8c1a", n);
            const id = nextComputer();
            await at(minute, async () => expect((await fromHome("POST", "/cloud/launches", {
              launchId, kind: "chat", sizeId: "medium", project: { origin: "https://github.com/Acme/Widgets.git" },
              lane: { id: uuid("5d1e8a3c-2b4f-4e6a-9c7d", n), name: `Fix ${n}` },
              chat: { provider: "codex", modelId: "gpt-5", permissions: "full-auto", prompt: "Fix it.", messageId: `first-${n}` },
            })).status).toBe(201));
            // It runs at the price with ads, and the person uses it.
            await at(minute + 20, async () => {
              await harness.tick();
              harness.exec("update cloud_launches set computer_used_at = ? where launch_id = ?", clock, launchId);
            });
            await at(minute + 25, async () => {
              const kept = (await (await fromHome("DELETE", `/cloud/launches/${launchId}`)).json()) as { keptComputerId?: string | null };
              expect(kept.keptComputerId).toBe(id);
              expect((await harness.send(OWNER, "DELETE", `/cloud/instances/${id}`)).status).toBe(200);
            });
          }
        },
        adMinutes: 6 * OPENING, requests: 0,
      })],
      ["a message every hour from the person's own machine on the cloud iPhone, a new phone session every 4 hours", () => ({
        run: async () => {
          for (const minute of every(60, 23 * 60)) {
            const phoneId = `ses_${Math.floor(minute / 240)}`;
            if (minute % 240 === 0) {
              harness.exec("update cloud_phones set state = 'ended' where user_id = ?", OWNER);
              phoneAt(phoneId);
            }
            await at(minute, () => sent({ instanceId: null, phoneId, chatId: "chat-local", messageId: `p-${minute}` }));
          }
        },
        // The phone's sessions are one target: three windows, each a chat no computer saved holds briefly (10 minutes).
        adMinutes: 3 * 10, requests: 0,
      })],
      ["the same messages again every 30 minutes under other chat ids, and messages named like other kinds of rows", () => ({
        run: async () => {
          computerAt("clouda");
          saveChat("chat-other", "clouda", "key-clouda");
          const names = ["m-1", "msg:m-1", "cov:m-1", "new:m-1", "ref:m-1", "ask:m-1", "rel:m-1"];
          for (const minute of every(30, 24 * 60 - 1)) {
            const messageId = names[(minute / 30) % names.length]!;
            await at(minute, () => message("clouda", messageId, { chatId: minute % 60 === 0 ? "chat-clouda" : "chat-other" }));
          }
        },
        // Each name a message of its own, a repeat never a second: three windows 30 minutes apart.
        adMinutes: 2 * 30 + WINDOW, requests: 0,
      })],
      ["a reply's ask with junk text every 5 minutes on one computer, past the day's requests, and a message every hour on another", () => ({
        run: async () => {
          computerAt("clouda");
          computerAt("cloudb");
          for (const minute of every(5, 24 * 60 - 1)) {
            await at(minute, () => atEnd("clouda", `junk-${minute}`, { messages: [{ role: "user", content: "x" }, { role: "assistant", content: "y" }] }));
            if (minute % 60 === 0) await at(minute, () => message("cloudb", `b-${minute}`));
          }
          // A card request is counted only while it went or the day's limit alone refused it, a day's worth of each.
          expect(replyProofs()).toBeLessThanOrEqual(2 * DAY_REQUESTS);
        },
        on: (target) => target === "cloudb", adMinutes: 3 * OPENING, requests: DAY_REQUESTS,
      })],
      ["a DAEX Free Models chat whose card request fails, asked again under the same turn every minute for an hour", () => ({
        run: async () => {
          freeModelChat("chat-fm");
          partner.down = true;
          for (const minute of every(1, 59)) {
            meterAt(400);
            await at(minute, () => ask({ instanceId: null, chatId: "chat-fm", turnId: "t-down", phase: "send", messages: replyText.slice(0, 1) }));
            if (startedOver()) resets += 1;
          }
        },
        adMinutes: 0, requests: 1, resets: 1,
      })],
      ["DAEX Free Models send asks on new turns after the day's card requests and refusals are nearly used", () => ({
        run: async () => {
          freeModelChat("chat-fm");
          const day = new Date(start).toISOString().slice(0, 10);
          // The day's requests are used, and all but five of the refusals that still count as card requests.
          harness.exec("insert or replace into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, 'fm_ad', 400)", day, OWNER);
          harness.exec("insert or replace into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, 'fm_ad_limited', 395)", day, OWNER);
          for (const minute of every(1, 9)) {
            meterAt(400);
            await at(minute, () => ask({ instanceId: null, chatId: "chat-fm", turnId: `t-${minute}`, phase: "send", messages: replyText.slice(0, 1) }));
            if (startedOver()) resets += 1;
          }
          expect(harness.rows("select 1 from cloud_sponsored_turns where chat_id = 'chat-fm'").length).toBeLessThanOrEqual(5);
        },
        adMinutes: 0, requests: 0, resets: 5,
      })],
      ["one turn's kept card read again at 4 h, 8 h and 23 h: its send's ask and its reply's ask, with and without text, from a new phone session, then a message every 16 minutes", () => ({
        run: async () => {
          computerAt("clouda");
          partner.fill = true;
          // The turn's one request, at its send: a card, kept for the turn.
          expect((await at(0, () => atSend("clouda", "t-1"))).ad).toMatchObject({ brand: "Neon" });
          for (const hour of [4, 8, 23]) {
            const minute = hour * 60;
            phoneAt(`ses_${hour}`);
            await at(minute, () => atSend("clouda", "t-1"));
            await at(minute, () => atSend("clouda", "t-1", { messages: [] }));
            await at(minute, () => atEnd("clouda", "t-1", { messages: [] }));
            await at(minute, () => atEnd("clouda", "t-1", { phoneId: `ses_${hour}` }));
            for (let next = minute + 1; next < Math.min(minute + 4 * 60, 24 * 60); next += 16) await at(next, () => message("clouda", `m-${next}`));
          }
          expect(harness.rows("select turn_id from cloud_ad_proofs where phone_id is not null")).toEqual([]);
          expect(partner.requests).toBe(1);
        },
        // The turn's reply proof (its window from the first read of the kept card) and three openings: no read of it
        // backs anything past the turn's own request, nor names the phone that request didn't.
        adMinutes: WINDOW + 3 * OPENING, requests: 1,
      })],
      ["the day's last proof row taken by a turn's send ask at 23:50, and its kept card read again after UTC midnight", () => ({
        run: async () => {
          computerAt("clouda");
          partner.fill = true;
          const dayStart = start;
          // 23:00 UTC, the day's proof rows all used but one.
          start += DAY - HOUR;
          const dayRows = () => harness.row("select count(*) as n from cloud_ad_proofs where user_id = ? and at >= ? and at < ?", OWNER, dayStart, dayStart + DAY).n as number;
          harness.exec(
            "with recursive n(i) as (select 1 union all select i + 1 from n where i < ?) insert into cloud_ad_proofs (user_id, chat_id, turn_id, kind, at) select ?, 'chat-local', 'local-' || i, 'reply', ? from n",
            PROOFS_A_DAY - 1, OWNER, start,
          );
          expect((await at(50, () => atSend("clouda", "t-1"))).ad).toMatchObject({ brand: "Neon" });
          expect(dayRows()).toBe(PROOFS_A_DAY);
          // The reply's end reads the kept card at 00:10: its proof would back from 23:50, a row of the day that is full.
          await at(70, () => atEnd("clouda", "t-1"));
          expect(dayRows()).toBe(PROOFS_A_DAY);
        },
        adMinutes: 0, requests: 1,
      })],
      ["turns whose first claim died, taken over once the day's requests and refusals are used, then their reply's ask every minute for an hour, in a cloud chat and a paused DAEX Free Models chat", () => ({
        run: async () => {
          computerAt("clouda");
          freeModelChat("chat-fm");
          const day = new Date(start).toISOString().slice(0, 10);
          for (const [kind, count] of [["ad_request", DAY_REQUESTS], ["ad_retry", DAY_REQUESTS / 2], ["ad_limited", DAY_REQUESTS], ["fm_ad", 400], ["fm_ad_retry", 200], ["fm_ad_limited", 400]] as const) {
            harness.exec("insert or replace into cloud_sponsored_days (day, user_id, kind, count) values (?, ?, ?, ?)", day, OWNER, kind, count);
          }
          for (const chatId of ["chat-clouda", "chat-fm"]) {
            harness.insert("cloud_sponsored_turns", { user_id: OWNER, chat_id: chatId, turn_id: "t-dead", ad_json: null, reason: "pending", created_at: start - 20_000, format: "below_reply", placement_id: "ade-desktop-below" });
          }
          for (const minute of every(1, 60)) {
            await at(minute, () => atEnd("clouda", "t-dead"));
            meterAt(400);
            await at(minute, () => ask({ instanceId: null, chatId: "chat-fm", turnId: "t-dead" }));
            if (startedOver()) resets += 1;
          }
          expect(replyProofs()).toBe(0);
        },
        adMinutes: 0, requests: 0, resets: 0,
      })],
      ["DAEX Free Models turns every 30 minutes for 8 hours, each send's request answered no card and its reply's end asking again after 400 model calls", () => ({
        run: async () => {
          freeModelChat("chat-fm");
          for (const minute of every(30, 8 * 60)) {
            meterAt(400);
            await at(minute, () => ask({ instanceId: null, chatId: "chat-fm", turnId: `t-${minute}`, phase: "send", messages: replyText.slice(0, 1) }));
            if (startedOver()) resets += 1;
            meterAt(400);
            await at(minute + 5, () => ask({ instanceId: null, chatId: "chat-fm", turnId: `t-${minute}` }));
            if (startedOver()) resets += 1;
          }
        },
        // Two requests a turn, one start over a turn.
        adMinutes: 0, requests: 2 * every(30, 8 * 60).length, resets: every(30, 8 * 60).length,
      })],
      ["a timed card asked every 5 minutes all day, a new turn every 12 hours: one per the chat's minutes, until the day's timed requests", () => ({
        run: async () => {
          setting("gravity_timed_cards", "all");
          computerAt("clouda");
          for (const minute of every(5, 24 * 60 - 1)) {
            const turn = `t-${Math.floor(minute / 720)}`;
            if (minute % 720 === 0) await at(minute, () => atSend("clouda", turn));
            await at(minute, () => timedAt("clouda", turn));
          }
        },
        // A window per slot, 15 minutes apart (30 where the new turn's own ask took one), the last slot's to its end.
        // Nothing past the day's timed requests besides the two turns' own.
        adMinutes: CARD_DAY * 15 + WINDOW, requests: CARD_DAY + 2,
      })],
      ["a timed card asked every 5 minutes all day from one computer, each ask under a new chat with its own turn's ask at the send", () => ({
        run: async () => {
          setting("gravity_timed_cards", "all");
          computerAt("clouda");
          for (const minute of every(5, 24 * 60 - 1)) {
            await at(minute, () => ask({ instanceId: "clouda", chatId: `chat-r${minute}`, turnId: "t-1", phase: "send", messages: replyText.slice(0, 1) }));
            // The chat whose turn started 15 minutes ago: past its own minutes.
            if (minute >= 15) await at(minute, () => timedAt("clouda", "t-1", `chat-r${minute - 15}`));
          }
          // One computer: a timed card every 15 minutes at most, however many chats ask.
          const times = harness.rows("select at from cloud_ad_proofs where substr(turn_id, 1, 6) = 'timed:' order by at").map((row) => Number(row.at));
          expect(times.every((time, n) => n === 0 || time - times[n - 1]! >= 15 * MINUTE)).toBe(true);
        },
        // The send asks and their reply proofs hold the computer all day; only the day's requests bound them.
        adMinutes: 24 * 60, requests: DAY_REQUESTS + CARD_DAY,
      })],
      ["a turn's send ask, one timed card, the reply's end, then timed asks every 5 minutes and a message every 14 minutes all day", () => ({
        run: async () => {
          setting("gravity_timed_cards", "all");
          computerAt("clouda");
          await at(0, () => atSend("clouda", "t-1"));
          await at(15, () => timedAt("clouda", "t-1"));
          await at(20, () => atEnd("clouda", "t-1"));
          for (const minute of every(5, 24 * 60 - 1).slice(5)) {
            await at(minute, () => timedAt("clouda", "t-1"));
            if (minute % 14 === 0) await at(minute, () => message("clouda", `m-${minute}`));
          }
        },
        // The turn's last card request backs the computer for 4 hours, its last backed message holds a window and
        // covers one more, then the computer's three openings. The turn's timed cards end with its reply.
        adMinutes: 20 + BACKS + WINDOW + COVER + 3 * OPENING, requests: 3,
      })],
      ["routed cards asked every minute all day by a chat whose agent made eight working lanes, the partner filling none", () => ({
        run: async () => {
          setting("gravity_routed_cards", "all");
          for (let n = 1; n <= 8; n += 1) laneOf(`lane${n}`, "chat-coord");
          for (const minute of every(1, 24 * 60 - 1)) await at(minute, () => routedFrom("chat-coord"));
        },
        // Each request one lane's window at most, card or none; nothing past the day's routed requests.
        adMinutes: ROUTED_DAY * WINDOW, requests: ROUTED_DAY,
      })],
      ["one routed card to a lane, then a message there every 14 minutes all day", () => ({
        run: async () => {
          setting("gravity_routed_cards", "all");
          partner.fill = true;
          laneOf("lanea", "chat-coord");
          await at(0, () => routedFrom("chat-coord"));
          for (const minute of every(14, 24 * 60 - 1).slice(1)) await at(minute, () => message("lanea", `m-${minute}`));
        },
        // Its window and one covered message, then the lane's own three openings: a routed card backs nothing.
        adMinutes: OPENING + 3 * OPENING, requests: 1,
      })],
      ["routed cards asked every 5 minutes from a chat on a lane its own agent made, naming another account's computer, a deleted one, or one that never saved the chat", () => ({
        run: async () => {
          setting("gravity_routed_cards", "all");
          partner.fill = true;
          laneOf("clouda", "chat-coord");
          saveChat("chat-coord", "clouda", "key-clouda");
          seedComputer(harness, { instance_id: "theirs1234", user_id: OTHER, multiplier_milli: 500 });
          computerAt("gone1234");
          saveChat("chat-coord", "gone1234", "key-gone1234");
          harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = 'gone1234'", start);
          computerAt("cloudb");
          for (const minute of every(5, 24 * 60 - 1)) {
            for (const instanceId of ["theirs1234", "gone1234", "cloudb"]) await at(minute, () => routedFrom("chat-coord", instanceId));
          }
        },
        // The chat's own computer is never its routed card's, however it names where it runs.
        adMinutes: 0, requests: 0,
      })],
      ["a turn's send and reply asks every 5 minutes under turns named like the server's card keys in other letter case", () => ({
        run: async () => {
          setting("gravity_timed_cards", "all");
          setting("gravity_routed_cards", "all");
          computerAt("clouda");
          for (const minute of every(5, 24 * 60 - 1)) {
            for (const turnId of [`TIMED:${minute}`, `Routed:${minute}`, `tImEd:${minute}`]) {
              await at(minute, () => atSend("clouda", turnId));
              await at(minute, () => atEnd("clouda", turnId));
            }
          }
        },
        adMinutes: 0, requests: 0,
      })],
      ["a kept timed card and a kept routed card, neither filled, asked again every 5 minutes all day under their keys at the send and the reply's end", () => ({
        run: async () => {
          setting("gravity_timed_cards", "all");
          setting("gravity_routed_cards", "all");
          computerAt("clouda");
          laneOf("laneb", "chat-coord");
          await at(0, () => atSend("clouda", "t-1"));
          const timedKey = (await at(15, () => timedAt("clouda", "t-1"))).key!;
          const routedKey = (await at(20, () => routedFrom("chat-coord"))).key!;
          for (const minute of every(5, 24 * 60 - 1).slice(5)) {
            for (const [instanceId, turnId] of [["clouda", timedKey], ["laneb", routedKey]] as const) {
              await at(minute, () => atSend(instanceId, turnId));
              await at(minute, () => atEnd(instanceId, turnId));
            }
          }
        },
        // The turn's send ask and the two cards' requests; the timed one's window on its chat's computer, the routed
        // one's on its lane (a routed request proves its lane, card or none).
        adMinutes: 2 * WINDOW, requests: 3,
      })],
    ])("a strategy stays under its bounds: %s", async (_label, strategy) => {
      const { run, on, ...bound } = strategy();
      await run();
      expect({ adMinutes: adMinutes(on), requests: partner.requests, resets }).toEqual({
        adMinutes: Math.min(adMinutes(on), bound.adMinutes),
        requests: Math.min(partner.requests, bound.requests),
        resets: Math.min(resets, bound.resets ?? 0),
      });
    }, 120_000);

    // Each row: what an honest person's app sends. Every message counts, every reply's ask is its proof, the price
    // with ads holds after each, nothing is refused, and a DAEX Free Models meter never stays slowed or paused: the
    // price main gave them.
    type Honest = (check: { counted: (answer: Row) => void; ad: (id: string) => void }) => Promise<void>;
    it.each<[string, Honest]>([
      ["an older app: the reply's ask after every turn, a turn every 30 minutes for 8 hours", async ({ ad }) => {
        computerAt("clouda");
        for (const minute of every(30, 8 * 60)) {
          await at(minute, () => atEnd("clouda", `t-${minute}`, {}, {}));
          ad("clouda");
        }
        expect(replyProofs()).toBe(every(30, 8 * 60).length);
      }],
      ["a message and the reply's ask, a turn every 30 minutes for 8 hours", async ({ counted, ad }) => {
        computerAt("clouda");
        for (const minute of every(30, 8 * 60)) {
          counted(await at(minute, () => message("clouda", `m-${minute}`)));
          ad("clouda");
          await at(minute + 5, () => atEnd("clouda", `t-${minute}`));
        }
      }],
      ["the newest app: the message, the ask sent with it, and the reply's ask, a turn every 30 minutes for 8 hours", async ({ counted, ad }) => {
        computerAt("clouda");
        for (const minute of every(30, 8 * 60)) {
          counted(await at(minute, () => message("clouda", `m-${minute}`)));
          await at(minute, () => atSend("clouda", `t-${minute}`));
          ad("clouda");
          await at(minute + 5, () => atEnd("clouda", `t-${minute}`));
        }
      }],
      ["the iPhone app: the message and the reply's ask, a turn every 30 minutes for 8 hours", async ({ counted, ad }) => {
        computerAt("clouda");
        for (const minute of every(30, 8 * 60)) {
          counted(await at(minute, () => message("clouda", `m-${minute}`)));
          ad("clouda");
          await at(minute + 5, () => atEnd("clouda", `t-${minute}`, { device: IPHONE }));
        }
      }],
      ...[10, 20].map((steer): [string, Honest] => [`the newest app: one turn steered every ${steer} minutes for 3 hours`, async ({ counted, ad }) => {
        computerAt("clouda");
        counted(await at(0, () => message("clouda", "m-0")));
        await at(0, () => atSend("clouda", "t-long"));
        for (const minute of every(steer, 180).slice(1)) {
          counted(await at(minute, () => message("clouda", `steer-${minute}`)));
          ad("clouda");
        }
        await at(185, () => atEnd("clouda", "t-long"));
      }]),
      ["the newest app at the room limit: the message and the ask sent with it in either order, or the ask landing between the message's refusal and its keep", async ({ counted, ad }) => {
        const atTheLimit = async (id: string, from: number) => {
          computerAt(id);
          for (const minute of [from, from + 16, from + 32]) counted(await at(minute, () => message(id, `${id}-${minute}`)));
          return from + 50;
        };
        const turn = (id: string) => `m-${id}`;
        const counts = (id: string) => expect(harness.rows("select turn_id from cloud_ad_proofs where turn_id = ?", `msg:${turn(id)}`)).toHaveLength(1);
        // The ask first: its mark backs the message.
        let minute = await atTheLimit("clouda", 0);
        await at(minute, () => atSend("clouda", "t-a"));
        counted(await at(minute, () => message("clouda", turn("clouda"))));
        ad("clouda");
        // The message first: refused for room and kept, then counted by its turn's mark.
        minute = await atTheLimit("cloudb", 60);
        await at(minute, () => message("cloudb", turn("cloudb")));
        await at(minute, () => atSend("cloudb", "t-b"));
        counts("cloudb");
        ad("cloudb");
        // The mark lands after the message's insert read the computer unbacked, before its keep.
        minute = await atTheLimit("cloudc", 120);
        landBefore(/insert into cloud_ad_proofs \(user_id, chat_id, turn_id, kind, instance_id, phone_id, at, target_at\)\s+select \?, \?, \?, 'sent', i, p/, () => atSend("cloudc", "t-c"));
        counted(await at(minute, () => message("cloudc", turn("cloudc"))));
        counts("cloudc");
        ad("cloudc");
      }],
      ["the newest app: a brand-new chat no computer saved yet, its first message's ask backing the computer, steered every 10 minutes for 3 hours", async ({ counted, ad }) => {
        computerAt("clouda");
        const brandNew = { chatId: "chat-brand-new" };
        counted(await at(0, () => message("clouda", "m-0", brandNew)));
        await at(0, () => atSend("clouda", "t-new", brandNew));
        for (const minute of every(10, 180).slice(1)) {
          counted(await at(minute, () => message("clouda", `steer-${minute}`, brandNew)));
          ad("clouda");
        }
        // The computer saves the chat after its turn; the reply's end is its proof.
        saveChat("chat-brand-new", "clouda", "key-clouda");
        await at(185, () => atEnd("clouda", "t-new", brandNew));
        expect(replyProofs()).toBe(1);
      }],
      ["a DAEX Free Models chat's first message on a paused account: the app reports the new chat open, and the ask sent with the message starts the meter over before its model call", async () => {
        freeModelChat("chat-other");
        harness.insert("cloud_free_model_viewers", { user_id: OWNER, chat_id: "chat-fm-new", ip: "203.0.113.7", ua: "ADE/1.2.133", os: "macos", country: "US", seen_at: clock });
        meterAt(400);
        await at(0, () => ask({ instanceId: null, chatId: "chat-fm-new", turnId: "t-first", phase: "send", messages: replyText.slice(0, 1) }));
        expect(startedOver()).toBe(true);
      }],
      ["a DAEX Free Models chat with Pricing v3 off for the account: its send's card read at the reply's end starts a paused meter over, once", async () => {
        setting("pricing_v3", "off");
        computerAt("clouda");
        partner.fill = true;
        // The send's request went while the chat was a cloud chat; the reply's own model calls then made it one
        // of DAEX Free Models' and paused the account.
        await at(0, () => atSend("clouda", "t-1"));
        freeModelChat("chat-clouda");
        meterAt(400);
        expect((await at(5, () => atEnd("clouda", "t-1"))).ad).not.toBeNull();
        expect(startedOver()).toBe(true);
        meterAt(400);
        await at(6, () => atEnd("clouda", "t-1"));
        expect(startedOver()).toBe(false);
        expect(partner.requests).toBe(1);
      }],
      ["three messages with nobody looking, then a fourth after a look at the reply", async ({ counted, ad }) => {
        computerAt("clouda");
        for (const minute of [0, 61, 122]) counted(await at(minute, () => message("clouda", `m-${minute}`)));
        await at(150, () => atEnd("clouda", "t-1"));
        counted(await at(183, () => message("clouda", "m-183")));
        ad("clouda");
      }],
      ["six lanes started in a morning by a coordinator, nobody looking at their replies", async ({ ad }) => {
        onPro();
        for (const minute of every(20, 100)) {
          const { id, status } = await at(minute, () => createWithFirstMessage(`lane-${minute}`));
          expect(status).toBe(201);
          ad(id);
        }
      }],
      ["Free at 0 credits: a sleeping Small woken by a message hours after the last look", async ({ ad }) => {
        computerAt("clouda");
        await at(0, () => message("clouda", "m-0"));
        await at(5, () => atEnd("clouda", "t-0"));
        harness.exec("update cloud_accounts set used_milli = included_milli where user_id = ?", OWNER);
        for (const minute of [300, 420]) {
          harness.exec("update cloud_computers set status = 'stopped', awake_since = null, multiplier_milli = 500, ad_full_milli = null where instance_id = 'clouda'");
          provide(harness, "clouda", "stopped");
          const woke = await at(minute, () => fromHome("POST", "/cloud/instances/clouda/start", { adProof: { chatId: "chat-clouda", messageId: `wake-${minute}` } }));
          expect(woke.status).toBe(200);
          ad("clouda");
        }
      }],
      ["a DAEX Free Models chat with the partner down for 3 hours, a turn every 10 minutes", async () => {
        freeModelChat("chat-fm");
        partner.down = true;
        for (const minute of every(10, 180)) {
          // The turn's model calls since the last start over.
          meterAt(150);
          await at(minute, () => ask({ instanceId: null, chatId: "chat-fm", turnId: `t-${minute}`, phase: "send", messages: replyText.slice(0, 1) }));
          expect(startedOver()).toBe(true);
          await at(minute + 5, () => ask({ instanceId: null, chatId: "chat-fm", turnId: `t-${minute}` }));
        }
      }],
      ["the reply's ask on a slow database: reads that take seconds before its claim still ask, and count its proof", async ({ ad }) => {
        computerAt("clouda");
        // Two seconds pass between the request's start and its read of the turn.
        landBefore(/select ad_json, reason, created_at, placement_id from cloud_sponsored_turns/, async () => {
          clock += 2_000;
        });
        expect((await at(0, () => atEnd("clouda", "t-slow"))).reason).toBe("no_fill");
        expect([partner.requests, replyProofs()]).toEqual([1, 1]);
        ad("clouda");
      }],
      ["a turn across UTC midnight on the newest app, after three messages that evening with nobody looking", async ({ counted, ad }) => {
        computerAt("clouda");
        // 21:00 UTC.
        start += DAY - 3 * HOUR;
        for (const minute of [0, 61, 122]) counted(await at(minute, () => message("clouda", `m-${minute}`)));
        // 23:50: the turn's message lands just before the ask sent with it, whose card request counts it.
        await at(170, () => message("clouda", "m-170"));
        await at(170, () => atSend("clouda", "t-late"));
        expect(harness.rows("select 1 from cloud_ad_proofs where turn_id = 'msg:m-170'")).toHaveLength(1);
        // After midnight the ask still backs the computer.
        counted(await at(190, () => message("clouda", "steer-190")));
        ad("clouda");
        await at(200, () => atEnd("clouda", "t-late"));
        counted(await at(240, () => message("clouda", "m-240")));
        ad("clouda");
      }],
      ...[false, true].map((freeModels): [string, Honest] => [`${freeModels ? "a DAEX Free Models chat's" : "a chat's"} 3-hour turn on its cloud computer, started with the ask at its send, its app asking for a timed card every 5 minutes: a card every 15 minutes, the price with ads holds${freeModels ? ", and the meter starts over at every card" : ""}`, async ({ counted, ad }) => {
        setting("gravity_timed_cards", "all");
        computerAt("clouda");
        if (freeModels) freeModelChat("chat-clouda");
        counted(await at(0, () => message("clouda", "m-0")));
        await at(0, () => atSend("clouda", "t-long"));
        let cards = 0;
        for (const minute of every(5, 180).slice(1)) {
          // The turn's model calls since the last card.
          if (freeModels) {
            harness.exec("update cloud_free_model_chats set last_at = ? where chat_id = 'chat-clouda'", start + minute * MINUTE);
            meterAt(150);
          }
          const answer = await at(minute, () => timedAt("clouda", "t-long"));
          if (answer.key) {
            cards += 1;
            if (freeModels) expect(startedOver()).toBe(true);
          } else expect(answer.reason).toBe("too_soon");
          expect(held("clouda")).toBe(true);
          ad("clouda");
        }
        expect(cards).toBe(every(15, 180).length - 1);
        await at(185, () => atEnd("clouda", "t-long"));
      }]),
      ["a coordinator on the person's own machine starting a lane every 5 minutes, eight in all, driving them for 3 hours with routed cards: the account's openings alone back only the first six", async ({ counted }) => {
        setting("gravity_routed_cards", "all");
        partner.fill = true;
        const lanes = Array.from({ length: 8 }, (_, n) => `lane${n + 1}`);
        for (const minute of every(1, 180)) {
          const id = minute % 5 === 0 ? lanes[minute / 5] : undefined;
          if (id) {
            await at(minute, async () => laneOf(id, "chat-coord"));
            // Each lane's first message: the seventh and eighth find the account's six openings used.
            const first = await at(minute, () => message(id, `first-${id}`));
            if (minute / 5 < 6) counted(first);
            else expect(first.counted).toBe(false);
          }
          const answer = await at(minute, () => routedFrom("chat-coord"));
          expect([undefined, "too_soon", "none_owed"]).toContain(answer.reason);
          // A message within 15 minutes of a lane's routed card is covered there (the card backs nothing longer).
          if (minute === 40) counted(await at(minute, () => message("lane7", "steer-lane7")));
          if (minute >= 35) for (const lane of lanes) expect([lane, held(lane)]).toEqual([lane, true]);
        }
      }],
      ["a coordinator on its own cloud computer, a turn every 30 minutes with its own reply's card, starting a lane every 5 minutes, eight in all, and driving them for 3 hours with routed cards, the partner filling every other request", async ({ counted, ad }) => {
        setting("gravity_routed_cards", "all");
        computerAt("coord");
        const lanes = Array.from({ length: 8 }, (_, n) => `lane${n + 1}`);
        for (const minute of every(1, 180)) {
          if (minute % 30 === 0) {
            counted(await at(minute, () => message("coord", `m-${minute}`)));
            partner.fill = partner.requests % 2 === 0;
            await at(minute, () => atSend("coord", `t-${minute}`));
            ad("coord");
          }
          if (minute % 30 === 5) {
            partner.fill = partner.requests % 2 === 0;
            await at(minute, () => atEnd("coord", `t-${minute - 5}`));
          }
          const id = minute % 5 === 0 ? lanes[minute / 5] : undefined;
          if (id) await at(minute, async () => laneOf(id, "chat-coord"));
          partner.fill = partner.requests % 2 === 0;
          const answer = await at(minute, () => routedFrom("chat-coord", "coord"));
          expect([undefined, "no_fill", "too_soon", "none_owed"]).toContain(answer.reason);
          if (minute >= 45) for (const lane of lanes) expect([minute, lane, held(lane)]).toEqual([minute, lane, true]);
        }
        expect(harness.rows("select 1 from cloud_ad_proofs where substr(turn_id, 1, 7) = 'routed:'").length).toBeLessThanOrEqual(ROUTED_DAY);
      }],
      ...([
        ["both settings off", () => undefined],
        ["both settings on and the deploy switch off", () => {
          setting("gravity_timed_cards", "all");
          setting("gravity_routed_cards", "all");
          Object.assign(harness.env, { GRAVITY_CARDS: "off" });
        }],
      ] as const).map(([label, setup]): [string, Honest] => [`${label}: the newest app's turns every 30 minutes for 8 hours, its timed and routed asks beside them, are main's day`, async ({ counted, ad }) => {
        setup();
        partner.fill = true;
        computerAt("clouda");
        laneOf("laneb", "chat-clouda");
        const off = { ad: null, reason: "off" };
        for (const minute of every(30, 8 * 60)) {
          counted(await at(minute, () => message("clouda", `m-${minute}`)));
          await at(minute, () => atSend("clouda", `t-${minute}`));
          ad("clouda");
          for (const step of [5, 10, 15, 20, 25]) {
            if (step === 5) expect((await at(minute + step, () => atEnd("clouda", `t-${minute}`))).ad).not.toBeNull();
            expect(await at(minute + step, () => timedAt("clouda", `t-${minute}`))).toEqual(off);
            expect(await at(minute + step, () => routedFrom("chat-clouda", "clouda"))).toEqual(off);
          }
        }
        // One request a turn, as on main; no card request, slot or proof of the new kinds.
        expect(partner.requests).toBe(every(30, 8 * 60).length);
        expect([serverKeyRows(), harness.rows("select 1 from cloud_sponsored_days where kind = 'card_request'")]).toEqual([[], []]);
        expect(harness.rows("select 1 from cloud_ad_proofs where substr(turn_id, 1, 6) = 'timed:' or substr(turn_id, 1, 7) = 'routed:'")).toEqual([]);
      }]),
    ])("an honest day is never refused: %s", async (_label, day) => {
      await day({
        counted: (answer) => expect(answer).toEqual({ counted: true }),
        ad: (id) => expect(priced(id).adFull).not.toBeNull(),
      });
    }, 60_000);
  });
});

describe("a DAEX Cloud Mac's reads", () => {
  const MAC = "mac0123456789abcdef0123456789abcdef";
  const sessionReads: number[] = [];

  beforeEach(() => {
    sessionReads.length = 0;
    Object.assign(harness.env, { NOMAC_API_KEY: "nmk_test", MAC_COMPUTERS: "all" });
    harness.insert("cloud_settings", { key: "mac_computers", value: "all", updated_at: NOW - DAY });
    seedAccount(harness, OWNER);
    // A Mac DAEX last saw starting; NoMac has it ready now (its boot already done).
    seedComputer(harness, {
      instance_id: MAC, provider: "nomac", os: "mac", type: "mac", cpu: CLOUD_MAC_SHAPE.cpu, memory_gb: CLOUD_MAC_SHAPE.memoryGb, disk_gb: CLOUD_MAC_SHAPE.driveGb,
      multiplier_milli: 30_000, status: "starting", awake_since: null, last_awake_at: null, mac_state: "starting", mac_state_at: NOW - MINUTE,
      mac_session_id: "ses_mac", mac_label: `adem:${MAC}`, mac_booted_session: "ses_mac", machine_key: "mk-mac",
    });
    harness.insert("machines", { user_id: OWNER, machine_key: "mk-mac", last_seen_at: NOW });
    const session = { id: "ses_mac", state: "ready", label: `adem:${MAC}`, ready_at: new Date(NOW - 30_000).toISOString(), created_at: new Date(NOW - MINUTE).toISOString() };
    const network = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://nomac.app/")) return network(input, init);
      const call = `${init?.method ?? "GET"} ${url.replace("https://nomac.app/api/v1", "")}`;
      if (call === "GET /mac/sessions/ses_mac") {
        sessionReads.push(clock);
        return new Response(JSON.stringify({ session }), { status: 200 });
      }
      if (call.startsWith("GET /mac/sessions?")) return new Response(JSON.stringify({ sessions: [session] }), { status: 200 });
      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    });
  });

  // Every app on every device polls the same Mac: a client's read must never cost a provider call per poll,
  // and it must never be what starts the charge (only the tick and the webhook move a Mac to running).
  it("a client's read asks NoMac at most once a Mac in 10 s and writes nothing; the tick moves it to running and starts its charge", async () => {
    const background: Promise<unknown>[] = [];
    const read = async () => {
      const answer = await handleCloudRequest(new Request(`https://directory.test/cloud/instances/${MAC}`, { headers: { authorization: `Bearer ${tokens[OWNER]}` } }), harness.env, (work) => { background.push(work); });
      await Promise.all(background);
      expect(answer.status).toBe(200);
      return ((await answer.json()) as { status: string }).status;
    };

    expect(await read()).toBe("starting");
    clock += 5_000;
    expect(await read()).toBe("starting");
    expect(sessionReads).toEqual([NOW]);
    expect(computer(harness, MAC)).toMatchObject({ status: "starting", awake_since: null, mac_state: "starting" });
    // Past the hold: one more read, still no write.
    clock += 6_000;
    expect(await read()).toBe("starting");
    expect(sessionReads).toEqual([NOW, NOW + 11_000]);
    expect(computer(harness, MAC)).toMatchObject({ status: "starting", awake_since: null });

    // The tick: running from its own time, the charge from there.
    clock = NOW + MINUTE;
    harness.exec("update machines set last_seen_at = ? where machine_key = 'mk-mac'", clock);
    await harness.tick();
    expect(computer(harness, MAC)).toMatchObject({ status: "running", awake_since: NOW + MINUTE, mac_state: "running" });
  });

  // Cross-machine contract: every app shows the drive the server returns, so a number from an earlier
  // run (another session, or a stopped Mac) must never read as live; an older brain's report keeps nothing.
  it("a running Mac's drive is live only from this run's own report", async () => {
    const GIB = 1024 ** 3;
    harness.exec("update cloud_computers set status = 'running', status_changed_at = ?, mac_state = 'running', mac_state_at = ? where instance_id = ?", NOW, NOW, MAC);
    const report = (extra: Row = {}) => harness.send(OWNER, "POST", `/cloud/instances/${MAC}/activity`, { busy: true, idleSince: null, sleepsAt: null, runningAgents: 1, reportedAt: clock, ...extra });
    const reads = async () => {
      const status = (await (await harness.send(OWNER, "GET", `/cloud/instances/${MAC}/status`)).json()) as { disk: unknown };
      const instance = (await (await harness.send(OWNER, "GET", `/cloud/instances/${MAC}`)).json()) as { mac?: { drive: { live?: unknown } } };
      return [status.disk, instance.mac?.drive.live ?? null];
    };

    // An older brain sends no drive, and a drive with no session it came from keeps nothing.
    expect((await report()).status).toBe(200);
    expect((await report({ drive: { usedBytes: 3 * GIB, totalBytes: 20 * GIB } })).status).toBe(200);
    expect(await reads()).toEqual([null, null]);
    // The next run: its brain's first report comes before the tick marks it running, and still counts once it runs.
    clock += MINUTE;
    harness.exec("update cloud_computers set status = 'starting', mac_state = 'starting', mac_session_id = 'ses_two', mac_booted_session = 'ses_two' where instance_id = ?", MAC);
    expect((await report({ drive: { usedBytes: 17 * GIB, totalBytes: 20 * GIB, session: "ses_two" } })).status).toBe(200);
    harness.exec("update cloud_computers set status = 'running', mac_state = 'running' where instance_id = ?", MAC);
    expect(await reads()).toEqual([
      { usedBytes: 17 * GIB, limitBytes: 20 * GIB, at: clock },
      { usedBytes: 17 * GIB, totalBytes: 20 * GIB, at: clock },
    ]);
    // A new run of the same Mac, before its brain reports: the last run's number isn't live, nor is
    // the last run's own report that comes late (newer than any kept, so the activity check takes it).
    harness.exec("update cloud_computers set mac_session_id = 'ses_next', mac_booted_session = 'ses_next' where instance_id = ?", MAC);
    expect(await reads()).toEqual([null, null]);
    clock += MINUTE;
    expect((await report({ drive: { usedBytes: 18 * GIB, totalBytes: 20 * GIB, session: "ses_two" } })).status).toBe(200);
    expect(await reads()).toEqual([null, null]);
    // Stopped: no live number, even from the session it had.
    harness.exec("update cloud_computers set mac_session_id = 'ses_two', mac_state = 'stopped', status = 'stopped' where instance_id = ?", MAC);
    expect((await harness.send(OWNER, "GET", `/cloud/instances/${MAC}/status`).then((answer) => answer.json()) as { disk: unknown }).disk).toBeNull();
  });

  // Macs are clones of one image, so two of them can send one hardware anchor. A fresh sign-in on a
  // cloud computer (every launch join is one) folds nothing by the anchor, and a fresh sign-in elsewhere
  // never folds a live cloud computer's row by it; a reinstall still folds, and the same device id still does.
  it("a hardware anchor shared by two cloud Macs folds neither, while a device id still folds", async () => {
    seedComputer(harness, { instance_id: "mac" + "f".repeat(32), provider: "nomac", os: "mac", type: "mac", machine_key: "mk-mac2" });
    harness.exec("update machines set hardware_id = 'anchor-clone', device_id = 'dev-mac', custom_name = 'Build Mac' where machine_key = 'mk-mac'");
    harness.insert("machines", { user_id: OWNER, machine_key: "key-reinstalled", hardware_id: "anchor-clone", device_id: "dev-old", last_seen_at: NOW - DAY });
    // Minted against the real clock, like the other tokens: the token check reads it.
    vi.mocked(Date.now).mockReturnValueOnce(performance.timeOrigin + performance.now());
    const signedIn = await mintFreshAuthToken(OWNER);
    const register = async (machineKey: string, deviceId: string) => {
      const answer = await handleDirectoryRequest(directoryRequest("POST", "/account/machines/register", signedIn, { ...registerBody(machineKey), deviceId, hardwareId: "anchor-clone" }), harness.env as unknown as DirectoryEnv);
      expect(answer.status).toBe(200);
      return ((await answer.json()) as { supersededMachineKeys?: string[] }).supersededMachineKeys ?? [];
    };
    const keys = () => harness.rows("select machine_key, custom_name from machines where user_id = ? order by machine_key", OWNER);

    expect(await register("mk-mac2", "dev-mac2")).toEqual([]);
    expect(await register("key-laptop", "dev-laptop")).toEqual(["key-reinstalled"]);
    expect(keys()).toEqual([
      { machine_key: "key-laptop", custom_name: null },
      { machine_key: "mk-mac", custom_name: "Build Mac" },
      { machine_key: "mk-mac2", custom_name: null },
    ]);
    // The same device id is the same computer, whatever runs it.
    expect(await register("mk-mac2", "dev-mac")).toEqual(["mk-mac"]);
    expect(keys().map((row) => row.machine_key)).toEqual(["key-laptop", "mk-mac2"]);
  });
});

/*
 * A repository renamed on GitHub: the cloud keeps each row under the address its machine read, so the old and the
 * new name must find the same rows, by the repository's id on the account's project list, and never a different
 * repository's (a similar name, or an address the list names without an id).
 */
describe("a repository renamed on GitHub", () => {
  const LANE_OLD = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
  const LANE_TOOLS = "1c2d3e4f-5061-4b7c-9d8e-0f1a2b3c4d5e";
  const LANE_KEPT = "2d3e4f50-6172-4c8d-8e9f-1a2b3c4d5e6f";

  beforeEach(() => {
    harness.env.CLERK_SECRET_KEY = "sk_test";
    harness.env.CLOUD_LAUNCH_JOIN_KEY = "join-key-test";
    harness.env.CLOUD_CHAT_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
    harness.env.CLOUD_CHATS = memoryBucket();
    harness.insert("cloud_settings", { key: "template_version", value: "ade@3", updated_at: NOW });
    seedAccount(harness, OWNER);
    seedRenamedRepository(harness);
    // A computer whose lane reads the old name, one of the similar-named repository, and a lane kept under the old name.
    seedComputer(harness, { machine_key: "key-old", ade_features: "chat_queue", lane_id: LANE_OLD, lane_name: "Old name", lane_project_origin: "https://github.com/acme/widgets", lane_branch: "ade/old" });
    seedComputer(harness, { instance_id: SECOND, machine_key: "key-tools", lane_id: LANE_TOOLS, lane_name: "Tools", lane_project_origin: "https://github.com/acme/widgets-tools", lane_branch: "ade/tools" });
    harness.insert("cloud_lanes_without_computer", { user_id: OWNER, lane_id: LANE_KEPT, lane_name: "Kept", project_origin: "https://github.com/acme/widgets", branch_ref: "ade/kept", reason: "freed", type: "default", cpu: 2, memory_gb: 4, former_instance_id: "formerbox1", former_machine_key: "key-former", created_at: NOW - DAY });
  });

  it("the project under its new name shows the lanes and copies kept under the old one, never a similar name's", async () => {
    expect((await harness.send(OWNER, "PUT", `/cloud/sessions/key-old/cli-1`, {
      instanceId: INSTANCE, format: "text", text: "$ ready\n", row: { kind: "cli", toolType: "codex-cli", laneId: LANE_OLD, projectKey: "github.com/acme/widgets" },
    })).status).toBe(200);
    const overview = async (origin: string) => (await (await harness.send(OWNER, "GET", `/cloud/projects/overview?origin=${encodeURIComponent(origin)}`)).json()) as { lanes: Array<{ laneId: string }>; sessions: Array<{ sessionId: string }> };
    const renamed = await overview("https://github.com/acme/gadgets");
    expect([renamed.lanes.map((lane) => lane.laneId).sort(), renamed.sessions.map((row) => row.sessionId)]).toEqual([[LANE_OLD, LANE_KEPT].sort(), ["cli-1"]]);
    // The similar-named repository is its own project, both ways.
    expect((await overview("https://github.com/acme/widgets-tools")).lanes.map((lane) => lane.laneId)).toEqual([LANE_TOOLS]);
  });

  // Money and data: this deletes computers that cost credits.
  it("deleting a project's computers takes those under its other name, never a different repository's", async () => {
    const preview = async (origin: string) => ((await (await harness.send(OWNER, "POST", "/cloud/projects/computers/delete", { origin, dryRun: true })).json()) as { computers: Array<{ instanceId: string }> }).computers.map((row) => row.instanceId);
    expect(await preview("https://github.com/acme/gadgets")).toEqual([INSTANCE]);
    expect(await preview("https://github.com/acme/widgets-tools")).toEqual([SECOND]);
    // An address the list joins without a repository id stands alone.
    harness.exec("update cloud_computers set lane_project_origin = 'https://github.com/acme/cogs' where instance_id = ?", SECOND);
    expect(await preview("https://github.com/acme/sprockets")).toEqual([]);
  });

  // The old name taken by a new repository (another id, not on the account): once a checkout of it reports its id,
  // the old name leaves the renamed project, so nothing of the new repository is taken for the renamed one.
  it("an old name a new repository took leaves the renamed project once a checkout reports its id, never the current name", async () => {
    const seqBefore = harness.row("select change_seq from account_projects where id = 'ap_gadgets'").change_seq as number;
    expect(await projectKeysOf(harness.env.DB, OWNER, "github.com/acme/widgets")).toEqual(["github.com/acme/widgets", "github.com/acme/gadgets"]);
    // The current name, reported as another repository, stays: only a report of the project's new address moves it.
    expect(await reportCheckout(harness, "github.com/acme/gadgets", 99)).toBe("not_on_account");
    expect(await reportCheckout(harness, "github.com/acme/widgets", 99)).toBe("not_on_account");
    expect(harness.rows("select repo_key from account_project_aliases where project_id = 'ap_gadgets'")).toEqual([{ repo_key: "repo:github.com/acme/gadgets" }]);
    // Machines read the list again.
    expect(harness.row("select change_seq from account_projects where id = 'ap_gadgets'").change_seq as number).toBeGreaterThan(seqBefore);

    expect(await projectKeysOf(harness.env.DB, OWNER, "github.com/acme/widgets")).toEqual(["github.com/acme/widgets"]);
    expect(await cloneOriginOf(harness.env.DB, OWNER, "github.com/acme/widgets")).toBe("github.com/acme/widgets");
    // Deleting the renamed project's computers no longer takes the computer on the old name.
    const preview = async (origin: string) => ((await (await harness.send(OWNER, "POST", "/cloud/projects/computers/delete", { origin, dryRun: true })).json()) as { computers: Array<{ instanceId: string }> }).computers.map((row) => row.instanceId);
    expect(await preview("https://github.com/acme/gadgets")).toEqual([]);
    expect(await preview("https://github.com/acme/widgets")).toEqual([INSTANCE]);
  });

  it("a continue clones the repository's current name, and exactly the stored one when no project with an id names it", async () => {
    const saved = (sessionId: string, laneId: string) => harness.send(OWNER, "PUT", `/cloud/sessions/key-old/${sessionId}`, {
      instanceId: INSTANCE, format: "text", text: "$ ready\n", row: { kind: "cli", toolType: "codex-cli", laneId, projectKey: "github.com/acme/widgets" },
    });
    expect((await saved("cli-1", LANE_OLD)).status).toBe(200);
    // Room on the plan for each continue's computer.
    const freeTheComputers = () => harness.exec("update cloud_computers set deleted_at = ?, status = 'deleted' where deleted_at is null", NOW);
    freeTheComputers();
    const cloned = async (sessionId: string, messageId: string) => {
      const sent = await harness.send(OWNER, "POST", `/cloud/chats/key-old/${sessionId}/messages`, { messageId, text: "Go on." });
      expect([sent.status, sent.status === 201 ? null : await sent.clone().text()]).toEqual([201, null]);
      const { wake } = (await sent.json()) as { wake: { launchId: string } };
      return (JSON.parse(String(harness.row("select request_json from cloud_launches where launch_id = ?", wake.launchId).request_json)) as { project: { origin: string } }).project.origin;
    };
    expect(await cloned("cli-1", "m1")).toBe("github.com/acme/gadgets");

    // A lane kept under an address only the list joins (no repository id) clones exactly that address.
    harness.exec("update cloud_lanes_without_computer set lane_id = ?, project_origin = 'https://github.com/acme/cogs' where lane_id = ?", LANE_OLD, LANE_KEPT);
    harness.exec("delete from cloud_launches");
    freeTheComputers();
    expect(await cloned("cli-1", "m2")).toBe("github.com/acme/cogs");
  });
});
