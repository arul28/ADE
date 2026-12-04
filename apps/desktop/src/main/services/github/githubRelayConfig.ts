import { createHmac } from "node:crypto";
import type {
  GitHubAppInstallationStatus,
  GitHubAppUserAuthUnavailable,
  GitHubRepoRef,
} from "../../../shared/types";
import { GITHUB_APP_USER_AUTH_RENEWING_COPY } from "../../../shared/types";
import {
  describeAppUserAuthUnavailable,
  resolveAppUserTokenForRelay,
} from "./githubAppUserAuthFailure";
import { BRAND } from "../../../shared/brand";
import { GITHUB_APP_INSTALL_URL, GITHUB_APP_SLUG } from "../../../shared/github/githubAppIdentity";
import { canonicalGithubRepoHere } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";

export const ADE_GITHUB_APP_DISPLAY_NAME = BRAND.NAME;
export const GITHUB_APP_INSTALLATIONS_URL = "https://github.com/settings/installations";
// Default hosted GitHub App webhook relay. This is a project-operated Cloudflare
// Worker used for the ADE GitHub App integration during beta; it can be pointed
// at a self-hosted relay via GITHUB_RELAY_API_BASE_REF or the *_API_BASE_ENV_KEYS
// env vars. Replacing this personal default with a first-party/self-hostable
// endpoint is a tracked pre-external-launch item.
export const DEFAULT_GITHUB_RELAY_API_BASE_URL = "https://ade-github-webhook-relay.arulsharma1028.workers.dev";

export const GITHUB_RELAY_API_BASE_REF = "automations.githubRelay.apiBaseUrl";
export const GITHUB_RELAY_PROJECT_REF = "automations.githubRelay.remoteProjectId";
export const GITHUB_RELAY_TOKEN_REF = "automations.githubRelay.accessToken";
export const GITHUB_RELAY_API_BASE_ENV_KEYS = ["ADE_GITHUB_RELAY_API_BASE_URL", "GITHUB_RELAY_API_BASE_URL"] as const;
export const GITHUB_RELAY_PROJECT_ENV_KEYS = ["ADE_GITHUB_RELAY_REMOTE_PROJECT_ID", "GITHUB_RELAY_REMOTE_PROJECT_ID"] as const;
export const GITHUB_RELAY_TOKEN_ENV_KEYS = ["ADE_GITHUB_RELAY_ACCESS_TOKEN", "GITHUB_RELAY_ACCESS_TOKEN"] as const;
export const GITHUB_RELAY_PROJECT_TOKEN_PREFIX = "ade_proj_";
export const ACCOUNT_RELAY_TOKEN_HEADER = "x-ade-account-token";
const GITHUB_RELAY_PROJECT_TOKEN_CONTEXT = "ade-github-relay-project";

export type GitHubRelaySecretReader = (ref: string) => string | null | undefined;

export type GitHubRelayConfig = {
  apiBaseUrl: string | null;
  remoteProjectId: string | null;
  accessToken: string | null;
  usesHostedDefault: boolean;
  configured: boolean;
};

export type GitHubRelayHostedAuthTokenResolution =
  | {
      ok: true;
      token: string;
    }
  | {
      ok: false;
      error: string;
    };

export type GitHubRelayAuthAuditLog = (event: string, metadata: Record<string, unknown>) => void;

const AUDIT_LOG_MAX_SEEN = 500;

export function createGitHubRelayAuthAuditLog(emit: (event: string, metadata: Record<string, unknown>) => void): GitHubRelayAuthAuditLog {
  const seen = new Set<string>();
  return (event, metadata) => {
    const key = event + ":" + String(metadata.route ?? "") + ":" + String(metadata.repo ?? "") + ":" + String(metadata.tokenSource ?? "");
    if (seen.has(key)) return;
    // Bound memory in long-lived multi-repo processes; occasional re-log is fine.
    if (seen.size >= AUDIT_LOG_MAX_SEEN) seen.clear();
    seen.add(key);
    emit(event, metadata);
  };
}

function firstEnvValue(keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = process.env[key]?.trim();
    if (value) return value;
  }
  return null;
}

function readSecret(reader: GitHubRelaySecretReader | null | undefined, ref: string): string | null {
  const value = reader?.(ref)?.trim();
  return value || null;
}

