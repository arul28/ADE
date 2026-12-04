import { createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { URL } from "node:url";
import { WebSocket, type ClientOptions, type RawData } from "ws";
import type { AutomationIngressEventRecord, AutomationIngressSource, AutomationIngressStatus, AutomationRule, AutomationTriggerType, GitHubRepoRef } from "../../../shared/types";
import type { Logger } from "../logging/logger";
import { createRepeatedFailureGate } from "../logging/repeatedFailure";
import type { AdeDb } from "../state/kvDb";
import type { createAutomationService } from "./automationService";
import type { AutomationSecretService } from "./automationSecretService";
import type { createPrService } from "../prs/prService";
import { isPrNews } from "../prs/prNews";
import {
  createGitHubRelayAuthAuditLog,
  ACCOUNT_RELAY_TOKEN_HEADER,
  gitHubRelayAuthorizationToken,
  readGitHubRelayConfig,
  resolveHostedGitHubRelayAuthToken,
  shouldUseLegacyGitHubRelayProjectRoute,
} from "../github/githubRelayConfig";
import {
  classifyGitHubAuthFailure,
  githubRateLimitRetryAtMs,
} from "../github/githubRateLimit";
import { computeRelayReconnectBackoffMs, rawDataToText } from "./relayWakeSocket";
import {
  createCustomWebhookService,
  type CustomWebhookService,
  type CustomWebhookServiceDeps,
} from "./customWebhookService";
import { lowerCaseHeaders, queryRecord } from "./webhookRequest";
import { WEBHOOK_MAX_BODY_BYTES } from "../../../shared/automationWebhooks";
import { captureProblem } from "../../../shared/sentry/capture";
import { BRAND } from "../../../shared/brand";
import { canonicalGithubRepoHere } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";

/** GitHub's own webhook payload limit; the hosted relay enforces the same 25 MB. */
const MAX_GITHUB_WEBHOOK_BODY_BYTES = 25 * 1024 * 1024;

/** Read a webhook body up to `limit`, then stop buffering but keep draining the request. */
function collectBoundedBody(
  request: http.IncomingMessage,
  limit: number,
): Promise<{ body: Buffer; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    request.on("data", (chunk: Buffer | string) => {
      if (tooLarge) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      // A chunked request has no length to trust, so the cap is on arriving bytes.
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => resolve({ body: tooLarge ? Buffer.alloc(0) : Buffer.concat(chunks), tooLarge }));
    request.on("error", reject);
  });
}

export type AutomationIngressCursorStore = {
  get(source: AutomationIngressSource): string | null;
  set(args: { source: AutomationIngressSource; cursor: string | null }): void;
};

// Canonical kv-backed cursor store. The key template is a persistence
// contract — keep it defined once here so desktop and daemon wiring cannot
// drift apart (a drifted key silently resets the relay cursor).
export function createKvIngressCursorStore(
  db: Pick<AdeDb, "getJson" | "setJson">,
): AutomationIngressCursorStore {
  const key = (source: AutomationIngressSource) => `automations.ingress.cursor.${source}`;
  return {
    get: (source) => db.getJson<string>(key(source)),
    set: ({ source, cursor }) => db.setJson(key(source), cursor),
  };
}

type AutomationIngressServiceArgs = {
  logger: Logger;
  // Null when the automations feature is unavailable (packaged builds,
  // installed daemons). The ingress still polls the GitHub relay and feeds
  // prService.ingestGithubWebhook so PR state stays fresh; only automation
  // rule dispatch, the local webhook server, and ingress status reporting
  // require the automation service.
  automationService: ReturnType<typeof createAutomationService> | null;
  prService?: ReturnType<typeof createPrService> | null;
  /**
   * Fired when a webhook event changed PR state — wired to the PR poller's
   * targeted reconciliation so freshness rides the webhook, not the next tick.
   * `late`: only events that are no longer news named these PRs.
   */
  onPrStateIngested?: (prIds: string[], options?: { late: true }) => void;
  /**
   * Also hand each relay delivery to automations as its typed event
   * (`github.pr_opened`, `github.issue_labeled`, ...), so `github.*` rules run.
   * Set it only where no GitHub poller runs beside this ingress (the brain):
   * the poller emits the same typed events, and ingress dedupes per source, so
   * both together would start a rule twice for one PR.
   */
  relayDispatchesTypedGithubEvents?: boolean;
  secretService: AutomationSecretService;
  githubService?: {
    detectRepo: () => Promise<GitHubRepoRef | null> | GitHubRepoRef | null;
    getAppUserTokenForRelay: () => Promise<string>;
    isGithubCliOnly?: () => boolean;
    /**
     * The relay answered 401 to this App user token. The account client asks
     * for the account's current token, so the next poll reads the new one
     * instead of the token a Disconnect deleted at GitHub.
     */
    reportAppUserTokenRejected?: (token: string) => Promise<unknown>;
  } | null;
  getAccountAccessToken?: () => Promise<string | null>;
  /**
   * The ADE account's sign-in notice (`accountAuthService.onSignedIn`). A
   * sign-in ends the relay's pause after a refused poll: the new account token
   * may be what the relay was waiting for.
   */
  subscribeToSignIn?: (listener: () => void) => () => void;
  listRules: () => AutomationRule[];
  // Cursor persistence fallback. REQUIRED when automationService is null —
  // without it the relay cursor would silently reset on every restart
  // (enforced at construction).
  ingressCursorStore?: AutomationIngressCursorStore | null;
  pollIntervalMs?: number;
  /** Test seam; production uses the repo's established Node `ws` client. */
  webSocketFactory?: (url: string, options: ClientOptions) => WebSocket;
  /** Test seam for reconnect jitter. */
  random?: () => number;
  /**
   * Custom webhook URLs need the project database (tokens and the delivery
   * log) and the project's secrets (signing secrets). Without these the
   * `/hooks/...` route answers 404 and the `webhooks` methods throw.
   */
  webhooks?: {
    db: CustomWebhookServiceDeps["db"];
    projectId: string;
    readSecret: (name: string) => string | null;
  } | null;
};

const GITHUB_WEBHOOK_SECRET_REF = "automations.githubWebhook.secret";
const GITHUB_RELAY_POLL_TIMEOUT_MS = 20_000;
const GITHUB_RELAY_PAGE_LIMIT = 100;
/**
 * Each relay event's ingest is synchronous SQLite work, and awaiting it only
 * runs microtasks, so a 100-event page held the brain's event loop for the
 * whole page (0.5-0.9 s idle, past 4 s while a lane setup's `npm ci` shares
 * the CPU). Yielding after each event lets socket reads such as `lane.list`
 * answer between events.
 */
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
export const GITHUB_RELAY_MIN_POLL_INTERVAL_MS = 30_000;
export const GITHUB_RELAY_CONNECTED_SAFETY_POLL_MS = 5 * 60_000;
export const GITHUB_RELAY_SUBSCRIPTION_CONNECT_TIMEOUT_MS = 20_000;
export const GITHUB_RELAY_SUBSCRIPTION_BACKOFF_BASE_MS = 1_000;
export const GITHUB_RELAY_SUBSCRIPTION_BACKOFF_CAP_MS = 60_000;
const GITHUB_RELAY_POLL_BACKOFF_BASE_MS = 30_000;
const GITHUB_RELAY_POLL_BACKOFF_CAP_MS = 15 * 60_000;
/**
 * A second 401 in a row: the relay refuses this machine's credentials for the
 * repository (signed out, or the ADE GitHub App is not on it), and another poll
 * cannot change that. Polling stops for this long, or until an explicit
 * `pollNow` or a sign-in to ADE (the user repairing the connection).
 */
const GITHUB_RELAY_UNAUTHORIZED_RETRY_MS = 6 * 60 * 60_000;
/**
 * Safety ceiling for an honored rate-limit reset. A reset is GitHub's own
 * deadline and is honored in full (see the failure handler), but a bogus
 * far-future header must not be able to park the relay for a day.
 */
export const GITHUB_RELAY_RATE_LIMIT_RETRY_CEILING_MS = 90 * 60_000;
const GITHUB_RELAY_RATE_LIMIT_JITTER_MIN_MS = 1_000;
const GITHUB_RELAY_RATE_LIMIT_JITTER_SPAN_MS = 4_000;
/**
 * Relay polling decays to this cadence once a project has been quiet — no
 * delivered relay event, no accepted webhook, no open pull request — for
 * {@link GITHUB_RELAY_IDLE_DECAY_AFTER_MS}. Seven idle project runtimes at the
 * 30s floor is 8,400 relay reads a day for nothing.
 */
export const GITHUB_RELAY_IDLE_POLL_INTERVAL_MS = 5 * 60_000;
export const GITHUB_RELAY_IDLE_DECAY_AFTER_MS = 2 * 60 * 60_000;
const GITHUB_RELAY_ERROR_MESSAGE_MAX_LENGTH = 500;
/** Drains that may fail the first drain's stack repair before its cursor is saved anyway. */
const GITHUB_RELAY_HISTORY_REPAIR_ATTEMPTS = 3;

