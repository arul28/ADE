import fs from "node:fs";
import { createGithubIssueOps } from "./githubIssueOps";
import { createRepeatedFailureGate } from "../logging/repeatedFailure";
import { appGrantAllowsCapability, diagnoseGitTransportMissingReason, gateAppCandidates } from "../../../shared/github/githubAppGrant";
import { createGithubAccountAppCredential } from "./githubAccountAppCredential";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { GITHUB_CLI_SIGN_IN_REQUIRED, githubCliCredentialInventory, githubCliLoginEnv, githubCliOnlyFromCache } from "./githubConnectMode";
import { createGithubSessionEnv, readOwnEnvironmentGithubToken } from "./githubSessionEnv";
import { peekGithubRepoOwnerFromGitConfig, readOriginUrlFromGitConfig } from "./gitConfigOrigin";
import type { GitHubIssueLike, GitHubIssuePatch } from "../../../shared/laneGitHubIssue";
import path from "node:path";
import { safeStorage } from "electron";
import { isSecureStorageAvailable } from "../shared/secureStorage";
import type { Logger } from "../logging/logger";
import { getMachineMainLogger } from "../logging/machineLogger";
import { markExpected } from "../../../shared/expectedError";
import { markExpectedGithubFailure } from "./githubExpectedFailure";
import { runGit } from "../git/git";
import { gitPushError } from "../git/gitPushFailure";
import type {
  GitHubAuthFailure,
  GitHubAppDeviceAuthPollResult,
  GitHubAppDeviceAuthStartResult,
  GitHubAppInstallationStatus,
  GitHubAppUserAuthStatus,
  GitHubAutolink,
  GitHubCredentialVerification,
  GitHubRateLimitState,
  GitHubRemoteStatus,
  GitHubRepoRef,
  GitHubRepoStarState,
  GitHubRequestBudget,
  GitHubStatus,
  PublishProjectResult,
} from "../../../shared/types";
import { resolveAdeLayout } from "../../../shared/adeLayout";
import { githubRepoRefFromRemoteUrl } from "../../../shared/githubRemote";
import { resolveGithubRepoRef } from "./githubSshAlias";
import { parseGitHubScopeHeaders } from "../../../shared/githubScopes";
import type { SyncCredentialStore } from "../../../../../ade-cli/src/services/credentials/credentialStore";
import { ghConfigDir } from "../../../../../ade-cli/src/services/credentials/ghConfigDir";
import { createExpiringPromiseCache } from "../../../shared/expiringPromiseCache";
import {
  GITHUB_CREDENTIAL_CACHE_TTL_MS,
  GITHUB_STATUS_CACHE_TTL_MS,
  evaluateGithubCredentialCapabilities,
  githubOperationCredentialCandidates,
  githubOperationCredentialPrecedence,
  resolveGithubOperationCredentialCandidate,
  resolveGithubStatusCredentials,
  selectGithubOperationCredential,
  verifyGithubCredentialSource,
  type GithubOperationCredentialCapability,
} from "../../../shared/githubOperationCredential";
import {
  assertGithubRepositoryOwner,
  classifyGitHubRepositoryApiPath,
  createGithubRepositoryRequestFallback,
  GITHUB_OWNER_NOT_FOUND_CODE,
  githubApiErrorMessage,
  githubOwnerNotFoundMessage,
  isGithubRepositorySpecificAccessDenial,
  resolveGithubCreateRepositoryRoute,
} from "../../../shared/githubApiPath";
import { codedError } from "../../../shared/codedError";
import { createGithubConditionalRequestCache } from "../../../shared/githubConditionalRequestCache";
import { mergePathEntries, resolveExecutableFromKnownLocations } from "../ai/cliExecutableResolver";
import { fetchAppInstallationStatusForRepo, type GitHubRelaySecretReader } from "./githubRelayConfig";
import { createGitHubAppUserAuthService } from "./githubAppUserAuthService";
import {
  appCredentialFailureEntry,
  resolveStoredAppUserTokenForRelay,
} from "./githubAppUserAuthFailure";
import { GITHUB_REST_API_VERSION } from "./githubApiVersion";
import { readCredentialWithState } from "./credentialReadState";
import { isSecureStorageCheckPending } from "../shared/secureStorage";
import {
  readGithubRepoStarState,
  requestGithubRawWithCredentialFallback,
  type GithubRawRequestArgs,
} from "./githubRawRequest";
import {
  configureGithubRequestAccounting,
  recordGithubRequestResponse,
  recordGithubRequestTransportFailure,
  type GithubRequestAccountingContext,
  type GithubRequestTokenSource,
} from "./githubRequestAccounting";
import { readGitTransportStatus, runGitWithGithubAuthFallback, setGitTransportTokenReader } from "../git/gitTransportAuth";
import { acquireGithubRequestSlot } from "./githubRequestGate";
import { attachGitHubServiceHealth } from "./githubStatusPage";
import {
  classifyGitHubAuthFailure,
  classifyGitHubGraphqlCredentialFailure,
  GitHubRateLimitError,
  githubRateLimitResourceForPath,
  githubRateLimitRetryAtMs,
  isTransientGithubProbeFailure,
  readGitHubRateLimitState,
} from "./githubRateLimit";
import {
  describeFetchTransportFailure,
  isFetchTransportFailure,
} from "../../../shared/fetchTransportFailure";
import {
  clearGithubCredentialHealth,
  githubBackgroundRequestPauseUntilMs,
  githubCredentialCooldown,
  githubCredentialKeys,
  knownDifferentGithubUsers,
  githubUserIdFromMessage,
  githubRequestBudget,
  githubCredentialNonRateLimitCooldown,
  githubCredentialRateLimitCooldown,
  githubCredentialInventoryKey,
  githubCredentialRepositoryAccess,
  githubCredentialStates,
  githubCredentialTokenDigest,
  recordGithubCredentialFailure,
  recordGithubOperationFailure,
  recordGithubCredentialProbeSuccess,
  recordGithubCredentialRepositoryAccess,
  recordGithubCredentialSuccess,
  registerGithubCredentialIdentity,
  type GithubCredentialCandidate,
  type GithubCredentialKeys,
} from "./githubCredentialHealth";

import { nowIso, asString } from "../shared/utils";
import { runReapedCommandStdout } from "../shared/runReapedCommand";
import { createFailureBackoff, type FailureBackoff } from "../../../shared/failureBackoff";
import {
  GITHUB_REST_ISSUE_PR_LIST_MAX_PAGES,
  collectGithubRestPages,
} from "./githubRestPagination";
import { listGithubAutolinksOrExplain } from "../../../shared/githubAutolinks";
import { redactGitOutput } from "../../utils/redaction";
import type { AccountVaultBridge } from "../account/accountVaultBridge";
import { createGithubPatAccountSync } from "./githubPatAccountSync";
import { createGithubGhAccountSync, readGithubAccountCredentialState } from "./githubGhAccountSync";
import { BRAND } from "../../../shared/brand";

export { fetchAdeLatestRelease } from "./adeReleaseFeed";

const AUTH_STORE_FILE_NAME = "github-token.v1.bin";
const MACHINE_TOKEN_KEY = "github.token.v1";
const GITHUB_API_TIMEOUT_MS = 20_000;
export const GITHUB_API_BODY_TIMEOUT_MS = 30_000;
const GH_AUTH_TOKEN_CACHE_TTL_MS = 30_000;
const GH_HOSTS_TOKEN_CACHE_MAX_ENTRIES = 32;
const GITHUB_STATUS_FAILURE_COOLDOWN_MS = 30_000;
const processGhHostsTokenCache = new Map<string, { expiresAt: number; token: string | null }>();

function cacheGhHostsToken(hostsPath: string, token: string | null): void {
  processGhHostsTokenCache.delete(hostsPath);
  processGhHostsTokenCache.set(hostsPath, {
    expiresAt: Date.now() + GH_AUTH_TOKEN_CACHE_TTL_MS,
    token,
  });
  while (processGhHostsTokenCache.size > GH_HOSTS_TOKEN_CACHE_MAX_ENTRIES) {
    const oldest = processGhHostsTokenCache.keys().next().value as string | undefined;
    if (!oldest) break;
    processGhHostsTokenCache.delete(oldest);
  }
}

type GitHubAuthSource = GitHubStatus["authSource"];

type GitHubCliAuthResult = {
  token: string | null;
  ghCliPath: string | null;
  ghAuthError: string | null;
};

type GitHubCliAuthProvider = () => GitHubCliAuthResult | Promise<GitHubCliAuthResult>;

type SharedGithubStatusProbe = {
  validated: {
    userLogin: string | null;
    scopes: string[];
    tokenType: NonNullable<GitHubStatus["tokenType"]>;
    rateLimit: GitHubRateLimitState | null;
  };
  repoAccessOk: boolean | null;
  repoAccessError: string | null;
};

type SharedGithubStatusProbeResult =
  | { ok: true; value: SharedGithubStatusProbe }
  | {
      ok: false;
      error: string;
      authFailure: GitHubAuthFailure;
      rateLimit: GitHubRateLimitState | null;
      value?: SharedGithubStatusProbe;
    };

type ProcessGithubAuthState = {
  authCache: (GitHubCliAuthResult & { expiresAt: number }) | null;
  authInFlight: Promise<GitHubCliAuthResult> | null;
  statusCache: Map<string, { expiresAt: number; result: SharedGithubStatusProbeResult }>;
  statusInFlight: Map<string, Promise<SharedGithubStatusProbeResult>>;
  credentialInventoryRevision: number;
  /** Spaces out `gh auth token` while it keeps failing; see readGhAuthToken. */
  authFailureBackoff: FailureBackoff;
  /** gh's hosts.yml (size and mtime) when the cached failure was recorded. */
  authFailureHostsSignature: string | null;
};

const processGithubAuthStates = new WeakMap<GitHubCliAuthProvider, ProcessGithubAuthState>();

class GitHubTokenValidationError extends Error {
  constructor(
    message: string,
    readonly authFailure: GitHubAuthFailure,
    readonly rateLimit: GitHubRateLimitState | null,
  ) {
    super(message);
    this.name = "GitHubTokenValidationError";
  }
}

function processGithubAuthState(provider: GitHubCliAuthProvider): ProcessGithubAuthState {
  const existing = processGithubAuthStates.get(provider);
  if (existing) return existing;
  const created: ProcessGithubAuthState = {
    authCache: null,
    authInFlight: null,
    statusCache: new Map(),
    statusInFlight: new Map(),
    credentialInventoryRevision: 0,
    authFailureBackoff: createFailureBackoff({ baseMs: GH_AUTH_TOKEN_CACHE_TTL_MS, maxMs: 15 * 60_000 }),
    authFailureHostsSignature: null,
  };
  processGithubAuthStates.set(provider, created);
  return created;
}

/**
 * Attribution for a request made with a resolved credential lookup.
 *
 * `none` is not a token source — it means no credential was found at all, so
 * the request that follows is unauthenticated or about to fail. Counting it as
 * `unknown` keeps the accounting key space aligned with
 * `GitHubCredentialSource` instead of inventing a sixth bucket.
 */
function accountingTokenSource(source: GitHubAuthSource): GithubRequestTokenSource {
  return source === "none" ? "unknown" : source;
}

function githubStatusProbeKey(token: string, repo: GitHubRepoRef | null): string {
  const tokenDigest = githubCredentialTokenDigest(token);
  return `${tokenDigest}:${repo ? `${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}` : "no-repo"}`;
}

type GitHubTokenLookup = GitHubCliAuthResult & {
  source: GitHubAuthSource;
  patTokenStored: boolean;
};

type GitHubTokenCandidate = GitHubTokenLookup & GithubCredentialCandidate & {
  token: string;
};

type GitHubCredentialInventory = {
  candidates: GitHubTokenCandidate[];
  availableSources: Set<GitHubTokenCandidate["source"]>;
  failures: Array<{
    source: GitHubTokenCandidate["source"];
    authFailure: GitHubAuthFailure;
    rateLimit: GitHubRateLimitState | null;
  }>;
  appTokenStored: boolean;
  patTokenStored: boolean;
  ghCliPath: string | null;
  ghAuthError: string | null;
  /**
   * Whether the credential file backing `github.token.v1` /
   * `github.appUserToken.v1` was readable when this inventory was built. Carried
   * on the inventory (rather than read again at status time) so the answer is
   * the one that belongs to the read that produced these candidates.
   */
  credentialStoreUnreadable: boolean;
};

class GithubCredentialAttemptError extends Error {
  constructor(
    message: string,
    readonly authFailure: GitHubAuthFailure,
    readonly rateLimit: GitHubRateLimitState | null,
    /** The HTTP status and parsed body of a REST failure, when there was one. */
    readonly status: number | null = null,
    readonly responseBody: unknown = null,
  ) {
    super(message);
    this.name = "GithubCredentialAttemptError";
    // A refused token, a repository it cannot see, a rate limit or GitHub's
    // own outage is an answer, not a defect in ADE. One classifier for this
    // and the brain's copy (`githubExpectedFailure.ts`).
    markExpectedGithubFailure(this, authFailure);
  }
}

/**
 * Read the gh CLI's stored oauth token directly from its hosts.yml. gh keeps
 * file-based tokens here (keychain-stored ones won't appear — those need the
 * gh binary). This is the only auth path that works reliably in headless
 * contexts (the launchd brain) where spawning gh has proven fragile.
 */