export function readGitHubRelayConfig(secretReader?: GitHubRelaySecretReader | null): GitHubRelayConfig {
  const configuredApiBaseUrl =
    readSecret(secretReader, GITHUB_RELAY_API_BASE_REF)
    || firstEnvValue(GITHUB_RELAY_API_BASE_ENV_KEYS);
  const apiBaseUrl = configuredApiBaseUrl || DEFAULT_GITHUB_RELAY_API_BASE_URL;
  const remoteProjectId =
    readSecret(secretReader, GITHUB_RELAY_PROJECT_REF)
    || firstEnvValue(GITHUB_RELAY_PROJECT_ENV_KEYS);
  const accessToken =
    readSecret(secretReader, GITHUB_RELAY_TOKEN_REF)
    || firstEnvValue(GITHUB_RELAY_TOKEN_ENV_KEYS);
  return {
    apiBaseUrl,
    remoteProjectId,
    accessToken,
    usesHostedDefault: !configuredApiBaseUrl,
    configured: Boolean(apiBaseUrl && ((remoteProjectId && accessToken) || apiBaseUrl === DEFAULT_GITHUB_RELAY_API_BASE_URL)),
  };
}

export function deriveGitHubRelayProjectToken(accessToken: string, projectId: string): string {
  const trimmedToken = accessToken.trim();
  if (trimmedToken.startsWith(GITHUB_RELAY_PROJECT_TOKEN_PREFIX)) return trimmedToken;
  const digest = createHmac("sha256", trimmedToken)
    .update(`${GITHUB_RELAY_PROJECT_TOKEN_CONTEXT}:${projectId.trim()}`)
    .digest("hex");
  return `${GITHUB_RELAY_PROJECT_TOKEN_PREFIX}${digest}`;
}

export function gitHubRelayAuthorizationToken(config: GitHubRelayConfig): string | null {
  if (!config.accessToken || !config.remoteProjectId) return null;
  return deriveGitHubRelayProjectToken(config.accessToken, config.remoteProjectId);
}

export function shouldUseLegacyGitHubRelayProjectRoute(
  config: GitHubRelayConfig,
): boolean {
  if (!config.remoteProjectId || !config.accessToken) return false;
  return !config.usesHostedDefault;
}

export function resolveHostedGitHubRelayAuthToken(args: {
  githubAppUserToken?: string | null;
}): GitHubRelayHostedAuthTokenResolution {
  const githubAppUserToken = args.githubAppUserToken?.trim();
  if (!githubAppUserToken) {
    return {
      ok: false,
      error: `Authorize the ${BRAND.NAME} GitHub App with GitHub before using the hosted relay.`,
    };
  }
  return {
    ok: true,
    token: githubAppUserToken,
  };
}

function baseStatus(repo: GitHubRepoRef | null, patch: Partial<GitHubAppInstallationStatus>): GitHubAppInstallationStatus {
  return {
    repo,
    appName: ADE_GITHUB_APP_DISPLAY_NAME,
    appSlug: GITHUB_APP_SLUG,
    installUrl: GITHUB_APP_INSTALL_URL,
    manageUrl: GITHUB_APP_INSTALLATIONS_URL,
    relayConfigured: false,
    installed: false,
    state: "unknown",
    installationId: null,
    repositorySelection: null,
    lastSeenAt: null,
    webhookEvents: [],
    missingWebhookEvents: [],
    webhookState: "unknown",
    webhookLastSeenAt: null,
    checkedAt: new Date().toISOString(),
    error: null,
    appUserAuthFailure: null,
    ...patch,
  };
}

function normalizeRelayStatusPayload(
  repo: GitHubRepoRef,
  payload: unknown,
  relayConfigured: boolean,
): GitHubAppInstallationStatus {
  const record = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  const installationId = typeof record.installationId === "number" && Number.isFinite(record.installationId)
    ? Math.trunc(record.installationId)
    : null;
  const repositorySelection =
    record.repositorySelection === "all" || record.repositorySelection === "selected"
      ? record.repositorySelection
      : record.repositorySelection === "unknown"
        ? "unknown"
        : null;
  const state = record.installed === true
    ? "configured"
    : record.state === "not_installed"
      ? "not_installed"
      : "unknown";
  const webhookEvents = Array.isArray(record.webhookEvents)
    ? record.webhookEvents.filter((event): event is string => typeof event === "string" && event.trim().length > 0)
    : [];
  const missingWebhookEvents = Array.isArray(record.missingWebhookEvents)
    ? record.missingWebhookEvents.filter((event): event is string => typeof event === "string" && event.trim().length > 0)
    : [];
  const webhookState =
    record.webhookState === "active" || record.webhookState === "deleted" || record.webhookState === "unknown"
      ? record.webhookState
      : "unknown";
  return baseStatus(repo, {
    relayConfigured,
    installed: record.installed === true,
    state,
    installationId,
    repositorySelection,
    lastSeenAt: typeof record.lastSeenAt === "string" && record.lastSeenAt ? record.lastSeenAt : null,
    webhookEvents,
    missingWebhookEvents,
    webhookState,
    webhookLastSeenAt: typeof record.webhookLastSeenAt === "string" && record.webhookLastSeenAt ? record.webhookLastSeenAt : null,
    checkedAt: typeof record.checkedAt === "string" && record.checkedAt ? record.checkedAt : new Date().toISOString(),
    error: typeof record.error === "string" && record.error ? record.error : null,
  });
}