class GithubRelayPollError extends Error {
  constructor(
    message: string,
    readonly retryAtMs: number | null,
    /**
     * True when the relay reported a spent GitHub quota (429, an exhausted
     * `x-ratelimit-remaining`, or a rate-limit 403). Only these failures get
     * their retry deadline honored past the generic backoff cap.
     */
    readonly rateLimited: boolean = false,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "GithubRelayPollError";
  }
}

class GithubRelayPollSupersededError extends Error {
  constructor() {
    super("GitHub relay poll was superseded by a newer service lifecycle.");
    this.name = "GithubRelayPollSupersededError";
  }
}

function createGithubRelayPollRun(args: {
  generation: number;
  currentGeneration: () => number;
  isStopped: () => boolean;
}) {
  const isCurrent = (): boolean =>
    args.generation === args.currentGeneration() && !args.isStopped();
  const assertCurrent = (): void => {
    if (!isCurrent()) throw new GithubRelayPollSupersededError();
  };
  return {
    isCurrent,
    assertCurrent,
    async wait<T>(work: PromiseLike<T>): Promise<T> {
      const value = await work;
      assertCurrent();
      return value;
    },
  };
}

function relayRetryAtMs(headers: Pick<Headers, "get">): number | null {
  const value = headers.get("retry-after")?.trim() ?? "";
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Date.now() + seconds * 1_000;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Classifies a failed relay response against GitHub's own rate-limit
 * vocabulary, reusing the same classifier the GitHub service uses so the two
 * cannot drift on what "rate limited" means.
 *
 * Restricted to 4xx: a 5xx that happens to carry `Retry-After` is a relay
 * outage, not a spent quota, and must keep the generic backoff cap.
 */
function classifyRelayPollFailure(
  status: number,
  message: string,
  headers: Pick<Headers, "get">,
): { rateLimited: boolean; retryAtMs: number | null } {
  const fallbackRetryAtMs = relayRetryAtMs(headers);
  if (status < 400 || status >= 500) return { rateLimited: false, retryAtMs: fallbackRetryAtMs };
  const { authFailure, rateLimit } = classifyGitHubAuthFailure({ status, message, headers });
  if (authFailure.kind !== "rate_limited") {
    return { rateLimited: false, retryAtMs: fallbackRetryAtMs };
  }
  return {
    rateLimited: true,
    retryAtMs: githubRateLimitRetryAtMs(authFailure, rateLimit) ?? fallbackRetryAtMs,
  };
}

export function computeGithubRelaySubscriptionBackoffMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  return computeRelayReconnectBackoffMs(
    attempt,
    { baseMs: GITHUB_RELAY_SUBSCRIPTION_BACKOFF_BASE_MS, capMs: GITHUB_RELAY_SUBSCRIPTION_BACKOFF_CAP_MS },
    random,
  );
}

type GithubRelaySubscriptionTarget = {
  key: string;
  repo: GitHubRepoRef;
  url: string;
};

function safeCompareSignature(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function normalizePathList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean);
}

function normalizeLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      if (entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string") {
        return (entry as { name: string }).name.trim();
      }
      return "";
    })
    .filter(Boolean);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeHeader(headers: Record<string, string | string[] | undefined>, key: string): string {
  const needle = key.toLowerCase();
  for (const [headerKey, headerValue] of Object.entries(headers)) {
    if (headerKey.toLowerCase() !== needle) continue;
    if (Array.isArray(headerValue)) return headerValue[0]?.trim() ?? "";
    return typeof headerValue === "string" ? headerValue.trim() : "";
  }
  return "";
}