/** Size and mtime of gh's hosts.yml, which `gh auth login` and `logout` rewrite. */
async function ghHostsFileSignature(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  try {
    const stat = await fs.promises.stat(path.join(ghConfigDir(env), "hosts.yml"));
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

function readGhHostsFileToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const hostsPath = path.join(ghConfigDir(env), "hosts.yml");
  const cached = processGhHostsTokenCache.get(hostsPath);
  if (cached && cached.expiresAt > Date.now()) {
    processGhHostsTokenCache.delete(hostsPath);
    processGhHostsTokenCache.set(hostsPath, cached);
    return cached.token;
  }
  try {
    const raw = fs.readFileSync(hostsPath, "utf8");
    const lines = raw.split(/\r?\n/);
    let inGithubHost = false;
    for (const line of lines) {
      if (/^\S/.test(line)) {
        inGithubHost = /^github\.com\s*:/.test(line.trim());
        continue;
      }
      if (!inGithubHost) continue;
      const match = line.match(/^\s+oauth_token\s*:\s*(\S+)\s*$/);
      if (match) {
        const token = match[1].replace(/^["']|["']$/g, "").trim();
        if (token) {
          cacheGhHostsToken(hostsPath, token);
          return token;
        }
      }
    }
  } catch {
    // No hosts.yml or unreadable — fall through.
  }
  cacheGhHostsToken(hostsPath, null);
  return null;
}

async function readGitHubCliAuthToken(): Promise<GitHubCliAuthResult> {
  if (process.env.ADE_DISABLE_GH_AUTH_FALLBACK === "1") {
    return { token: null, ghCliPath: null, ghAuthError: null };
  }

  const hostsToken = readGhHostsFileToken();
  if (hostsToken) {
    return { token: hostsToken, ghCliPath: null, ghAuthError: null };
  }

  const resolved = resolveExecutableFromKnownLocations("gh");
  if (!resolved?.path) {
    return {
      token: null,
      ghCliPath: null,
      ghAuthError: "GitHub CLI was not found. Install gh to use your CLI sign-in.",
    };
  }

  try {
    // Reaped: when the keychain hangs, gh exits but its `security` helper stays.
    // Always github.com: without --hostname, gh picks GH_HOST, so a person
    // signed in to a GitHub Enterprise host would hand ADE that host's token.
    const stdout = await runReapedCommandStdout(resolved.path, ["auth", "token", "--hostname", "github.com"], {
      timeoutMs: 5_000,
      maxBuffer: 256 * 1024,
      env: {
        ...githubCliLoginEnv(),
        PATH: mergePathEntries(process.env.PATH, path.dirname(resolved.path)),
      },
    });
    const token = stdout.trim();
    if (token.length > 0) {
      return { token, ghCliPath: resolved.path, ghAuthError: null };
    }
    const hostsToken = readGhHostsFileToken();
    if (hostsToken) {
      return { token: hostsToken, ghCliPath: resolved.path, ghAuthError: null };
    }
    return {
      token: null,
      ghCliPath: resolved.path,
      ghAuthError: "GitHub CLI is installed, but `gh auth token` did not return a token.",
    };
  } catch (error) {
    const hostsToken = readGhHostsFileToken();
    if (hostsToken) {
      return { token: hostsToken, ghCliPath: resolved.path, ghAuthError: null };
    }
    return {
      token: null,
      ghCliPath: resolved.path,
      ghAuthError: error instanceof Error ? error.message : String(error),
    };
  }
}

const githubResponseCleanup = new WeakMap<Response, () => void>();

function githubRequestTimeoutError(phase: "request" | "response body"): Error {
  return new Error(
    `GitHub API ${phase} timed out. Check network access on this machine.`,
  );
}

function wrapGitHubResponseBody(args: {
  response: Response;
  controller: AbortController;
  cleanupUpstreamAbort: () => void;
}): Response {
  let settled = false;
  let timeoutError: Error | null = null;
  const pendingRejects = new Set<(error: Error) => void>();
  const finish = (): void => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    args.controller.signal.removeEventListener("abort", onAbort);
    args.cleanupUpstreamAbort();
    githubResponseCleanup.delete(args.response);
  };
  const onAbort = (): void => {
    const error = timeoutError
      ?? (args.controller.signal.reason instanceof Error
        ? args.controller.signal.reason
        : new Error("GitHub API request aborted."));
    for (const reject of pendingRejects) reject(error);
    pendingRejects.clear();
    finish();
  };
  const timer = setTimeout(() => {
    timeoutError = githubRequestTimeoutError("response body");
    args.controller.abort(timeoutError);
  }, GITHUB_API_BODY_TIMEOUT_MS);
  timer.unref?.();
  args.controller.signal.addEventListener("abort", onAbort, { once: true });

  const wrapBodyReader = <T>(read: () => Promise<T>): (() => Promise<T>) =>
    async (): Promise<T> => {
      if (timeoutError) throw timeoutError;
      if (args.controller.signal.aborted) {
        throw args.controller.signal.reason instanceof Error
          ? args.controller.signal.reason
          : new Error("GitHub API request aborted.");
      }
      return await new Promise<T>((resolve, reject) => {
        const rejectPending = (error: Error): void => reject(error);
        pendingRejects.add(rejectPending);
        Promise.resolve()
          .then(read)
          .then(
            (value) => {
              pendingRejects.delete(rejectPending);
              finish();
              resolve(value);
            },
            (error) => {
              pendingRejects.delete(rejectPending);
              finish();
              reject(error);
            },
          );
      });
    };

  for (const method of ["arrayBuffer", "blob", "formData", "json", "text"] as const) {
    const original = args.response[method];
    if (typeof original !== "function") continue;
    Object.defineProperty(args.response, method, {
      configurable: true,
      value: wrapBodyReader(original.bind(args.response) as () => Promise<unknown>),
    });
  }
  githubResponseCleanup.set(args.response, finish);
  return args.response;
}

function releaseGitHubResponse(response: Response): void {
  githubResponseCleanup.get(response)?.();
  void response.body?.cancel().catch(() => {});
}

/** Why a credential is not being sent right now, and the quota GitHub reported with it. */
type GithubCooldown = { failure: GitHubAuthFailure; rateLimit: GitHubRateLimitState | null };

/** A queued request whose credential started cooling down while it waited for a slot. */
class GithubCooledWhileQueuedError extends Error {
  constructor(readonly cooldown: GithubCooldown) {
    super(cooldown.failure.message);
  }
}

/**
 * GitHub refused for the user's spent primary quota (not a per-endpoint
 * secondary limit), which every credential of that user shares.
 */
function isSpentUserQuota({ failure, rateLimit }: GithubCooldown): boolean {
  if (failure.kind !== "rate_limited") return false;
  return rateLimit?.remaining === 0 || githubUserIdFromMessage(failure.message) != null;
}

/**
 * The credentials that spend their user's own primary quota: the gh CLI
 * token, a pasted token, the environment's, and the gh token the account
 * carries. A GitHub App user token counts against that App's own bucket for
 * the user, so it stays worth trying when the user's quota is spent.
 */
function githubCredentialUsesUserQuota(candidate: { source: string }): boolean {
  return candidate.source !== "app" && candidate.source !== "account_app";
}

/**
 * The single choke point for every GitHub HTTP call this service makes — the
 * credential-fallback helper, the raw helper, and the token probes all land
 * here — which makes it the one place request accounting can be complete.
 */
async function fetchGitHub(
  input: string | URL,
  init: RequestInit,
  accounting?: GithubRequestAccountingContext,
  /**
   * Runs once the request has its slot, right before it is sent. A request can
   * wait in the queue while GitHub refuses the requests ahead of it; throwing
   * here (the credential is now cooling down) sends nothing and frees the slot.
   */
  beforeSend?: () => void,
): Promise<Response> {
  // Waiting for a slot happens before the timeout starts: the timeout is for
  // GitHub's answer, not for ADE's own queue.
  const releaseSlot = await acquireGithubRequestSlot(init.signal);
  if (beforeSend) {
    try {
      beforeSend();
    } catch (error) {
      releaseSlot();
      throw error;
    }
  }
  const controller = new AbortController();
  const upstreamSignal = init.signal;
  const onUpstreamAbort = (): void => controller.abort(upstreamSignal?.reason);
  if (upstreamSignal?.aborted) onUpstreamAbort();
  else upstreamSignal?.addEventListener("abort", onUpstreamAbort, { once: true });
  const cleanupUpstreamAbort = (): void => {
    upstreamSignal?.removeEventListener("abort", onUpstreamAbort);
  };
  let headerTimedOut = false;
  const timer = setTimeout(() => {
    headerTimedOut = true;
    controller.abort(githubRequestTimeoutError("request"));
  }, GITHUB_API_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    clearTimeout(timer);
    recordGithubRequestResponse({
      url: input,
      context: accounting,
      status: response.status,
      headers: response.headers,
    });
    return wrapGitHubResponseBody({
      response,
      controller,
      cleanupUpstreamAbort,
    });
  } catch (error) {
    cleanupUpstreamAbort();
    recordGithubRequestTransportFailure({ url: input, context: accounting });
    if (headerTimedOut) {
      throw githubRequestTimeoutError("request");
    }
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason;
    }
    if (isFetchTransportFailure(error)) throw githubUnreachableError(error);
    throw error;
  } finally {
    clearTimeout(timer);
    releaseSlot();
  }
}

/**
 * GitHub never answered: undici's bare `fetch failed`, with the reason
 * (`ECONNRESET`, `ENOTFOUND`, a TLS handshake cut short) only in its cause
 * chain. That chain is dropped when the error crosses JSON-RPC from the brain,
 * so the desktop used to show, and report, nothing but "fetch failed". Name the
 * code here, while it is still attached.
 */
function githubUnreachableError(error: unknown): Error {
  const reason = describeFetchTransportFailure(error);
  return new Error(
    `Can't reach GitHub${reason ? ` (${reason})` : ""}. Check this machine's network connection, then try again.`,
    { cause: error },
  );
}

function detectGitHubTokenType(token: string): NonNullable<GitHubStatus["tokenType"]> {
  if (token.startsWith("github_pat_")) return "fine-grained";
  if (token.startsWith("ghp_")) return "classic";
  if (/^gh[ousr]_/.test(token)) return "oauth";
  return "unknown";
}

export function parseGitHubRepoFromRemoteUrl(remoteUrlRaw: string): GitHubRepoRef | null {
  return githubRepoRefFromRemoteUrl(remoteUrlRaw);
}

function repoIdentityFromGitHubResponse(
  data: Record<string, unknown>,
  fallbackOwner: string,
  fallbackName: string,
): { owner: string; name: string; fullName: string } {
  const fullName = asString(data.full_name).trim();
  const fullNameParts = fullName.split("/");
  const repoFromFullName = fullNameParts.length >= 2
    ? { owner: fullNameParts[0]!.trim(), name: fullNameParts[1]!.trim() }
    : null;
  const repoFromUrl =
    parseGitHubRepoFromRemoteUrl(asString(data.clone_url)) ??
    parseGitHubRepoFromRemoteUrl(asString(data.html_url)) ??
    null;
  const owner =
    asString((data.owner as Record<string, unknown> | undefined)?.login).trim() ||
    repoFromFullName?.owner ||
    repoFromUrl?.owner ||
    fallbackOwner;
  const name =
    asString(data.name).trim() ||
    repoFromFullName?.name ||
    repoFromUrl?.name ||
    fallbackName;
  return {
    owner,
    name,
    fullName: fullName || (owner ? `${owner}/${name}` : name),
  };
}

export function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match?.[2] === "next") return match[1] ?? null;
  }
  return null;
}