function appUserAuthUnavailableCopy(failure: GitHubAppUserAuthUnavailable): string {
  if (failure.credentialState === "blocked") {
    // Blocked with nothing refused is ADE waiting on its own refresh lease: one
    // process renews the credential and the others wait a moment for it. Saying
    // GitHub paused anything there is an accusation ADE has no evidence for.
    if (!failure.failureKind) return GITHUB_APP_USER_AUTH_RENEWING_COPY;
    // The deadline itself travels as `retryAt` on the auth status, where a
    // surface can format it as a time a person reads. A raw timestamp in a
    // sentence is a log line, not a message.
    return `Waiting on GitHub authorization. GitHub paused ${BRAND.NAME}'s renewal; ${BRAND.NAME} retries on its own.`;
  }
  if (failure.credentialState === "needs_reauth") {
    return `${BRAND.NAME}'s GitHub authorization expired. Re-authorize ${BRAND.NAME} with GitHub.`;
  }
  return failure.message;
}

export async function fetchGitHubAppInstallationStatus(args: {
  repo: GitHubRepoRef | null;
  secretReader?: GitHubRelaySecretReader | null;
  fetchImpl?: typeof fetch;
  forceRefresh?: boolean;
  githubAppUserToken?: string | null;
  appUserAuthFailure?: GitHubAppUserAuthUnavailable | null;
  accountAccessToken?: string | null;
  auditLog?: GitHubRelayAuthAuditLog | null;
  /**
   * GitHub refused the App user token (401). Answers the account's current
   * token when it is a different one, or null. The check then asks once more
   * with it: after a Disconnect and a new Connect on another computer, this
   * computer still holds the old token until it asks (`onRejected`).
   */
  onAppUserTokenRejected?: ((token: string) => Promise<string | null>) | null;
}): Promise<GitHubAppInstallationStatus> {
  const config = readGitHubRelayConfig(args.secretReader);
  if (!args.repo) {
    return baseStatus(null, {
      relayConfigured: config.configured,
      state: "unknown",
      error: "No GitHub repository was detected for this project.",
    });
  }
  if (!config.apiBaseUrl) {
    return baseStatus(args.repo, {
      relayConfigured: false,
      state: "unconfigured",
      error: `GitHub App relay is not configured for this ${BRAND.NAME} runtime.`,
    });
  }

  try {
    const baseUrl = config.apiBaseUrl!.replace(/\/+$/, "");
    const githubAppUserToken = args.githubAppUserToken?.trim();
    const accountAccessToken = args.accountAccessToken?.trim();
    const legacyAuthToken = gitHubRelayAuthorizationToken(config);
    const useLegacyProjectRoute = shouldUseLegacyGitHubRelayProjectRoute(config);
    const targetRepo = canonicalGithubRepoHere(args.repo);
    const url = useLegacyProjectRoute
      ? `${baseUrl}/projects/${encodeURIComponent(config.remoteProjectId!)}/github/repos/${encodeURIComponent(targetRepo.owner)}/${encodeURIComponent(targetRepo.name)}/status${args.forceRefresh ? "?refresh=1" : ""}`
      : `${baseUrl}/github/repos/${encodeURIComponent(targetRepo.owner)}/${encodeURIComponent(targetRepo.name)}/status${args.forceRefresh ? "?refresh=1" : ""}`;
    const hostedAuth = useLegacyProjectRoute
      ? null
      : resolveHostedGitHubRelayAuthToken({ githubAppUserToken });
    const appUserAuthFailure = args.appUserAuthFailure ?? null;
    if (hostedAuth && !hostedAuth.ok && !accountAccessToken) {
      return baseStatus(args.repo, {
        relayConfigured: true,
        state: "error",
        error: appUserAuthFailure
          ? appUserAuthUnavailableCopy(appUserAuthFailure)
          : hostedAuth.error,
        appUserAuthFailure,
      });
    }
    const authToken = useLegacyProjectRoute
      ? legacyAuthToken
      : hostedAuth?.ok
        ? hostedAuth.token
        : null;
    if (!authToken && (!accountAccessToken || useLegacyProjectRoute)) {
      return baseStatus(args.repo, {
        relayConfigured: true,
        state: "error",
        error: `GitHub auth is required to check the ${BRAND.NAME} GitHub App installation.`,
      });
    }
    if (hostedAuth?.ok) {
      args.auditLog?.("github.hosted_relay_auth_token_used", {
        origin: new URL(baseUrl).origin,
        repo: `${args.repo.owner}/${args.repo.name}`,
        tokenSource: "github-app-user-token",
        route: "status",
      });
    }
    const response = await (args.fetchImpl ?? fetch)(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
        ...(accountAccessToken && !useLegacyProjectRoute
          ? { [ACCOUNT_RELAY_TOKEN_HEADER]: accountAccessToken }
          : {}),
      },
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401 && hostedAuth?.ok && args.onAppUserTokenRejected) {
      const replacement = (await args.onAppUserTokenRejected(hostedAuth.token).catch(() => null))?.trim();
      if (replacement && replacement !== hostedAuth.token) {
        return await fetchGitHubAppInstallationStatus({
          ...args,
          githubAppUserToken: replacement,
          appUserAuthFailure: null,
          onAppUserTokenRejected: null,
        });
      }
    }
    if (!response.ok) {
      const relayMessage = payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error?: unknown }).error)
        : `GitHub App relay status check failed (${response.status})`;
      // A 401 with no usable App user token is the account problem the relay
      // sees from the outside. Report the account problem, not the relay's
      // wording for it.
      const accountProblem = response.status === 401 ? appUserAuthFailure : null;
      const message = accountProblem
        ? appUserAuthUnavailableCopy(accountProblem)
        : relayMessage;
      return baseStatus(args.repo, {
        relayConfigured: true,
        state: "error",
        error: message,
        // Only on the 401: any other status was answered with a credential the
        // relay accepted, so it says something about the repo, not the account.
        appUserAuthFailure: accountProblem,
      });
    }
    return normalizeRelayStatusPayload(args.repo, payload, config.configured);
  } catch (error) {
    return baseStatus(args.repo, {
      relayConfigured: config.configured,
      state: "error",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The whole installation check for one repository: ask for the App user token,
 * keep the reason when there is none, and fetch the status with both.
 *
 * The desktop GitHub service and its headless CLI twin ran identical copies of
 * this sequence, and the reason it must not be split back apart is the middle
 * step: the failure the token lookup produced is what the repo axis is ALLOWED
 * to say. A copy that drops it reports the relay's own 401 — "GitHub auth token
 * is required" — which blames the repository for a problem with ADE's
 * authorization. Only the repo, and how each caller reaches its own config,
 * differ between the two.
 */
export async function fetchAppInstallationStatusForRepo(args: {
  repo: GitHubRepoRef | null;
  appUserAuth: {
    getValidTokenForRelay(opts?: { userRequested?: boolean }): Promise<string>;
    /** GitHub refused this token: the account's current one, or null (`relayAppUserAuth`). */
    onTokenRejected?(token: string, opts?: { userRequested?: boolean }): Promise<string | null>;
    auditLog: GitHubRelayAuthAuditLog;
  };
  logger: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  secretReader?: GitHubRelaySecretReader | null;
  forceRefresh?: boolean;
  /**
   * A person pressed Refresh. The token read asks the account again even when
   * its last answer was "not connected", and a refused token is asked about
   * again inside the one-minute window: one account request per press.
   */
  userRequested?: boolean;
  /** Resolved lazily: a signed-in machine can carry the check without the App. */
  getAccountAccessToken?: (() => Promise<string | null>) | null;
  fetchImpl?: typeof fetch;
}): Promise<GitHubAppInstallationStatus> {
  const pressOpts = args.userRequested === true ? { userRequested: true } : undefined;
  const onTokenRejected = args.appUserAuth.onTokenRejected?.bind(args.appUserAuth);
  const appUserToken = await resolveAppUserTokenForRelay({
    appUserAuth: {
      getValidTokenForRelay: () => args.appUserAuth.getValidTokenForRelay(pressOpts),
    },
    logger: args.logger,
    event: "github.app_installation_status_auth_unavailable",
  });
  const accountAccessToken = args.getAccountAccessToken
    ? await args.getAccountAccessToken().catch(() => null)
    : null;
  return await fetchGitHubAppInstallationStatus({
    repo: args.repo,
    secretReader: args.secretReader,
    fetchImpl: args.fetchImpl,
    forceRefresh: args.forceRefresh === true,
    githubAppUserToken: appUserToken.token,
    appUserAuthFailure: describeAppUserAuthUnavailable(appUserToken.failure),
    accountAccessToken,
    auditLog: args.appUserAuth.auditLog,
    onAppUserTokenRejected: onTokenRejected ? (token) => onTokenRejected(token, pressOpts) : null,
  });
}