function readString(source: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = source?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readNumber(source: Record<string, unknown> | null | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readNested(source: Record<string, unknown> | null | undefined, key: string): Record<string, unknown> | null {
  const value = source?.[key];
  return isRecord(value) ? value : null;
}

function readRepoName(payload: Record<string, unknown>): string | null {
  const repo = readNested(payload, "repository");
  return readString(repo, "full_name") ?? null;
}

function readUserLogin(source: Record<string, unknown> | null): string | undefined {
  return readString(readNested(source, "user"), "login");
}

function readLogin(source: Record<string, unknown> | null): string | undefined {
  return readString(source, "login") ?? readUserLogin(source);
}

function readHtmlUrl(source: Record<string, unknown> | null): string | undefined {
  return readString(source, "html_url");
}

function buildIssueContext(issue: Record<string, unknown> | null, repo: string | null) {
  const number = readNumber(issue, "number");
  const title = readString(issue, "title");
  if (!number || !title) return null;
  return {
    number,
    title,
    body: readString(issue, "body"),
    author: readUserLogin(issue),
    labels: normalizeLabels(issue?.labels),
    repo: repo ?? undefined,
    url: readHtmlUrl(issue),
  };
}

function buildPrContext(pr: Record<string, unknown> | null, repo: string | null) {
  const number = readNumber(pr, "number");
  const title = readString(pr, "title");
  if (!number || !title) return null;
  return {
    number,
    title,
    body: readString(pr, "body"),
    author: readUserLogin(pr),
    labels: normalizeLabels(pr?.labels),
    repo: repo ?? undefined,
    url: readHtmlUrl(pr),
    baseBranch: readString(readNested(pr, "base"), "ref"),
    headBranch: readString(readNested(pr, "head"), "ref"),
    draft: pr?.draft === true,
    merged: pr?.merged === true,
  };
}

/**
 * A comment webhook names the PR but not its branches, so a `github.pr_commented`
 * rule with a branch filter could never match. Fill them from the PR row ADE
 * already tracks (a local read, no network). A comment on an untracked PR stays
 * branchless: a branch-filtered rule skips it rather than guessing.
 */
function withTrackedPrBranches(
  mapped: ReturnType<typeof mapGithubWebhookToTrigger>,
  prService: Pick<ReturnType<typeof createPrService>, "listAll"> | null | undefined,
): ReturnType<typeof mapGithubWebhookToTrigger> {
  if (!mapped?.pr || mapped.pr.headBranch || !prService) return mapped;
  const [owner, name] = (mapped.pr.repo ?? "").toLowerCase().split("/");
  let tracked: { headBranch: string; baseBranch: string } | undefined;
  try {
    tracked = prService.listAll().find((row) =>
      row.githubPrNumber === mapped.pr!.number
      && row.repoOwner.toLowerCase() === owner
      && row.repoName.toLowerCase() === name);
  } catch {
    return mapped;
  }
  if (!tracked) return mapped;
  return {
    ...mapped,
    branch: tracked.headBranch,
    targetBranch: tracked.baseBranch,
    pr: { ...mapped.pr, headBranch: tracked.headBranch, baseBranch: tracked.baseBranch },
  };
}

function mapGithubWebhookToTrigger(githubEvent: string, payload: Record<string, unknown>): {
  triggerType: AutomationTriggerType;
  summary: string;
  author?: string;
  labels?: string[];
  branch?: string | null;
  targetBranch?: string | null;
  draftState?: "draft" | "ready" | "any";
  issue?: ReturnType<typeof buildIssueContext>;
  pr?: ReturnType<typeof buildPrContext>;
} | null {
  const action = readString(payload, "action") ?? "";
  const repo = readRepoName(payload);
  if (githubEvent === "issues") {
    const issue = buildIssueContext(readNested(payload, "issue"), repo);
    if (!issue) return null;
    const labeled = action === "labeled";
    const triggerType: AutomationTriggerType | null =
      action === "opened"
        ? "github.issue_opened"
        : action === "edited"
          ? "github.issue_edited"
          : action === "closed"
            ? "github.issue_closed"
            : labeled
              ? "github.issue_labeled"
              : null;
    if (!triggerType) return null;
    const addedLabel = readString(readNested(payload, "label"), "name");
    return {
      triggerType,
      summary: `GitHub issue #${issue.number} ${action}: ${issue.title}`,
      author: readLogin(readNested(payload, "sender")),
      labels: labeled && addedLabel ? [addedLabel] : issue.labels,
      issue,
    };
  }

  if (githubEvent === "issue_comment") {
    if (action && action !== "created") return null;
    const rawIssue = readNested(payload, "issue");
    const comment = readNested(payload, "comment");
    const issueIsPr = Boolean(readNested(rawIssue, "pull_request"));
    const opened = buildIssueContext(rawIssue, repo);
    if (!opened) return null;
    // `bodyRegex` on a comment trigger reads the new comment, not the issue or
    // PR description, the same as the GitHub poller's comment events.
    const commentBody = readString(comment, "body");
    const issue = { ...opened, body: commentBody ?? undefined };
    return {
      triggerType: issueIsPr ? "github.pr_commented" : "github.issue_commented",
      summary: `GitHub ${issueIsPr ? "PR" : "issue"} #${issue.number} commented: ${issue.title}`,
      author: readUserLogin(comment) ?? readLogin(readNested(payload, "sender")),
      labels: issue.labels,
      issue: issueIsPr ? null : issue,
      pr: issueIsPr
        ? { ...issue, baseBranch: undefined, headBranch: undefined, draft: false, merged: false }
        : null,
    };
  }

  if (githubEvent === "pull_request") {
    const pr = buildPrContext(readNested(payload, "pull_request"), repo);
    if (!pr) return null;
    const triggerType: AutomationTriggerType | null =
      action === "opened" || action === "reopened"
        ? "github.pr_opened"
        : action === "closed" && pr.merged
          ? "github.pr_merged"
          : action === "closed"
            ? "github.pr_closed"
            : ["edited", "synchronize", "ready_for_review", "converted_to_draft", "labeled", "unlabeled"].includes(action)
              ? "github.pr_updated"
              : null;
    if (!triggerType) return null;
    return {
      triggerType,
      summary: `GitHub PR #${pr.number} ${action}: ${pr.title}`,
      author: readLogin(readNested(payload, "sender")) ?? pr.author,
      labels: pr.labels,
      branch: pr.headBranch ?? null,
      targetBranch: pr.baseBranch ?? null,
      draftState: pr.draft ? "draft" : "ready",
      pr,
    };
  }

  if (githubEvent === "pull_request_review") {
    if (action && action !== "submitted") return null;
    const opened = buildPrContext(readNested(payload, "pull_request"), repo);
    if (!opened) return null;
    // `bodyRegex` reads the submitted review, not the PR description, the same
    // as the GitHub poller's review events.
    const pr = { ...opened, body: readString(readNested(payload, "review"), "body") ?? undefined };
    return {
      triggerType: "github.pr_review_submitted",
      summary: `GitHub PR #${pr.number} review submitted: ${pr.title}`,
      author: readUserLogin(readNested(payload, "review")) ?? readLogin(readNested(payload, "sender")),
      labels: pr.labels,
      branch: pr.headBranch ?? null,
      targetBranch: pr.baseBranch ?? null,
      draftState: pr.draft ? "draft" : "ready",
      pr,
    };
  }

  return null;
}

const HOSTED_RELAY_AUTH_PENDING_RETRY_MS = 5 * 60_000;

export function createAutomationIngressService(args: AutomationIngressServiceArgs) {
  if (!args.automationService && !args.ingressCursorStore) {
    throw new Error(
      "automationIngressService requires an ingressCursorStore when automationService is unavailable — without one the relay cursor resets on every restart.",
    );
  }
  let server: http.Server | null = null;
  let pollTimer: NodeJS.Timeout | null = null;
  let relayPollRetryTimer: NodeJS.Timeout | null = null;
  let pollInFlight: Promise<void> | null = null;
  let pollRerunRequested = false;
  /**
   * A repair came while a poll ran. That poll sent the credentials from before
   * the repair, so its refusal must not start the pause the repair ended.
   */
  let repairedDuringPoll = false;
  let pollAbortController: AbortController | null = null;
  let relayPollGeneration = 0;
  let started = false;
  let stopped = false;
  let subscriptionSocket: WebSocket | null = null;
  let subscriptionTargetKey: string | null = null;
  let subscriptionRepo: string | null = null;
  let subscriptionReconnectTimer: NodeJS.Timeout | null = null;
  let subscriptionConnectTimer: NodeJS.Timeout | null = null;
  let subscriptionReconnectAttempt = 0;
  let subscriptionConnected = false;
  let githubRelayHealthy = false;
  let githubRelayDisabledForCliOnly = false;
  let pollTimerIntervalMs = 0;
  let lastRelayActivityAtMs = Date.now();
  let relayPollCooldownUntilMs = 0;
  let relayPollFailureCount = 0;
  let relayPollUnauthorizedCount = 0;
  /** The App user token the current poll sent, for `reportAppUserTokenRejected` on a 401. */
  let relayPollAppUserToken: string | null = null;
  let unsubscribeSignIn: (() => void) | null = null;
  /** A poll failing on the same cause as the last one logs at info. */
  const relayPollFailures = createRepeatedFailureGate();
  let subscriptionLoggedState: "connected" | "disconnected" | null = null;
  // When the hosted relay needs a GitHub App user token that the user has not
  // granted yet, that is an idle state, not an error: skip polling for a
  // while and log the transition once instead of warning every tick.
  let hostedAuthPendingUntilMs = 0;
  let hostedAuthPendingLogged = false;
  const auditHostedRelayAuthTokenUse = createGitHubRelayAuthAuditLog(
    (event, metadata) => args.logger.info(event, metadata),
  );

  const localListenerBaseUrl = (): string | null => {
    const address = server?.address();
    return typeof address === "object" && address ? `http://127.0.0.1:${address.port}` : null;
  };
  const automationServiceForWebhooks = args.automationService;
  const webhooks: CustomWebhookService | null = args.webhooks && automationServiceForWebhooks
    ? createCustomWebhookService({
        db: args.webhooks.db,
        projectId: args.webhooks.projectId,
        logger: args.logger,
        listRules: args.listRules,
        readSecret: args.webhooks.readSecret,
        getAccountAccessToken: args.getAccountAccessToken,
        getLocalBaseUrl: localListenerBaseUrl,
        getGatewayPublicUrl: () => {
          const gateway = automationServiceForWebhooks.getIngressStatus().webhookGateway;
          return gateway.ready ? gateway.publicUrl : null;
        },
        dispatch: (dispatch) => automationServiceForWebhooks.dispatchIngressTrigger({
          source: dispatch.via === "relay" ? "webhook-relay" : "local-webhook",
          eventKey: dispatch.eventKey,
          triggerType: "webhook",
          automationId: dispatch.automationId,
          eventName: dispatch.eventName,
          summary: dispatch.summary,
          webhook: { hookId: dispatch.hookId, ...dispatch.webhook },
          ...(dispatch.resume ? { resume: true } : {}),
        }),
        listUnstartedEventKeys: () => automationServiceForWebhooks
          .listUnstartedIngressEventKeys(["webhook-relay", "local-webhook"]),
        onDeliveriesChanged: (hookId) => automationServiceForWebhooks.notifyWebhookDeliveries(hookId),
      })
    : null;
  if (webhooks) automationServiceForWebhooks?.onRuleDeleted((rule) => {
    void webhooks.retireForDeletedRule(rule).catch((error: unknown) => {
      args.logger.warn("automations.webhook_retire_failed", {
        automationId: rule.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  const requireWebhooks = (): CustomWebhookService => {
    if (!webhooks) throw new Error("Webhook automations are not available in this runtime.");
    return webhooks;
  };

  /** `/hooks/:hookId/:token` — the custom webhook doorbell, any common method. */
  const handleCustomHookRequest = (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    route: { hookId: string; token: string },
    url: URL,
  ) => {
    const service = webhooks;
    const method = (request.method ?? "GET").toUpperCase();
    if (!service || !["GET", "POST", "PUT", "PATCH"].includes(method)) {
      response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "not_found" }));
      return;
    }
    void (async () => {
      try {
        const { body, tooLarge } = await collectBoundedBody(request, WEBHOOK_MAX_BODY_BYTES);
        const result = await service.receive({
          hookId: route.hookId,
          token: route.token,
          method,
          headers: lowerCaseHeaders(request.headers),
          query: queryRecord(url.searchParams),
          rawBody: body,
          tooLarge,
          via: "local",
        });
        response
          .writeHead(result.status, { "content-type": "application/json", "x-ade-hook-outcome": result.outcome })
          .end(JSON.stringify(result.status === 404
            ? { ok: false, error: "not_found" }
            : { ok: result.status < 300, outcome: result.outcome, deliveryId: result.deliveryId }));
      } catch (error) {
        args.logger.warn("automations.custom_webhook_failed", { error: error instanceof Error ? error.message : String(error) });
        response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "internal_error" }));
      }
    })();
  };

  const updateGithubRelayStatus = (patch: Partial<AutomationIngressStatus["githubRelay"]>) => {
    if (typeof patch.healthy === "boolean") githubRelayHealthy = patch.healthy;
    args.automationService?.updateIngressStatus({
      githubRelay: patch,
    });
  };

  const updateLocalWebhookStatus = (patch: Partial<AutomationIngressStatus["localWebhook"]>) => {
    args.automationService?.updateIngressStatus({
      localWebhook: patch,
    });
  };

  const getIngressCursor = (source: AutomationIngressSource): string | null => {
    if (args.automationService) return args.automationService.getIngressCursor(source);
    return args.ingressCursorStore?.get(source) ?? null;
  };

  /** The first drain's history skip read the relay once; a repo with no events yet leaves nothing to skip. */
  let relayHistorySkipChecked = false;
  /** Drains in this service run whose history-skip stack repair failed. */
  let relayHistoryRepairFailures = 0;
  const setIngressCursor = (entry: { source: AutomationIngressSource; cursor: string | null }): void => {
    if (args.automationService) {
      args.automationService.setIngressCursor(entry);
      return;
    }
    args.ingressCursorStore?.set(entry);
  };

  const buildGithubRelayConfig = () => {
    return readGitHubRelayConfig((ref) => args.secretService.getSecret(ref));
  };

  const findTrigger = (automationId: string, type: "webhook" | "github-webhook") =>
    args.listRules()
      .find((rule) => rule.id === automationId)
      ?.triggers.find((trigger) => trigger.type === type);

  const verifyGithubWebhookSignature = (rawBody: Buffer, signature: string): void => {
    const secret = args.secretService.getSecret(GITHUB_WEBHOOK_SECRET_REF);
    if (!secret) {
      throw new Error(`GitHub webhook secret '${GITHUB_WEBHOOK_SECRET_REF}' could not be resolved.`);
    }
    if (!signature.startsWith("sha256=")) {
      throw new Error("Missing x-hub-signature-256 header.");
    }
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
    if (!safeCompareSignature(expected, signature)) {
      throw new Error("GitHub webhook signature mismatch.");
    }
  };

  const dispatchGithubWebhook = async (
    githubEvent: string,
    deliveryId: string,
    payload: Record<string, unknown>,
  ): Promise<AutomationIngressEventRecord | null> => {
    const ingested = await args.prService?.ingestGithubWebhook({
      eventName: githubEvent,
      deliveryId,
      payload,
    }).catch((error) => {
      args.logger.warn("automations.github_webhook_pr_ingest_failed", {
        githubEvent,
        deliveryId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    // Webhook-driven PR changes used to sit silently in the DB until the PR
    // poller's next scheduled tick — throwing away the webhook's speed
    // advantage. Notify the poller so it re-reads and emits `prs-updated` now.
    if (ingested?.processed && !ingested.duplicate && ingested.linkedPrIds.length > 0) {
      args.onPrStateIngested?.(ingested.linkedPrIds);
    }

    if (!args.automationService || ingested?.contradicted) return null;
    const mapped = mapGithubWebhookToTrigger(githubEvent, payload);
    if (!mapped) {
      return await args.automationService.dispatchIngressTrigger({
        source: "local-webhook",
        eventKey: `github:${deliveryId || Date.now()}:${githubEvent}:unsupported`,
        triggerType: "github-webhook",
        eventName: githubEvent,
        summary: `GitHub ${githubEvent} webhook received`,
        rawPayload: payload,
      });
    }
    const repo = mapped.issue?.repo ?? mapped.pr?.repo ?? readRepoName(payload);
    return await args.automationService.dispatchIngressTrigger({
      source: "local-webhook",
      eventKey: `github:${deliveryId || Date.now()}:${mapped.triggerType}`,
      triggerType: mapped.triggerType,
      eventName: githubEvent,
      summary: mapped.summary,
      author: mapped.author ?? readLogin(readNested(payload, "sender")) ?? null,
      labels: mapped.labels,
      branch: mapped.branch,
      targetBranch: mapped.targetBranch,
      draftState: mapped.draftState,
      rawPayload: payload,
      repo,
      issue: mapped.issue,
      pr: mapped.pr,
    });
  };

  const dispatchLocalWebhook = async (automationId: string, payload: Record<string, unknown>, rawBody: Buffer): Promise<AutomationIngressEventRecord | null> => {
    if (!args.automationService) {
      throw new Error("Automations are not available in this runtime.");
    }
    const trigger = findTrigger(automationId, "webhook");
    if (!trigger?.secretRef?.trim()) {
      throw new Error(`Automation '${automationId}' is missing webhook secretRef.`);
    }
    const secret = args.secretService.getSecret(trigger.secretRef);
    if (!secret) {
      throw new Error(`Webhook secretRef '${trigger.secretRef}' could not be resolved.`);
    }
    const signature = String(payload.signatureHeader ?? payload.signature ?? "").trim();
    if (!signature.startsWith("sha256=")) {
      throw new Error("Missing x-ade-signature header.");
    }
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
    if (!safeCompareSignature(expected, signature)) {
      throw new Error("Webhook signature mismatch.");
    }

    const summary = typeof payload.summary === "string"
      ? payload.summary
      : typeof payload.message === "string"
        ? payload.message
        : `Webhook ${typeof payload.event === "string" ? payload.event : "delivery"} received`;

    return await args.automationService.dispatchIngressTrigger({
      source: "local-webhook",
      eventKey:
        (typeof payload.deliveryId === "string" && payload.deliveryId.trim())
        || (typeof payload.eventId === "string" && payload.eventId.trim())
        || `${automationId}:${Date.now()}:${summary.slice(0, 64)}`,
      triggerType: "webhook",
      automationId,
      eventName: typeof payload.event === "string" ? payload.event : null,
      summary,
      author: typeof payload.author === "string" ? payload.author : null,
      labels: normalizeLabels(payload.labels),
      paths: normalizePathList(payload.paths),
      keywords: normalizePathList(payload.keywords),
      draftState: payload.draft === true ? "draft" : payload.draft === false ? "ready" : "any",
      rawPayload: payload,
    });
  };

  const normalizeWebhookPath = (pathname: string): string =>
    pathname.startsWith("/ade-webhooks/")
      ? pathname.slice("/ade-webhooks".length)
      : pathname;

  const handleWebhookRequest = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const pathname = normalizeWebhookPath(url.pathname);
    const hookMatch = /^\/hooks\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (hookMatch) {
      let route: { hookId: string; token: string } | null = null;
      try {
        route = { hookId: decodeURIComponent(hookMatch[1]!), token: decodeURIComponent(hookMatch[2]!) };
      } catch {
        route = null;
      }
      if (route) {
        handleCustomHookRequest(request, response, route, url);
        return;
      }
    }
    const match = /^\/automation-webhooks\/([^/]+)$/.exec(pathname);
    const isGithubWebhook = pathname === "/github-webhooks";
    if (request.method !== "POST" || (!match?.[1] && !isGithubWebhook)) {
      response.writeHead(404).end("not found");
      return;
    }
    let automationId: string | null = null;
    if (match?.[1]) {
      try {
        automationId = decodeURIComponent(match[1]);
      } catch {
        response.writeHead(404).end("not found");
        return;
      }
    }
    const bodyLimit = isGithubWebhook ? MAX_GITHUB_WEBHOOK_BODY_BYTES : WEBHOOK_MAX_BODY_BYTES;
    void collectBoundedBody(request, bodyLimit)
      .then(async ({ body, tooLarge }) => {
        if (tooLarge) {
          response.writeHead(413, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "payload too large" }));
          return;
        }
        try {
          const payload = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
          const record = isGithubWebhook
            ? await (async () => {
                verifyGithubWebhookSignature(body, normalizeHeader(request.headers, "x-hub-signature-256"));
                return await dispatchGithubWebhook(
                  normalizeHeader(request.headers, "x-github-event"),
                  normalizeHeader(request.headers, "x-github-delivery"),
                  payload,
                );
              })()
            : await (async () => {
                if (!automationId) throw new Error("Automation id is required.");
                payload.signatureHeader = request.headers["x-ade-signature"] ?? "";
                return await dispatchLocalWebhook(automationId, payload, body);
              })();
          noteRelayActivity();
          updateLocalWebhookStatus({
            healthy: true,
            status: "listening",
            lastDeliveryAt: record?.receivedAt ?? new Date().toISOString(),
            lastError: null,
          });
          response.writeHead(202, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, eventId: record?.id ?? null }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          args.logger.warn("automations.local_webhook_failed", { automationId, path: url.pathname, error: message });
          updateLocalWebhookStatus({
            healthy: false,
            status: "error",
            lastError: message,
          });
          response.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: message }));
        }
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        args.logger.warn("automations.local_webhook_failed", { automationId, path: url.pathname, error: message });
        response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "internal_error" }));
      });
  };

  const regularPollIntervalMs = Math.max(
    GITHUB_RELAY_MIN_POLL_INTERVAL_MS,
    Math.floor(args.pollIntervalMs ?? 60_000),
  );

  const relayRateLimitJitterMs = (): number =>
    GITHUB_RELAY_RATE_LIMIT_JITTER_MIN_MS
    + Math.floor((args.random ?? Math.random)() * GITHUB_RELAY_RATE_LIMIT_JITTER_SPAN_MS);

  /**
   * Open pull requests are the other half of "this project is quiet": a repo
   * with a live PR still deserves the fast cadence even between deliveries.
   *
   * Read only once the delivery-idle threshold has already been crossed, so
   * this never runs on the ordinary poll path.
   */
  const hasOpenPullRequests = (): boolean => {
    if (!args.prService) return false;
    try {
      return args.prService.listAll()
        .some((pr) => pr.state === "open" || pr.state === "draft");
    } catch {
      // A read failure must never be evidence of idleness.
      return true;
    }
  };

  const isRelayIdle = (): boolean =>
    Date.now() - lastRelayActivityAtMs >= GITHUB_RELAY_IDLE_DECAY_AFTER_MS
    && !hasOpenPullRequests();

  const effectivePollIntervalMs = (): number => {
    const base = subscriptionConnected
      ? Math.max(regularPollIntervalMs, GITHUB_RELAY_CONNECTED_SAFETY_POLL_MS)
      : regularPollIntervalMs;
    return isRelayIdle() ? Math.max(base, GITHUB_RELAY_IDLE_POLL_INTERVAL_MS) : base;
  };

  const rearmPollTimer = (): void => {
    if (!started || stopped) {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      return;
    }
    const intervalMs = effectivePollIntervalMs();
    // Re-armed on every poll so idle decay can engage on its own, so the guard
    // matters: rebuilding an unchanged interval would reset its phase and let a
    // stream of subscription wake-ups postpone the safety poll indefinitely.
    if (pollTimer && intervalMs === pollTimerIntervalMs) return;
    if (pollTimer) clearInterval(pollTimer);
    pollTimerIntervalMs = intervalMs;
    pollTimer = setInterval(() => {
      pollGithubRelayInBackground();
    }, intervalMs);
    pollTimer.unref?.();
  };

  /**
   * Anything that proves this project is live: a delivered relay event, an
   * accepted webhook, or an explicit poke. Restores the fast cadence at once.
   */
  const noteRelayActivity = (): void => {
    lastRelayActivityAtMs = Date.now();
    rearmPollTimer();
  };

  const clearRelayPollRetryTimer = (): void => {
    if (!relayPollRetryTimer) return;
    clearTimeout(relayPollRetryTimer);
    relayPollRetryTimer = null;
  };

  const scheduleRelayPollRetry = (): void => {
    clearRelayPollRetryTimer();
    if (!started || stopped) return;
    const delayMs = Math.max(0, relayPollCooldownUntilMs - Date.now());
    relayPollRetryTimer = setTimeout(() => {
      relayPollRetryTimer = null;
      pollGithubRelayInBackground();
    }, delayMs);
    relayPollRetryTimer.unref?.();
  };

  /** Every cooldown and failure count a repair ends. */
  const clearRelayPollBackoff = (): void => {
    hostedAuthPendingUntilMs = 0;
    hostedAuthPendingLogged = false;
    clearRelayPollRetryTimer();
    relayPollCooldownUntilMs = 0;
    relayPollFailureCount = 0;
    relayPollUnauthorizedCount = 0;
  };

  const clearSubscriptionReconnectTimer = (): void => {
    if (!subscriptionReconnectTimer) return;
    clearTimeout(subscriptionReconnectTimer);
    subscriptionReconnectTimer = null;
  };

  const clearSubscriptionConnectTimer = (): void => {
    if (!subscriptionConnectTimer) return;
    clearTimeout(subscriptionConnectTimer);
    subscriptionConnectTimer = null;
  };

  const setSubscriptionConnected = (connected: boolean): void => {
    if (subscriptionConnected === connected) return;
    subscriptionConnected = connected;
    rearmPollTimer();
    const state = connected ? "connected" : "disconnected";
    if (subscriptionLoggedState === state) return;
    subscriptionLoggedState = state;
    args.logger.info("automations.github_relay_subscription_state", {
      state,
      repo: subscriptionRepo,
    });
  };

  const closeRelaySubscription = (clearTarget: boolean): void => {
    clearSubscriptionConnectTimer();
    const socket = subscriptionSocket;
    subscriptionSocket = null;
    setSubscriptionConnected(false);
    if (clearTarget) {
      clearSubscriptionReconnectTimer();
      subscriptionTargetKey = null;
      subscriptionRepo = null;
      subscriptionReconnectAttempt = 0;
    }
    if (!socket) return;
    try {
      socket.close();
    } catch {
      // The socket may already be closing. Its listeners are generation-gated.
    }
  };

  const disableRelaySubscription = (): void => {
    closeRelaySubscription(true);
  };

  const scheduleSubscriptionReconnect = (): void => {
    if (stopped || !started || subscriptionReconnectTimer || !subscriptionTargetKey) return;
    const delayMs = computeGithubRelaySubscriptionBackoffMs(
      subscriptionReconnectAttempt,
      args.random,
    );
    subscriptionReconnectAttempt += 1;
    subscriptionReconnectTimer = setTimeout(() => {
      subscriptionReconnectTimer = null;
      // A poll re-resolves config, repository, and fresh auth before opening the
      // next socket. Opening the socket then triggers a second catch-up drain.
      pollGithubRelayInBackground();
    }, delayMs);
    subscriptionReconnectTimer.unref?.();
  };

  const reconcileRelaySubscription = (
    target: GithubRelaySubscriptionTarget,
    headers: Record<string, string>,
    tokenSource: "github-app-user-token" | "account-token",
  ): void => {
    if (!started || stopped) return;
    if (subscriptionTargetKey !== target.key) {
      closeRelaySubscription(true);
      subscriptionTargetKey = target.key;
      subscriptionRepo = `${target.repo.owner}/${target.repo.name}`;
    }
    if (subscriptionSocket) return;
    clearSubscriptionReconnectTimer();
    let socket: WebSocket;
    try {
      socket = args.webSocketFactory
        ? args.webSocketFactory(target.url, { headers })
        : new WebSocket(target.url, { headers });
    } catch {
      scheduleSubscriptionReconnect();
      return;
    }
    subscriptionSocket = socket;
    if (tokenSource === "github-app-user-token") {
      auditHostedRelayAuthTokenUse("automations.github_hosted_relay_auth_token_used", {
        origin: new URL(target.url).origin,
        repo: `${target.repo.owner}/${target.repo.name}`,
        tokenSource,
        route: "subscribe",
      });
    }
    subscriptionConnectTimer = setTimeout(() => {
      if (subscriptionSocket !== socket || socket.readyState !== WebSocket.CONNECTING) return;
      try {
        socket.terminate();
      } catch {
        // A concurrent close will schedule the same reconnect path.
      }
    }, GITHUB_RELAY_SUBSCRIPTION_CONNECT_TIMEOUT_MS);
    subscriptionConnectTimer.unref?.();

    socket.on("open", () => {
      if (subscriptionSocket !== socket) return;
      clearSubscriptionConnectTimer();
      clearSubscriptionReconnectTimer();
      subscriptionReconnectAttempt = 0;
      setSubscriptionConnected(true);
      // The durable cursor may have advanced while the socket was unavailable.
      pollGithubRelayInBackground();
    });
    socket.on("message", (raw: RawData) => {
      if (subscriptionSocket !== socket) return;
      try {
        const frame = JSON.parse(rawDataToText(raw)) as unknown;
        if (isRecord(frame) && frame.t === "github_delivery") {
          noteRelayActivity();
          pollGithubRelayInBackground();
        }
      } catch {
        // Wake-up frames are hints only; malformed/unknown frames are ignored.
      }
    });
    socket.on("error", () => {
      // `close` owns the state transition and reconnect. Keeping this listener
      // prevents EventEmitter error escalation without logging every attempt.
    });
    socket.on("close", () => {
      if (subscriptionSocket !== socket) return;
      subscriptionSocket = null;
      clearSubscriptionConnectTimer();
      setSubscriptionConnected(false);
      scheduleSubscriptionReconnect();
    });
  };

  /**
   * Records that the GitHub App credential is unusable, and paces the next
   * attempt.
   *
   * Separate from `enterHostedAuthPending` because a signed-in machine can still
   * poll the relay with its account token, so the failure must not disable the
   * subscription — but it must still start the cooldown, which is what stops the
   * poll loop asking for the same broken credential every thirty seconds.
   */
  const noteHostedAuthFailure = (message: string): void => {
    hostedAuthPendingUntilMs = Date.now() + HOSTED_RELAY_AUTH_PENDING_RETRY_MS;
    if (hostedAuthPendingLogged) return;
    hostedAuthPendingLogged = true;
    args.logger.info("automations.github_relay_auth_pending", { error: message });
  };

  const enterHostedAuthPending = (message: string): void => {
    noteHostedAuthFailure(message);
    disableRelaySubscription();
    updateGithubRelayStatus({
      healthy: false,
      status: "disabled",
      lastPolledAt: new Date().toISOString(),
      lastError: message,
    });
  };

  const pollGithubRelay = async (generation: number) => {
    const run = createGithubRelayPollRun({
      generation,
      currentGeneration: () => relayPollGeneration,
      isStopped: () => stopped,
    });
    if (!run.isCurrent()) return;
    if (args.githubService?.isGithubCliOnly?.()) {
      if (!githubRelayDisabledForCliOnly) {
        githubRelayDisabledForCliOnly = true;
        clearRelayPollBackoff();
        disableRelaySubscription();
        updateGithubRelayStatus({ healthy: false, status: "disabled", lastError: null });
      }
      return;
    }
    githubRelayDisabledForCliOnly = false;
    if (Date.now() < relayPollCooldownUntilMs) {
      scheduleRelayPollRetry();
      return;
    }
    const config = buildGithubRelayConfig();
    const useLegacyProjectRoute = shouldUseLegacyGitHubRelayProjectRoute(config);
    const accountAccessToken = args.getAccountAccessToken
      ? (await run.wait(args.getAccountAccessToken().catch(() => null)))?.trim() || null
      : null;
    // Account auth may become available during the GitHub-token cooldown, so
    // it is checked first. Without either credential, neither HTTP nor socket
    // attempts run until the same five-minute retry window expires.
    if (config.configured && !useLegacyProjectRoute && !accountAccessToken && Date.now() < hostedAuthPendingUntilMs) {
      disableRelaySubscription();
      return;
    }
    updateGithubRelayStatus({
      configured: config.configured,
      apiBaseUrl: config.apiBaseUrl,
      remoteProjectId: config.remoteProjectId,
      status: config.configured ? "polling" : "disabled",
    });
    if (!config.configured) {
      disableRelaySubscription();
      updateGithubRelayStatus({ healthy: false });
      return;
    }
    /** PR id -> true while only events that are no longer news named it. */
    const committedIngestedPrIds = new Map<string, boolean>();
    const flushCommittedPrReconciliation = (): void => {
      if (committedIngestedPrIds.size === 0) return;
      const prIds = Array.from(committedIngestedPrIds.keys());
      const latePrIds = prIds.filter((prId) => committedIngestedPrIds.get(prId));
      const newsPrIds = prIds.filter((prId) => !committedIngestedPrIds.get(prId));
      committedIngestedPrIds.clear();
      try {
        if (newsPrIds.length > 0) args.onPrStateIngested?.(newsPrIds);
        if (latePrIds.length > 0) args.onPrStateIngested?.(latePrIds, { late: true });
      } catch (error) {
        args.logger.warn("automations.github_relay_reconcile_schedule_failed", {
          prIds,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    try {
      const initialCursor = getIngressCursor("github-relay");
      const baseUrl = config.apiBaseUrl!.replace(/\/+$/, "");
      const legacyAuthToken = gitHubRelayAuthorizationToken(config);
      if (useLegacyProjectRoute) {
        disableRelaySubscription();
      } else if (subscriptionTargetKey && !subscriptionTargetKey.startsWith(`${baseUrl}|`)) {
        // Close the old relay immediately even if repository detection for the
        // new config later fails.
        disableRelaySubscription();
      }
      const detectedRepo = useLegacyProjectRoute
        ? null
        : await run.wait(Promise.resolve(args.githubService?.detectRepo()));
      // A checkout whose origin still names a renamed repository subscribes
      // under the repository's current name so GitHub's webhooks still land.
      const repo = detectedRepo ? canonicalGithubRepoHere(detectedRepo) : null;
      const eventsUrl = useLegacyProjectRoute
        ? new URL(`${baseUrl}/projects/${encodeURIComponent(config.remoteProjectId!)}/github/events`)
        : repo
          ? new URL(`${baseUrl}/github/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/events`)
          : null;
      if (!eventsUrl) {
        disableRelaySubscription();
        updateGithubRelayStatus({
          configured: true,
          apiBaseUrl: config.apiBaseUrl,
          remoteProjectId: null,
          healthy: false,
          status: "disabled",
          lastError: null,
        });
        return;
      }
      if (!useLegacyProjectRoute) {
        eventsUrl.searchParams.set("order", "asc");
        eventsUrl.searchParams.set("limit", String(GITHUB_RELAY_PAGE_LIMIT));
      }

      let githubAppUserToken: string | null = null;
      // A signed-in machine reaches this line during the cooldown, because the
      // account token can still carry the poll. Asking for the App token anyway
      // is what turned one broken credential into a request every thirty
      // seconds, so the cooldown gates the LOOKUP, not just the subscription.
      const appTokenLookupPaused = !useLegacyProjectRoute
        && Date.now() < hostedAuthPendingUntilMs;
      if (!useLegacyProjectRoute && !appTokenLookupPaused) {
        try {
          githubAppUserToken = ((await run.wait(Promise.resolve(
            args.githubService?.getAppUserTokenForRelay(),
          ))) ?? "").trim() || null;
        } catch (error) {
          if (error instanceof GithubRelayPollSupersededError) throw error;
          const message = error instanceof Error ? error.message : String(error);
          if (!accountAccessToken) {
            enterHostedAuthPending(message);
            return;
          }
          noteHostedAuthFailure(message);
        }
      }
      const hostedAuth = useLegacyProjectRoute
        ? null
        : resolveHostedGitHubRelayAuthToken({ githubAppUserToken });
      if (hostedAuth && !hostedAuth.ok && !accountAccessToken) {
        enterHostedAuthPending(hostedAuth.error);
        return;
      }
      if (hostedAuth && !hostedAuth.ok) {
        // While the lookup is paused there is no new failure to record, and
        // re-stamping the deadline on every poll would push it out forever —
        // the App credential would never be tried again.
        if (!appTokenLookupPaused) noteHostedAuthFailure(hostedAuth.error);
      } else {
        hostedAuthPendingUntilMs = 0;
        hostedAuthPendingLogged = false;
      }
      const authToken = useLegacyProjectRoute
        ? legacyAuthToken
        : hostedAuth?.ok
          ? hostedAuth.token
          : null;
      relayPollAppUserToken = hostedAuth?.ok ? hostedAuth.token : null;
      if (!authToken && (!accountAccessToken || useLegacyProjectRoute)) {
        throw new Error("GitHub auth is required for relay polling.");
      }
      const requestHeaders: Record<string, string> = {
        accept: "application/json",
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...(accountAccessToken && !useLegacyProjectRoute
          ? { [ACCOUNT_RELAY_TOKEN_HEADER]: accountAccessToken }
          : {}),
      };
      if (hostedAuth?.ok && repo) {
        auditHostedRelayAuthTokenUse("automations.github_hosted_relay_auth_token_used", {
          origin: new URL(baseUrl).origin,
          repo: `${repo.owner}/${repo.name}`,
          tokenSource: "github-app-user-token",
          route: "events",
        });
      }
      const openRelaySubscription = (): void => {
        if (!repo) return;
        const subscriptionUrl = new URL(
          `${baseUrl}/github/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/subscribe`,
        );
        if (subscriptionUrl.protocol === "https:") subscriptionUrl.protocol = "wss:";
        else if (subscriptionUrl.protocol === "http:") subscriptionUrl.protocol = "ws:";
        reconcileRelaySubscription(
          {
            key: `${baseUrl}|${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`,
            repo,
            url: subscriptionUrl.toString(),
          },
          requestHeaders,
          hostedAuth?.ok ? "github-app-user-token" : "account-token",
        );
      };
      // After a refused poll the socket waits for a poll that succeeds: the
      // relay refuses its upgrade with the same credentials.
      const subscriptionWaitsForAuth = relayPollUnauthorizedCount > 0;
      if (!subscriptionWaitsForAuth) openRelaySubscription();
      let remoteProjectId: string | null = null;
      if (useLegacyProjectRoute) remoteProjectId = config.remoteProjectId;
      else if (repo) remoteProjectId = `${repo.owner}/${repo.name}`;
      updateGithubRelayStatus({
        configured: true,
        apiBaseUrl: config.apiBaseUrl,
        remoteProjectId,
        status: "polling",
      });

      /** A relay answer that isn't OK, as the error a failed drain reports (message bounded). */
      const relayResponseFailure = async (response: Response): Promise<GithubRelayPollError> => {
        const responseText = await run.wait(response.text().catch(() => ""));
        let responseMessage = responseText.trim();
        try {
          const parsed = JSON.parse(responseText) as { error?: unknown; message?: unknown };
          if (typeof parsed.error === "string") responseMessage = parsed.error;
          else if (typeof parsed.message === "string") responseMessage = parsed.message;
        } catch {
          // Keep the plain-text response.
        }
        responseMessage = responseMessage.trim().slice(0, GITHUB_RELAY_ERROR_MESSAGE_MAX_LENGTH);
        const failure = classifyRelayPollFailure(response.status, responseMessage, response.headers);
        return new GithubRelayPollError(
          responseMessage
            ? `GitHub relay poll failed (${response.status}): ${responseMessage}`
            : `GitHub relay poll failed (${response.status})`,
          failure.retryAtMs,
          failure.rateLimited,
          response.status,
        );
      };
      /** One relay GET with the poll timeout and the stop/supersede abort; a non-OK answer throws. */
      const relayFetch = async (url: URL): Promise<Response> => {
        const controller = new AbortController();
        pollAbortController = controller;
        const timeout = setTimeout(() => controller.abort(), GITHUB_RELAY_POLL_TIMEOUT_MS);
        timeout.unref?.();
        const response = await run.wait(fetch(url.toString(), {
          headers: requestHeaders,
          signal: controller.signal,
        }).finally(() => {
          clearTimeout(timeout);
          if (pollAbortController === controller) pollAbortController = null;
        }));
        if (!response.ok) throw await relayResponseFailure(response);
        return response;
      };
      // A project's first drain (a new ADE Cloud computer, a new install) has
      // no cursor, and the relay would hand it every event it still keeps:
      // about 1,500 for a busy repo. Those are history from before this
      // machine had the project. Its PR poller reads every PR from GitHub on
      // its first tick anyway, and their automation rules ran (or not) on the
      // machines that had the project then. So start at the newest event
      // (newest first, one row: `nextCursor` is its sequence) and repair
      // stacks as a cursor expiry does. A failed read fails the drain like a
      // page does, and the next drain tries again. The cursor is saved, and
      // the check marked done, once the repair finished: a repair that fails,
      // or a drain superseded while it runs, leaves no cursor, so the next
      // drain skips and repairs again. A repair that fails on three drains
      // (GitHub refuses the stacks read, or rate-limits it) saves the cursor
      // anyway, with a warning, so this machine still ingests new events.
      const skipRelayHistory = async (target: GitHubRepoRef): Promise<string | null> => {
        const headUrl = new URL(eventsUrl);
        headUrl.searchParams.delete("order");
        headUrl.searchParams.set("limit", "1");
        const headResponse = await relayFetch(headUrl);
        const head = await run.wait(headResponse.json()) as { nextCursor?: unknown };
        const headCursor = typeof head.nextCursor === "string" && head.nextCursor ? head.nextCursor : null;
        if (headCursor) {
          try {
            await run.wait(Promise.resolve(args.prService?.reconcileGithubStacks(target)));
          } catch (error) {
            if (error instanceof GithubRelayPollSupersededError || !run.isCurrent()) throw error;
            relayHistoryRepairFailures += 1;
            if (relayHistoryRepairFailures < GITHUB_RELAY_HISTORY_REPAIR_ATTEMPTS) throw error;
            const message = error instanceof Error ? error.message : String(error);
            args.logger.warn("automations.github_relay_history_repair_failed", {
              repo: `${target.owner}/${target.name}`,
              attempts: relayHistoryRepairFailures,
              error: message,
            });
            captureProblem("GitHub relay history skip saved its cursor without a stack repair", {
              tags: { area: "automations", source: "github-relay" },
              extra: { attempts: relayHistoryRepairFailures, error: message.slice(0, GITHUB_RELAY_ERROR_MESSAGE_MAX_LENGTH) },
              fingerprint: ["automations", "github-relay", "history-repair-failed"],
            });
          }
          setIngressCursor({ source: "github-relay", cursor: headCursor });
          args.logger.info("automations.github_relay_history_skipped", {
            repo: `${target.owner}/${target.name}`,
            cursor: headCursor,
          });
        }
        relayHistorySkipChecked = true;
        return headCursor;
      };
      let startCursor = initialCursor;
      if (!startCursor && !relayHistorySkipChecked && repo && !useLegacyProjectRoute) {
        startCursor = await skipRelayHistory(repo);
      }

      let pageCursor = startCursor;
      let lastSeenCursor = startCursor;
      let lastDeliveryAt: string | null = null;
      let readBeforeReplay = false;
      let outdatedEvents = 0;
      const outdatedPrIds = new Set<string>();
      while (true) {
        const pageIngestedPrIds = new Map<string, boolean>();
        const pageUrl = new URL(eventsUrl);
        if (pageCursor) pageUrl.searchParams.set("after", pageCursor);
        else pageUrl.searchParams.delete("after");
        const response = await relayFetch(pageUrl);
        const payload = await run.wait(response.json()) as {
          events?: Array<Record<string, unknown>>;
          nextCursor?: unknown;
          cursorExpired?: unknown;
          hasMore?: unknown;
        };
        const events = Array.isArray(payload.events)
          ? useLegacyProjectRoute ? [...payload.events].reverse() : payload.events
          : [];
        // Events that piled up while this machine was away: learn what GitHub
        // says now first, so none of them is taken for news.
        const firstEventAt = typeof events[0]?.createdAt === "string" ? events[0].createdAt : null;
        if (!readBeforeReplay && repo && firstEventAt && !isPrNews(firstEventAt)) {
          readBeforeReplay = true;
          try {
            await run.wait(Promise.resolve(args.prService?.readPullsChangedSince?.(repo, Date.parse(firstEventAt))));
          } catch (error) {
            if (error instanceof GithubRelayPollSupersededError) throw error;
            args.logger.warn("automations.github_relay_replay_read_failed", {
              repo: `${repo.owner}/${repo.name}`,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        let pageLastCursor = pageCursor;
        for (const event of events) {
          const eventId = typeof event.eventId === "string" ? event.eventId : "";
          const eventCursor = typeof event.cursor === "string" && event.cursor ? event.cursor : null;
          if (!eventId) throw new Error("GitHub relay returned an event without an eventId.");
          if (eventCursor && eventCursor === pageCursor) continue;
          const githubEvent = typeof event.githubEvent === "string" ? event.githubEvent : "pull_request";
          const summary = typeof event.summary === "string" ? event.summary : `GitHub ${githubEvent} event`;
          const rawPayload = isRecord(event.payload) ? event.payload : event;
          lastDeliveryAt = String(event.createdAt ?? new Date().toISOString());
          // Per-event failures must not stall the drain: the delivery is
          // already durably recorded (status="error") for diagnosis, and the
          // direct GitHub poller corrects PR state independently. A throwing
          // event would otherwise replay from the same cursor forever and
          // freeze all ingest for the repo.
          const ingested = await run.wait(Promise.resolve(args.prService?.ingestGithubWebhook({
            eventName: githubEvent,
            deliveryId: eventId,
            payload: rawPayload,
          }).catch((error) => {
            args.logger.warn("automations.github_relay_pr_ingest_failed", {
              githubEvent,
              eventId,
              error: error instanceof Error ? error.message : String(error),
            });
            return null;
          })));
          // DAEX already knows newer state than this event. A rule must not start
          // on it (a review of a PR that has merged since), and one refresh of
          // the PR in this drain is enough.
          if (ingested?.contradicted) {
            outdatedEvents += 1;
            for (const prId of ingested.linkedPrIds) {
              if (outdatedPrIds.has(prId)) continue;
              outdatedPrIds.add(prId);
              if (!pageIngestedPrIds.has(prId)) pageIngestedPrIds.set(prId, true);
            }
            pageLastCursor = eventCursor ?? eventId;
            await run.wait(yieldToEventLoop());
            continue;
          }
          // Same as the local-webhook path: a relay-delivered PR change should
          // refresh the poller immediately instead of waiting for its next tick.
          // Batch every delivery in this drain into one targeted reconciliation
          // so a burst of check-run webhooks cannot fan out into repeated REST reads.
          if (ingested?.processed && !ingested.duplicate && ingested.linkedPrIds.length > 0) {
            const late = !isPrNews(lastDeliveryAt);
            for (const prId of ingested.linkedPrIds) {
              pageIngestedPrIds.set(prId, late && pageIngestedPrIds.get(prId) !== false);
            }
          }
          const logDispatchFailure = (error: unknown, triggerType: string) => {
            args.logger.warn("automations.github_relay_dispatch_failed", {
              githubEvent,
              eventId,
              triggerType,
              error: error instanceof Error ? error.message : String(error),
            });
          };
          try {
            await run.wait(Promise.resolve(args.automationService?.dispatchIngressTrigger({
              source: "github-relay",
              eventKey: eventId,
              triggerType: "github-webhook",
              eventName: githubEvent,
              summary,
              cursor: eventCursor ?? eventId,
              keywords: summary.split(/\s+/g).filter(Boolean),
              rawPayload,
            })));
          } catch (error) {
            if (error instanceof GithubRelayPollSupersededError) throw error;
            logDispatchFailure(error, "github-webhook");
          }
          // `github.pr_*` / `github.issue_*` rules match the typed event, not
          // the raw one. Where no poller emits them, the relay must, or those
          // rules never run. Same mapping as the local-webhook path. Its own
          // try: a failed raw dispatch must not drop the typed one.
          const mapped = args.relayDispatchesTypedGithubEvents && isRecord(rawPayload)
            ? withTrackedPrBranches(mapGithubWebhookToTrigger(githubEvent, rawPayload), args.prService)
            : null;
          if (mapped) {
            try {
              await run.wait(Promise.resolve(args.automationService?.dispatchIngressTrigger({
                source: "github-relay",
                eventKey: `${eventId}:${mapped.triggerType}`,
                triggerType: mapped.triggerType,
                eventName: githubEvent,
                summary: mapped.summary,
                cursor: eventCursor ?? eventId,
                author: mapped.author ?? readLogin(readNested(rawPayload, "sender")) ?? null,
                labels: mapped.labels,
                branch: mapped.branch,
                targetBranch: mapped.targetBranch,
                draftState: mapped.draftState,
                rawPayload,
                repo: mapped.issue?.repo ?? mapped.pr?.repo ?? readRepoName(rawPayload),
                issue: mapped.issue,
                pr: mapped.pr,
              })));
            } catch (error) {
              if (error instanceof GithubRelayPollSupersededError) throw error;
              logDispatchFailure(error, mapped.triggerType);
            }
          }
          pageLastCursor = eventCursor ?? eventId;
          await run.wait(yieldToEventLoop());
        }
        const responseCursor = typeof payload.nextCursor === "string" && payload.nextCursor
          ? payload.nextCursor
          : null;
        if (responseCursor) pageLastCursor = responseCursor;
        if (payload.cursorExpired === true && repo) {
          await run.wait(Promise.resolve(args.prService?.reconcileGithubStacks(repo)));
        }
        // Commit only after every event and any cursor-expiry repair in this
        // page have completed. A failed page is replayed from its previous
        // durable cursor on the next drain.
        if (pageLastCursor && pageLastCursor !== pageCursor) {
          setIngressCursor({ source: "github-relay", cursor: pageLastCursor });
          for (const [prId, late] of pageIngestedPrIds) {
            committedIngestedPrIds.set(prId, late && committedIngestedPrIds.get(prId) !== false);
          }
          flushCommittedPrReconciliation();
        }
        lastSeenCursor = pageLastCursor;
        if (useLegacyProjectRoute || payload.hasMore !== true) break;
        if (!pageLastCursor || pageLastCursor === pageCursor) {
          throw new Error("GitHub relay pagination did not advance its cursor.");
        }
        pageCursor = pageLastCursor;
      }
      run.assertCurrent();
      flushCommittedPrReconciliation();
      if (outdatedEvents > 0) {
        args.logger.info("automations.github_relay_outdated_events_skipped", { count: outdatedEvents });
      }
      if (lastDeliveryAt) noteRelayActivity();
      relayPollFailureCount = 0;
      relayPollUnauthorizedCount = 0;
      relayPollCooldownUntilMs = 0;
      relayPollFailures.clear();
      if (subscriptionWaitsForAuth) openRelaySubscription();
      clearRelayPollRetryTimer();
      updateGithubRelayStatus({
        healthy: true,
        status: "ready",
        lastPolledAt: new Date().toISOString(),
        lastCursor: lastSeenCursor,
        lastDeliveryAt,
        lastError: null,
      });
    } catch (error) {
      if (error instanceof GithubRelayPollSupersededError || !run.isCurrent()) return;
      flushCommittedPrReconciliation();
      if (stopped && error instanceof Error && error.name === "AbortError") return;
      relayPollFailureCount += 1;
      const backoffMs = Math.min(
        GITHUB_RELAY_POLL_BACKOFF_CAP_MS,
        GITHUB_RELAY_POLL_BACKOFF_BASE_MS * 2 ** Math.max(0, relayPollFailureCount - 1),
      );
      const nowMs = Date.now();
      const relayError = error instanceof GithubRelayPollError ? error : null;
      const retryAtMs = relayError?.retryAtMs ?? null;
      const rateLimited = relayError?.rateLimited === true && retryAtMs != null;
      // A rate-limit reset is GitHub's own deadline: every poll before it is a
      // guaranteed failure. Clamping a forty-minute reset to the fifteen-minute
      // generic cap is what turned one rate limit into a knock every 30-120s
      // across every project runtime, so honor it in full — bounded only by the
      // safety ceiling, and nudged by a second or two of jitter so several
      // runtimes do not all resume on the same millisecond. Every other failure
      // keeps the generic cap: it has no authoritative deadline to honor.
      const retryFloorMs = rateLimited && retryAtMs != null
        ? Math.min(
            retryAtMs + relayRateLimitJitterMs(),
            nowMs + GITHUB_RELAY_RATE_LIMIT_RETRY_CEILING_MS,
          )
        : Math.min(nowMs + GITHUB_RELAY_POLL_BACKOFF_CAP_MS, retryAtMs ?? 0);
      relayPollCooldownUntilMs = Math.max(nowMs + backoffMs, retryFloorMs);
      // A 401 is about the credentials, not the moment. The first is retried on
      // the normal backoff, which reads fresh tokens; a second stops polling.
      // Either way the subscription closes: its own reconnect timer re-polls,
      // and each reconnect was another refused upgrade beside the refused poll.
      const unauthorized = relayError?.status === 401;
      relayPollUnauthorizedCount = unauthorized ? relayPollUnauthorizedCount + 1 : 0;
      // The retry reads the token again, but a cached account token stays the
      // same until the account client hears GitHub refused it.
      if (unauthorized && relayPollAppUserToken) {
        const rejected = relayPollAppUserToken;
        relayPollAppUserToken = null;
        void Promise.resolve(args.githubService?.reportAppUserTokenRejected?.(rejected)).catch(() => undefined);
      }
      const authRefused = relayPollUnauthorizedCount >= 2;
      if (unauthorized) disableRelaySubscription();
      if (authRefused) {
        relayPollCooldownUntilMs = Math.max(relayPollCooldownUntilMs, nowMs + GITHUB_RELAY_UNAUTHORIZED_RETRY_MS);
      }
      scheduleRelayPollRetry();
      const failureMessage = error instanceof Error ? error.message : String(error);
      // A poll that keeps failing on the same cause (no GitHub auth, a paused
      // project database) warns once; the repeats stay in the local log.
      args.logger[relayPollFailures.repeated(failureMessage) ? "info" : "warn"]("automations.github_relay_poll_failed", {
        error: failureMessage,
        retryAt: new Date(relayPollCooldownUntilMs).toISOString(),
        rateLimited,
        failures: relayPollFailureCount,
      });
      updateGithubRelayStatus({
        healthy: false,
        status: authRefused ? "disabled" : "error",
        lastPolledAt: new Date().toISOString(),
        lastError: authRefused
          ? `The GitHub relay refused this machine's credentials for this repository. Sign in to ${BRAND.NAME} again (${BRAND.NAME} then retries on its own), or install the ${BRAND.NAME} GitHub App on the repository and retry.`
          : error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * A poll nobody awaits (a timer, a wake-up). Its config and status reads
   * run before the poll's own catch, and a project database that stops
   * answering throws there; unhandled, that rejection reaches the brain's
   * crash handler. The next timer tick polls again.
   */
  const pollGithubRelayInBackground = (): void => {
    void pollGithubRelayOnce().catch((error: unknown) => {
      args.logger.warn("automations.github_relay_background_poll_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  const pollGithubRelayOnce = async () => {
    if (pollInFlight) {
      pollRerunRequested = true;
      return await pollInFlight;
    }
    pollInFlight = (async () => {
      do {
        pollRerunRequested = false;
        try {
          await pollGithubRelay(relayPollGeneration);
        } catch (error) {
          if (!(error instanceof GithubRelayPollSupersededError)) throw error;
        }
        if (repairedDuringPoll) {
          repairedDuringPoll = false;
          clearRelayPollBackoff();
        }
      } while (pollRerunRequested && !stopped && Date.now() >= relayPollCooldownUntilMs);
    })().finally(() => {
      pollInFlight = null;
      // The only place idle decay can engage on its own: nothing else runs on a
      // schedule once the relay goes quiet.
      rearmPollTimer();
    });
    return await pollInFlight;
  };

  /**
   * An explicit poll (the user authorized the GitHub App, or signed in to ADE)
   * bypasses every cooldown. The "logged once" latch is released with it: a
   * repair that did not take is a new fact, and the log line saying so must not
   * be suppressed by the failure it replaced.
   */
  const pollAfterRepair = async (): Promise<void> => {
    clearRelayPollBackoff();
    if (pollInFlight) repairedDuringPoll = true;
    // An explicit poke is the user asking for freshness: leave idle decay.
    noteRelayActivity();
    await pollGithubRelayOnce();
  };

  return {
    async start() {
      if (started && !stopped) return;
      started = true;
      stopped = false;
      relayPollGeneration += 1;
      unsubscribeSignIn ??= args.subscribeToSignIn?.(() => {
        if (!started || stopped) return;
        void pollAfterRepair().catch((error) => {
          args.logger.warn("automations.github_relay_sign_in_poll_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }) ?? null;
      // A fresh lifecycle starts responsive; decay is re-earned by silence.
      lastRelayActivityAtMs = Date.now();
      // The local webhook server exists to receive automation webhooks; in
      // PR-freshness-only mode (no automation service) only the relay poll runs.
      if (!server && args.automationService) {
        server = http.createServer((request, response) => {
          void handleWebhookRequest(request, response);
        });
        await new Promise<void>((resolve, reject) => {
          server!.once("error", reject);
          server!.listen(0, "127.0.0.1", () => resolve());
        });
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : null;
        updateLocalWebhookStatus({
          configured: true,
          healthy: true,
          listening: true,
          status: "listening",
          port,
          url: port ? `http://127.0.0.1:${port}/automation-webhooks/:automationId` : null,
          githubUrl: port ? `http://127.0.0.1:${port}/github-webhooks` : null,
          lastError: null,
        });
      }
      webhooks?.start();
      rearmPollTimer();
      await pollGithubRelayOnce();
    },

    /** Custom webhook URLs, their delivery log, replay and test sends. */
    webhooks: {
      createEndpoint: (input?: { label?: string | null }) => requireWebhooks().createEndpoint(input ?? {}),
      getEndpoint: (input: { hookId: string }) => requireWebhooks().getEndpoint(input.hookId),
      rotateEndpoint: (input: { hookId: string }) => requireWebhooks().rotateEndpoint(input.hookId),
      listDeliveries: (input: { hookId: string; limit?: number }) => requireWebhooks().listDeliveries(input),
      getDelivery: (input: { id: string }) => requireWebhooks().getDelivery(input),
      replayDelivery: (input: { id: string }) => requireWebhooks().replayDelivery(input),
      sendTest: (input: Parameters<CustomWebhookService["sendTest"]>[0]) => requireWebhooks().sendTest(input),
      pollNow: () => requireWebhooks().pollNow(),
      retireEndpoint: (hookId: string) => requireWebhooks().retireEndpoint(hookId),
    },

    getStatus() {
      return args.automationService?.getIngressStatus() ?? null;
    },

    isGithubRelayHealthy() {
      return githubRelayHealthy;
    },

    listRecentEvents(limit = 20) {
      return args.automationService?.listIngressEvents(limit) ?? [];
    },

    pollNow: pollAfterRepair,

    stop() {
      stopped = true;
      started = false;
      relayPollGeneration += 1;
      unsubscribeSignIn?.();
      unsubscribeSignIn = null;
      repairedDuringPoll = false;
      githubRelayHealthy = false;
      githubRelayDisabledForCliOnly = false;
      relayPollCooldownUntilMs = 0;
      relayPollFailureCount = 0;
      relayPollUnauthorizedCount = 0;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      pollTimerIntervalMs = 0;
      clearRelayPollRetryTimer();
      clearSubscriptionReconnectTimer();
      clearSubscriptionConnectTimer();
      pollAbortController?.abort();
      pollAbortController = null;
      closeRelaySubscription(true);
      webhooks?.stop();
      if (server) {
        server.close();
        server = null;
      }
    },

    dispose() {
      this.stop();
    },
  };
}

export type AutomationIngressService = ReturnType<typeof createAutomationIngressService>;