export function createGithubService({
  logger,
  projectRoot,
  appDataDir,
  credentialStore,
  ghAuthTokenProvider,
  githubRelaySecretReader,
  getAccountAccessToken,
  onAppUserAuthChanged,
  getAccountVault,
  getAccountUserId,
  getAccountDirectoryBaseUrl,
}: {
  logger: Logger;
  projectRoot: string;
  appDataDir: string;
  credentialStore?: SyncCredentialStore | null;
  ghAuthTokenProvider?: GitHubCliAuthProvider | null;
  githubRelaySecretReader?: GitHubRelaySecretReader | null;
  getAccountAccessToken?: ((options?: { forceRefresh?: boolean }) => Promise<string | null>) | null;
  /**
   * Called when the stored GitHub App credential is replaced or removed.
   *
   * The relay ingress loop stops asking for a credential it just found broken,
   * and that cooldown outlives the repair: after a successful device flow the
   * user waits out the remainder of it before anything reconnects. The service
   * cannot clear that itself — the ingress service must stay free of GitHub
   * internals — so the owner that holds both wires this up.
   */
  onAppUserAuthChanged?: (() => void) | null;
  /** For a pasted token to follow the owner's ADE account to their other machines. */
  getAccountVault?: () => AccountVaultBridge | null | undefined;
  getAccountUserId?: () => string | null;
  /**
   * The account directory address. With the account token and user id, it
   * turns on the account's GitHub App sign-in (`account_app`).
   */
  getAccountDirectoryBaseUrl?: (() => string | null | undefined) | null;
}) {
  const cliOnly = githubCliOnlyFromCache(resolveMachineAdeDir(), getAccountUserId);
  const legacyGithubStateDir = resolveAdeLayout(projectRoot).githubSecretsDir;
  const legacyTokenPath = path.join(legacyGithubStateDir, AUTH_STORE_FILE_NAME);
  const githubStateDir = path.join(appDataDir, "secrets", "github");
  const tokenPath = path.join(githubStateDir, AUTH_STORE_FILE_NAME);
  // The machine sink, not `logger`: a GitHub quota belongs to a credential on
  // this computer and every project runtime spends the same one, so filing the
  // summary under whichever project opened last would split one number in two.
  configureGithubRequestAccounting(getMachineMainLogger);
  const appUserAuth = createGitHubAppUserAuthService({
    credentialStore,
    logger,
    // Device-flow exchanges and the App credential's own `/user` validation all
    // spend the GitHub App's quota, so they are attributed to it. The component
    // tag still separates the `oauth` legs from the `user` probe.
    fetchImpl: (input, init) => fetchGitHub(input, init ?? {}, { tokenSource: "app" }),
    userAgent: "ade-desktop",
  });

  let tokenDecryptionFailed = false;
  let machineTokenReadFailed = false;
  // Sticky across reads so the status can report it, and so the log line below
  // fires on the transition instead of on every cached status refresh.
  let credentialStoreUnreadable = false;
  const ghAuthProvider = ghAuthTokenProvider ?? readGitHubCliAuthToken;
  const sharedGhAuth = processGithubAuthState(ghAuthProvider);
  let statusInFlight: Promise<GitHubStatus> | null = null;
  let statusCacheGeneration = 0;
  let statusInFlightGeneration = 0;
  let cachedStatusCredentialInventoryKey: string | null = null;

  // The revision guard rides alongside the TTL: signing out of the `gh` CLI
  // bumps it, and that must demote the write credential now rather than in
  // thirty seconds.
  const credentialInventoryCache = createExpiringPromiseCache<GitHubCredentialInventory>({
    ttlMs: GITHUB_CREDENTIAL_CACHE_TTL_MS,
    build: buildCredentialInventory,
  });

  const invalidateCredentialInventory = (): void => {
    credentialInventoryCache.clear();
    sharedGhAuth.credentialInventoryRevision += 1;
  };

  const invalidateStatusCache = (): void => {
    cachedStatus = null;
    cachedAt = 0;
    cachedStatusCredentialInventoryKey = null;
    statusCacheGeneration += 1;
  };

  const credentialsChanged = (args: {
    tokensToClear: Array<string | null | undefined>;
    clearGhCaches?: boolean;
  }): void => {
    for (const token of new Set(args.tokensToClear.filter((value): value is string => Boolean(value)))) {
      clearGithubCredentialHealth(token);
    }
    if (args.clearGhCaches) {
      sharedGhAuth.authCache = null;
      sharedGhAuth.authFailureBackoff.reset();
      sharedGhAuth.statusCache.clear();
    }
    invalidateCredentialInventory();
    invalidateStatusCache();
  };

  // --- account_app: the ADE account's GitHub App sign-in (see githubAccountAppCredential.ts).
  let lastAccountAppToken: string | null = null;
  const accountApp = createGithubAccountAppCredential({
    credentialStore,
    logger,
    appUserAuth,
    clientKind: "desktop",
    getAccountAccessToken,
    getAccountUserId,
    getAccountDirectoryBaseUrl,
    onChanged: () => {
      const previous = lastAccountAppToken;
      lastAccountAppToken = accountApp.lastToken();
      credentialsChanged({ tokensToClear: [previous, lastAccountAppToken] });
      notifyAppUserAuthChanged();
    },
  });
  // --- end account_app

  /** Tells the owner the App credential changed, without letting it fail a call. */
  const notifyAppUserAuthChanged = (): void => {
    try {
      onAppUserAuthChanged?.();
    } catch (error) {
      logger.warn("github.app_user_auth_changed_notify_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Records whether the credential file was readable on the read that just ran,
   * warning once per transition into unreadable.
   */
  const noteCredentialStoreReadState = (unreadable: boolean): boolean => {
    if (unreadable !== credentialStoreUnreadable) {
      credentialStoreUnreadable = unreadable;
      if (unreadable) {
        const fields = { reason: credentialStore?.getLastReadFailureReason?.() ?? null };
        // The keychain's prompt is up: an expected wait, not a failure.
        if (isSecureStorageCheckPending()) logger.info("github.credential_store_waiting_for_keychain", fields);
        else logger.warn("github.credential_store_unreadable", fields);
      }
    }
    return unreadable;
  };

  const readMachineToken = (): string | null => {
    if (!credentialStore) return null;
    // The read and the readability verdict come back together: an undecryptable
    // store returns an EMPTY view instead of throwing, so an absent token means
    // either "never connected" or "connected, but ADE cannot read it", and only
    // the store's own read state tells the two apart.
    const read = readCredentialWithState(credentialStore, MACHINE_TOKEN_KEY, {
      onError: (error) => {
        logger.warn("github.machine_token_read_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
    const unreadable = noteCredentialStoreReadState(read.unreadable);
    if (read.value) {
      machineTokenReadFailed = false;
      return read.value;
    }
    machineTokenReadFailed = unreadable;
    return null;
  };

  const persistMachineToken = (token: string | null): void => {
    if (!credentialStore) return;
    try {
      const clean = (token ?? "").trim();
      if (clean) {
        credentialStore.setSync(MACHINE_TOKEN_KEY, clean);
      } else {
        credentialStore.deleteSync(MACHINE_TOKEN_KEY);
      }
      machineTokenReadFailed = false;
      // A write that landed re-sealed the store with a key this process holds,
      // so whatever made the previous read unreadable no longer applies.
      credentialStoreUnreadable = false;
    } catch (error) {
      machineTokenReadFailed = true;
      logger.warn("github.machine_token_write_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  const syncMachineToken = (token: string | null): void => {
    try {
      persistMachineToken(token);
    } catch {
      // persistMachineToken already logged the write failure.
    }
  };

  const readEncryptedToken = (candidatePath: string): string | null => {
    if (!fs.existsSync(candidatePath)) return null;
    try {
      const bytes = fs.readFileSync(candidatePath);
      if (!isSecureStorageAvailable(safeStorage)) {
        // The keychain's prompt is up: not a decrypt failure, read again later.
        if (isSecureStorageCheckPending()) return null;
        tokenDecryptionFailed = true;
        logger.warn("github.token_decryption_failed", {
          reason: "os_secure_storage_unavailable",
          message: "OS secure storage is unavailable; GitHub token cannot be decrypted. Please re-authenticate."
        });
        return null;
      }
      const decrypted = safeStorage.decryptString(bytes);
      const parsed = JSON.parse(decrypted) as { token?: unknown };
      const token = asString(parsed?.token);
      tokenDecryptionFailed = false;
      return token.trim().length ? token.trim() : null;
    } catch (error) {
      tokenDecryptionFailed = true;
      logger.warn("github.token_decryption_failed", {
        reason: "decrypt_or_parse_error",
        message: "GitHub token exists but could not be decrypted. The token may be corrupted — please re-authenticate.",
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    }
  };

  const removeTokenFile = (candidatePath: string): void => {
    try {
      if (fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
    } catch {
      // ignore
    }
  };

  const persistEncryptedToken = (candidatePath: string, token: string | null): void => {
    const clean = (token ?? "").trim();
    if (!clean) {
      removeTokenFile(candidatePath);
      return;
    }

    if (!isSecureStorageAvailable(safeStorage)) {
      // The machine credential store holds it instead (Linux with no keyring).
      // The old file stays: this save can still fail, and it may become
      // readable when the keyring is back.
      if (credentialStore) return;
      throw new Error("OS secure storage is unavailable. Cannot persist GitHub token.");
    }

    fs.mkdirSync(path.dirname(candidatePath), { recursive: true });
    const encrypted = safeStorage.encryptString(JSON.stringify({ token: clean }));
    fs.writeFileSync(candidatePath, encrypted);
    try {
      fs.chmodSync(candidatePath, 0o600);
    } catch {
      // ignore best-effort chmod
    }
  };

  let migrationDone = false;
  const migrateLegacyTokenIfNeeded = (): string | null => {
    const globalToken = readEncryptedToken(tokenPath);
    if (globalToken) {
      syncMachineToken(globalToken);
      tokenDecryptionFailed = false;
      migrationDone = true;
      return globalToken;
    }

    if (migrationDone) return null;
    // The OS credential store has not answered: this file cannot be opened
    // yet, so its silence now is "not readable yet", not "none there". Left
    // unlatched, the read after the keychain answers migrates it as usual.
    if (isSecureStorageCheckPending()) return null;

    const legacyToken = readEncryptedToken(legacyTokenPath);
    if (!legacyToken) { migrationDone = true; return null; }

    try {
      persistEncryptedToken(tokenPath, legacyToken);
      syncMachineToken(legacyToken);
      removeTokenFile(legacyTokenPath);
      logger.info("github.token_migrated_to_global_store", { projectRoot });
    } catch (error) {
      logger.warn("github.token_migration_failed", {
        projectRoot,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    tokenDecryptionFailed = false;
    migrationDone = true;
    return legacyToken;
  };

  const readStoredPatToken = (): string | null => {
    const machineToken = readMachineToken();
    if (machineToken) {
      tokenDecryptionFailed = false;
      return machineToken;
    }
    // Reset, so only this read's legacy file can report itself unreadable.
    tokenDecryptionFailed = false;
    const token = migrateLegacyTokenIfNeeded();
    if (token) return token;
    tokenDecryptionFailed = tokenDecryptionFailed || machineTokenReadFailed;
    return null;
  };

  const readEnvToken = (): string | null => {
    // A `GH_TOKEN` ADE added for `gh` (githubSessionEnv.ts) is not this
    // process's own environment token.
    return readOwnEnvironmentGithubToken(process.env);
  };

  const readGhAuthToken = async (): Promise<GitHubCliAuthResult> => {
    if (process.env.ADE_DISABLE_GH_AUTH_FALLBACK === "1") {
      sharedGhAuth.authCache = null;
      return { token: null, ghCliPath: null, ghAuthError: null };
    }
    // A cached failure lasts up to 15 min; signing in or out of gh ends it.
    if (
      sharedGhAuth.authCache
      && !sharedGhAuth.authCache.token
      && sharedGhAuth.authFailureHostsSignature !== null
      && (await ghHostsFileSignature()) !== sharedGhAuth.authFailureHostsSignature
    ) {
      sharedGhAuth.authCache = null;
      sharedGhAuth.authFailureBackoff.reset();
    }
    const now = Date.now();
    if (sharedGhAuth.authCache && sharedGhAuth.authCache.expiresAt > now) {
      return {
        token: sharedGhAuth.authCache.token,
        ghCliPath: sharedGhAuth.authCache.ghCliPath,
        ghAuthError: sharedGhAuth.authCache.ghAuthError,
      };
    }
    if (sharedGhAuth.authInFlight) return await sharedGhAuth.authInFlight;
    const work = Promise.resolve().then(() => ghAuthProvider());
    sharedGhAuth.authInFlight = work;
    try {
      const result = await work;
      // A failure that repeats (a locked keychain, a signed-out gh) is kept
      // for longer each time instead of being retried every 30 s.
      let ttlMs = GH_AUTH_TOKEN_CACHE_TTL_MS;
      sharedGhAuth.authFailureHostsSignature = null;
      if (result.token) {
        sharedGhAuth.authFailureBackoff.reset();
      } else if (result.ghCliPath) {
        ttlMs = sharedGhAuth.authFailureBackoff.recordFailure();
        sharedGhAuth.authFailureHostsSignature = await ghHostsFileSignature();
      }
      sharedGhAuth.authCache = { ...result, expiresAt: Date.now() + ttlMs };
      return result;
    } finally {
      if (sharedGhAuth.authInFlight === work) sharedGhAuth.authInFlight = null;
    }
  };

  const readEnvironmentAuthToken = (): GitHubTokenLookup | null => {
    const envToken = readEnvToken();
    return envToken
      ? {
          token: envToken,
          source: "environment",
          patTokenStored: false,
          ghCliPath: null,
          ghAuthError: null,
        }
      : null;
  };

  const readPatAuthToken = (): GitHubTokenLookup | null => {
    const patToken = readStoredPatToken();
    return patToken
      ? {
          token: patToken,
          source: "pat",
          patTokenStored: true,
          ghCliPath: null,
          ghAuthError: null,
        }
      : null;
  };

  // A hoisted declaration, so the cache that names it can be declared next to
  // the invalidator that owns it rather than after every function it calls.
  async function buildCredentialInventory(): Promise<GitHubCredentialInventory> {
    const patLookup = readPatAuthToken();
    const patTokenStored = Boolean(patLookup);
    // Snapshotted here, next to `patTokenStored`, because the read that just ran
    // is the one this verdict belongs to. `credentialStoreUnreadable` is shared
    // mutable state: any other caller reading the same store during the `await`
    // below would otherwise hand this inventory somebody else's outcome.
    const storeUnreadableForThisRead = credentialStoreUnreadable;
    const environment = readEnvironmentAuthToken();
    const appStatus = appUserAuth.getAuthStatus();
    const [appResult, gh, accountAppToken] = await Promise.all([
      resolveStoredAppUserTokenForRelay({
        status: appStatus,
        appUserAuth,
        logger,
        event: "github.app_user_token_unavailable",
      }),
      readGhAuthToken(),
      accountApp.readToken(),
    ]);
    lastAccountAppToken = accountAppToken;
    const appToken = appResult.token;
    const appTokenStored = appToken != null || appUserAuth.getAuthStatus().tokenStored;
    // A different gh token than last time (a sign-in, sign-out or switch) is
    // reconciled with the account now; the same token costs nothing.
    ghAccountSync.noteLocalGhToken(gh.token);
    const accountGhToken = ghAccountSync.readAccountToken();
    const candidates: GitHubTokenCandidate[] = [];
    if (environment?.token) {
      candidates.push({
        ...environment,
        token: environment.token,
        source: "environment",
        patTokenStored,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    if (appToken) {
      candidates.push({
        token: appToken,
        source: "app",
        patTokenStored,
        ghCliPath: null,
        ghAuthError: null,
        capabilities: ["read", "issue-write"],
        userLogin: appStatus.userLogin,
      });
    }
    if (gh.token) {
      candidates.push({
        ...gh,
        token: gh.token,
        source: "gh",
        patTokenStored,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    if (patLookup?.token) {
      candidates.push({
        ...patLookup,
        token: patLookup.token,
        source: "pat",
        capabilities: ["read", "write", "issue-write"],
      });
    }
    if (accountAppToken) {
      candidates.push({
        token: accountAppToken,
        source: "account_app",
        patTokenStored,
        ghCliPath: null,
        ghAuthError: null,
        // Writes are gated per repository owner in `apiRequest` (githubAppGrant.ts).
        capabilities: ["read", "write", "issue-write"],
        userLogin: accountApp.client?.peek().githubLogin ?? null,
      });
    }
    if (accountGhToken) {
      candidates.push({
        token: accountGhToken,
        source: "account_gh",
        patTokenStored,
        ghCliPath: null,
        ghAuthError: null,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    return {
      candidates,
      availableSources: new Set(candidates.map((candidate) => candidate.source)),
      failures: appCredentialFailureEntry(appResult.failure),
      appTokenStored,
      patTokenStored,
      ghCliPath: gh.ghCliPath,
      ghAuthError: gh.ghAuthError,
      // `readPatAuthToken()` above is the read that touched the store, so this
      // is that read's outcome. An unreadable store also empties the App user
      // token (same file), which is why it is reported once for the whole
      // inventory rather than per source.
      credentialStoreUnreadable: storeUnreadableForThisRead,
    };
  }

  const readCredentialInventory = async (): Promise<GitHubCredentialInventory> =>
    cliOnly()
      ? readCliCredentialInventory()
      : credentialInventoryCache.read(sharedGhAuth.credentialInventoryRevision);

  async function readCliCredentialInventory(): Promise<GitHubCredentialInventory> {
    const gh = await readGhAuthToken();
    ghAccountSync.noteLocalGhToken(gh.token);
    return githubCliCredentialInventory(gh, ghAccountSync.readAccountToken());
  }

  /**
   * The inventory's candidates for `capability`, with each App credential the
   * installation on `owner` would refuse taken out (githubAppGrant.ts).
   */
  const gatedInventoryCandidates = async (
    inventory: GitHubCredentialInventory,
    capability: GithubOperationCredentialCapability | "git",
    owner: string | null,
  ): Promise<GitHubTokenCandidate[]> => {
    const ordered = githubOperationCredentialCandidates(inventory.candidates, capability === "git" ? "write" : capability);
    if (capability === "read") return ordered;
    return await gateAppCandidates(ordered, { capability, owner, readGrant: (...grantArgs) => readAppIssueGrant(...grantArgs) });
  };

  const readAuthToken = async (
    capability: GithubOperationCredentialCapability = "read",
    owner: string | null = null,
  ): Promise<GitHubTokenLookup> => {
    const inventory = await readCredentialInventory();
    const resolved = resolveGithubOperationCredentialCandidate({
      candidates: await gatedInventoryCandidates(inventory, capability, owner),
      capability,
      isAvailable: (candidate) => !githubCredentialCooldown(
        candidate,
        Date.now(),
        { resource: "core" },
      ),
    });
    return resolved ?? {
      token: null,
      source: "none",
      patTokenStored: inventory.patTokenStored,
      ghCliPath: inventory.ghCliPath,
      ghAuthError: inventory.ghAuthError,
    };
  };

  const readGitTransportAuthToken = async (owner: string | null = null): Promise<GitHubTokenLookup> => {
    const inventory = await readCredentialInventory();
    return resolveGithubOperationCredentialCandidate({
      candidates: await gatedInventoryCandidates(inventory, "git", owner),
      capability: "write",
      isAvailable: (candidate) => !githubCredentialNonRateLimitCooldown(
        candidate,
        Date.now(),
        { resource: "core" },
      ),
    }) ?? {
      token: null,
      source: "none",
      patTokenStored: inventory.patTokenStored,
      ghCliPath: inventory.ghCliPath,
      ghAuthError: inventory.ghAuthError,
    };
  };

  /** ADE's GitHub credential for git transport, or null; the git fallback's reader. */
  const readGitTransportToken = async (context?: { owner?: string | null }): Promise<string | null> =>
    (await readGitTransportAuthToken(context?.owner ?? null)).token;
  setGitTransportTokenReader(readGitTransportToken, logger);

  const readAuthTokenSync = (): GitHubTokenLookup => {
    const patLookup = cliOnly() ? null : readPatAuthToken();
    const patTokenStored = Boolean(patLookup);
    let ghFallback: GitHubTokenLookup = {
      token: null,
      source: "none",
      patTokenStored,
      ghCliPath: null,
      ghAuthError: null,
    };
    return selectGithubOperationCredential<GitHubTokenLookup>({
      environment: () => {
        if (cliOnly()) return null;
        const environment = readEnvironmentAuthToken();
        return environment ? { ...environment, patTokenStored } : null;
      },
      app: () => null,
      gh: () => {
        if (process.env.ADE_DISABLE_GH_AUTH_FALLBACK === "1") {
          sharedGhAuth.authCache = null;
          return null;
        }
        const cachedGh = sharedGhAuth.authCache && sharedGhAuth.authCache.expiresAt > Date.now()
          ? sharedGhAuth.authCache
          : null;
        const hostsToken = cachedGh?.token ? null : readGhHostsFileToken();
        const gh: GitHubCliAuthResult = cachedGh ?? {
          token: hostsToken,
          ghCliPath: null,
          ghAuthError: hostsToken ? null : "GitHub auth has not been resolved yet.",
        };
        ghFallback = { ...gh, source: "none", patTokenStored };
        return gh.token ? { ...gh, source: "gh", patTokenStored } : null;
      },
      pat: () => patLookup,
      // A write with no repository owner cannot check the App installation,
      // so the account's App sign-in never serves this ownerless pick.
      account_app: () => null,
      account_gh: () => {
        const token = ghAccountSync.readAccountToken();
        return token
          ? { token, source: "account_gh", patTokenStored, ghCliPath: null, ghAuthError: null }
          : null;
      },
    }, "write") ?? ghFallback;
  };

  const patAccountSync = createGithubPatAccountSync({
    credentialStore,
    getAccountVault,
    getAccountUserId,
    logger,
    onTokenChanged: () => credentialsChanged({ tokensToClear: [], clearGhCaches: true }),
  });

  // The account's copy of a gh login made on another machine. Adopting or
  // dropping it changes the inventory only: this machine's own gh lookup stays
  // cached, so a vault change starts no gh process.
  let lastAccountGhToken: string | null = null;
  const ghAccountSync = createGithubGhAccountSync({
    credentialStore,
    getAccountVault,
    getAccountUserId,
    logger,
    readLocalGhToken: async ({ fresh }) => {
      if (fresh) {
        // hosts.yml changed (gh signed in or out): a cached answer is stale.
        sharedGhAuth.authCache = null;
        processGhHostsTokenCache.clear();
      }
      return (await readGhAuthToken()).token;
    },
    onChanged: () => {
      const previous = lastAccountGhToken;
      lastAccountGhToken = ghAccountSync.readAccountToken();
      credentialsChanged({ tokensToClear: [previous, lastAccountGhToken] });
    },
  });
  lastAccountGhToken = ghAccountSync.readAccountToken();

  /** Stores the token here; the promise settles once the account's copy did (at once when there is none to write). */
  const persistToken = (token: string | null): Promise<void> => {
    const clean = (token ?? "").trim();
    // Read before the local copy goes: the account's copy goes only if it is this token.
    if (!clean) patAccountSync.unpublish();
    persistEncryptedToken(tokenPath, token);
    persistMachineToken(token);
    let accountCopy: Promise<void> = Promise.resolve();
    if (clean) {
      patAccountSync.markLocal();
      // A token pasted here follows the account to its other machines.
      accountCopy = patAccountSync.publish(clean);
    }
    if (!(token ?? "").trim()) {
      removeTokenFile(legacyTokenPath);
    } else if (fs.existsSync(legacyTokenPath)) {
      removeTokenFile(legacyTokenPath);
    }
    return accountCopy;
  };

  const detectRepo = async (): Promise<GitHubRepoRef | null> => {
    const configOriginUrl = readOriginUrlFromGitConfig(projectRoot);
    if (configOriginUrl) {
      const repo = parseGitHubRepoFromRemoteUrl(configOriginUrl);
      if (repo) return repo;
    }
    const res = await runGit(["remote", "get-url", "origin"], { cwd: projectRoot, timeoutMs: 8000 });
    if (res.exitCode !== 0) return null;
    return await resolveGithubRepoRef(res.stdout);
  };

  // Returns `{ repo, hasOrigin }` in one git invocation. `hasOrigin` is true
  // for ANY `origin` remote (GitLab/Bitbucket/etc.), while `repo` is populated
  // only when origin parses as GitHub. Callers use `hasOrigin` to hide the
  // Publish-to-GitHub CTA on projects with non-GitHub remotes.
  const detectOrigin = async (): Promise<{ repo: GitHubRepoRef | null; hasOrigin: boolean }> => {
    const configOriginUrl = readOriginUrlFromGitConfig(projectRoot);
    if (configOriginUrl) {
      const repo = parseGitHubRepoFromRemoteUrl(configOriginUrl);
      if (repo) return { repo, hasOrigin: true };
      // `git remote get-url` applies url.*.insteadOf rewrites that raw config
      // parsing cannot see, so fall through once before treating it as non-GitHub.
      const res = await runGit(["remote", "get-url", "origin"], { cwd: projectRoot, timeoutMs: 8000 });
      if (res.exitCode !== 0) return { repo: null, hasOrigin: true };
      return { repo: await resolveGithubRepoRef(res.stdout), hasOrigin: true };
    }
    const res = await runGit(["remote", "get-url", "origin"], { cwd: projectRoot, timeoutMs: 8000 });
    if (res.exitCode !== 0) return { repo: null, hasOrigin: false };
    const url = res.stdout.trim();
    if (!url) return { repo: null, hasOrigin: false };
    return { repo: await resolveGithubRepoRef(url), hasOrigin: true };
  };

  const validateToken = async (
    token: string,
    // Status probes run on a timer against every known credential, so an
    // unattributed `/user` call here is a standing block of requests nobody can
    // assign to a token. Every caller knows which credential it is holding.
    tokenSource: GithubRequestTokenSource = "unknown",
  ): Promise<{
    userLogin: string | null;
    scopes: string[];
    tokenType: NonNullable<GitHubStatus["tokenType"]>;
    rateLimit: GitHubRateLimitState | null;
  }> => {
    const response = await fetchGitHub(
      "https://api.github.com/user",
      {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "ade-desktop",
          "x-github-api-version": GITHUB_REST_API_VERSION,
        },
      },
      { tokenSource },
    );

    const scopes = parseGitHubScopeHeaders(response.headers);
    const rateLimit = readGitHubRateLimitState(response.headers);

    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const msg = asString(payload.message) || `GitHub token validation failed (HTTP ${response.status})`;
      const failure = classifyGitHubAuthFailure({
        status: response.status,
        message: msg,
        headers: response.headers,
      });
      throw new GitHubTokenValidationError(msg, failure.authFailure, failure.rateLimit);
    }

    return {
      userLogin: asString(payload.login) || null,
      scopes,
      tokenType: detectGitHubTokenType(token),
      rateLimit,
    };
  };

  // Verifies the active token actually has access to the active repo by hitting
  // /repos/{owner}/{name} (cheapest endpoint that requires Metadata: Read on
  // fine-grained tokens; classic tokens with `repo` scope also pass). This is
  // the only reliable connectivity check for fine-grained tokens, which never
  // return x-oauth-scopes and so cannot be introspected via headers.
  const probeRepoAccess = async (
    candidate: GitHubTokenCandidate,
    repo: GitHubRepoRef,
    forceRefresh = false,
  ): Promise<{
    ok: boolean;
    error: string | null;
    authFailure: GitHubAuthFailure | null;
    rateLimit: GitHubRateLimitState | null;
  }> => {
    const cachedAccess = forceRefresh
      ? null
      : githubCredentialRepositoryAccess(candidate, repo);
    if (cachedAccess != null) {
      return {
        ok: cachedAccess,
        error: cachedAccess ? null : `This credential cannot access ${repo.owner}/${repo.name}.`,
        authFailure: cachedAccess
          ? null
          : {
              kind: "permission_denied",
              message: `This credential cannot access ${repo.owner}/${repo.name}.`,
              retryAt: null,
            },
        rateLimit: null,
      };
    }
    try {
      const response = await fetchGitHub(
        `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
        {
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${candidate.token}`,
            "user-agent": "ade-desktop",
            "x-github-api-version": GITHUB_REST_API_VERSION,
          },
        },
        { tokenSource: candidate.source },
      );
      if (response.ok) {
        recordGithubCredentialRepositoryAccess(candidate, repo, true);
        releaseGitHubResponse(response);
        return {
          ok: true,
          error: null,
          authFailure: null,
          rateLimit: readGitHubRateLimitState(response.headers),
        };
      }
      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const message = asString(payload.message) || `HTTP ${response.status}`;
      const failure = classifyGitHubAuthFailure({
        status: response.status,
        message,
        headers: response.headers,
      });
      const repositoryAccessDenied = isGithubRepositorySpecificAccessDenial(
        response.status,
        message,
      );
      const authFailure = failure.authFailure.kind === "unknown"
        && (response.status === 403 || response.status === 404)
        ? {
            kind: "permission_denied" as const,
            message: `This credential cannot access ${repo.owner}/${repo.name}.`,
            retryAt: null,
          }
        : failure.authFailure.kind === "unknown"
          ? null
          : failure.authFailure;
      if (authFailure?.kind === "permission_denied" && repositoryAccessDenied) {
        recordGithubCredentialRepositoryAccess(candidate, repo, false);
      }
      return {
        ok: false,
        error: `${response.status}: ${message}`,
        authFailure,
        rateLimit: failure.rateLimit,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = classifyGitHubAuthFailure({ message });
      return {
        ok: false,
        error: message,
        authFailure: failure.authFailure.kind === "unknown" ? null : failure.authFailure,
        rateLimit: failure.rateLimit,
      };
    }
  };

  const computeGithubStatusProbe = async (
    candidate: GitHubTokenCandidate,
    repo: GitHubRepoRef | null,
    forceRefresh = false,
  ): Promise<SharedGithubStatusProbeResult> => {
    try {
      const validated = await validateToken(candidate.token, candidate.source);
      let repoAccessOk: boolean | null = null;
      let repoAccessError: string | null = null;
      if (repo && (candidate.source === "app" || candidate.source === "account_app" || validated.tokenType === "fine-grained")) {
        const probe = await probeRepoAccess(candidate, repo, forceRefresh);
        validated.rateLimit = probe.rateLimit ?? validated.rateLimit;
        if (probe.authFailure) {
          return {
            ok: false,
            error: probe.error ?? probe.authFailure.message,
            authFailure: probe.authFailure,
            rateLimit: probe.rateLimit,
            value: { validated, repoAccessOk: probe.ok, repoAccessError: probe.error },
          };
        }
        repoAccessOk = probe.ok;
        repoAccessError = probe.error;
      }
      return { ok: true, value: { validated, repoAccessOk, repoAccessError } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof GitHubTokenValidationError) {
        return {
          ok: false,
          error: message,
          authFailure: error.authFailure,
          rateLimit: error.rateLimit,
        };
      }
      const failure = classifyGitHubAuthFailure({ message });
      return {
        ok: false,
        error: message,
        authFailure: failure.authFailure,
        rateLimit: failure.rateLimit,
      };
    }
  };

  const readSharedGithubStatusProbe = async (
    candidate: GitHubTokenCandidate,
    repo: GitHubRepoRef | null,
    forceRefresh: boolean,
  ): Promise<SharedGithubStatusProbeResult> => {
    const key = githubStatusProbeKey(candidate.token, repo);
    if (forceRefresh) {
      const existing = sharedGhAuth.statusInFlight.get(key);
      if (existing) await existing.catch(() => {});
      const newer = sharedGhAuth.statusInFlight.get(key);
      if (newer && newer !== existing) return await newer;
      sharedGhAuth.statusCache.delete(key);
    } else {
      const cached = sharedGhAuth.statusCache.get(key);
      if (cached && cached.expiresAt > Date.now()) return cached.result;
      const inFlight = sharedGhAuth.statusInFlight.get(key);
      if (inFlight) return await inFlight;
    }

    const work = computeGithubStatusProbe(candidate, repo, forceRefresh);
    sharedGhAuth.statusInFlight.set(key, work);
    try {
      const result = await work;
      let isNetworkFailure = false;
      if (!result.ok) {
        isNetworkFailure = isTransientGithubProbeFailure(result.error);
      } else if (result.value.repoAccessOk === false) {
        isNetworkFailure = isTransientGithubProbeFailure(result.value.repoAccessError);
      }
      sharedGhAuth.statusCache.set(key, {
        expiresAt: Date.now() + (isNetworkFailure
          ? GITHUB_STATUS_FAILURE_COOLDOWN_MS
          : GH_AUTH_TOKEN_CACHE_TTL_MS),
        result,
      });
      if (isNetworkFailure && sharedGhAuth.authCache?.token === candidate.token) {
        sharedGhAuth.authCache.expiresAt = Math.max(
          sharedGhAuth.authCache.expiresAt,
          Date.now() + GITHUB_STATUS_FAILURE_COOLDOWN_MS,
        );
      }
      while (sharedGhAuth.statusCache.size > 32) {
        const oldest = sharedGhAuth.statusCache.keys().next().value as string | undefined;
        if (!oldest) break;
        sharedGhAuth.statusCache.delete(oldest);
      }
      return result;
    } finally {
      if (sharedGhAuth.statusInFlight.get(key) === work) {
        sharedGhAuth.statusInFlight.delete(key);
      }
    }
  };

  // ETag cache for conditional GET requests. Responses that return 304 Not Modified
  // don't count against GitHub's rate limit, so this dramatically reduces API usage.
  const conditionalRequestCache = createGithubConditionalRequestCache();

  const requestRawWithCredentialFallback = async (
    args: GithubRawRequestArgs,
  ): Promise<Response> => await requestGithubRawWithCredentialFallback({
    ...args,
    candidates: (await readCredentialInventory()).candidates,
    fetchImpl: fetchGitHub,
    accountingFetchImpl: fetchGitHub,
    userAgent: "ade-desktop",
    defaultHeaders: { "x-github-api-version": GITHUB_REST_API_VERSION },
    authMissingMessage: cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.",
    onFallback: ({ capability, fromSource, toSource }) => {
      logger.info("github.credential_fallback_used", {
        capability,
        fromSource,
        toSource,
      });
    },
  });

  const apiRequest = async <T>(args: {
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    path: string;
    query?: Record<string, string | number | boolean | undefined | null>;
    body?: unknown;
    token?: string;
    capability?: GithubOperationCredentialCapability;
    /** Use only this credential, with no fallback to another (another account). */
    credentialSource?: GitHubTokenLookup["source"];
    repo?: GitHubRepoRef;
    /**
     * Override the default `Accept` header. Used to request GitHub schema
     * previews (e.g. `application/vnd.github.merge-info-preview+json` for the
     * GraphQL `mergeStateStatus` field). Ignored when blank.
     */
    accept?: string;
  }): Promise<{ data: T; response: Response | null; linkHeader?: string | null }> => {
    const capability = args.capability ?? (args.method === "GET" ? "read" : "write");
    const cliCredentialsOnly = cliOnly();
    const explicitToken = cliCredentialsOnly ? "" : args.token?.trim() ?? "";
    const candidatePool: GitHubTokenCandidate[] = explicitToken
      ? [{
          token: explicitToken,
          source: "environment",
          patTokenStored: false,
          ghCliPath: null,
          ghAuthError: null,
          capabilities: [capability],
        }]
      : githubOperationCredentialCandidates(
          (await readCredentialInventory()).candidates,
          capability,
        ).filter((candidate) =>
          (!args.credentialSource || candidate.source === args.credentialSource)
          && (!cliCredentialsOnly || !args.token || candidate.token === args.token.trim()));
    // An App credential serves a write only where the installation on the
    // repository owner accepted the right; otherwise it would 403 on every
    // write (see `githubAppGrant.ts`).
    const candidates = (capability === "issue-write" || capability === "write") && !explicitToken
      ? await gateAppCandidates(candidatePool, {
        capability,
        owner: args.repo?.owner ?? classifyGitHubRepositoryApiPath(args.path)?.owner ?? null,
        readGrant: readAppIssueGrant,
      })
      : [...candidatePool];
    if (candidates.length === 0) {
      throw new Error(cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.");
    }

    const baseUrl = "https://api.github.com";
    const url = new URL(`${baseUrl}${args.path}`);
    for (const [key, value] of Object.entries(args.query ?? {})) {
      if (value == null) continue;
      url.searchParams.set(key, String(value));
    }

    const accept = args.accept?.trim() || "application/vnd.github+json";
    const rateLimitResource = githubRateLimitResourceForPath(args.path);
    const repositoryPath = classifyGitHubRepositoryApiPath(args.path)
      ?? (args.repo ? { ...args.repo, isRepositoryRoot: true } : null);
    const repositoryFallback = createGithubRepositoryRequestFallback<GitHubTokenCandidate>({
      path: repositoryPath,
      readAccess: githubCredentialRepositoryAccess,
      recordAccess: recordGithubCredentialRepositoryAccess,
    });
    let firstUnavailable: {
      failure: GitHubAuthFailure;
      rateLimit: GitHubRateLimitState | null;
    } | null = null;
    let lastAttemptError: GithubCredentialAttemptError | null = null;
    let firstRateLimitError: GithubCredentialAttemptError | null = null;
    // The user whose quota GitHub reported spent. Another credential of the
    // same user would only be refused again, so only one known to be someone
    // else is tried after it.
    const spentQuota: { value: { of: GithubCredentialKeys; answer: GithubCooldown } | null } = { value: null };
    const noteSpentQuota = (candidate: GitHubTokenCandidate, answer: GithubCooldown): void => {
      if (spentQuota.value || !isSpentUserQuota(answer) || !githubCredentialUsesUserQuota(candidate)) return;
      spentQuota.value = { of: githubCredentialKeys(candidate), answer };
    };

    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const candidate = candidates[candidateIndex]!;
      const spent = spentQuota.value;
      if (
        spent
        && githubCredentialUsesUserQuota(candidate)
        && !knownDifferentGithubUsers(githubCredentialKeys(candidate), spent.of)
      ) {
        firstUnavailable ??= spent.answer;
        continue;
      }
      if (
        !args.token
        && repositoryPath
        && repositoryFallback.shouldSkip(candidate)
      ) {
        lastAttemptError = new GithubCredentialAttemptError(
          `This credential cannot access ${repositoryPath.owner}/${repositoryPath.name}.`,
          {
            kind: "permission_denied",
            message: `This credential cannot access ${repositoryPath.owner}/${repositoryPath.name}.`,
            retryAt: null,
          },
          null,
        );
        continue;
      }
      const cooldown = args.token
        ? null
        : githubCredentialCooldown(candidate, Date.now(), { resource: rateLimitResource });
      if (cooldown) {
        firstUnavailable ??= cooldown;
        noteSpentQuota(candidate, cooldown);
        continue;
      }

      const cacheKey = `${githubCredentialTokenDigest(candidate.token)}:${accept}:${url.toString()}`;
      const headers: Record<string, string> = {
        accept,
        authorization: `Bearer ${candidate.token}`,
        "content-type": args.body != null ? "application/json" : "text/plain",
        "user-agent": "ade-desktop",
        "x-github-api-version": GITHUB_REST_API_VERSION,
      };
      let releaseConditionalRequest: (() => void) | null = null;
      if (args.method === "GET") {
        const conditional = conditionalRequestCache.begin(cacheKey);
        if (conditional) {
          headers["if-none-match"] = conditional.entry.etag;
          releaseConditionalRequest = conditional.release;
        }
      }

      // A request that never got an answer from GitHub — a hang, a timeout, a
      // DNS or TLS failure, a body that stalls mid-stream — used to throw
      // straight out of here recording nothing. That is the outage shape this
      // lane targets, and with no record the request budget reported no failure
      // kind, so the caller's ladder could not climb past its flat unclassified
      // rung. Recorded with a null rate limit so it cannot clobber the real
      // quota numbers, and the kinds this produces (`network` / `unknown`)
      // carry no cooldown, so it can never park a credential the user's next
      // action needs.
      const recordTransportFailure: (error: unknown) => never = (error) => {
        recordGithubOperationFailure(
          candidate,
          classifyGitHubAuthFailure({
            message: error instanceof Error ? error.message : String(error),
          }).authFailure,
          null,
        );
        throw error;
      };

      let response: Response;
      try {
        response = await fetchGitHub(
          url.toString(),
          {
            method: args.method,
            headers,
            body: args.body != null ? JSON.stringify(args.body) : undefined,
          },
          { tokenSource: candidate.source },
          // Checked again after the wait for a slot: requests queued behind
          // ones GitHub refused must not be sent with the same credential.
          args.token ? undefined : () => {
            const cooling = githubCredentialCooldown(candidate, Date.now(), { resource: rateLimitResource });
            if (cooling) throw new GithubCooledWhileQueuedError(cooling);
          },
        );
      } catch (error) {
        releaseConditionalRequest?.();
        if (!(error instanceof GithubCooledWhileQueuedError)) return recordTransportFailure(error);
        // Nothing was sent: the credential is cooling now, like the check above.
        firstUnavailable ??= error.cooldown;
        noteSpentQuota(candidate, error.cooldown);
        continue;
      }
      releaseConditionalRequest?.();

      if (response.status === 304) {
        const cached = conditionalRequestCache.get(cacheKey);
        if (cached) {
          recordGithubCredentialSuccess(candidate, response.headers);
          repositoryFallback.recordSuccess(candidate);
          releaseGitHubResponse(response);
          return { data: cached.data as T, response, linkHeader: cached.linkHeader };
        }
        releaseGitHubResponse(response);
        delete headers["if-none-match"];
        response = await fetchGitHub(
          url.toString(),
          {
            method: args.method,
            headers,
            body: args.body != null ? JSON.stringify(args.body) : undefined,
          },
          { tokenSource: candidate.source },
        ).catch(recordTransportFailure);
      }

      // The body has its own timeout, so a response that stalls mid-stream
      // fails here rather than above — same shape, same record.
      const text = await response.text().catch(recordTransportFailure);
      let data: unknown = text;
      try {
        data = text.trim().length ? JSON.parse(text) : {};
      } catch {
        // Keep non-JSON response bodies for callers and error messages.
      }

      if (!response.ok) {
        const { message, detailed } = githubApiErrorMessage(
          data,
          `GitHub API request failed (HTTP ${response.status})`,
        );
        const failure = classifyGitHubAuthFailure({
          status: response.status,
          message,
          headers: response.headers,
        });
        const { repositoryNotFound, ambiguousRepositoryNotFound } =
          repositoryFallback.classifyFailure(candidate, response.status);
        if (!repositoryNotFound) {
          recordGithubOperationFailure(candidate, failure.authFailure, failure.rateLimit);
        }
        const attemptError = markExpectedGithubFailure(
          new GithubCredentialAttemptError(
            detailed,
            failure.authFailure,
            failure.rateLimit,
            response.status,
            data,
          ),
          failure.authFailure,
          { repositoryNotFound: ambiguousRepositoryNotFound },
        );
        lastAttemptError = attemptError;
        if (attemptError.authFailure.kind === "rate_limited") {
          firstRateLimitError ??= attemptError;
          noteSpentQuota(candidate, { failure: attemptError.authFailure, rateLimit: attemptError.rateLimit });
        }
        // account_app: GitHub refused the account's token. Ask the account
        // directory once for the current one and try it next.
        if (response.status === 401 && !args.token && candidate.source === "account_app") {
          const replacement = await accountApp.onRejected(candidate.token);
          if (replacement) candidates.splice(candidateIndex + 1, 0, { ...candidate, token: replacement });
        }
        const canTryNext = !args.token
          && (
            response.status === 401
            || response.status === 403
            || response.status === 429
            || ambiguousRepositoryNotFound
          );
        if (canTryNext) {
          continue;
        }
        if (attemptError.authFailure.kind === "rate_limited") {
          const resetAtMs = githubRateLimitRetryAtMs(attemptError.authFailure, attemptError.rateLimit);
          const resetDetail = resetAtMs == null
            ? "rate limit exceeded"
            : `rate limit exceeded; resets at ${new Date(resetAtMs).toLocaleString()}`;
          throw new GitHubRateLimitError(
            `${attemptError.message} (${resetDetail})`,
            resetAtMs,
            attemptError.rateLimit,
          );
        }
        throw attemptError;
      }

      const graphqlFailure = rateLimitResource === "graphql"
        ? classifyGitHubGraphqlCredentialFailure(data, response.headers)
        : null;
      if (graphqlFailure) {
        const { repositoryNotFound } = repositoryFallback.classifyFailure(
          candidate,
          graphqlFailure.status,
        );
        if (!repositoryNotFound) {
          recordGithubOperationFailure(
            candidate,
            graphqlFailure.authFailure,
            graphqlFailure.rateLimit,
          );
        }
        const attemptError = new GithubCredentialAttemptError(
          graphqlFailure.message,
          graphqlFailure.authFailure,
          graphqlFailure.rateLimit,
        );
        lastAttemptError = attemptError;
        if (attemptError.authFailure.kind === "rate_limited") {
          firstRateLimitError ??= attemptError;
          noteSpentQuota(candidate, { failure: attemptError.authFailure, rateLimit: attemptError.rateLimit });
        }
        const canTryNext = !args.token
          && (capability === "read" || !graphqlFailure.hasData);
        if (canTryNext) continue;
        if (attemptError.authFailure.kind === "rate_limited") {
          const resetAtMs = githubRateLimitRetryAtMs(attemptError.authFailure, attemptError.rateLimit);
          throw new GitHubRateLimitError(attemptError.message, resetAtMs, attemptError.rateLimit);
        }
        throw attemptError;
      }

      recordGithubCredentialSuccess(candidate, response.headers);
      repositoryFallback.recordSuccess(candidate);
      if (candidate !== candidates[0]) {
        logger.info("github.credential_fallback_used", {
          capability,
          fromSource: candidates[0]?.source ?? null,
          toSource: candidate.source,
        });
      }
      const linkHeader = response.headers.get("link");
      if (args.method === "GET") {
        const etag = response.headers.get("etag");
        if (etag) {
          conditionalRequestCache.store(cacheKey, { etag, data, linkHeader }, text.length);
        }
      }
      return { data: data as T, response, linkHeader };
    }

    const unavailableError = firstUnavailable
      ? new GithubCredentialAttemptError(
          firstUnavailable.failure.message,
          firstUnavailable.failure,
          firstUnavailable.rateLimit,
        )
      : null;
    const exhausted = firstRateLimitError
      ?? (unavailableError?.authFailure.kind === "rate_limited" ? unavailableError : null)
      ?? lastAttemptError
      ?? unavailableError;
    if (exhausted?.authFailure.kind === "rate_limited") {
      const resetAtMs = githubRateLimitRetryAtMs(exhausted.authFailure, exhausted.rateLimit);
      const resetDetail = resetAtMs == null
        ? "rate limit exceeded"
        : `rate limit exceeded; resets at ${new Date(resetAtMs).toLocaleString()}`;
      throw new GitHubRateLimitError(
        `${exhausted.message} (${resetDetail})`,
        resetAtMs,
        exhausted.rateLimit,
      );
    }
    if (exhausted) throw exhausted;
    throw new Error("No usable GitHub credential is available for this operation.");
  };

  const apiRequestAllPages = async <T>(args: {
    path: string;
    query?: Record<string, string | number | boolean | undefined | null>;
    token?: string;
    capability?: GithubOperationCredentialCapability;
    maxPages?: number;
    stopWhenUpdatedBefore?: string | null;
  }): Promise<T[]> => {
    return collectGithubRestPages<T>({
      maxPages: args.maxPages,
      stopWhenUpdatedBefore: args.stopWhenUpdatedBefore,
      sort: args.query?.sort,
      direction: args.query?.direction,
      fetchFirst: async () => {
        const first = await apiRequest<T[]>({
          method: "GET",
          path: args.path,
          query: args.query,
          token: args.token,
          capability: args.capability,
        });
        return {
          data: first.data,
          nextUrl: parseNextLink(first.linkHeader ?? first.response?.headers.get("link") ?? null),
        };
      },
      fetchNext: async (nextUrl) => {
        const url = new URL(nextUrl);
        const next = await apiRequest<T[]>({
          method: "GET",
          path: `${url.pathname}${url.search}`,
          token: args.token,
          capability: args.capability,
        });
        return {
          data: next.data,
          nextUrl: parseNextLink(next.linkHeader ?? next.response?.headers.get("link") ?? null),
        };
      },
    });
  };

  let cachedStatus: GitHubStatus | null = null;
  let cachedAt = 0;

  // account_app: whether the installation on the status repository's owner
  // lets the account's App sign-in write, read before the status probes.
  let accountAppWriteVerdict: { token: string; owner: string; allowed: boolean } | null = null;
  const noteAccountAppWriteGrant = async (
    candidates: readonly GitHubTokenCandidate[],
    repo: GitHubRepoRef | null,
  ): Promise<void> => {
    const candidate = candidates.find((entry) => entry.source === "account_app");
    if (!candidate || !repo) return;
    const grant = await readAppIssueGrant(repo.owner, candidate.token, { identity: "account_app" }).catch(() => null);
    accountAppWriteVerdict = { token: candidate.token, owner: repo.owner.toLowerCase(), allowed: appGrantAllowsCapability(grant, "write") };
  };

  const validatedCredentialCapabilities = (
    candidate: GitHubTokenCandidate,
    value: SharedGithubStatusProbe,
    repo: GitHubRepoRef | null,
  ) => evaluateGithubCredentialCapabilities({
    source: candidate.source,
    tokenType: value.validated.tokenType,
    scopes: value.validated.scopes,
    userLogin: value.validated.userLogin,
    repositoryPresent: repo != null,
    repositoryReadValidated: value.repoAccessOk,
    appWriteAllowed: candidate.source === "account_app"
      && accountAppWriteVerdict?.token === candidate.token
      && accountAppWriteVerdict.owner === repo?.owner.toLowerCase()
      && accountAppWriteVerdict.allowed,
  });

  // One warn per credential source and cause; a status read probes every
  // credential, so a repeat would otherwise warn on every read.
  const tokenValidationFailures = createRepeatedFailureGate();

  const computeStatus = async (opts: { forceRefresh?: boolean } = {}): Promise<GitHubStatus> => {
    const startGeneration = statusCacheGeneration;
    const cacheComputedStatus = (status: GitHubStatus, at: number, inventoryKey: string): GitHubStatus => {
      if (statusCacheGeneration === startGeneration) {
        cachedStatus = status;
        cachedAt = at;
        cachedStatusCredentialInventoryKey = inventoryKey;
      }
      return status;
    };
    if (opts.forceRefresh) {
      cachedStatus = null;
      cachedAt = 0;
      cachedStatusCredentialInventoryKey = null;
      sharedGhAuth.authCache = null;
      sharedGhAuth.statusCache.clear();
      processGhHostsTokenCache.clear();
      invalidateCredentialInventory();
      accountApp.clearNegative();
    }
    const [inventory, origin] = await Promise.all([
      readCredentialInventory(),
      detectOrigin().catch(() => ({ repo: null, hasOrigin: false })),
    ]);
    const { repo, hasOrigin } = origin;
    await noteAccountAppWriteGrant(inventory.candidates, repo);
    const readCandidates = githubOperationCredentialCandidates(inventory.candidates, "read");
    const primaryCandidate = readCandidates[0] ?? null;
    const writeCandidates = githubOperationCredentialCandidates(inventory.candidates, "write");
    const credentialInventoryKey = githubCredentialInventoryKey(inventory.candidates);
    const inventoryFailuresBySource = new Map(
      inventory.failures.map((failure) => [failure.source, failure] as const),
    );
    const statusCooldown = (candidate: GitHubTokenCandidate) => opts.forceRefresh === true
      ? githubCredentialRateLimitCooldown(candidate, Date.now(), { resource: "core" })
      : githubCredentialCooldown(candidate, Date.now(), { resource: "core" });
    if (!primaryCandidate) {
      const failure = inventory.failures[0] ?? null;
      return cacheComputedStatus({
        tokenStored: inventory.appTokenStored,
        patTokenStored: inventory.patTokenStored,
        tokenDecryptionFailed,
        credentialStoreUnreadable: inventory.credentialStoreUnreadable,
        storageScope: "app",
        authSource: failure?.source ?? "none",
        writeAuthSource: "none",
        tokenType: "unknown",
        repo,
        hasOrigin,
        userLogin: null,
        scopes: [],
        ghCliPath: inventory.ghCliPath,
        ghAuthError: inventory.ghAuthError,
        checkedAt: null,
        authFailure: failure?.authFailure ?? null,
        rateLimit: failure?.rateLimit ?? null,
        credentialStates: githubCredentialStates({
          candidates: inventory.candidates,
          availableSources: inventory.availableSources,
          sourceFailures: inventoryFailuresBySource,
          activeReadSource: null,
          activeWriteSource: null,
        }),
        credentialFallback: null,
        backgroundRefreshPausedUntil: null,
        repoAccessOk: null,
        repoAccessError: null,
        connected: false,
      }, Date.now(), credentialInventoryKey);
    }

    const now = Date.now();
    if (cachedStatus && now - cachedAt < GITHUB_STATUS_CACHE_TTL_MS && cachedStatus.tokenStored) {
      const repoChanged =
        (cachedStatus.repo?.owner ?? null) !== (repo?.owner ?? null) ||
        (cachedStatus.repo?.name ?? null) !== (repo?.name ?? null);
      const cachedReadCandidate = cachedStatus.authSource === "none"
        ? null
        : readCandidates.find((candidate) => candidate.source === cachedStatus?.authSource) ?? null;
      const cachedWriteCandidate = cachedStatus.writeAuthSource === "none"
        ? null
        : writeCandidates.find((candidate) => candidate.source === cachedStatus?.writeAuthSource) ?? null;
      const cachedReadUnavailable = cachedStatus.authSource !== "none"
        && (!cachedReadCandidate || statusCooldown(cachedReadCandidate) != null);
      const cachedWriteUnavailable = cachedStatus.writeAuthSource !== "none"
        && (!cachedWriteCandidate || statusCooldown(cachedWriteCandidate) != null);
      if (
        repoChanged
        || cachedStatusCredentialInventoryKey !== credentialInventoryKey
        || cachedReadUnavailable
        || cachedWriteUnavailable
      ) {
        cachedStatus = null;
        cachedAt = 0;
        cachedStatusCredentialInventoryKey = null;
      } else {
        const activeReadSource = cachedStatus.authSource === "none" ? null : cachedStatus.authSource;
        const activeWriteSource = cachedStatus.writeAuthSource
          && cachedStatus.writeAuthSource !== "none"
          ? cachedStatus.writeAuthSource
          : null;
        const pauseUntilMs = githubBackgroundRequestPauseUntilMs(Date.now(), readCandidates);
        return {
          ...cachedStatus,
          repo,
          hasOrigin,
          patTokenStored: inventory.patTokenStored,
          credentialStoreUnreadable: inventory.credentialStoreUnreadable,
          ghCliPath: inventory.ghCliPath ?? cachedStatus.ghCliPath,
          ghAuthError: inventory.ghAuthError,
          writeAuthSource: activeWriteSource ?? "none",
          credentialStates: githubCredentialStates({
            candidates: inventory.candidates,
            availableSources: inventory.availableSources,
            sourceFailures: inventoryFailuresBySource,
            activeReadSource,
            activeWriteSource,
          }),
          backgroundRefreshPausedUntil: pauseUntilMs == null
            ? null
            : new Date(pauseUntilMs).toISOString(),
        };
      }
    }

    const probeCandidate = async (candidate: GitHubTokenCandidate): Promise<SharedGithubStatusProbeResult> => (
      candidate.source === "gh"
        ? await readSharedGithubStatusProbe(candidate, repo, opts.forceRefresh === true)
        : await computeGithubStatusProbe(candidate, repo, opts.forceRefresh === true)
    );
    const { active, activeWrite, failures } = await resolveGithubStatusCredentials({
      readCandidates,
      writeCandidates,
      cooldown: statusCooldown,
      probe: probeCandidate,
      capabilities: (candidate, value) => validatedCredentialCapabilities(candidate, value, repo),
      isRepositoryAccessFailure: (result) => result.authFailure.kind === "permission_denied"
        && result.value?.repoAccessOk === false,
      onAuthenticatedProbe: (candidate, value) => {
        registerGithubCredentialIdentity(candidate, value.validated.userLogin);
      },
      onUsableProbe: (candidate, value) => {
        tokenValidationFailures.clear(candidate.source);
        recordGithubCredentialProbeSuccess(
          candidate,
          value.validated.rateLimit,
          value.validated.userLogin,
        );
      },
      onRejectedProbe: (candidate, result, context) => {
        if (!context.repositoryAccessFailure) {
          recordGithubCredentialFailure(candidate, result.authFailure, result.rateLimit);
        }
        if (context.phase === "read") {
          const repeated = tokenValidationFailures.repeated(`${result.authFailure.kind}:${result.error ?? ""}`, candidate.source);
          logger[repeated ? "info" : "warn"]("github.token_validation_failed", {
            source: candidate.source,
            error: result.error,
            kind: result.authFailure.kind,
            retryAt: result.authFailure.retryAt,
          });
        }
      },
    });
    const activeWriteSource = activeWrite?.source ?? null;
    const readCredentialFailures = [
      ...inventory.failures,
      ...failures.map((failure) => ({
        source: failure.candidate.source,
        authFailure: failure.authFailure,
        rateLimit: failure.rateLimit,
      })),
    ];
    const pauseUntilMs = githubBackgroundRequestPauseUntilMs(Date.now(), readCandidates);
    if (active) {
      const { candidate, value } = active;
      const { validated, repoAccessOk, repoAccessError } = value;
      const readFailuresBySource = new Map(
        readCredentialFailures.map((failure) => [failure.source, failure] as const),
      );
      const activePrecedenceIndex = githubOperationCredentialPrecedence("read")
        .indexOf(candidate.source);
      const fallbackFailure = githubOperationCredentialPrecedence("read")
        .slice(0, activePrecedenceIndex)
        .map((source) => readFailuresBySource.get(source) ?? null)
        .find((failure) => failure != null) ?? null;
      // Classic PATs and gh OAuth tokens expose scopes in the /user response.
      // Fine-grained tokens do not expose selected repos and need a repo probe.
      if (repo && validated.tokenType === "fine-grained" && repoAccessOk === false) {
        logger.warn("github.repo_probe_failed", {
          repo: `${repo.owner}/${repo.name}`,
          tokenType: validated.tokenType,
          error: repoAccessError,
        });
      }
      const connected = validatedCredentialCapabilities(candidate, value, repo).read;
      const status: GitHubStatus = {
        tokenStored: true,
        patTokenStored: inventory.patTokenStored,
        tokenDecryptionFailed: false,
        credentialStoreUnreadable: inventory.credentialStoreUnreadable,
        storageScope: "app",
        authSource: candidate.source,
        writeAuthSource: activeWriteSource ?? "none",
        writeUserLogin: activeWrite?.value.validated.userLogin ?? null,
        tokenType: validated.tokenType,
        repo,
        hasOrigin,
        userLogin: validated.userLogin,
        scopes: validated.scopes,
        ghCliPath: inventory.ghCliPath,
        ghAuthError: inventory.ghAuthError,
        checkedAt: nowIso(),
        authFailure: null,
        rateLimit: validated.rateLimit,
        credentialStates: githubCredentialStates({
          candidates: inventory.candidates,
          availableSources: inventory.availableSources,
          sourceFailures: inventoryFailuresBySource,
          activeReadSource: candidate.source,
          activeWriteSource,
        }),
        credentialFallback: fallbackFailure
          ? {
              capability: "read",
              fromSource: fallbackFailure.source,
              toSource: candidate.source,
              reason: fallbackFailure.authFailure.kind,
              retryAt: fallbackFailure.authFailure.retryAt,
            }
          : null,
        backgroundRefreshPausedUntil: pauseUntilMs == null
          ? null
          : new Date(pauseUntilMs).toISOString(),
        repoAccessOk,
        repoAccessError,
        connected,
      };
      return cacheComputedStatus(status, now, credentialInventoryKey);
    }

    const failure = readCredentialFailures.find((entry) => entry.authFailure.kind === "rate_limited")
      ?? readCredentialFailures[0]
      ?? {
        source: primaryCandidate.source,
        authFailure: classifyGitHubAuthFailure({ message: "GitHub authentication could not be verified." }).authFailure,
        rateLimit: null,
      };
    return cacheComputedStatus({
      tokenStored: true,
      patTokenStored: inventory.patTokenStored,
      tokenDecryptionFailed: false,
      credentialStoreUnreadable: inventory.credentialStoreUnreadable,
      storageScope: "app",
      authSource: primaryCandidate.source,
      writeAuthSource: "none",
      tokenType: detectGitHubTokenType(primaryCandidate.token),
      repo,
      hasOrigin,
      userLogin: null,
      scopes: [],
      ghCliPath: inventory.ghCliPath,
      ghAuthError: inventory.ghAuthError,
      checkedAt: nowIso(),
      authFailure: failure.authFailure,
      rateLimit: failure.rateLimit,
      credentialStates: githubCredentialStates({
        candidates: inventory.candidates,
        availableSources: inventory.availableSources,
        sourceFailures: inventoryFailuresBySource,
        activeReadSource: null,
        activeWriteSource: null,
      }),
      credentialFallback: null,
      backgroundRefreshPausedUntil: pauseUntilMs == null
        ? null
        : new Date(pauseUntilMs).toISOString(),
      repoAccessOk: null,
      repoAccessError: null,
      connected: false,
    }, now, credentialInventoryKey);
  };

  const getStatus = async (opts: { forceRefresh?: boolean } = {}): Promise<GitHubStatus> => {
    while (statusInFlight) {
      if (!opts.forceRefresh && statusInFlightGeneration === statusCacheGeneration) {
        return await statusInFlight;
      }
      await statusInFlight.catch(() => {});
    }
    const generation = statusCacheGeneration;
    // Corroborate a failing status against githubstatus.com. Shared with the
    // headless (brain) service so both getStatus owners behave identically.
    // Git's own sign-in is a separate leg from the API ladder; its check is
    // cached per repository, so this usually costs nothing.
    const work = Promise.all([
      computeStatus(opts).then((status) => attachGitHubServiceHealth(status, { logger })),
      readGitTransportStatus(projectRoot, readGitTransportToken, opts)
        .catch((error: unknown) => {
          logger.warn("github.git_transport_check_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }),
    ]).then(async ([status, gitTransport]): Promise<GitHubStatus> => {
      const usingCliOnly = cliOnly();
      return {
        ...status,
        // Settings can remove a saved token even while GitHub actions ignore it.
        patTokenStored: usingCliOnly ? Boolean(readStoredPatToken()) : status.patTokenStored,
        gitTransport,
        accountCredentials: readGithubAccountCredentialState(patAccountSync, ghAccountSync),
        accountApp: usingCliOnly ? null : await accountApp.statusFor(status.repo, readAppIssueGrant),
      };
    });
    statusInFlight = work;
    statusInFlightGeneration = generation;
    try {
      return await work;
    } finally {
      if (statusInFlight === work) statusInFlight = null;
    }
  };

  const verifyStoredPat = async (
    status?: GitHubStatus,
  ): Promise<GitHubCredentialVerification> => {
    const [inventory, origin] = await Promise.all([
      readCredentialInventory(),
      detectOrigin().catch(() => ({ repo: null, hasOrigin: false })),
    ]);
    const candidate = inventory.candidates.find((entry) => entry.source === "pat") ?? null;
    return await verifyGithubCredentialSource({
      source: "pat",
      status,
      candidate,
      cooldown: (entry) => githubCredentialRateLimitCooldown(
        entry,
        Date.now(),
        { resource: "core" },
      ),
      probe: (entry) => computeGithubStatusProbe(entry, origin.repo, true),
      capabilities: (entry, value) => validatedCredentialCapabilities(entry, value, origin.repo),
      userLogin: (value) => value.validated.userLogin,
      rateLimit: (value) => value.validated.rateLimit,
      isRepositoryAccessFailure: (result) => result.authFailure.kind === "permission_denied"
        && result.value?.repoAccessOk === false,
      onAuthenticatedProbe: (entry, value) => {
        registerGithubCredentialIdentity(entry, value.validated.userLogin);
      },
      onUsableProbe: (entry, value) => {
        recordGithubCredentialProbeSuccess(
          entry,
          value.validated.rateLimit,
          value.validated.userLogin,
        );
      },
      onRejectedProbe: (entry, result, repositoryAccessFailure) => {
        if (!repositoryAccessFailure) {
          recordGithubCredentialFailure(entry, result.authFailure, result.rateLimit);
        }
      },
      missingMessage: "No personal access token is stored.",
      missingPermissionMessage: "This personal access token does not grant the required GitHub write access.",
    });
  };

  const listRepoLabels = async (owner: string, name: string): Promise<GitHubLabel[]> => {
    return await apiRequestAllPages<GitHubLabel>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`,
      query: { per_page: 100 },
    });
  };

  const normalizeAutolink = (raw: Record<string, unknown>): GitHubAutolink => ({
    id: typeof raw.id === "number" && Number.isFinite(raw.id) ? raw.id : 0,
    keyPrefix: asString(raw.key_prefix),
    urlTemplate: asString(raw.url_template),
    isAlphanumeric: Boolean(raw.is_alphanumeric),
  });

  const listRepoAutolinks = async (owner: string, name: string): Promise<GitHubAutolink[]> => {
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    const data = await listGithubAutolinksOrExplain({
      owner,
      name,
      list: () => apiRequestAllPages<Record<string, unknown>>({ path: `${repoPath}/autolinks`, query: { per_page: 100 }, capability: "write" }),
      readRepo: async () => (await apiRequest<unknown>({ method: "GET", path: repoPath, capability: "write" })).data,
      statusOf: (error) => (error instanceof GithubCredentialAttemptError ? error.status : null),
    });
    return data.map(normalizeAutolink).filter((entry) => entry.keyPrefix && entry.urlTemplate);
  };

  const createRepoAutolink = async (
    owner: string,
    name: string,
    args: { keyPrefix: string; urlTemplate: string; isAlphanumeric?: boolean },
  ): Promise<GitHubAutolink> => {
    const autolinksPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/autolinks`;
    const { data } = await apiRequest<Record<string, unknown>>({
      method: "POST",
      path: autolinksPath,
      body: {
        key_prefix: args.keyPrefix,
        url_template: args.urlTemplate,
        is_alphanumeric: args.isAlphanumeric === true,
      },
    });
    conditionalRequestCache.deleteWhere((cacheKey) => cacheKey.includes(autolinksPath));
    return normalizeAutolink(data);
  };

  const listRepoCollaborators = async (owner: string, name: string): Promise<GitHubUser[]> => {
    return await apiRequestAllPages<GitHubUser>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators`,
      query: { per_page: 100 },
    });
  };

  const listRepoIssues = async (
    owner: string,
    name: string,
    opts: {
      since?: string;
      state?: "open" | "closed" | "all";
      sort?: "created" | "updated";
      direction?: "asc" | "desc";
      perPage?: number;
      maxPages?: number;
    } = {}
  ): Promise<GitHubIssue[]> => {
    const data = await apiRequestAllPages<GitHubIssue>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues`,
      query: {
        state: opts.state ?? "all",
        sort: opts.sort ?? "updated",
        ...(opts.direction ? { direction: opts.direction } : {}),
        per_page: opts.perPage ?? 50,
        ...(opts.since ? { since: opts.since } : {}),
      },
      maxPages: opts.maxPages ?? GITHUB_REST_ISSUE_PR_LIST_MAX_PAGES,
    });
    return Array.isArray(data) ? data : [];
  };

  const getAppInstallationStatus = async (
    args: { owner?: string; name?: string; forceRefresh?: boolean; userRequested?: boolean } = {},
  ): Promise<GitHubAppInstallationStatus> => {
    const owner = args.owner?.trim();
    const name = args.name?.trim();
    const repo = owner && name ? { owner, name } : await detectRepo();
    return await fetchAppInstallationStatusForRepo({
      repo,
      // This machine's own App sign-in first; the account's when it has none.
      appUserAuth: accountApp.relayAppUserAuth,
      logger,
      secretReader: githubRelaySecretReader,
      forceRefresh: args.forceRefresh,
      userRequested: args.userRequested,
      getAccountAccessToken,
    });
  };

  // Issue reads, edits and creates (see githubIssueOps.ts).
  const issueOps = createGithubIssueOps({
    apiRequest,
    apiRequestAllPages,
    readCredentialCandidates: async () => (await readCredentialInventory()).candidates,
    logger,
    runGh: async (ghArgs, options) => {
      const resolved = resolveExecutableFromKnownLocations("gh");
      if (!resolved?.path) throw new Error("GitHub CLI was not found. Install gh, or remove the pictures.");
      return await runReapedCommandStdout(resolved.path, ghArgs, {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs,
        maxBuffer: 1024 * 1024,
      });
    },
  });
  const readAppIssueGrant = issueOps.readAppIssueGrant;
  // --- account_app: `GH_TOKEN` for `gh` in shells and chats (githubSessionEnv.ts).
  const sessionGithubEnv = createGithubSessionEnv({
    answersShells: accountApp.enabled,
    readAccountAppToken: () => cliOnly() ? Promise.resolve(null) : accountApp.readToken(),
    peekAccountAppToken: () => cliOnly() ? null : accountApp.peekToken(),
    // The account's copy of a `gh` login, for an owner without the App.
    peekAccountGhToken: () => ghAccountSync.readAccountToken(),
    // Saved PAT fallback for PR proof uploads (`use=upload`).
    peekAccountPatToken: () => (cliOnly() ? null : readStoredPatToken()),
    readGrant: readAppIssueGrant,
    readRepoOwner: async () => (await detectRepo().catch(() => null))?.owner ?? null,
    peekRepoOwner: () => peekGithubRepoOwnerFromGitConfig(projectRoot),
  });

  const getIssue = async (owner: string, name: string, number: number): Promise<GitHubIssue | null> => {
    try {
      const { data } = await apiRequest<GitHubIssue>({
        method: "GET",
        path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
      });
      return data ?? null;
    } catch (error) {
      logger.warn("github.get_issue_failed", {
        owner, name, number,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const listIssueComments = async (
    owner: string,
    name: string,
    number: number,
    opts: { since?: string } = {}
  ): Promise<GitHubIssueComment[]> => {
    const data = await apiRequestAllPages<GitHubIssueComment>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments`,
      query: {
        per_page: 100,
        ...(opts.since ? { since: opts.since } : {}),
      },
    });
    return Array.isArray(data) ? data : [];
  };

  const listRepoPulls = async (
    owner: string,
    name: string,
    opts: {
      state?: "open" | "closed" | "all";
      sort?: "created" | "updated";
      perPage?: number;
      maxPages?: number;
      updatedSince?: string;
    } = {}
  ): Promise<GitHubPullRequest[]> => {
    const data = await apiRequestAllPages<GitHubPullRequest>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls`,
      query: {
        state: opts.state ?? "all",
        sort: opts.sort ?? "updated",
        direction: "desc",
        per_page: opts.perPage ?? 50,
      },
      maxPages: opts.maxPages ?? GITHUB_REST_ISSUE_PR_LIST_MAX_PAGES,
      stopWhenUpdatedBefore: opts.updatedSince,
    });
    return Array.isArray(data) ? data : [];
  };

  const listPullRequestReviews = async (
    owner: string,
    name: string,
    number: number,
  ): Promise<GitHubPullRequestReview[]> => {
    const data = await apiRequestAllPages<GitHubPullRequestReview>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${number}/reviews`,
      query: { per_page: 100 },
    });
    return Array.isArray(data) ? data : [];
  };

  const createSecretGist = async (args: {
    description?: string | null;
    files: Record<string, { content: string }>;
  }): Promise<{ id: string; htmlUrl: string }> => {
    const files: Record<string, { content: string }> = {};
    for (const [filename, file] of Object.entries(args.files)) {
      const normalizedFilename = filename.trim();
      if (!normalizedFilename || typeof file?.content !== "string") continue;
      files[normalizedFilename] = { content: file.content };
    }
    if (!Object.keys(files).length) {
      throw new Error("At least one gist file is required.");
    }
    const { data } = await apiRequest<Record<string, unknown>>({
      method: "POST",
      path: "/gists",
      body: {
        description: args.description?.trim() || `${BRAND.NAME} PR chat transcript`,
        public: false,
        files,
      },
    });
    return {
      id: asString(data.id),
      htmlUrl: asString(data.html_url),
    };
  };

  // Issue-domain action helpers (used by the automations `issue` domain).
  const addIssueComment = async (owner: string, name: string, number: number, body: string): Promise<GitHubIssueComment | null> => {
    const { data } = await apiRequest<GitHubIssueComment>({
      method: "POST",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments`,
      body: { body },
    });
    return data ?? null;
  };

  // Edits an existing issue comment in place. `commentId` is the GitHub issue
  // comment id (NOT the PR number) returned by addIssueComment.
  const updateIssueComment = async (owner: string, name: string, commentId: number, body: string): Promise<GitHubIssueComment | null> => {
    const { data } = await apiRequest<GitHubIssueComment>({
      method: "PATCH",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/comments/${commentId}`,
      body: { body },
    });
    return data ?? null;
  };

  const setIssueLabels = async (owner: string, name: string, number: number, labels: string[]): Promise<GitHubLabel[]> => {
    const { data } = await apiRequest<GitHubLabel[]>({
      method: "PUT",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/labels`,
      body: { labels },
    });
    return Array.isArray(data) ? data : [];
  };

  const closeIssue = async (owner: string, name: string, number: number, reason?: "completed" | "not_planned"): Promise<GitHubIssue | null> => {
    const { data } = await apiRequest<GitHubIssue>({
      method: "PATCH",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
      body: { state: "closed", ...(reason ? { state_reason: reason } : {}) },
    });
    return data ?? null;
  };

  const reopenIssue = async (owner: string, name: string, number: number): Promise<GitHubIssue | null> => {
    const { data } = await apiRequest<GitHubIssue>({
      method: "PATCH",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
      body: { state: "open" },
    });
    return data ?? null;
  };

  const assignIssue = async (owner: string, name: string, number: number, assignees: string[]): Promise<GitHubIssue | null> => {
    const { data } = await apiRequest<GitHubIssue>({
      method: "POST",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/assignees`,
      body: { assignees },
    });
    return data ?? null;
  };

  const setIssueTitle = async (owner: string, name: string, number: number, title: string): Promise<GitHubIssue | null> => {
    const { data } = await apiRequest<GitHubIssue>({
      method: "PATCH",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
      body: { title },
    });
    return data ?? null;
  };

  const createRepository = async (args: {
    owner?: string | null;
    name: string;
    description?: string;
    isPrivate: boolean;
  }): Promise<{ owner: string; name: string; fullName: string; cloneUrl: string; sshUrl: string; htmlUrl: string; defaultBranch: string; isPrivate: boolean }> => {
    const body: Record<string, unknown> = {
      name: args.name,
      private: args.isPrivate,
      auto_init: false,
    };
    if (args.description != null && args.description.trim().length > 0) {
      body.description = args.description.trim();
    }
    const owner = asString(args.owner).trim();
    // A 404 on the org route, or on the owner lookup, means GitHub has no owner
    // by that name that this account can create repositories under.
    const rethrowAsOwnerNotFound = (error: unknown, account: string): never => {
      if (error instanceof GithubCredentialAttemptError && error.status === 404) {
        throw markExpected(codedError(githubOwnerNotFoundMessage(account), GITHUB_OWNER_NOT_FOUND_CODE), "user");
      }
      throw error;
    };
    // `/user/repos` creates under whichever account the credential belongs
    // to, so the personal route stays on the write credential whose login
    // decided it: a fallback credential can be another account.
    const writeAuth = await readAuthToken("write");
    const route = await resolveGithubCreateRepositoryRoute(owner, {
      readAuthenticatedLogin: async () => (writeAuth.token
        ? (await validateToken(writeAuth.token, accountingTokenSource(writeAuth.source))).userLogin
        : null),
      readAccountType: async (account) => {
        const { data } = await apiRequest<Record<string, unknown>>({
          method: "GET",
          path: `/users/${encodeURIComponent(account)}`,
        }).catch((error: unknown) => rethrowAsOwnerNotFound(error, account));
        return asString(data?.type) || null;
      },
      onLoginLookupFailed: (error) => {
        logger.warn("github.publish.login_lookup_failed", {
          owner,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    });
    const { data } = await apiRequest<Record<string, unknown>>({
      method: "POST",
      path: route.path,
      body,
      ...(route.organization || !writeAuth.token ? {} : { credentialSource: writeAuth.source }),
    }).catch((error: unknown) => {
      if (route.organization) rethrowAsOwnerNotFound(error, route.organization);
      throw error;
    });
    const identity = repoIdentityFromGitHubResponse(data, owner, args.name);
    return {
      owner: identity.owner,
      name: identity.name,
      fullName: identity.fullName,
      cloneUrl: asString(data.clone_url),
      sshUrl: asString(data.ssh_url),
      htmlUrl: asString(data.html_url),
      defaultBranch: asString(data.default_branch) || "main",
      isPrivate: typeof data.private === "boolean" ? data.private : args.isPrivate,
    };
  };

  const getRepository = async (
    owner: string,
    name: string,
  ): Promise<{
    owner: string;
    name: string;
    fullName: string;
    cloneUrl: string;
    sshUrl: string;
    htmlUrl: string;
    defaultBranch: string;
    size: number;
    isPrivate: boolean;
  }> => {
    const { data } = await apiRequest<Record<string, unknown>>({
      method: "GET",
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    });
    const identity = repoIdentityFromGitHubResponse(data, owner, name);
    return {
      owner: identity.owner,
      name: identity.name,
      fullName: identity.fullName,
      cloneUrl: asString(data.clone_url),
      sshUrl: asString(data.ssh_url),
      htmlUrl: asString(data.html_url),
      defaultBranch: asString(data.default_branch) || "main",
      size: typeof data.size === "number" ? data.size : 0,
      isPrivate: data.private === true,
    };
  };

  const publishCurrentProject = async (
    args: { owner?: string; name: string; description?: string; isPrivate: boolean },
  ): Promise<PublishProjectResult> => {
    const writeAuth = await readAuthToken("write");
    const token = writeAuth.token;
    if (!token) {
      const err = new Error(cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub is not connected. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.") as Error & { code?: string };
      err.code = "github_not_connected";
      throw err;
    }

    const existingRemote = await runGit(["remote", "get-url", "origin"], { cwd: projectRoot, timeoutMs: 8_000 });
    if (existingRemote.exitCode === 0 && existingRemote.stdout.trim().length > 0) {
      const err = new Error("This project already has a GitHub remote named 'origin'.") as Error & { code?: string };
      err.code = "remote_already_exists";
      throw err;
    }

    // If a previous publish attempt created the GitHub repo but then failed
    // before push (auth/network), `createRepository` will 422 with "name
    // already exists". Recover by GETting the existing repo and reusing its
    // cloneUrl — but only when it's empty (size=0), so we never overwrite
    // an unrelated user repo with the same name.
    const requestedOwner = asString(args.owner).trim() || null;
    let created: { owner: string; name: string; fullName: string; cloneUrl: string; sshUrl: string; htmlUrl: string; defaultBranch: string; isPrivate: boolean };
    try {
      created = await createRepository({
        owner: requestedOwner,
        name: args.name,
        description: args.description,
        isPrivate: args.isPrivate,
      });
    } catch (createErr) {
      const message = createErr instanceof Error ? createErr.message : String(createErr);
      const isNameTaken = /already exists/i.test(message);
      if (!isNameTaken) throw createErr;

      const validated = requestedOwner
        ? null
        : await validateToken(token, accountingTokenSource(writeAuth.source))
            .catch(() => ({ userLogin: null as string | null }));
      const owner = requestedOwner || validated?.userLogin;
      if (!owner) throw createErr;

      const existing = await getRepository(owner, args.name);
      // Reuse only an empty repository with the visibility asked for: pushing
      // a project meant to be private into a public leftover publishes it.
      const takenReason = existing.size > 0
        ? "already exists and contains commits"
        : existing.isPrivate !== args.isPrivate
          ? `already exists and is ${existing.isPrivate ? "private" : "public"}`
          : null;
      if (takenReason) {
        const taken = new Error(
          `A GitHub repo named '${owner}/${args.name}' ${takenReason}. Pick a different name.`,
        ) as Error & { code?: string };
        taken.code = "repo_name_taken";
        throw taken;
      }
      created = {
        owner: existing.owner,
        name: existing.name,
        fullName: existing.fullName,
        cloneUrl: existing.cloneUrl,
        sshUrl: existing.sshUrl,
        htmlUrl: existing.htmlUrl,
        defaultBranch: existing.defaultBranch,
        isPrivate: existing.isPrivate,
      };
    }
    // Never push anywhere but the owner the user picked.
    assertGithubRepositoryOwner(requestedOwner, created);

    // After createRepository succeeds, the GitHub repo exists. If we then
    // fail to add the local origin or push to it, we must remove the local
    // origin we may have added so that a retry isn't blocked by the
    // remote_already_exists guard at the top of this function.
    const cleanupLocalOrigin = async (): Promise<void> => {
      try {
        await runGit(["remote", "remove", "origin"], { cwd: projectRoot, timeoutMs: 8_000 });
      } catch {
        // best-effort
      }
    };

    const remoteAddRes = await runGit(["remote", "add", "origin", created.cloneUrl], {
      cwd: projectRoot,
      timeoutMs: 8_000,
    });
    if (remoteAddRes.exitCode !== 0) {
      await cleanupLocalOrigin();
      throw new Error(`Failed to add origin remote: ${redactGitOutput(remoteAddRes.stderr.trim()) || `exit ${remoteAddRes.exitCode}`}`);
    }

    const headRes = await runGit(["rev-parse", "--verify", "HEAD"], { cwd: projectRoot, timeoutMs: 5_000 });
    let resultState: "pushed" | "remote_added";
    if (headRes.exitCode === 0) {
      const pushRes = await runGitWithGithubAuthFallback(["push", "-u", "origin", "HEAD"], {
        cwd: projectRoot,
        timeoutMs: 5 * 60_000,
      });
      if (pushRes.exitCode !== 0) {
        await cleanupLocalOrigin();
        throw gitPushError(pushRes.stderr.trim() || `exit ${pushRes.exitCode}`, {
          prefix: "Failed to push to origin:",
        });
      }
      resultState = "pushed";
    } else {
      resultState = "remote_added";
    }

    cachedStatus = null;
    cachedAt = 0;
    cachedStatusCredentialInventoryKey = null;

    return {
      state: resultState,
      owner: created.owner,
      name: created.name,
      fullName: created.fullName,
      htmlUrl: created.htmlUrl,
      isPrivate: created.isPrivate,
    };
  };

  const readUploadToken = (): string | null => {
    const ghCopy = ghAccountSync.readAccountToken()?.trim() || null;
    if (ghCopy && !/^gh[us]_/.test(ghCopy)) return ghCopy;
    if (cliOnly()) return null;
    const pat = readStoredPatToken()?.trim() || null;
    return pat && !/^gh[us]_/.test(pat) ? pat : null;
  };

  return {
    // Names the project it describes, so a renderer that asked for another
    // project (mid switch) can drop it. See GitHubRemoteStatus.
    getRemoteStatus: async (): Promise<GitHubRemoteStatus> => ({
      ...(await detectOrigin()),
      projectRoot,
    }),

    getStatus,
    /** `GH_TOKEN` for a process about to start, from the account App, or null. */
    sessionGithubEnv: (env: NodeJS.ProcessEnv) => sessionGithubEnv.forSession(env),
    /** The same from cached values only (a synchronous environment build). */
    peekSessionGithubEnv: (env: NodeJS.ProcessEnv) => sessionGithubEnv.peekForSession(env),
    /** Non-App token suitable for `gh --attach` (account `gh` login copy or stored PAT), or null. */
    readUploadToken,
    /** Non-App token suitable for `gh --attach` (respecting CLI-only mode), or null. */
    readUploadTokenAsync: async (): Promise<string | null> => {
      const onlyCli = cliOnly();
      if (!onlyCli) {
        const envToken = readEnvToken()?.trim() || null;
        if (envToken && !/^gh[us]_/.test(envToken)) return envToken;
      }
      const localGh = (await readGhAuthToken()).token?.trim() || null;
      if (localGh && !/^gh[us]_/.test(localGh)) return localGh;
      return readUploadToken();
    },
    verifyStoredPat,

    async getBackgroundRequestPauseUntilMs(): Promise<number | null> {
      const inventory = await readCredentialInventory();
      return githubBackgroundRequestPauseUntilMs(
        Date.now(),
        githubOperationCredentialCandidates(inventory.candidates, "read"),
      );
    },

    /**
     * Zero-network read of the reserve + last classified failure, for automatic
     * GitHub readers that must decide their cadence *before* spending a
     * request. Callers poll this on a timer and on every failed poll group, so
     * it deliberately does NOT resolve a credential inventory — see
     * `githubRequestBudget` for why that is not free and why answering from
     * every known credential is the safe direction.
     */
    async getRequestBudget(): Promise<GitHubRequestBudget> {
      return githubRequestBudget();
    },

    getAppUserAuthStatus(): GitHubAppUserAuthStatus {
      return appUserAuth.getAuthStatus();
    },

    async startAppUserDeviceAuth(): Promise<GitHubAppDeviceAuthStartResult> {
      return await appUserAuth.startDeviceAuth();
    },

    async pollAppUserDeviceAuth(args: { sessionId: string }): Promise<GitHubAppDeviceAuthPollResult> {
      const previousToken = appUserAuth.getStoredTokenForHealth();
      const result = await appUserAuth.pollDeviceAuth(args);
      if (result.status === "authorized") {
        const currentToken = appUserAuth.getStoredTokenForHealth();
        credentialsChanged({ tokensToClear: [previousToken, currentToken] });
        notifyAppUserAuthChanged();
      }
      return result;
    },

    clearAppUserAuth(): GitHubAppUserAuthStatus {
      const previousToken = appUserAuth.getStoredTokenForHealth();
      const status = appUserAuth.clearAuth();
      credentialsChanged({ tokensToClear: [previousToken] });
      notifyAppUserAuthChanged();
      // account_app: delete the removed token at GitHub through the account
      // directory (best effort; the record here is already gone).
      accountApp.retireLegacyToken(previousToken);
      return status;
    },

    /**
     * Stores the token here before it returns. `accountCopy` settles once the
     * account's vault copy was written (or couldn't be): a reader of the
     * account's copy (the ADE Cloud git preflight) is told after that.
     */
    setToken(token: string): { accountCopy: Promise<void> } {
      const previousToken = readStoredPatToken();
      const accountCopy = persistToken(token);
      tokenDecryptionFailed = false;
      const currentToken = token.trim();
      credentialsChanged({
        tokensToClear: [previousToken, currentToken],
        clearGhCaches: true,
      });
      return { accountCopy };
    },

    /**
     * A non-secret identity of the effective read credential: the credential
     * revision plus a digest of the token a media resolve would use. A signed
     * media URL belongs to the account that asked for it, so a PAT or App
     * change (the revision) and a `gh auth switch` (the digest) both move it.
     */
    async getCredentialRevision(): Promise<string> {
      const revision = sharedGhAuth.credentialInventoryRevision;
      try {
        // The same cooldown-aware selection `getReadTokenOrThrowAsync` uses, so
        // the identity names the credential that actually minted the URL.
        const token = (await readAuthToken("read")).token ?? "";
        return `${revision}:${token ? githubCredentialTokenDigest(token) : "none"}`;
      } catch {
        return `${revision}:unknown`;
      }
    },

    /**
     * Reconcile the GitHub credentials that follow the account: the pasted
     * token and the `gh` login. Runs at sign-in and on vault sync, never on a
     * request. (The name predates the `gh` login; callers outside this file
     * still use it.)
     */
    hydratePatFromVault: async (): Promise<void> => {
      await patAccountSync.hydrate();
      await ghAccountSync.hydrate();
      // account_app: hand this machine's own App sign-in to the account.
      await accountApp.adoptLocalSignIn();
    },
    /** At sign-out: drop every GitHub credential copied from the account, keep this machine's own. */
    purgeAccountPat: (): void => {
      try {
        patAccountSync.purgeAccountCredentials();
      } finally {
        try {
          ghAccountSync.purgeAccountCredentials();
        } finally {
          // account_app: the cached token of the account's App sign-in goes too.
          const previous = lastAccountAppToken;
          accountApp.purge();
          lastAccountAppToken = null;
          credentialsChanged({ tokensToClear: [previous] });
        }
      }
    },
    getPatCredentialStorage: () => patAccountSync.storage(),

    /**
     * Take the `gh` login off the ADE account (`enabled: false`): every
     * machine drops its copy, and none shares its own until this machine
     * shares again (`enabled: true`). This machine's own `gh` login is never
     * touched either way.
     */
    async setGhAccountSharing(args: { enabled: boolean }): Promise<void> {
      if (args?.enabled === true) await ghAccountSync.shareWithAccount();
      else await ghAccountSync.removeFromAccount();
      // A change reaches onChanged above, which drops the cached status.
    },

    /**
     * Turn using the account's shared `gh` login or PAT off (`enabled: false`)
     * or back on (`enabled: true`) on this computer only. Never touches a local
     * `gh` login or locally pasted PAT, and is never allowed on DAEX Cloud.
     */
    async setAccountCredentialOnComputer(args: { kind: "gh" | "pat"; enabled: boolean }): Promise<void> {
      if (args?.kind === "gh") {
        await ghAccountSync.setOffHere(!args.enabled);
      } else if (args?.kind === "pat") {
        await patAccountSync.setOffHere(!args.enabled);
      } else {
        throw new Error("Expected 'kind' to be 'gh' or 'pat'.");
      }
    },

    clearToken(): void {
      const previousToken = readStoredPatToken();
      persistToken(null);
      tokenDecryptionFailed = false;
      credentialsChanged({
        tokensToClear: [previousToken],
        clearGhCaches: true,
      });
    },

    async getRepoOrThrow(): Promise<GitHubRepoRef> {
      const repo = await detectRepo();
      if (!repo) throw new Error("Unable to detect GitHub repo from git remote 'origin'.");
      return repo;
    },

    getTokenOrThrow(): string {
      const token = readAuthTokenSync().token;
      if (!token) throw new Error(cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.");
      return token;
    },

    async getTokenOrThrowAsync(): Promise<string> {
      const token = (await readAuthToken("write")).token;
      if (!token) throw new Error(cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub write access is unavailable. Connect GitHub CLI or add a personal access token in Settings.");
      return token;
    },

    async getReadTokenOrThrowAsync(): Promise<string> {
      const token = (await readAuthToken("read")).token;
      if (!token) throw new Error(cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.");
      return token;
    },

    /** `owner`: the remote's GitHub owner, when the caller knows it (the App installation check). */
    async getGitTransportTokenOrThrowAsync(opts: { owner?: string | null } = {}): Promise<string> {
      const token = (await readGitTransportAuthToken(opts.owner ?? null)).token;
      if (!token) {
        const error = new Error(
          cliOnly()
            ? GITHUB_CLI_SIGN_IN_REQUIRED
            : "GitHub auth missing. Run `gh auth login -h github.com -s repo -s workflow` or add a personal access token in Settings.",
        ) as Error & { code?: string };
        error.code = "GITHUB_AUTH_MISSING";
        throw error;
      }
      return token;
    },
    diagnoseGitTransportFailure(owner: string | null = null) {
      const view = accountApp.client?.peek() ?? null;
      return diagnoseGitTransportMissingReason({
        cliOnly: cliOnly(),
        owner,
        accountAppState: view?.state ?? null,
        accountAppToken: view?.usableToken ?? null,
        readGrant: readAppIssueGrant,
      });
    },

    requestRawWithCredentialFallback,

    /** Whether the user starred ADE's repo; `unknown` instead of throwing. */
    async isRepoStarred(): Promise<GitHubRepoStarState> {
      return await readGithubRepoStarState(requestRawWithCredentialFallback);
    },

    isGithubCliOnly: cliOnly,

    async getAppUserTokenForRelay(): Promise<string> {
      if (cliOnly()) throw markExpected(new Error("GitHub App updates are off in GitHub CLI only mode."), "user");
      return await accountApp.relayAppUserAuth.getValidTokenForRelay();
    },
    async reportAppUserTokenRejected(token: string): Promise<void> {
      await accountApp.relayAppUserAuth.onTokenRejected(token);
    },

    detectRepo,
    getAppInstallationStatus,
    apiRequest,
    parseNextLink,
    parseGitHubRepoFromRemoteUrl,

    // Repo creation + publish
    createRepository,
    getRepository,
    publishCurrentProject,

    // Polling/picker read helpers
    listRepoAutolinks,
    createRepoAutolink,
    listRepoLabels,
    listRepoCollaborators,
    listRepoIssues,
    getIssue,
    getRepoIssueSummary: issueOps.getRepoIssueSummary,
    createIssue: issueOps.createIssue,
    listIssueTemplates: issueOps.listIssueTemplates,
    listIssueTypes: issueOps.listIssueTypes,
    linkSubIssue: issueOps.linkSubIssue,
    getIssueWriteAccess: issueOps.getIssueWriteAccess,
    updateIssue: issueOps.updateIssue,
    commentOnIssue: issueOps.commentOnIssue,
    listRepoMilestones: issueOps.listRepoMilestones,
    listRepoIssueList: issueOps.listRepoIssueList,
    listIssueComments,
    listRepoPulls,
    listPullRequestReviews,
    createSecretGist,

    // Issue-domain action helpers (exposed via `issue` domain in the
    // automations action registry).
    addIssueComment,
    updateIssueComment,
    setIssueLabels,
    closeIssue,
    reopenIssue,
    assignIssue,
    setIssueTitle,
  };
}

export type GitHubLabel = {
  id?: number;
  node_id?: string;
  url?: string;
  name: string;
  color?: string;
  default?: boolean;
  description?: string | null;
};

/** The fields `updateIssue` may change; anything omitted is left as it is. */
export type GitHubIssueUpdate = GitHubIssuePatch;

export type GitHubMilestone = {
  number: number;
  title: string;
  state?: "open" | "closed";
  due_on?: string | null;
};

export type GitHubUser = {
  id?: number;
  login: string;
  avatar_url?: string;
  html_url?: string;
  type?: string;
};

export type GitHubIssueComment = {
  id: number;
  body: string;
  user?: GitHubUser | null;
  created_at: string;
  updated_at: string;
  html_url?: string;
};

export type GitHubIssue = {
  id?: number;
  number: number;
  title: string;
  body?: string | null;
  state: "open" | "closed";
  state_reason?: string | null;
  user?: GitHubUser | null;
  labels?: Array<string | { name: string }>;
  assignees?: GitHubUser[];
  created_at: string;
  updated_at: string;
  closed_at?: string | null;
  html_url?: string;
  comments?: number;
  /**
   * GitHub returns a `pull_request` sub-object on issue rows when the row is
   * actually a PR. Callers should filter those out when fetching issues.
   */
  pull_request?: unknown;
};

export type GitHubPullRequest = {
  id?: number;
  number: number;
  title: string;
  body?: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  closed_at?: string | null;
  created_at: string;
  updated_at: string;
  user?: GitHubUser | null;
  labels?: Array<string | { name: string }>;
  assignees?: GitHubUser[];
  base?: { ref?: string; sha?: string };
  head?: { ref?: string; sha?: string };
  html_url?: string;
  comments?: number;
};

export type GitHubPullRequestReview = {
  id: number;
  body?: string | null;
  state?: string;
  user?: GitHubUser | null;
  submitted_at?: string | null;
  html_url?: string;
};

export type GithubService = ReturnType<typeof createGithubService>;
