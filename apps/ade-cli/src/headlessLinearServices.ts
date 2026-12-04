import { randomUUID } from "node:crypto";
import { createGithubIssueOps } from "../../desktop/src/main/services/github/githubIssueOps";
import { markExpectedGithubFailure } from "../../desktop/src/main/services/github/githubExpectedFailure";
import { createRepeatedFailureGate } from "../../desktop/src/main/services/logging/repeatedFailure";
import { resolveGithubRepoRef } from "../../desktop/src/main/services/github/githubSshAlias";
import { gitPushError } from "../../desktop/src/main/services/git/gitPushFailure";
import { githubRepoRefFromRemoteUrl } from "../../desktop/src/shared/githubRemote";
import { STEER_NO_LONGER_QUEUED_MESSAGE } from "../../desktop/src/shared/steerOrder";
import { appGrantAllowsCapability, diagnoseGitTransportMissingReason, gateAppCandidates } from "../../desktop/src/shared/github/githubAppGrant";
import { createGithubAccountAppCredential } from "../../desktop/src/main/services/github/githubAccountAppCredential";
import { ACCOUNT_SCOPE_ALL } from "../../desktop/src/shared/accountSettingsScope";
import { GITHUB_CONNECT_MODE_SETTING_KEY } from "../../desktop/src/shared/githubConnectMode";
import { createGithubSessionEnv, readOwnEnvironmentGithubToken } from "../../desktop/src/main/services/github/githubSessionEnv";
import { peekGithubRepoOwnerFromGitConfig, readOriginUrlFromGitConfig } from "../../desktop/src/main/services/github/gitConfigOrigin";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Logger } from "../../desktop/src/main/services/logging/logger";
import type { AdeDb } from "../../desktop/src/main/services/state/kvDb";
import type { createLaneService } from "../../desktop/src/main/services/lanes/laneService";
import type { createOperationService } from "../../desktop/src/main/services/history/operationService";
import type { createProjectConfigService } from "../../desktop/src/main/services/config/projectConfigService";
import type { createConflictService } from "../../desktop/src/main/services/conflicts/conflictService";
import type { createFileService } from "../../desktop/src/main/services/files/fileService";
import type { createPrService } from "../../desktop/src/main/services/prs/prService";
import type { createLinearClient } from "../../desktop/src/main/services/cto/linearClient";
import type { AccountVaultBridge } from "../../desktop/src/main/services/account/accountVaultBridge";
import type { createLinearIssueTracker } from "../../desktop/src/main/services/cto/linearIssueTracker";
import type { createAutomationSecretService } from "../../desktop/src/main/services/automations/automationSecretService";
import type { ComputerUseArtifactBrokerService } from "../../desktop/src/main/services/computerUse/computerUseArtifactBrokerService";
import { resolveSmartLinkPreview } from "../../desktop/src/main/services/chat/smartLinkPreviewService";
import { attachGitHubServiceHealth } from "../../desktop/src/main/services/github/githubStatusPage";
import { readGitTransportStatus, runGitWithGithubAuthFallback, setGitTransportTokenReader } from "../../desktop/src/main/services/git/gitTransportAuth";
import type { SmartLinkPreview } from "../../desktop/src/shared/smartLinks";
import {
  getModelById,
  getRuntimeModelRefForDescriptor,
  resolveModelAlias,
} from "../../desktop/src/shared/modelRegistry";
import { parseGitHubScopeHeaders } from "../../desktop/src/shared/githubScopes";
import {
  readCredentialWithState,
  readCredentialWithStateAsync,
} from "../../desktop/src/main/services/github/credentialReadState";
import type {
  GitHubAuthFailure,
  GitHubAppDeviceAuthPollResult,
  GitHubAppDeviceAuthStartResult,
  GitHubAppUserAuthStatus,
  GitHubCredentialVerification,
  GitHubRemoteStatus,
  GitHubRepoRef,
  GitHubRateLimitState,
  GitHubRepoStarState,
  GitHubRequestBudget,
  GitHubStatus,
  CtoAttentionState,
  CtoNeedsSnapshot,
} from "../../desktop/src/shared/types";
import type {
  GithubService,
  GitHubIssue,
  GitHubIssueComment,
  GitHubLabel,
  GitHubPullRequest,
  GitHubPullRequestReview,
} from "../../desktop/src/main/services/github/githubService";
import {
  fetchAppInstallationStatusForRepo,
  type GitHubRelaySecretReader,
} from "../../desktop/src/main/services/github/githubRelayConfig";
import { createGitHubAppUserAuthService } from "../../desktop/src/main/services/github/githubAppUserAuthService";
import {
  appCredentialFailureEntry,
  resolveStoredAppUserTokenForRelay,
  type AppUserAuthFailure,
} from "../../desktop/src/main/services/github/githubAppUserAuthFailure";
import {
  readGithubRepoStarState,
  requestGithubRawWithCredentialFallback,
  type GithubRawRequestArgs,
} from "../../desktop/src/main/services/github/githubRawRequest";
import {
  configureGithubRequestAccounting,
  recordGithubRequestResponse,
  recordGithubRequestTransportFailure,
  type GithubRequestAccountingContext,
  type GithubRequestTokenSource,
} from "../../desktop/src/main/services/github/githubRequestAccounting";
import { acquireGithubRequestSlot } from "../../desktop/src/main/services/github/githubRequestGate";
import {
  GITHUB_REST_ISSUE_PR_LIST_MAX_PAGES,
  collectGithubRestPages,
} from "../../desktop/src/main/services/github/githubRestPagination";
import {
  classifyGitHubAuthFailure,
  classifyGitHubGraphqlCredentialFailure,
  GitHubRateLimitError,
  githubRateLimitResourceForPath,
  githubRateLimitRetryAtMs,
  readGitHubRateLimitState,
} from "../../desktop/src/main/services/github/githubRateLimit";
import { createBrainLogger } from "./services/runtime/brainLogger";
import { GITHUB_CLI_SIGN_IN_REQUIRED, githubCliCredentialInventory, githubCliLoginEnv, githubCliOnlyFromCache } from "../../desktop/src/main/services/github/githubConnectMode";
import { brainLogPath, resolveMachineAdeDir } from "./services/projects/machineLayout";
import type { AdeRuntimePaths } from "./bootstrap";
import {
  createHeadlessLinearCredentialService,
  type HeadlessLinearCredentialService,
} from "./services/linear/headlessLinearCredentialService";
import { createLinearClient as createLinearClientImpl } from "../../desktop/src/main/services/cto/linearClient";
import { createLinearIssueTracker as createLinearIssueTrackerImpl } from "../../desktop/src/main/services/cto/linearIssueTracker";
import { createFileService as createFileServiceImpl } from "../../desktop/src/main/services/files/fileService";
import { createPrService as createPrServiceImpl } from "../../desktop/src/main/services/prs/prService";
import { uploadHostedPrProofFile } from "../../desktop/src/main/services/prs/prBodyProofStaging";
import { createAutomationSecretService as createAutomationSecretServiceImpl } from "../../desktop/src/main/services/automations/automationSecretService";
import { EncryptedFileCredentialStore } from "./services/credentials/credentialStore";
import { ghConfigDir } from "./services/credentials/ghConfigDir";
import { createExpiringPromiseCache } from "../../desktop/src/shared/expiringPromiseCache";
import { gitCommonDirFor, knownGitCommonDir, runGitRepoCached } from "../../desktop/src/main/services/git/git";
import { invalidateGitRepoCache, isRefAffectingGitCommand } from "../../desktop/src/main/services/git/gitRepoCache";
import { runReapedCommand } from "../../desktop/src/main/services/shared/runReapedCommand";
import { createFailureBackoff } from "../../desktop/src/shared/failureBackoff";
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
} from "../../desktop/src/shared/githubOperationCredential";
import {
  assertGithubRepositoryOwner,
  classifyGitHubRepositoryApiPath,
  createGithubRepositoryRequestFallback,
  GITHUB_OWNER_NOT_FOUND_CODE,
  githubApiErrorMessage,
  githubOwnerNotFoundMessage,
  isGithubRepositorySpecificAccessDenial,
  resolveGithubCreateRepositoryRoute,
} from "../../desktop/src/shared/githubApiPath";
import { codedError } from "../../desktop/src/shared/codedError";
import { markExpected } from "../../desktop/src/shared/expectedError";
import { createGithubConditionalRequestCache } from "../../desktop/src/shared/githubConditionalRequestCache";
import {
  clearGithubCredentialHealth,
  githubBackgroundRequestPauseUntilMs,
  githubCredentialCooldown,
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
} from "../../desktop/src/main/services/github/githubCredentialHealth";
import { listGithubAutolinksOrExplain } from "../../desktop/src/shared/githubAutolinks";
import { createGithubPatAccountSync } from "../../desktop/src/main/services/github/githubPatAccountSync";
import { createGithubGhAccountSync, readGithubAccountCredentialState } from "../../desktop/src/main/services/github/githubGhAccountSync";
import { BRAND } from "../../desktop/src/shared/brand";

type HeadlessGitHubStatus = GitHubStatus;
export type HeadlessGitHubService = GithubService;

type HeadlessAgentChatSession = {
  id: string;
  sessionId: string;
  laneId: string;
  provider: "codex";
  model: string;
  modelId: string;
  title: string | null;
  status: "idle" | "ended";
  startedAt: string;
  endedAt: string | null;
  createdAt: string;
  lastActivityAt: string;
  lastOutputPreview: string | null;
  summary: string | null;
  identityKey?: string;
  reasoningEffort?: string | null;
  permissionMode?: string;
};

type HeadlessTranscriptEntry = {
  role: "user" | "assistant";
  text: string;
  timestamp: string;
};

type HeadlessAgentChatMessageKind =
  | "auto"
  | "queue"
  | "wake"
  | "interrupt-replace";

type HeadlessAgentChatMessageArgs = {
  sessionId: string;
  text: string;
  kind?: HeadlessAgentChatMessageKind;
};

type HeadlessLinearDeps = {
  projectRoot: string;
  adeDir: string;
  paths: AdeRuntimePaths;
  projectId: string;
  db: AdeDb;
  logger: Logger;
  projectConfigService: ReturnType<typeof createProjectConfigService>;
  laneService: ReturnType<typeof createLaneService>;
  operationService: ReturnType<typeof createOperationService>;
  conflictService: ReturnType<typeof createConflictService>;
  openExternal?: (url: string) => Promise<void>;
  onGitHubStatusChanged?: (status: HeadlessGitHubStatus) => void;
  getAccountAccessToken?: (options?: { forceRefresh?: boolean }) => Promise<string | null>;
  getAccountVault?: () => AccountVaultBridge | null | undefined;
  getAccountUserId?: () => string | null;
  getAccountSetting?: (scope: string, key: string) => unknown;
  /** The account directory address, for the account's GitHub App sign-in. */
  getAccountDirectoryBaseUrl?: () => string | null;
  getDeviceId?: () => string | null;
  refreshDefaultBranchAfterMerge?: (baseBranch: string) => Promise<void>;
  /** A PR entered or left the hot-refresh set; wakes the PR poller, as desktop main does. */
  onPrHotRefreshChanged?: () => void;
};

type HeadlessLinearServices = {
  githubService: HeadlessGitHubService;
  linearCredentialService: HeadlessLinearCredentialService;
  linearClient: ReturnType<typeof createLinearClient>;
  linearIssueTracker: ReturnType<typeof createLinearIssueTracker>;
  fileService: ReturnType<typeof createFileService>;
  prService: ReturnType<typeof createPrService>;
  agentChatService: {
    resolveSmartLinkPreview: (args: { url: string }) => Promise<SmartLinkPreview | null>;
    listSessions: () => Promise<HeadlessAgentChatSession[]>;
    getSessionSummary: (
      sessionId: string,
    ) => Promise<Record<string, unknown> | null>;
    /** Mirrors the desktop chat service so `cto_state.getAttention` resolves headlessly. */
    getCtoAttention: () => Promise<CtoAttentionState>;
    /** Mirrors the desktop chat service so `cto_state.getNeeds` resolves headlessly. */
    getCtoNeeds: () => Promise<CtoNeedsSnapshot>;
    getChatTranscript: (args: {
      sessionId: string;
      limit?: number;
      maxChars?: number;
    }) => Promise<{
      sessionId: string;
      entries: Array<{
        role: "user" | "assistant";
        text: string;
        timestamp: string;
      }>;
      truncated: boolean;
      totalEntries: number;
    }>;
    getChatTranscriptPage: (args: {
      sessionId: string;
      beforeOffset?: number;
      limit?: number;
      maxChars?: number;
      signal?: AbortSignal;
    }) => Promise<{
      sessionId: string;
      entries: Array<{
        role: "user" | "assistant";
        text: string;
        timestamp: string;
      }>;
      truncated: boolean;
      totalEntries: number;
      nextCursor: number | null;
      cursorKind: "index";
    }>;
    createSession: (args: {
      laneId: string;
      title?: string;
    }) => Promise<HeadlessAgentChatSession>;
    updateSession: (args: {
      sessionId: string;
      title?: string | null;
    }) => Promise<HeadlessAgentChatSession>;
    sendMessage: (args: { sessionId: string; text: string }) => Promise<void>;
    messageSession: (args: HeadlessAgentChatMessageArgs) => Promise<{
      sessionId: string;
      kind: HeadlessAgentChatMessageKind;
      routedAction: "sendMessage" | "steer" | "interrupt-replace";
      statusBefore: HeadlessAgentChatSession["status"];
      awaitingInputBefore: false;
      delivery: "sent" | "delivered" | "queued";
      steerId?: string;
      queued?: boolean;
    }>;
    steer: (args: { sessionId: string; text: string }) => Promise<{
      steerId: string;
      queued: boolean;
      reason?: "queue_full";
    }>;
    interrupt: (args: { sessionId: string }) => Promise<void>;
    /**
     * Mirrors the desktop chat service so the CTO operator tools
     * (`cancelSteer`) and the `chat.cancelSteer` sync command resolve
     * headlessly instead of throwing "not a function".
     */
    cancelSteer: (args: {
      sessionId: string;
      steerId: string;
      requireQueued?: boolean;
    }) => Promise<void>;
    /** Headless runs spawn no sub-agents; kept so `chat.listSubagents` answers. */
    listSubagents: (args: { sessionId: string }) => Promise<never[]>;
    /** Headless runs never raise approval requests; kept so callers get a real error. */
    approveToolUse: (args: {
      sessionId: string;
      itemId: string;
      decision: "accept" | "accept_for_session" | "decline" | "cancel";
      responseText?: string | null;
    }) => Promise<void>;
    resumeSession: (args: {
      sessionId: string;
    }) => Promise<HeadlessAgentChatSession>;
    dispose: (args: { sessionId: string }) => Promise<void>;
    ensureIdentitySession: (args: {
      identityKey: string;
      laneId: string;
      modelId?: string | null;
      reasoningEffort?: string | null;
      reuseExisting?: boolean;
      permissionMode?: string;
    }) => Promise<HeadlessAgentChatSession>;
    setComputerUseArtifactBrokerService: (
      svc: ComputerUseArtifactBrokerService,
    ) => void;
  };
  dispose: () => void;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type HeadlessGitHubTokenLookup = {
  token: string | null;
  source: HeadlessGitHubStatus["authSource"];
  patTokenStored: boolean;
  ghCliPath: string | null;
  ghAuthError: string | null;
};

type HeadlessGitHubTokenCandidate = HeadlessGitHubTokenLookup & GithubCredentialCandidate & {
  token: string;
};

type HeadlessGitHubCredentialInventory = {
  candidates: HeadlessGitHubTokenCandidate[];
  availableSources: Set<HeadlessGitHubTokenCandidate["source"]>;
  failures: Array<{
    source: Exclude<HeadlessGitHubStatus["authSource"], "none">;
    authFailure: GitHubAuthFailure;
    rateLimit: GitHubRateLimitState | null;
  }>;
  appTokenStored: boolean;
  patTokenStored: boolean;
  ghCliPath: string | null;
  ghAuthError: string | null;
  /** Whether the credential file was readable on the read that built this. */
  credentialStoreUnreadable: boolean;
};

class HeadlessGithubCredentialAttemptError extends Error {
  constructor(
    message: string,
    readonly authFailure: GitHubAuthFailure,
    readonly rateLimit: GitHubRateLimitState | null,
    /** The HTTP status of a REST failure, when there was one. */
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "HeadlessGithubCredentialAttemptError";
    // The same answers the desktop's transport marks: a refused token, a
    // repository it cannot see, a rate limit, GitHub's own outage.
    markExpectedGithubFailure(this, authFailure);
  }
}

class HeadlessGitHubTokenValidationError extends Error {
  constructor(
    message: string,
    readonly authFailure: GitHubAuthFailure,
    readonly rateLimit: GitHubRateLimitState | null,
  ) {
    super(message);
    this.name = "HeadlessGitHubTokenValidationError";
  }
}

/**
 * gh's file-based credential store. The launchd brain has a minimal PATH (no
 * Homebrew) and spawning bare "gh" fails silently, which left every headless
 * GitHub call reporting "auth missing" while the desktop worked — reading
 * hosts.yml directly is the only auth path that is reliable headless.
 * Handles both layouts: host-level `oauth_token:` and the newer nested
 * `users:<login>:oauth_token:`.
 */
function readGhHostsFileToken(): string | null {
  try {
    const raw = fs.readFileSync(path.join(ghConfigDir(), "hosts.yml"), "utf8");
    let inGithubHost = false;
    for (const line of raw.split(/\r?\n/)) {
      if (/^\S/.test(line)) {
        inGithubHost = /^github\.com\s*:/.test(line.trim());
        continue;
      }
      if (!inGithubHost) continue;
      const match = line.match(/^\s+oauth_token\s*:\s*(\S+)\s*$/);
      if (match) {
        const token = match[1].replace(/^["']|["']$/g, "").trim();
        if (token) return token;
      }
    }
  } catch {
    // No hosts.yml (keychain-stored creds or gh absent) — fall through.
  }
  return null;
}

async function readGhHostsFileTokenAsync(): Promise<string | null> {
  try {
    const raw = await fs.promises.readFile(path.join(ghConfigDir(), "hosts.yml"), "utf8");
    let inGithubHost = false;
    for (const line of raw.split(/\r?\n/)) {
      if (/^\S/.test(line)) {
        inGithubHost = /^github\.com\s*:/.test(line.trim());
        continue;
      }
      if (!inGithubHost) continue;
      const match = line.match(/^\s+oauth_token\s*:\s*(\S+)\s*$/);
      if (match) {
        const token = match[1].replace(/^["']|["']$/g, "").trim();
        if (token) return token;
      }
    }
  } catch {
    // No hosts.yml (keychain-stored creds or gh absent) — fall through.
  }
  return null;
}

function resolveGhCliPath(): string {
  const candidates = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  return "gh";
}

async function resolveGhCliPathAsync(): Promise<string> {
  const candidates = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
  for (const candidate of candidates) {
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try next
    }
  }
  return "gh";
}

function runCommandAsync(
  executable: string,
  args: string[],
  options: { cwd?: string; timeoutMs: number; maxBuffer?: number; env?: NodeJS.ProcessEnv },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  // Reaped: `gh` leaves its keychain helper behind when the keychain hangs.
  // On Windows this runs off the event loop; `gh auth token` runs here (at most
  // every 30 s), and a spawn on the loop blocked it ~120 ms each time.
  return runReapedCommand(executable, args, {
    cwd: options.cwd,
    env: options.env,
    timeoutMs: options.timeoutMs,
    maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
  }).then(({ exitCode, stdout, stderr, error }) => ({
    exitCode: error ? 1 : exitCode ?? 1,
    stdout,
    stderr: stderr || (error ? error.message : ""),
  }));
}

/**
 * `gh auth token` that keeps failing is a sign-in problem, not a blip: with a
 * locked keychain every attempt opens another password dialog and leaves
 * another stuck helper. Failures back off from 30 s to 15 min and return the
 * last failure meanwhile. Signing in or out of gh (a `hosts.yml` rewrite) or a
 * forced status refresh clears the wait.
 */
const ghAuthFailureBackoff = createFailureBackoff({ baseMs: 30_000, maxMs: 15 * 60_000 });
let lastGhAuthFailure: GhAuthTokenResult | null = null;
let lastGhAuthResult: { result: GhAuthTokenResult; at: number } | null = null;
let ghAuthBackoffSignature: string | null = null;

/** A changed hosts.yml (a gh sign-in or sign-out) ends the wait. */
function noteGhHostsSignature(signature: string): void {
  if (signature === ghAuthBackoffSignature) return;
  ghAuthBackoffSignature = signature;
  ghAuthFailureBackoff.reset();
  lastGhAuthResult = null;
}

function noteGhAuthResult(result: GhAuthTokenResult): GhAuthTokenResult {
  lastGhAuthResult = { result, at: Date.now() };
  if (result.token) {
    ghAuthFailureBackoff.reset();
    lastGhAuthFailure = null;
  } else {
    ghAuthFailureBackoff.recordFailure();
    lastGhAuthFailure = result;
  }
  return result;
}

function ghAuthToken(): Pick<HeadlessGitHubTokenLookup, "token" | "ghCliPath" | "ghAuthError"> {
  if (process.env.ADE_DISABLE_GH_AUTH_FALLBACK === "1") {
    return { token: null, ghCliPath: null, ghAuthError: null };
  }
  const hostsToken = readGhHostsFileToken();
  if (hostsToken) {
    return { token: hostsToken, ghCliPath: null, ghAuthError: null };
  }
  noteGhHostsSignature(readGhHostsFileSignatureSync());
  if (lastGhAuthFailure && !ghAuthFailureBackoff.canAttempt()) return lastGhAuthFailure;
  // spawnSync cannot reap a helper gh leaves behind (see runReapedCommand), so
  // a recent answer from the async lookup is reused instead of asking again.
  if (lastGhAuthResult && Date.now() - lastGhAuthResult.at < GITHUB_CREDENTIAL_CACHE_TTL_MS) {
    return lastGhAuthResult.result;
  }
  const ghCliPath = resolveGhCliPath();
  try {
    // Always github.com: without --hostname, gh picks GH_HOST, so a person
    // signed in to a GitHub Enterprise host would hand ADE that host's token.
    const result = spawnSync(ghCliPath, ["auth", "token", "--hostname", "github.com"], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
      env: githubCliLoginEnv(),
    });
    const token = result.status === 0 ? (result.stdout?.trim() ?? "") : "";
    if (token.length > 0) {
      return noteGhAuthResult({ token, ghCliPath, ghAuthError: null });
    }
    const stderr = typeof result.stderr === "string" ? result.stderr.trim() : "";
    return noteGhAuthResult({
      token: null,
      ghCliPath,
      ghAuthError: stderr || "GitHub CLI is installed, but `gh auth token` did not return a token.",
    });
  } catch (error) {
    return noteGhAuthResult({
      token: null,
      ghCliPath: null,
      ghAuthError: error instanceof Error ? error.message : String(error),
    });
  }
}

type GhAuthTokenResult = Pick<HeadlessGitHubTokenLookup, "token" | "ghCliPath" | "ghAuthError">;

/**
 * One `gh` lookup per {@link GITHUB_CREDENTIAL_CACHE_TTL_MS} for the whole
 * brain, shared by every project's GitHub service. The TTL starts when a
 * lookup begins.
 *
 * Every GitHub request, status read and background-pause check builds a
 * credential inventory, and each build asked `gh auth token` again. With the
 * token in the macOS keychain that is a `gh` process plus a `security` process
 * (about 55 ms of CPU) roughly every 1.5 s on an idle brain. The cache is keyed
 * on `hosts.yml` as well, which `gh auth login` and `gh auth logout` rewrite,
 * so signing in or out of `gh` takes effect on the next read, not after the TTL.
 */
async function readGhHostsFileSignatureAsync(): Promise<string> {
  try {
    const stat = await fs.promises.stat(path.join(ghConfigDir(), "hosts.yml"));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

function readGhHostsFileSignatureSync(): string {
  try {
    const stat = fs.statSync(path.join(ghConfigDir(), "hosts.yml"));
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return "missing";
  }
}

/** Drops the shared `gh` lookup, for a forced GitHub status refresh. */
function clearGhAuthTokenCache(): void {
  ghAuthTokenCache.clear();
  ghAuthFailureBackoff.reset();
  lastGhAuthResult = null;
}

async function ghAuthTokenAsync(): Promise<GhAuthTokenResult> {
  if (process.env.ADE_DISABLE_GH_AUTH_FALLBACK === "1") {
    return { token: null, ghCliPath: null, ghAuthError: null };
  }
  const signature = await readGhHostsFileSignatureAsync();
  noteGhHostsSignature(signature);
  return await ghAuthTokenCache.read(signature);
}

async function readGhAuthTokenUncachedAsync(): Promise<GhAuthTokenResult> {
  const hostsToken = await readGhHostsFileTokenAsync();
  if (hostsToken) {
    return { token: hostsToken, ghCliPath: null, ghAuthError: null };
  }
  if (lastGhAuthFailure && !ghAuthFailureBackoff.canAttempt()) return lastGhAuthFailure;
  const ghCliPath = await resolveGhCliPathAsync();
  // Always github.com: without --hostname, gh picks GH_HOST, so a person
  // signed in to a GitHub Enterprise host would hand ADE that host's token.
  const result = await runCommandAsync(ghCliPath, ["auth", "token", "--hostname", "github.com"], {
    timeoutMs: 5_000,
    maxBuffer: 64 * 1024,
    env: githubCliLoginEnv(),
  });
  const token = result.exitCode === 0 ? result.stdout.trim() : "";
  if (token) return noteGhAuthResult({ token, ghCliPath, ghAuthError: null });
  return noteGhAuthResult({
    token: null,
    ghCliPath,
    ghAuthError: result.stderr.trim()
      || "GitHub CLI is installed, but `gh auth token` did not return a token.",
  });
}

const ghAuthTokenCache = createExpiringPromiseCache<GhAuthTokenResult>({
  ttlMs: GITHUB_CREDENTIAL_CACHE_TTL_MS,
  build: readGhAuthTokenUncachedAsync,
});

/**
 * The origin URL from the repo-scoped git cache. Users and other processes edit
 * remotes outside ADE, so the answer is keyed by the repository's config file
 * as it is now: an edit rewrites that file and the next read runs git. Then it
 * can use the long window, and the GitHub relay poll (every 30 s) stops starting
 * `git remote get-url` each time. Without a readable config file it keeps the
 * short window.
 */
async function readGitOriginAsync(projectRoot: string, logger?: Pick<Logger, "warn">): Promise<string | null> {
  return (await readGitOriginStateAsync(projectRoot, logger)).url;
}

/**
 * The origin git last named for each project folder. A git that failed or
 * timed out says nothing about the remote, so this stands until git answers
 * again.
 */
const lastKnownOriginByRepo = new Map<string, string>();
const LAST_KNOWN_ORIGINS_MAX = 64;
const originReadFailureWarned = new Set<string>();

/**
 * Where the origin URL came from:
 * - `known`: git answered (with an origin, or saying there is none), or it
 *   could not and the config file or the last answer named a GitHub URL.
 * - not `known`: git could not answer and neither names one; `url` is then
 *   whatever the config file says (an `insteadOf` alias, say), or null.
 */
type GitOriginRead = { url: string | null; known: boolean };

/** Git answered "no origin" (rather than failing): the repository really has none. */
function gitSaysNoOrigin(result: { exitCode: number; stderr: string; timedOut?: boolean }): boolean {
  return !result.timedOut && /no such remote|not a git repository/i.test(result.stderr);
}

/**
 * 1. `git remote get-url origin`, through the repo-scoped git cache (keyed on
 *    the config file, so a status read does not start git each time). Git's
 *    answer is the authority: it applies `url.*.insteadOf` rules, includes and
 *    the user's global config, which the config file alone cannot show (a
 *    rule mapping `upstream/` to `my-fork/` makes git use the fork).
 * 2. When git cannot answer (a timeout on a loaded machine, any failure other
 *    than "no such remote"): the GitHub URL the config file names, then the
 *    last origin git named for the project, then "unknown". A timeout never
 *    turns into "no repository".
 */
async function readGitOriginStateAsync(projectRoot: string, logger?: Pick<Logger, "warn">): Promise<GitOriginRead> {
  // The project's own folder, not its common git dir: finding that can start
  // git, which is what may be timing out.
  const repoKey = path.resolve(projectRoot);
  const configKey = await repoConfigFileKey(projectRoot);
  const result = await runGitRepoCached(
    ["remote", "get-url", "origin"],
    { cwd: projectRoot, timeoutMs: 2_000, maxOutputBytes: 64 * 1024 },
    // The folder is in the key: linked worktrees share the common git dir, and
    // with `extensions.worktreeConfig` each can name its own origin.
    configKey
      ? { key: `remote-url:origin:${repoKey}:${configKey}`, cacheClass: "stable" }
      : { key: `remote-url:origin:${repoKey}`, cacheClass: "volatile" },
  );
  if (result.exitCode === 0 || gitSaysNoOrigin(result)) {
    const remote = result.exitCode === 0 ? result.stdout.trim() : "";
    if (remote) {
      lastKnownOriginByRepo.delete(repoKey);
      lastKnownOriginByRepo.set(repoKey, remote);
      if (lastKnownOriginByRepo.size > LAST_KNOWN_ORIGINS_MAX) {
        lastKnownOriginByRepo.delete(lastKnownOriginByRepo.keys().next().value!);
      }
    } else {
      lastKnownOriginByRepo.delete(repoKey);
    }
    originReadFailureWarned.delete(repoKey);
    return { url: remote || null, known: true };
  }
  const configUrl = readOriginUrlFromGitConfig(projectRoot);
  const fromConfig = configUrl && githubRepoRefFromRemoteUrl(configUrl) ? configUrl : null;
  const kept = fromConfig ?? lastKnownOriginByRepo.get(repoKey) ?? null;
  if (!originReadFailureWarned.has(repoKey)) {
    originReadFailureWarned.add(repoKey);
    // No path or URL: only what happened to git.
    logger?.warn("github.origin_read_failed", {
      exitCode: result.exitCode,
      timedOut: result.timedOut === true,
      kept: fromConfig ? "config" : kept ? "last_known" : "none",
    });
  }
  return kept ? { url: kept, known: true } : { url: configUrl, known: false };
}

async function repoConfigFileKey(projectRoot: string): Promise<string | null> {
  const commonGitDir = await gitCommonDirFor(projectRoot);
  if (!commonGitDir) return null;
  try {
    const stat = await fs.promises.stat(path.join(commonGitDir, "config"), { bigint: true });
    return `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch {
    return null;
  }
}

async function runGitHeadlessAsync(
  projectRoot: string,
  args: string[],
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const result = await runCommandAsync("git", args, {
    cwd: projectRoot,
    timeoutMs,
  });
  if (isRefAffectingGitCommand(args)) {
    // Headless Git bypasses runGit, so it must perform the same invalidation.
    // Invalidate on failures too: Git may have partially changed config/remotes.
    invalidateGitRepoCache(knownGitCommonDir(projectRoot));
  }
  return result;
}

function repoIdentityFromGitHubResponse(
  data: Record<string, unknown>,
  fallbackOwner: string,
  fallbackName: string,
): { owner: string; name: string; fullName: string } {
  const fullName = asString(data.full_name).trim();
  const fullNameParts = fullName.split("/");
  const repoFromFullName =
    fullNameParts.length >= 2
      ? { owner: fullNameParts[0]!.trim(), name: fullNameParts[1]!.trim() }
      : null;
  const repoFromUrl =
    githubRepoRefFromRemoteUrl(asString(data.clone_url)) ??
    githubRepoRefFromRemoteUrl(asString(data.html_url)) ??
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

async function detectGitHubRepoAsync(
  projectRoot: string,
): Promise<{ owner: string; name: string } | null> {
  return await resolveGithubRepoRef(await readGitOriginAsync(projectRoot) ?? "");
}

function parseNextGitHubLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
    if (match?.[2] === "next") return match[1] ?? null;
  }
  return null;
}

const GITHUB_API_TIMEOUT_MS = 20_000;
const GITHUB_API_BODY_TIMEOUT_MS = 30_000;

function githubTimeoutError(phase: "request" | "response body"): Error {
  return new Error(
    `GitHub API ${phase} timed out. Check network access on this machine.`,
  );
}

/**
 * Bound the body read on the same controller that owns the stream.
 *
 * The header timer is cleared the moment headers arrive, so without this a
 * response whose body stalls mid-stream never settles: the caller's
 * transport-failure record never runs, and the poller tick that awaited it
 * never completes either. The desktop owner has always bounded this phase; the
 * two owners have to agree, because the daemon is the one that actually polls
 * in a packaged build.
 */
function boundGitHubResponseBody(
  response: Response,
  controller: AbortController,
  release: () => void,
): Response {
  const readText = response.text.bind(response);
  let bodyTimedOut = false;
  Object.defineProperty(response, "text", {
    configurable: true,
    value: async (): Promise<string> => {
      const timer = setTimeout(() => {
        bodyTimedOut = true;
        controller.abort();
      }, GITHUB_API_BODY_TIMEOUT_MS);
      try {
        return await readText();
      } catch (error) {
        if (bodyTimedOut) throw githubTimeoutError("response body");
        throw error;
      } finally {
        clearTimeout(timer);
        release();
      }
    },
  });
  return response;
}

/**
 * Attribution for a request made with a resolved credential lookup. Mirrors the
 * desktop twin: `none` is not a token source, so it is counted as `unknown`
 * rather than inventing a sixth bucket.
 */
function accountingTokenSource(
  source: HeadlessGitHubStatus["authSource"],
): GithubRequestTokenSource {
  return source === "none" ? "unknown" : source;
}

/**
 * The machine-scoped sink the daemon's GitHub request accounting writes to.
 *
 * `createHeadlessGitHubService` is handed a project logger — and in the
 * multi-project RPC server, a no-op one — but a GitHub quota is a fact about
 * this computer's credentials, so the summary belongs in `brain.jsonl` next to
 * the rest of the machine's operational record. Opened lazily and only once,
 * mirroring how the daemon builds it in `cli.ts`.
 */
let sharedBrainRequestAccountingLogger: Logger | null = null;

function getBrainRequestAccountingLogger(): Logger {
  if (!sharedBrainRequestAccountingLogger) {
    sharedBrainRequestAccountingLogger = createBrainLogger(
      brainLogPath(),
    );
  }
  return sharedBrainRequestAccountingLogger;
}

/**
 * The daemon's single choke point for GitHub HTTP, and therefore where its half
 * of the two-owner request accounting lives. The desktop twin is
 * `fetchGitHub` in `githubService.ts`; both must record or a packaged,
 * runtime-bound install reports nothing.
 */
async function fetchGitHub(
  input: string | URL,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
  accounting?: GithubRequestAccountingContext,
): Promise<Response> {
  // Waiting for a slot happens before the timeout starts: the timeout is for
  // GitHub's answer, not for ADE's own queue.
  const releaseSlot = await acquireGithubRequestSlot(init.signal);
  const controller = new AbortController();
  const upstreamSignal = init.signal;
  const abortFromUpstream = (): void => controller.abort(upstreamSignal?.reason);
  if (upstreamSignal?.aborted) abortFromUpstream();
  else upstreamSignal?.addEventListener("abort", abortFromUpstream, { once: true });
  const release = (): void => {
    upstreamSignal?.removeEventListener("abort", abortFromUpstream);
  };
  const timer = setTimeout(() => controller.abort(), GITHUB_API_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(input, { ...init, signal: controller.signal });
    recordGithubRequestResponse({
      url: input,
      context: accounting,
      status: response.status,
      headers: response.headers,
    });
  } catch (error) {
    release();
    recordGithubRequestTransportFailure({ url: input, context: accounting });
    if (error instanceof Error && error.name === "AbortError") {
      throw githubTimeoutError("request");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    releaseSlot();
  }
  // `release` now runs when the body settles, not here — the upstream abort has
  // to stay wired through the body phase for it to be cancellable at all.
  return boundGitHubResponseBody(response, controller, release);
}

export function createHeadlessGitHubService(
  projectRoot: string,
  logger: Logger,
  options: {
    onStatusChanged?: (status: HeadlessGitHubStatus) => void;
    githubRelaySecretReader?: GitHubRelaySecretReader | null;
    getAccountAccessToken?: ((options?: { forceRefresh?: boolean }) => Promise<string | null>) | null;
    ghAuthTokenProvider?: (() => Pick<
      HeadlessGitHubTokenLookup,
      "token" | "ghCliPath" | "ghAuthError"
    >) | null;
    fetchImpl?: typeof fetch;
    /** For a pasted token to follow the owner's ADE account to their other machines. */
    getAccountVault?: () => AccountVaultBridge | null | undefined;
    getAccountUserId?: () => string | null;
    getAccountSetting?: (scope: string, key: string) => unknown;
    /**
     * The account directory address. With the account token and user id, it
     * turns on the account's GitHub App sign-in (`account_app`).
     */
    getAccountDirectoryBaseUrl?: (() => string | null | undefined) | null;
  } = {},
): HeadlessGitHubService {
  const cliOnly = options.getAccountSetting
    ? () => options.getAccountSetting?.(ACCOUNT_SCOPE_ALL, GITHUB_CONNECT_MODE_SETTING_KEY) === "cli_only"
    : githubCliOnlyFromCache(resolveMachineAdeDir(), options.getAccountUserId);
  configureGithubRequestAccounting(getBrainRequestAccountingLogger);
  const requestGitHub = (
    input: string | URL,
    init: RequestInit,
    accounting?: GithubRequestAccountingContext,
  ): Promise<Response> => fetchGitHub(input, init, options.fetchImpl, accounting);
  const credentialStore = new EncryptedFileCredentialStore();
  const appUserAuth = createGitHubAppUserAuthService({
    credentialStore,
    logger,
    // Device-flow exchanges and the App credential's own `/user` validation all
    // spend the GitHub App's quota, so they are attributed to it. The component
    // tag still separates the `oauth` legs from the `user` probe.
    fetchImpl: (input, init) => requestGitHub(input, init ?? {}, { tokenSource: "app" }),
    userAgent: "ade-cli",
  });
  // --- account_app: the ADE account's GitHub App sign-in (see githubAccountAppCredential.ts).
  let lastAccountAppToken: string | null = null;
  const accountApp = createGithubAccountAppCredential({
    credentialStore,
    logger,
    appUserAuth,
    clientKind: "cli",
    getAccountAccessToken: options.getAccountAccessToken,
    getAccountUserId: options.getAccountUserId,
    getAccountDirectoryBaseUrl: options.getAccountDirectoryBaseUrl,
    fetchImpl: options.fetchImpl,
    onChanged: () => {
      const previous = lastAccountAppToken;
      lastAccountAppToken = accountApp.lastToken();
      if (previous) clearGithubCredentialHealth(previous);
      if (lastAccountAppToken && lastAccountAppToken !== previous) clearGithubCredentialHealth(lastAccountAppToken);
      credentialRevision += 1;
      invalidateStatusCache();
    },
  });
  // --- end account_app
  const tokenKey = "github.token.v1";
  let cachedStatus: Awaited<
    ReturnType<HeadlessGitHubService["getStatus"]>
  > | null = null;
  let cachedAt = 0;
  let cachedStatusBinding: string | null = null;
  let tokenOverride: string | null = null;
  let tokenDecryptionFailed = false;
  // An undecryptable store returns an EMPTY view instead of throwing, so without
  // this a remote runtime reports a corrupted store as "GitHub was never
  // connected" — identical to a fresh install. See GitHubStatus.credentialStoreUnreadable.
  let credentialStoreUnreadable = false;
  /** Bumped whenever a stored GitHub credential is written or cleared. */
  let credentialRevision = 0;
  let statusLookupGeneration = 0;
  let statusLookupInFlight: {
    generation: number;
    binding: string;
    promise: Promise<HeadlessGitHubStatus>;
  } | null = null;
  let forcedStatusLookupInFlight: {
    generation: number;
    promise: Promise<HeadlessGitHubStatus>;
  } | null = null;

  type AppCredentialLookup = {
    token: string | null;
    failure: AppUserAuthFailure | null;
    status: GitHubAppUserAuthStatus;
  };
  /**
   * The App credential is resolved at most once per TTL window, matching the
   * desktop service's inventory cache.
   *
   * Every status read, PR call and relay poll builds an inventory, and building
   * one asks for a GitHub App token — which on a stale access token is a refresh
   * POST. The headless twin had no such window, which is why the brain, not the
   * desktop app, drove most of the refresh traffic. Only the App lookup is
   * cached here: the PAT read stays live, and the `gh` lookup has its own
   * process-wide cache keyed on `hosts.yml` (see `ghAuthTokenAsync`), so
   * signing out of `gh` still demotes the write credential on the next read.
   */
  const appCredentialCache = createExpiringPromiseCache<AppCredentialLookup>({
    ttlMs: GITHUB_CREDENTIAL_CACHE_TTL_MS,
    build: buildAppCredentialAsync,
  });

  /** Forgets the cached status only; this machine's own gh lookup stays cached. */
  const resetStatusCache = (): void => {
    cachedStatus = null;
    cachedAt = 0;
    cachedStatusBinding = null;
    statusLookupGeneration += 1;
  };

  const invalidateStatusCache = (): void => {
    resetStatusCache();
    // A re-authorization or a sign-out just replaced the App credential this
    // cache holds, so it cannot outlive the status it fed.
    appCredentialCache.clear();
    clearGhAuthTokenCache();
  };

  const noteCredentialStoreReadState = (unreadable: boolean): boolean => {
    credentialStoreUnreadable = unreadable;
    return credentialStoreUnreadable;
  };

  const readStoredPatToken = (): string | null => {
    if (tokenOverride != null) return tokenOverride;
    const read = readCredentialWithState(credentialStore, tokenKey);
    tokenDecryptionFailed = noteCredentialStoreReadState(read.unreadable);
    return read.value;
  };

  const readToken = (): HeadlessGitHubTokenLookup => {
    const patToken = cliOnly() ? null : readStoredPatToken();
    const patTokenStored = Boolean(patToken);
    let ghFallback: HeadlessGitHubTokenLookup = {
      token: null,
      source: "none",
      patTokenStored,
      ghCliPath: null,
      ghAuthError: null,
    };
    return selectGithubOperationCredential<HeadlessGitHubTokenLookup>({
      environment: () => {
        if (cliOnly()) return null;
        const token = readOwnEnvironmentGithubToken();
        return token
          ? { token, source: "environment", patTokenStored, ghCliPath: null, ghAuthError: null }
          : null;
      },
      app: () => null,
      gh: () => {
        const gh = options.ghAuthTokenProvider?.() ?? ghAuthToken();
        ghFallback = { ...gh, source: "none", patTokenStored };
        return gh.token ? { ...gh, source: "gh", patTokenStored } : null;
      },
      pat: () => patToken
        ? { ...ghFallback, token: patToken, source: "pat", patTokenStored }
        : null,
      // A write with no repository owner cannot check the App installation,
      // so the account's App sign-in never serves this ownerless pick.
      account_app: () => null,
      account_gh: () => {
        const token = ghAccountSync.readAccountToken();
        return token
          ? { ...ghFallback, token, source: "account_gh", patTokenStored }
          : null;
      },
    }, "write") ?? ghFallback;
  };

  const readStoredPatTokenAsync = async (): Promise<string | null> => {
    if (tokenOverride != null) return tokenOverride;
    const read = await readCredentialWithStateAsync(credentialStore, tokenKey);
    tokenDecryptionFailed = noteCredentialStoreReadState(read.unreadable);
    return read.value;
  };

  // A hoisted declaration, so the cache that names it can be declared next to
  // the invalidator that owns it rather than after every function it calls.
  async function buildAppCredentialAsync(): Promise<AppCredentialLookup> {
    const status = appUserAuth.getAuthStatus();
    const resolved = await resolveStoredAppUserTokenForRelay({
      status,
      appUserAuth,
      logger,
      event: "github.app_user_token_unavailable",
    });
    return { ...resolved, status };
  }

  const readAppCredentialAsync = async (): Promise<AppCredentialLookup> =>
    await appCredentialCache.read();

  const readCredentialInventoryAsync = async (): Promise<HeadlessGitHubCredentialInventory> => {
    if (cliOnly()) {
      const gh = await (options.ghAuthTokenProvider?.() ?? ghAuthTokenAsync());
      ghAccountSync.noteLocalGhToken(gh.token);
      return githubCliCredentialInventory(gh, ghAccountSync.readAccountToken());
    }
    const patToken = await readStoredPatTokenAsync();
    const patTokenStored = Boolean(patToken);
    // Snapshotted next to `patTokenStored`, because the read that just ran is
    // the one this verdict belongs to. `credentialStoreUnreadable` is shared
    // mutable state: another caller reading the same store during the awaits
    // below would otherwise hand this inventory somebody else's outcome.
    const storeUnreadableForThisRead = credentialStoreUnreadable;
    const environmentToken = readOwnEnvironmentGithubToken();
    const [appResult, gh, accountAppToken] = await Promise.all([
      readAppCredentialAsync(),
      Promise.resolve(options.ghAuthTokenProvider?.() ?? ghAuthTokenAsync()),
      accountApp.readToken(),
    ]);
    lastAccountAppToken = accountAppToken;
    const appStatus = appResult.status;
    const appToken = appResult.token;
    // A different gh token than last time (a sign-in, sign-out or switch) is
    // reconciled with the account now; the same token costs nothing.
    ghAccountSync.noteLocalGhToken(gh.token);
    const accountGhToken = ghAccountSync.readAccountToken();
    const candidates: HeadlessGitHubTokenCandidate[] = [];
    if (environmentToken) {
      candidates.push({
        token: environmentToken,
        source: "environment",
        patTokenStored,
        ghCliPath: null,
        ghAuthError: null,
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
        token: gh.token,
        source: "gh",
        patTokenStored,
        ghCliPath: gh.ghCliPath,
        ghAuthError: gh.ghAuthError,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    if (patToken) {
      candidates.push({
        token: patToken,
        source: "pat",
        patTokenStored,
        ghCliPath: gh.ghCliPath,
        ghAuthError: gh.ghAuthError,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    if (accountAppToken) {
      candidates.push({
        token: accountAppToken,
        source: "account_app",
        patTokenStored,
        ghCliPath: gh.ghCliPath,
        ghAuthError: gh.ghAuthError,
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
        ghCliPath: gh.ghCliPath,
        ghAuthError: gh.ghAuthError,
        capabilities: ["read", "write", "issue-write"],
      });
    }
    return {
      candidates,
      availableSources: new Set(candidates.map((candidate) => candidate.source)),
      failures: appCredentialFailureEntry(appResult.failure),
      appTokenStored: appToken != null || appStatus.tokenStored,
      patTokenStored,
      ghCliPath: gh.ghCliPath,
      ghAuthError: gh.ghAuthError,
      credentialStoreUnreadable: storeUnreadableForThisRead,
    };
  };

  /**
   * The inventory's candidates for `capability`, with each App credential the
   * installation on `owner` would refuse taken out (githubAppGrant.ts).
   */
  const gatedInventoryCandidates = async (
    inventory: HeadlessGitHubCredentialInventory,
    capability: GithubOperationCredentialCapability | "git",
    owner: string | null,
  ): Promise<HeadlessGitHubTokenCandidate[]> => {
    const ordered = githubOperationCredentialCandidates(inventory.candidates, capability === "git" ? "write" : capability);
    if (capability === "read") return ordered;
    return await gateAppCandidates(ordered, { capability, owner, readGrant: (...grantArgs) => readAppIssueGrant(...grantArgs) });
  };

  const readTokenAsync = async (
    capability: GithubOperationCredentialCapability = "write",
    owner: string | null = null,
  ): Promise<HeadlessGitHubTokenLookup> => {
    const inventory = await readCredentialInventoryAsync();
    return resolveGithubOperationCredentialCandidate({
      candidates: await gatedInventoryCandidates(inventory, capability, owner),
      capability,
      isAvailable: (candidate) => !githubCredentialCooldown(
        candidate,
        Date.now(),
        { resource: "core" },
      ),
    })
      ?? {
        token: null,
        source: "none",
        patTokenStored: inventory.patTokenStored,
        ghCliPath: inventory.ghCliPath,
        ghAuthError: inventory.ghAuthError,
      };
  };

  const readGitTransportTokenAsync = async (owner: string | null = null): Promise<HeadlessGitHubTokenLookup> => {
    const inventory = await readCredentialInventoryAsync();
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
    (await readGitTransportTokenAsync(context?.owner ?? null)).token;
  setGitTransportTokenReader(readGitTransportToken, logger);

  const getToken = (): string => readToken().token ?? "";

  const getTokenType = (token: string): NonNullable<HeadlessGitHubStatus["tokenType"]> => {
    if (token.startsWith("github_pat_")) return "fine-grained";
    if (token.startsWith("ghp_")) return "classic";
    if (/^gh[ousr]_/.test(token)) return "oauth";
    return "unknown";
  };
  const readApiMessage = (payload: unknown, fallback: string): string => {
    if (
      payload &&
      typeof payload === "object" &&
      "message" in payload &&
      typeof (payload as { message?: unknown }).message === "string"
    ) {
      return String((payload as { message: string }).message);
    }
    return fallback;
  };
  const validateToken = async (
    token: string,
    // Same gap the desktop twin had: status probes run on a timer against every
    // known credential, so an unattributed `/user` call is a standing block of
    // requests nobody can assign to a token.
    tokenSource: GithubRequestTokenSource = "unknown",
  ): Promise<{
    userLogin: string | null;
    scopes: string[];
    tokenType: NonNullable<HeadlessGitHubStatus["tokenType"]>;
    rateLimit: GitHubRateLimitState | null;
  }> => {
    const response = await requestGitHub(
      "https://api.github.com/user",
      {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "ade-cli",
        },
      },
      { tokenSource },
    );
    const scopes = parseGitHubScopeHeaders(response.headers);
    const rateLimit = readGitHubRateLimitState(response.headers);
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = readApiMessage(
        payload,
        `GitHub token validation failed (HTTP ${response.status})`,
      );
      const failure = classifyGitHubAuthFailure({
        status: response.status,
        message,
        headers: response.headers,
      });
      throw new HeadlessGitHubTokenValidationError(
        message,
        failure.authFailure,
        failure.rateLimit,
      );
    }
    const userLogin =
      payload &&
      typeof payload === "object" &&
      typeof (payload as { login?: unknown }).login === "string"
        ? (payload as { login: string }).login
        : null;
    return { userLogin, scopes, tokenType: getTokenType(token), rateLimit };
  };

  type HeadlessGithubStatusProbe = {
    validated: Awaited<ReturnType<typeof validateToken>>;
    repoAccessOk: boolean | null;
    repoAccessError: string | null;
  };
  type HeadlessGithubStatusProbeResult =
    | { ok: true; value: HeadlessGithubStatusProbe }
    | {
        ok: false;
        error: string;
        authFailure: GitHubAuthFailure;
        rateLimit: GitHubRateLimitState | null;
        value?: HeadlessGithubStatusProbe;
      };

  // account_app: whether the installation on the status repository's owner
  // lets the account's App sign-in write, read before the status probes.
  let accountAppWriteVerdict: { token: string; owner: string; allowed: boolean } | null = null;
  const noteAccountAppWriteGrant = async (
    candidates: readonly HeadlessGitHubTokenCandidate[],
    repo: { owner: string; name: string } | null,
  ): Promise<void> => {
    const candidate = candidates.find((entry) => entry.source === "account_app");
    if (!candidate || !repo) return;
    const grant = await readAppIssueGrant(repo.owner, candidate.token, { identity: "account_app" }).catch(() => null);
    accountAppWriteVerdict = { token: candidate.token, owner: repo.owner.toLowerCase(), allowed: appGrantAllowsCapability(grant, "write") };
  };

  const validatedCredentialCapabilities = (
    candidate: HeadlessGitHubTokenCandidate,
    probe: HeadlessGithubStatusProbe,
    repo: { owner: string; name: string } | null,
  ) => evaluateGithubCredentialCapabilities({
    source: candidate.source,
    tokenType: probe.validated.tokenType,
    scopes: probe.validated.scopes,
    userLogin: probe.validated.userLogin,
    repositoryPresent: repo != null,
    repositoryReadValidated: probe.repoAccessOk,
    appWriteAllowed: candidate.source === "account_app"
      && accountAppWriteVerdict?.token === candidate.token
      && accountAppWriteVerdict.owner === repo?.owner.toLowerCase()
      && accountAppWriteVerdict.allowed,
  });

  const probeRepoAccess = async (
    candidate: HeadlessGitHubTokenCandidate,
    repo: { owner: string; name: string },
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
      const response = await requestGitHub(
        `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`,
        {
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${candidate.token}`,
            "user-agent": "ade-cli",
          },
        },
        { tokenSource: candidate.source },
      );
      if (response.ok) {
        recordGithubCredentialRepositoryAccess(candidate, repo, true);
        return {
          ok: true,
          error: null,
          authFailure: null,
          rateLimit: readGitHubRateLimitState(response.headers),
        };
      }
      const payload = await response.json().catch(() => ({}));
      const message = readApiMessage(payload, `HTTP ${response.status}`);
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
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        authFailure: classifyGitHubAuthFailure({
          message: error instanceof Error ? error.message : String(error),
        }).authFailure,
        rateLimit: null,
      };
    }
  };

  const probeCandidate = async (
    candidate: HeadlessGitHubTokenCandidate,
    repo: { owner: string; name: string } | null,
    forceRefresh: boolean,
  ): Promise<HeadlessGithubStatusProbeResult> => {
    try {
      const validated = await validateToken(candidate.token, candidate.source);
      let repoAccessOk: boolean | null = null;
      let repoAccessError: string | null = null;
      if (repo && (candidate.source === "app" || candidate.source === "account_app" || validated.tokenType === "fine-grained")) {
        const repoProbe = await probeRepoAccess(candidate, repo, forceRefresh);
        validated.rateLimit = repoProbe.rateLimit ?? validated.rateLimit;
        repoAccessOk = repoProbe.ok;
        repoAccessError = repoProbe.error;
        if (repoProbe.authFailure) {
          return {
            ok: false,
            error: repoProbe.error ?? repoProbe.authFailure.message,
            authFailure: repoProbe.authFailure,
            rateLimit: repoProbe.rateLimit,
            value: { validated, repoAccessOk, repoAccessError },
          };
        }
      }
      return { ok: true, value: { validated, repoAccessOk, repoAccessError } };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const classified = error instanceof HeadlessGitHubTokenValidationError
        ? { authFailure: error.authFailure, rateLimit: error.rateLimit }
        : classifyGitHubAuthFailure({ message });
      return { ok: false, error: message, ...classified };
    }
  };

  const verifyStoredPat = async (
    status?: HeadlessGitHubStatus,
  ): Promise<GitHubCredentialVerification> => {
    const [origin, inventory] = await Promise.all([
      readGitOriginAsync(projectRoot),
      readCredentialInventoryAsync(),
    ]);
    const repo = await resolveGithubRepoRef(origin ?? "");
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
      probe: (entry) => probeCandidate(entry, repo, true),
      capabilities: (entry, value) => validatedCredentialCapabilities(entry, value, repo),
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

  const conditionalRequestCache = createGithubConditionalRequestCache();

  const requestRawWithCredentialFallback = async (
    args: GithubRawRequestArgs,
  ): Promise<Response> => await requestGithubRawWithCredentialFallback({
    ...args,
    candidates: (await readCredentialInventoryAsync()).candidates,
    fetchImpl: fetchGitHub,
    accountingFetchImpl: (input, init, accounting) =>
      fetchGitHub(input, init, options.fetchImpl, accounting),
    userAgent: "ade-cli",
    authMissingMessage: cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, run `gh auth login -h github.com -s repo -s workflow`, or add a PAT in Settings.",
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
    accept?: string;
    capability?: GithubOperationCredentialCapability;
    /** Use only this credential, with no fallback to another (another account). */
    credentialSource?: HeadlessGitHubTokenLookup["source"];
    repo?: GitHubRepoRef;
  }): Promise<{ data: T; response: Response | null; linkHeader?: string | null }> => {
    const capability = args.capability ?? (args.method === "GET" ? "read" : "write");
    const cliCredentialsOnly = cliOnly();
    const explicitToken = cliCredentialsOnly ? "" : args.token?.trim() ?? "";
    const candidatePool: HeadlessGitHubTokenCandidate[] = explicitToken
      ? [{
          token: explicitToken,
          source: "environment",
          patTokenStored: false,
          ghCliPath: null,
          ghAuthError: null,
          capabilities: [capability],
        }]
      : githubOperationCredentialCandidates(
          (await readCredentialInventoryAsync()).candidates,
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
      throw new Error(
        cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, run `gh auth login -h github.com -s repo -s workflow`, or add a PAT in Settings.",
      );
    }
    const url = new URL(`https://api.github.com${args.path}`);
    for (const [key, value] of Object.entries(args.query ?? {})) {
      if (value == null) continue;
      url.searchParams.set(key, String(value));
    }
    const accept = args.accept?.trim() || "application/vnd.github+json";
    const rateLimitResource = githubRateLimitResourceForPath(args.path);
    const repositoryPath = classifyGitHubRepositoryApiPath(args.path)
      ?? (args.repo ? { ...args.repo, isRepositoryRoot: true } : null);
    const repositoryFallback = createGithubRepositoryRequestFallback<HeadlessGitHubTokenCandidate>({
      path: repositoryPath,
      readAccess: githubCredentialRepositoryAccess,
      recordAccess: recordGithubCredentialRepositoryAccess,
    });
    let firstUnavailable: {
      failure: GitHubAuthFailure;
      rateLimit: GitHubRateLimitState | null;
    } | null = null;
    let lastAttemptError: HeadlessGithubCredentialAttemptError | null = null;
    let firstRateLimitError: HeadlessGithubCredentialAttemptError | null = null;

    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const candidate = candidates[candidateIndex]!;
      if (
        !args.token
        && repositoryPath
        && repositoryFallback.shouldSkip(candidate)
      ) {
        lastAttemptError = new HeadlessGithubCredentialAttemptError(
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
        continue;
      }
      const cacheKey = `${githubCredentialTokenDigest(candidate.token)}:${accept}:${url.toString()}`;
      const headers: Record<string, string> = {
        accept,
        authorization: `Bearer ${candidate.token}`,
        "user-agent": "ade-cli",
        ...(args.body == null ? {} : { "content-type": "application/json" }),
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
        response = await requestGitHub(
          url,
          {
            method: args.method,
            headers,
            body: args.body == null ? undefined : JSON.stringify(args.body),
          },
          { tokenSource: candidate.source },
        );
      } catch (error) {
        recordTransportFailure(error);
      } finally {
        releaseConditionalRequest?.();
      }
      if (response.status === 304) {
        const cached = conditionalRequestCache.get(cacheKey);
        if (cached) {
          recordGithubCredentialSuccess(candidate, response.headers);
          repositoryFallback.recordSuccess(candidate);
          return { data: cached.data as T, response, linkHeader: cached.linkHeader };
        }
        delete headers["if-none-match"];
        response = await requestGitHub(
          url,
          {
            method: args.method,
            headers,
            body: args.body == null ? undefined : JSON.stringify(args.body),
          },
          { tokenSource: candidate.source },
        ).catch(recordTransportFailure);
      }
      // The body is read after the header timer is cleared, so a socket error
      // mid-body surfaces here rather than above — same shape, same record.
      // (Unlike the desktop owner, this transport arms no body timeout, so a
      // body that stalls without erroring simply never settles.)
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
          new HeadlessGithubCredentialAttemptError(
            detailed,
            failure.authFailure,
            failure.rateLimit,
            response.status,
          ),
          failure.authFailure,
          { repositoryNotFound: ambiguousRepositoryNotFound },
        );
        lastAttemptError = attemptError;
        if (attemptError.authFailure.kind === "rate_limited") {
          firstRateLimitError ??= attemptError;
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
        const attemptError = new HeadlessGithubCredentialAttemptError(
          graphqlFailure.message,
          graphqlFailure.authFailure,
          graphqlFailure.rateLimit,
        );
        lastAttemptError = attemptError;
        if (attemptError.authFailure.kind === "rate_limited") {
          firstRateLimitError ??= attemptError;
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
      ? new HeadlessGithubCredentialAttemptError(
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
          nextUrl: parseNextGitHubLink(
            first.linkHeader ?? first.response?.headers.get("link") ?? null,
          ),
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
          nextUrl: parseNextGitHubLink(
            next.linkHeader ?? next.response?.headers.get("link") ?? null,
          ),
        };
      },
    });
  };

  const normalizeAutolink = (raw: unknown) => {
    const record = raw && typeof raw === "object" && !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : {};
    return {
      id: typeof record.id === "number" && Number.isFinite(record.id) ? record.id : 0,
      keyPrefix: asString(record.key_prefix) || asString(record.keyPrefix),
      urlTemplate: asString(record.url_template) || asString(record.urlTemplate),
      isAlphanumeric: Boolean(record.is_alphanumeric ?? record.isAlphanumeric),
    };
  };

  const listRepoIssues: HeadlessGitHubService["listRepoIssues"] = async (
    owner,
    name,
    opts = {},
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

  // Issue reads, edits and creates (see githubIssueOps.ts).
  const issueOps = createGithubIssueOps({
    apiRequest,
    apiRequestAllPages,
    readCredentialCandidates: async () => (await readCredentialInventoryAsync()).candidates,
    logger,
    runGh: async (ghArgs, options) => {
      const result = await runCommandAsync(await resolveGhCliPathAsync(), ghArgs, {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.trim() || `gh ${ghArgs.slice(0, 2).join(" ")} failed (exit ${result.exitCode}).`);
      }
      return result.stdout;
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
    peekAccountPatToken: () => (cliOnly() ? null : readCredentialWithState(credentialStore, tokenKey).value),
    readGrant: readAppIssueGrant,
    readRepoOwner: async () => (await detectGitHubRepoAsync(projectRoot).catch(() => null))?.owner ?? null,
    // A chat's environment is built synchronously. Without this, the first
    // chat after the brain starts (on a cloud computer, usually its only one)
    // gets no `gh` shim, because the owner is not known yet.
    peekRepoOwner: () => peekGithubRepoOwnerFromGitConfig(projectRoot),
  });

  const getIssue: HeadlessGitHubService["getIssue"] = async (
    owner,
    name,
    number,
  ): Promise<GitHubIssue | null> => {
    try {
      const { data } = await apiRequest<GitHubIssue>({
        method: "GET",
        path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
      });
      return data ?? null;
    } catch (error) {
      logger.warn("github.get_issue_failed", {
        owner,
        name,
        number,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const listIssueComments: HeadlessGitHubService["listIssueComments"] = async (
    owner,
    name,
    number,
    opts = {},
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

  const listRepoPulls: HeadlessGitHubService["listRepoPulls"] = async (
    owner,
    name,
    opts = {},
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

  const listPullRequestReviews: HeadlessGitHubService["listPullRequestReviews"] = async (
    owner,
    name,
    number,
  ): Promise<GitHubPullRequestReview[]> => {
    const data = await apiRequestAllPages<GitHubPullRequestReview>({
      path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${number}/reviews`,
      query: { per_page: 100 },
    });
    return Array.isArray(data) ? data : [];
  };

  const createRepository = async (args: {
    owner?: string | null;
    name: string;
    description?: string;
    isPrivate: boolean;
  }): Promise<{
    owner: string;
    name: string;
    fullName: string;
    cloneUrl: string;
    sshUrl: string;
    htmlUrl: string;
    defaultBranch: string;
    isPrivate: boolean;
  }> => {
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
      if (error instanceof HeadlessGithubCredentialAttemptError && error.status === 404) {
        throw markExpected(codedError(githubOwnerNotFoundMessage(account), GITHUB_OWNER_NOT_FOUND_CODE), "user");
      }
      throw error;
    };
    // `/user/repos` creates under whichever account the credential belongs
    // to, so the personal route stays on the write credential whose login
    // decided it: a fallback credential can be another account.
    const writeAuth = await readTokenAsync("write");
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

  let service: HeadlessGitHubService;
  const emitStatusChanged = (): void => {
    const onStatusChanged = options.onStatusChanged;
    if (!onStatusChanged) return;
    void service
      .getStatus({ forceRefresh: true })
      .then(onStatusChanged)
      .catch((error) => {
        logger.warn("github.status_change_emit_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const patAccountSync = createGithubPatAccountSync({
    credentialStore,
    getAccountVault: options.getAccountVault,
    getAccountUserId: options.getAccountUserId,
    logger,
    // The vault changed the machine's token under this service: forget the
    // in-process copy so the next read takes the store's.
    onTokenChanged: () => {
      const previousToken = tokenOverride;
      tokenOverride = null;
      if (previousToken) clearGithubCredentialHealth(previousToken);
      credentialRevision += 1;
      invalidateStatusCache();
      emitStatusChanged();
    },
  });

  // The account's copy of a gh login made on another machine (see the desktop
  // service). Adopting or dropping it resets the status only: this machine's
  // own gh lookup stays cached, so a vault change starts no gh process.
  let lastAccountGhToken: string | null = null;
  const ghAccountSync = createGithubGhAccountSync({
    credentialStore,
    getAccountVault: options.getAccountVault,
    getAccountUserId: options.getAccountUserId,
    logger,
    // The shared lookup is keyed on hosts.yml, so after a gh sign-in or
    // sign-out it already answers fresh; `fresh` needs nothing more here.
    readLocalGhToken: async () => {
      const gh = await Promise.resolve(options.ghAuthTokenProvider?.() ?? ghAuthTokenAsync());
      return gh.token;
    },
    onChanged: () => {
      const previous = lastAccountGhToken;
      lastAccountGhToken = ghAccountSync.readAccountToken();
      if (previous) clearGithubCredentialHealth(previous);
      if (lastAccountGhToken) clearGithubCredentialHealth(lastAccountGhToken);
      credentialRevision += 1;
      resetStatusCache();
      emitStatusChanged();
    },
  });
  lastAccountGhToken = ghAccountSync.readAccountToken();

  // One warn per credential source and cause; a status read probes every
  // credential, so a repeat would otherwise warn on every read.
  const tokenValidationFailures = createRepeatedFailureGate();

  const performStatusLookup = async (
    forceRefresh: boolean,
    generation: number,
  ): Promise<HeadlessGitHubStatus> => {
    const [originRead, inventory] = await Promise.all([
      readGitOriginStateAsync(projectRoot, logger),
      readCredentialInventoryAsync(),
    ]);
    const origin = originRead.url;
    const repo = await resolveGithubRepoRef(origin ?? "");
    const hasOrigin = Boolean(origin);
    // Git could not say just now: a PR list keeps what it read last.
    const originUnknown = !originRead.known && !repo;
    const inventoryFailuresBySource = new Map(
      inventory.failures.map((failure) => [failure.source, failure] as const),
    );
    const binding = `${githubCredentialInventoryKey(inventory.candidates)}:${repo?.owner ?? ""}/${repo?.name ?? ""}`;
    const now = Date.now();
    if (
      !forceRefresh
      && cachedStatus
      && cachedStatusBinding === binding
      && now - cachedAt < GITHUB_STATUS_CACHE_TTL_MS
    ) {
      const cachedReadCandidate = cachedStatus.authSource === "none"
        ? null
        : inventory.candidates.find(
            (candidate) => candidate.source === cachedStatus?.authSource,
          ) ?? null;
      const cachedWriteSource = cachedStatus.writeAuthSource
        && cachedStatus.writeAuthSource !== "none"
        ? cachedStatus.writeAuthSource
        : null;
      const cachedWriteCandidate = cachedWriteSource == null
        ? null
        : inventory.candidates.find((candidate) => candidate.source === cachedWriteSource) ?? null;
      const cachedReadUnavailable = cachedStatus.authSource !== "none"
        && (!cachedReadCandidate || githubCredentialCooldown(
          cachedReadCandidate,
          now,
          { resource: "core" },
        ) != null);
      const cachedWriteUnavailable = cachedWriteSource != null
        && (!cachedWriteCandidate || githubCredentialCooldown(
          cachedWriteCandidate,
          now,
          { resource: "core" },
        ) != null);
      if (!cachedReadUnavailable && !cachedWriteUnavailable) {
        const readCandidates = githubOperationCredentialCandidates(inventory.candidates, "read");
        const pauseUntilMs = githubBackgroundRequestPauseUntilMs(now, readCandidates);
        return {
          ...cachedStatus,
          repo,
          hasOrigin,
          originUnknown,
          patTokenStored: inventory.patTokenStored,
          credentialStoreUnreadable: inventory.credentialStoreUnreadable,
          ghCliPath: inventory.ghCliPath ?? cachedStatus.ghCliPath,
          ghAuthError: inventory.ghAuthError,
          credentialStates: githubCredentialStates({
            candidates: inventory.candidates,
            availableSources: inventory.availableSources,
            sourceFailures: inventoryFailuresBySource,
            activeReadSource: cachedStatus.authSource === "none"
              ? null
              : cachedStatus.authSource,
            activeWriteSource: cachedWriteSource,
          }),
          backgroundRefreshPausedUntil: pauseUntilMs == null
            ? null
            : new Date(pauseUntilMs).toISOString(),
        };
      }
      cachedStatus = null;
      cachedAt = 0;
      cachedStatusBinding = null;
    }
    if (
      !forceRefresh
      && statusLookupInFlight?.generation === generation
      && statusLookupInFlight.binding === binding
    ) {
      return await statusLookupInFlight.promise;
    }

    const lookup = (async (): Promise<HeadlessGitHubStatus> => {
      await noteAccountAppWriteGrant(inventory.candidates, repo);
      const readCandidates = githubOperationCredentialCandidates(inventory.candidates, "read");
      const writeCandidates = githubOperationCredentialCandidates(inventory.candidates, "write");
      const statusCooldown = (candidate: HeadlessGitHubTokenCandidate) => forceRefresh
        ? githubCredentialRateLimitCooldown(candidate, Date.now(), { resource: "core" })
        : githubCredentialCooldown(candidate, Date.now(), { resource: "core" });
      const primaryCandidate = readCandidates[0] ?? null;
      if (!primaryCandidate) {
        const failure = inventory.failures[0] ?? null;
        return {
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
          originUnknown,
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
        };
      }

      const { active, activeWrite, failures } = await resolveGithubStatusCredentials({
        readCandidates,
        writeCandidates,
        cooldown: statusCooldown,
        probe: (candidate) => probeCandidate(candidate, repo, forceRefresh),
        capabilities: (candidate, value) => validatedCredentialCapabilities(
          candidate,
          value,
          repo,
        ),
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
      const credentialFailures = [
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
        const failuresBySource = new Map(
          credentialFailures.map((failure) => [failure.source, failure] as const),
        );
        const activePrecedenceIndex = githubOperationCredentialPrecedence("read")
          .indexOf(candidate.source);
        const fallbackFailure = githubOperationCredentialPrecedence("read")
          .slice(0, activePrecedenceIndex)
          .map((source) => failuresBySource.get(source) ?? null)
          .find((failure) => failure != null) ?? null;
        return {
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
          originUnknown,
          userLogin: validated.userLogin,
          scopes: validated.scopes,
          ghCliPath: inventory.ghCliPath,
          ghAuthError: inventory.ghAuthError,
          checkedAt: new Date(now).toISOString(),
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
          connected: validatedCredentialCapabilities(candidate, value, repo).read,
        };
      }

      const failure = credentialFailures.find((entry) => entry.authFailure.kind === "rate_limited")
        ?? credentialFailures[0]
        ?? {
          source: primaryCandidate.source,
          authFailure: classifyGitHubAuthFailure({ message: "GitHub authentication could not be verified." }).authFailure,
          rateLimit: null,
        };
      return {
        tokenStored: true,
        patTokenStored: inventory.patTokenStored,
        tokenDecryptionFailed: false,
        credentialStoreUnreadable: inventory.credentialStoreUnreadable,
        storageScope: "app",
        authSource: primaryCandidate.source,
        writeAuthSource: "none",
        tokenType: getTokenType(primaryCandidate.token),
        repo,
        hasOrigin,
        originUnknown,
        userLogin: null,
        scopes: [],
        ghCliPath: inventory.ghCliPath,
        ghAuthError: inventory.ghAuthError,
        checkedAt: new Date(now).toISOString(),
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
      };
    })();
    if (!forceRefresh) {
      statusLookupInFlight = { generation, binding, promise: lookup };
    }
    try {
      const status = await lookup;
      if (statusLookupGeneration === generation) {
        cachedStatus = status;
        cachedAt = Date.now();
        cachedStatusBinding = binding;
      }
      return status;
    } finally {
      if (!forceRefresh && statusLookupInFlight?.promise === lookup) {
        statusLookupInFlight = null;
      }
    }
  };

  const resolveStatus = async (opts: { forceRefresh?: boolean }): Promise<GitHubStatus> => {
    const forceRefresh = opts.forceRefresh === true;
    if (forcedStatusLookupInFlight?.generation === statusLookupGeneration) {
      return await forcedStatusLookupInFlight.promise;
    }
    if (!forceRefresh) {
      return await performStatusLookup(false, statusLookupGeneration);
    }

    invalidateStatusCache();
    accountApp.clearNegative();
    const generation = statusLookupGeneration;
    const lookup = performStatusLookup(true, generation);
    forcedStatusLookupInFlight = { generation, promise: lookup };
    try {
      return await lookup;
    } finally {
      if (forcedStatusLookupInFlight?.promise === lookup) forcedStatusLookupInFlight = null;
    }
  };

  service = {
    verifyStoredPat,
    async getStatus(opts: { forceRefresh?: boolean } = {}) {
      // Corroborate a failing status against githubstatus.com, exactly as the
      // desktop in-process service does. The renderer reaches GitHub through
      // whichever service owns the project, so applying this to only one of
      // them would leave the outage attribution dead in the shipping,
      // runtime-backed build. Wrapped at this single exit rather than inside
      // `resolveStatus` so a cache hit still gets fresh corroboration — and so
      // a future early return cannot skip it.
      // `options.fetchImpl` is threaded through deliberately: it is the same
      // seam every other GitHub call in this service uses, so a test that
      // provokes a 5xx/unclassified failure stubs the status page instead of
      // reaching the real githubstatus.com from the unit suite. Passed raw
      // rather than via `requestGitHub`, which would replace the status-page
      // lookup's own abort signal and defeat its timeout.
      const [status, gitTransport] = await Promise.all([
        resolveStatus(opts).then((resolved) => attachGitHubServiceHealth(resolved, {
          logger,
          fetchImpl: options.fetchImpl,
        })),
        // Git's own sign-in, a separate leg from the API ladder; cached per
        // repository, so this usually costs nothing.
        readGitTransportStatus(projectRoot, readGitTransportToken, opts).catch((error: unknown) => {
          logger.warn("github.git_transport_check_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }),
      ]);
      const usingCliOnly = cliOnly();
      return {
        ...status,
        // Report storage separately so Settings can remove an unused token.
        patTokenStored: usingCliOnly ? Boolean(await readStoredPatTokenAsync()) : status.patTokenStored,
        gitTransport,
        accountCredentials: readGithubAccountCredentialState(patAccountSync, ghAccountSync),
        accountApp: usingCliOnly ? null : await accountApp.statusFor(status.repo, readAppIssueGrant),
      };
    },
    async getBackgroundRequestPauseUntilMs() {
      const inventory = await readCredentialInventoryAsync();
      return githubBackgroundRequestPauseUntilMs(
        Date.now(),
        githubOperationCredentialCandidates(inventory.candidates, "read"),
      );
    },
    /**
     * Runtime-owned twin of the desktop service's budget read. The daemon owns
     * GitHub access for runtime-bound windows, so implementing this only on the
     * desktop side would leave the shipping build's poll governor un-gated.
     */
    async getRequestBudget(): Promise<GitHubRequestBudget> {
      return githubRequestBudget();
    },
    async getRemoteStatus(): Promise<GitHubRemoteStatus> {
      const origin = await readGitOriginAsync(projectRoot);
      return {
        repo: await resolveGithubRepoRef(origin ?? ""),
        hasOrigin: Boolean(origin),
        // Names the project it describes. See GitHubRemoteStatus.
        projectRoot,
      };
    },
    async detectRepo() {
      return detectGitHubRepoAsync(projectRoot);
    },
    /** `GH_TOKEN` for a process about to start, from the account App, or null. */
    sessionGithubEnv: (env: NodeJS.ProcessEnv) => sessionGithubEnv.forSession(env),
    /** The same from cached values only (a synchronous environment build). */
    peekSessionGithubEnv: (env: NodeJS.ProcessEnv) => sessionGithubEnv.peekForSession(env),
    /** Non-App token suitable for `gh --attach` (account `gh` login copy or stored PAT, respecting CLI-only mode), or null. */
    readUploadToken: (): string | null => {
      const ghCopy = ghAccountSync.readAccountToken()?.trim() || null;
      if (ghCopy && !/^gh[us]_/.test(ghCopy)) return ghCopy;
      if (cliOnly()) return null;
      const pat = readCredentialWithState(credentialStore, tokenKey).value?.trim() || null;
      return pat && !/^gh[us]_/.test(pat) ? pat : null;
    },
    /** Non-App token suitable for `gh --attach` (respecting CLI-only mode), or null. */
    readUploadTokenAsync: async (): Promise<string | null> => {
      const onlyCli = cliOnly();
      if (!onlyCli) {
        const envToken = readOwnEnvironmentGithubToken()?.trim() || null;
        if (envToken && !/^gh[us]_/.test(envToken)) return envToken;
      }
      const localGh = (await (options.ghAuthTokenProvider?.() ?? ghAuthTokenAsync())).token?.trim() || null;
      if (localGh && !/^gh[us]_/.test(localGh)) return localGh;
      const ghCopy = ghAccountSync.readAccountToken()?.trim() || null;
      if (ghCopy && !/^gh[us]_/.test(ghCopy)) return ghCopy;
      if (onlyCli) return null;
      const pat = (await readStoredPatTokenAsync())?.trim() || null;
      return pat && !/^gh[us]_/.test(pat) ? pat : null;
    },
    async getAppInstallationStatus(args = {}) {
      const owner = args.owner?.trim();
      const name = args.name?.trim();
      const repo = owner && name ? { owner, name } : await detectGitHubRepoAsync(projectRoot);
      return await fetchAppInstallationStatusForRepo({
        repo,
        // This machine's own App sign-in first; the account's when it has none.
        appUserAuth: accountApp.relayAppUserAuth,
        logger,
        secretReader: options.githubRelaySecretReader,
        forceRefresh: args.forceRefresh,
        userRequested: args.userRequested,
        getAccountAccessToken: options.getAccountAccessToken,
      });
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
        if (previousToken) clearGithubCredentialHealth(previousToken);
        if (currentToken && currentToken !== previousToken) clearGithubCredentialHealth(currentToken);
        credentialRevision += 1;
        invalidateStatusCache();
      }
      return result;
    },
    clearAppUserAuth(): GitHubAppUserAuthStatus {
      const previousToken = appUserAuth.getStoredTokenForHealth();
      const status = appUserAuth.clearAuth();
      if (previousToken) clearGithubCredentialHealth(previousToken);
      credentialRevision += 1;
      invalidateStatusCache();
      // account_app: delete the removed token at GitHub through the account
      // directory (best effort; the record here is already gone).
      accountApp.retireLegacyToken(previousToken);
      return status;
    },
    async getRepoOrThrow() {
      const repo = await detectGitHubRepoAsync(projectRoot);
      if (!repo)
        throw new Error(
          "Unable to detect GitHub repo from git remote 'origin'.",
        );
      return repo;
    },
    getTokenOrThrow() {
      const token = getToken();
      if (!token)
        throw new Error(
          cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, run `gh auth login -h github.com -s repo -s workflow`, or add a PAT in Settings.",
        );
      return token;
    },
    async getTokenOrThrowAsync() {
      const token = (await readTokenAsync("write")).token ?? "";
      if (!token) {
        throw new Error(
          cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub write access is unavailable. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, connect GitHub CLI, or add a PAT in Settings.",
        );
      }
      return token;
    },
    async getReadTokenOrThrowAsync() {
      const token = (await readTokenAsync("read")).token ?? "";
      if (!token) {
        throw new Error(
          cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, run `gh auth login -h github.com -s repo -s workflow`, or add a PAT in Settings.",
        );
      }
      return token;
    },
    /** `owner`: the remote's GitHub owner, when the caller knows it (the App installation check). */
    async getGitTransportTokenOrThrowAsync(opts: { owner?: string | null } = {}) {
      const token = (await readGitTransportTokenAsync(opts.owner ?? null)).token ?? "";
      if (!token) {
        const error = new Error(
          cliOnly() ? GITHUB_CLI_SIGN_IN_REQUIRED : "GitHub auth missing. Set ADE_GITHUB_TOKEN/GITHUB_TOKEN, run `gh auth login -h github.com -s repo -s workflow`, or add a PAT in Settings.",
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
    isGithubCliOnly: cliOnly,

    async getAppUserTokenForRelay() {
      if (cliOnly()) throw markExpected(new Error("GitHub App updates are off in GitHub CLI only mode."), "user");
      return await accountApp.relayAppUserAuth.getValidTokenForRelay();
    },
    async reportAppUserTokenRejected(token: string): Promise<void> {
      await accountApp.relayAppUserAuth.onTokenRejected(token);
    },
    parseGitHubRepoFromRemoteUrl: githubRepoRefFromRemoteUrl,
    parseNextLink: parseNextGitHubLink,
    setToken(nextToken: string) {
      const clean = nextToken.trim();
      const previousToken = readStoredPatToken();
      tokenOverride = clean || null;
      let accountCopy: Promise<void> = Promise.resolve();
      if (clean) {
        credentialStore.setSync(tokenKey, clean);
        patAccountSync.markLocal();
        // A token pasted here follows the account to its other machines.
        accountCopy = patAccountSync.publish(clean);
      } else {
        // Read before the local copy goes: the account's copy goes only if it is this token.
        patAccountSync.unpublish();
        credentialStore.deleteSync(tokenKey);
      }
      tokenDecryptionFailed = false;
      // A write that landed re-sealed the store with a key this process holds,
      // so whatever made the previous read unreadable no longer applies. Without
      // this the status keeps reporting a broken store forever, because every
      // later read short-circuits on `tokenOverride` before re-reading it.
      credentialStoreUnreadable = false;
      if (previousToken) clearGithubCredentialHealth(previousToken);
      if (clean && clean !== previousToken) clearGithubCredentialHealth(clean);
      credentialRevision += 1;
      invalidateStatusCache();
      emitStatusChanged();
      // Told again once the account's copy is written: a reader of that copy
      // (the ADE Cloud git preflight) can race the first change. Never rejects.
      if (clean) void accountCopy.then(emitStatusChanged);
      return { accountCopy };
    },
    clearToken() {
      const previousToken = readStoredPatToken();
      tokenOverride = null;
      // Read before the local copy goes: the account's copy goes only if it is this token.
      patAccountSync.unpublish();
      credentialStore.deleteSync(tokenKey);
      tokenDecryptionFailed = false;
      // Same reasoning as `setToken`: the delete rewrote the store with a key
      // this process holds, so the previous unreadable verdict is stale.
      credentialStoreUnreadable = false;
      if (previousToken) clearGithubCredentialHealth(previousToken);
      credentialRevision += 1;
      invalidateStatusCache();
      emitStatusChanged();
    },
    /** See the desktop service: the pasted token and the `gh` login. */
    hydratePatFromVault: async (): Promise<void> => {
      await patAccountSync.hydrate();
      await ghAccountSync.hydrate();
      // account_app: hand this machine's own App sign-in to the account.
      await accountApp.adoptLocalSignIn();
    },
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
          if (previous) clearGithubCredentialHealth(previous);
          credentialRevision += 1;
          invalidateStatusCache();
        }
      }
    },
    getPatCredentialStorage: () => patAccountSync.storage(),
    /** See the desktop service. */
    async setGhAccountSharing(args: { enabled: boolean }): Promise<void> {
      if (args?.enabled === true) await ghAccountSync.shareWithAccount();
      else await ghAccountSync.removeFromAccount();
      // A change reaches onChanged above, which resets and pushes the status.
    },
    /** See the desktop service. */
    async setAccountCredentialOnComputer(args: { kind: "gh" | "pat"; enabled: boolean }): Promise<void> {
      if (args?.kind === "gh") {
        await ghAccountSync.setOffHere(!args.enabled);
      } else if (args?.kind === "pat") {
        await patAccountSync.setOffHere(!args.enabled);
      } else {
        throw new Error("Expected 'kind' to be 'gh' or 'pat'.");
      }
    },
    /** See the desktop service: a signed-URL cache keys on the effective token. */
    async getCredentialRevision(): Promise<string> {
      const revision = credentialRevision;
      try {
        const { token } = await readTokenAsync("read");
        return `${revision}:${token ? githubCredentialTokenDigest(token) : "none"}`;
      } catch {
        return `${revision}:unknown`;
      }
    },
    requestRawWithCredentialFallback,
    /** Runtime-owned twin of the desktop service's star check. */
    async isRepoStarred(): Promise<GitHubRepoStarState> {
      return await readGithubRepoStarState(requestRawWithCredentialFallback);
    },
    apiRequest,
    createRepository,
    getRepository,
    async createSecretGist(args) {
      const files: Record<string, { content: string }> = {};
      for (const [filename, file] of Object.entries(args.files ?? {})) {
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
    },
    async listRepoLabels(owner, name) {
      return apiRequestAllPages({
        path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/labels`,
        query: { per_page: 100 },
      });
    },
    async listRepoAutolinks(owner, name) {
      const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
      const rows = await listGithubAutolinksOrExplain({
        owner,
        name,
        list: () => apiRequestAllPages<Record<string, unknown>>({ path: `${repoPath}/autolinks`, query: { per_page: 100 }, capability: "write" }),
        readRepo: async () => (await apiRequest<unknown>({ method: "GET", path: repoPath, capability: "write" })).data,
        statusOf: (error) => (error instanceof HeadlessGithubCredentialAttemptError ? error.status : null),
      });
      return rows.map(normalizeAutolink).filter((entry) => entry.keyPrefix && entry.urlTemplate);
    },
    async createRepoAutolink(owner, name, args) {
      const { data } = await apiRequest({
        method: "POST",
        path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/autolinks`,
        body: {
          key_prefix: args.keyPrefix,
          url_template: args.urlTemplate,
          is_alphanumeric: args.isAlphanumeric === true,
        },
      });
      return normalizeAutolink(data);
    },
    async listRepoCollaborators(owner, name) {
      return apiRequestAllPages({
        path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/collaborators`,
        query: { per_page: 100 },
      });
    },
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
    async publishCurrentProject(args) {
      const writeAuth = await readTokenAsync();
      const token = writeAuth.token ?? "";
      if (!token) {
        const err = new Error(
          "GitHub is not connected. Run `gh auth login -h github.com -s repo -s workflow` or add a PAT in Settings.",
        ) as Error & { code?: string };
        err.code = "github_not_connected";
        throw err;
      }

      const existingRemote = await runGitHeadlessAsync(
        projectRoot,
        ["remote", "get-url", "origin"],
        8_000,
      );
      if (
        existingRemote.exitCode === 0 &&
        existingRemote.stdout.trim().length > 0
      ) {
        const err = new Error(
          "This project already has a GitHub remote named 'origin'.",
        ) as Error & { code?: string };
        err.code = "remote_already_exists";
        throw err;
      }

      let created: {
        owner: string;
        name: string;
        fullName: string;
        cloneUrl: string;
        sshUrl: string;
        htmlUrl: string;
        defaultBranch: string;
        isPrivate: boolean;
      };
      const requestedOwner = asString(args.owner).trim() || null;
      try {
        created = await createRepository({
          ...args,
          owner: requestedOwner,
        });
      } catch (createErr) {
        const message =
          createErr instanceof Error ? createErr.message : String(createErr);
        const isNameTaken = /already exists/i.test(message);
        if (!isNameTaken) throw createErr;

        const validated = requestedOwner
          ? null
          : await validateToken(
              token,
              accountingTokenSource(writeAuth.source),
            ).catch(() => ({
              userLogin: null as string | null,
            }));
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

      const cleanupLocalOrigin = async (): Promise<void> => {
        await runGitHeadlessAsync(projectRoot, ["remote", "remove", "origin"], 8_000);
      };

      const remoteAddRes = await runGitHeadlessAsync(
        projectRoot,
        ["remote", "add", "origin", created.cloneUrl],
        8_000,
      );
      if (remoteAddRes.exitCode !== 0) {
        await cleanupLocalOrigin();
        throw new Error(
          `Failed to add origin remote: ${remoteAddRes.stderr.trim() || `exit ${remoteAddRes.exitCode}`}`,
        );
      }

      const headRes = await runGitHeadlessAsync(
        projectRoot,
        ["rev-parse", "--verify", "HEAD"],
        5_000,
      );
      let resultState: "pushed" | "remote_added";
      if (headRes.exitCode === 0) {
        // Through the GitHub sign-in fallback, like the desktop publish: git's
        // own credential first, then ADE's token on an https GitHub origin.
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

      invalidateStatusCache();

      return {
        state: resultState,
        owner: created.owner,
        name: created.name,
        fullName: created.fullName,
        htmlUrl: created.htmlUrl,
        isPrivate: created.isPrivate,
      };
    },
    async addIssueComment(owner, name, number, body) {
      return (
        await apiRequest<GitHubIssueComment>({
          method: "POST",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/comments`,
          body: { body },
        })
      ).data ?? null;
    },
    async updateIssueComment(owner, name, commentId, body) {
      return (
        await apiRequest<GitHubIssueComment>({
          method: "PATCH",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/comments/${commentId}`,
          body: { body },
        })
      ).data ?? null;
    },
    async setIssueLabels(owner, name, number, labels) {
      const { data } = await apiRequest<GitHubLabel[]>({
          method: "PUT",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/labels`,
          body: { labels },
      });
      return Array.isArray(data) ? data : [];
    },
    async closeIssue(owner, name, number, reason) {
      return (
        await apiRequest<GitHubIssue>({
          method: "PATCH",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
          body: {
            state: "closed",
            ...(reason ? { state_reason: reason } : {}),
          },
        })
      ).data ?? null;
    },
    async reopenIssue(owner, name, number) {
      return (
        await apiRequest<GitHubIssue>({
          method: "PATCH",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
          body: { state: "open" },
        })
      ).data ?? null;
    },
    async assignIssue(owner, name, number, assignees) {
      return (
        await apiRequest<GitHubIssue>({
          method: "POST",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}/assignees`,
          body: { assignees },
        })
      ).data ?? null;
    },
    async setIssueTitle(owner, name, number, title) {
      return (
        await apiRequest<GitHubIssue>({
          method: "PATCH",
          path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/issues/${number}`,
          body: { title },
        })
      ).data ?? null;
    },
  };
  return service;
}

function createHeadlessAgentChatService(
  projectRoot: string,
  githubService: HeadlessGitHubService,
  linearIssueTracker: ReturnType<typeof createLinearIssueTracker>,
): HeadlessLinearServices["agentChatService"] {
  const sessions = new Map<string, HeadlessAgentChatSession>();
  const identitySessionIds = new Map<string, string>();
  const transcripts = new Map<string, HeadlessTranscriptEntry[]>();

  const HEADLESS_MODEL_ID = "openai/gpt-5.6-sol";

  const clipText = (value: string, maxChars: number): string => {
    const trimmed = value.trim();
    if (trimmed.length <= maxChars) return trimmed;
    return `${trimmed.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
  };

  const defaultTitle = (identityKey?: string): string => {
    if (identityKey === "cto") return "CTO Headless Session";
    if (identityKey) return "Headless Employee Session";
    return "Headless Work Chat";
  };

  const defaultSummary = (identityKey?: string): string =>
    identityKey
      ? `Headless ${BRAND.NAME} session for ${identityKey}. Automatic agent execution is not available in this runtime.`
      : `Headless ${BRAND.NAME} chat session. Automatic agent execution is not available in this runtime.`;

  const resolveHeadlessModel = (
    modelId?: string | null,
  ): { modelId: string; model: string } => {
    const requested = modelId?.trim() || HEADLESS_MODEL_ID;
    const descriptor = getModelById(requested) ?? resolveModelAlias(requested);
    if (descriptor) {
      return {
        modelId: descriptor.id,
        model: getRuntimeModelRefForDescriptor(descriptor),
      };
    }
    return {
      modelId: requested,
      model: requested,
    };
  };

  const ensureTranscript = (sessionId: string): HeadlessTranscriptEntry[] => {
    const existing = transcripts.get(sessionId);
    if (existing) return existing;
    const created: HeadlessTranscriptEntry[] = [];
    transcripts.set(sessionId, created);
    return created;
  };

  const ensureSession = (args: {
    sessionId?: string;
    laneId: string;
    title?: string | null;
    identityKey?: string;
    modelId?: string | null;
    reasoningEffort?: string | null;
    permissionMode?: string;
    status?: "idle" | "ended";
    endedAt?: string | null;
  }): HeadlessAgentChatSession => {
    const sessionId = args.sessionId?.trim() || `chat-${randomUUID()}`;
    const now = new Date().toISOString();
    const resolvedModel = resolveHeadlessModel(args.modelId);
    const existing = sessions.get(sessionId);
    if (existing) {
      const updated = {
        ...existing,
        laneId: existing.laneId || args.laneId,
        title: args.title?.trim() || existing.title,
        model: resolvedModel.model,
        modelId: resolvedModel.modelId,
        status: args.status ?? existing.status,
        endedAt: args.endedAt === undefined ? existing.endedAt : args.endedAt,
        identityKey: args.identityKey ?? existing.identityKey,
        reasoningEffort:
          args.reasoningEffort ?? existing.reasoningEffort ?? null,
        permissionMode: args.permissionMode ?? existing.permissionMode,
        summary:
          existing.summary ??
          defaultSummary(args.identityKey ?? existing.identityKey),
        lastActivityAt: now,
      };
      sessions.set(sessionId, updated);
      ensureTranscript(sessionId);
      if (updated.identityKey) {
        identitySessionIds.set(updated.identityKey, sessionId);
      }
      return updated;
    }
    const created: HeadlessAgentChatSession = {
      id: sessionId,
      sessionId,
      laneId: args.laneId,
      provider: "codex",
      model: resolvedModel.model,
      modelId: resolvedModel.modelId,
      title: args.title?.trim() || defaultTitle(args.identityKey),
      status: args.status ?? "idle",
      startedAt: now,
      endedAt: args.endedAt ?? null,
      createdAt: now,
      lastActivityAt: now,
      lastOutputPreview: null,
      summary: defaultSummary(args.identityKey),
      ...(args.identityKey ? { identityKey: args.identityKey } : {}),
      ...(args.reasoningEffort !== undefined
        ? { reasoningEffort: args.reasoningEffort }
        : {}),
      ...(args.permissionMode ? { permissionMode: args.permissionMode } : {}),
    };
    sessions.set(sessionId, created);
    ensureTranscript(sessionId);
    if (created.identityKey) {
      identitySessionIds.set(created.identityKey, sessionId);
    }
    return created;
  };

  const appendUserMessage = (args: {
    sessionId: string;
    text: string;
  }): HeadlessAgentChatSession | null => {
    const sessionId = args.sessionId.trim();
    const existing = sessions.get(sessionId);
    if (!existing) return null;
    const now = new Date().toISOString();
    ensureTranscript(sessionId).push({
      role: "user",
      text: args.text,
      timestamp: now,
    });
    const updated = {
      ...existing,
      lastActivityAt: now,
    };
    sessions.set(sessionId, updated);
    return updated;
  };

  const touchSession = (sessionId: string): void => {
    const trimmedSessionId = sessionId.trim();
    const existing = sessions.get(trimmedSessionId);
    if (!existing) return;
    sessions.set(trimmedSessionId, {
      ...existing,
      lastActivityAt: new Date().toISOString(),
    });
  };

  const normalizeMessageKind = (
    kind: HeadlessAgentChatMessageKind | undefined,
  ): HeadlessAgentChatMessageKind => {
    if (kind == null || kind === "auto") return "auto";
    if (kind === "queue" || kind === "wake" || kind === "interrupt-replace") {
      return kind;
    }
    throw new Error(`Unsupported chat message kind: ${String(kind)}`);
  };

  const steerMessage = (args: { sessionId: string; text: string }) => {
    appendUserMessage(args);
    return {
      steerId: `steer-${randomUUID()}`,
      queued: false,
    };
  };

  return {
    resolveSmartLinkPreview: ({ url }: { url: string }) => resolveSmartLinkPreview({
      url,
      githubService,
      linearIssueTracker,
    }),
    async listSessions() {
      return Array.from(sessions.values()).sort(
        (left, right) =>
          Date.parse(right.lastActivityAt) - Date.parse(left.lastActivityAt),
      );
    },
    async getSessionSummary(sessionId: string) {
      return sessions.get(sessionId.trim()) ?? null;
    },
    async getCtoAttention() {
      // The `cto_state.getAttention` action calls this unconditionally
      // (`runtime.agentChatService?.getCtoAttention()` only guards a null
      // service, not a missing method), so the headless runtime must answer or
      // `ade actions run cto_state.getAttention` throws a TypeError. Headless
      // sessions never block on user input — there is no turn loop to block —
      // so "not waiting" is the truthful answer, not a placeholder.
      return { status: "idle", awaitingInput: false, since: null };
    },
    async getCtoNeeds() {
      // Headless sessions start no children, so nothing waits on the person.
      return { needs: [] };
    },
    async getChatTranscript({
      sessionId,
      limit,
      maxChars,
    }: {
      sessionId: string;
      limit?: number;
      maxChars?: number;
    }) {
      const safeLimit = Math.max(1, Math.min(500, Math.floor(limit ?? 100)));
      const safeMaxChars = Math.max(
        32,
        Math.min(20_000, Math.floor(maxChars ?? 4_000)),
      );
      const source = ensureTranscript(sessionId.trim());
      const entries = source.slice(-safeLimit).map((entry) => ({
        ...entry,
        text: clipText(entry.text, safeMaxChars),
      }));
      return {
        sessionId,
        entries,
        truncated:
          source.length > entries.length ||
          entries.some((entry) => entry.text.length >= safeMaxChars),
        totalEntries: source.length,
      };
    },
    async getChatTranscriptPage({
      sessionId,
      beforeOffset,
      limit,
      maxChars,
      signal,
    }: {
      sessionId: string;
      beforeOffset?: number;
      limit?: number;
      maxChars?: number;
      signal?: AbortSignal;
    }) {
      signal?.throwIfAborted();
      const source = ensureTranscript(sessionId.trim());
      const safeLimit = Math.max(1, Math.min(1_000, Math.floor(limit ?? 200)));
      const safeMaxChars = Math.max(
        200,
        Math.min(2_000_000, Math.floor(maxChars ?? 600_000)),
      );
      const end = Math.max(
        0,
        Math.min(
          source.length,
          typeof beforeOffset === "number" && Number.isFinite(beforeOffset)
            ? Math.floor(beforeOffset)
            : source.length,
        ),
      );
      const byLimit = source.slice(Math.max(0, end - safeLimit), end);
      const newestFirst: typeof byLimit = [];
      let remainingChars = safeMaxChars;
      let contentTruncated = false;
      for (let index = byLimit.length - 1; index >= 0; index -= 1) {
        signal?.throwIfAborted();
        const entry = byLimit[index]!;
        if (remainingChars <= 0) {
          contentTruncated = true;
          break;
        }
        if (entry.text.length > remainingChars) contentTruncated = true;
        newestFirst.push({
          ...entry,
          text: clipText(entry.text, remainingChars),
        });
        remainingChars -= Math.min(entry.text.length, remainingChars);
      }
      const entries = newestFirst.reverse();
      const nextCursor = end - entries.length;
      return {
        sessionId,
        entries,
        truncated: nextCursor > 0 || contentTruncated || entries.length < byLimit.length,
        totalEntries: source.length,
        nextCursor: nextCursor > 0 ? nextCursor : null,
        cursorKind: "index" as const,
      };
    },
    async createSession(args: { laneId: string; title?: string }) {
      return ensureSession({ laneId: args.laneId, title: args.title });
    },
    async updateSession(args: { sessionId: string; title?: string | null }) {
      const existing =
        sessions.get(args.sessionId) ??
        ensureSession({ sessionId: args.sessionId, laneId: "lane-headless" });
      return ensureSession({
        sessionId: existing.id,
        laneId: existing.laneId,
        title: args.title ?? existing.title,
      });
    },
    async sendMessage(args: { sessionId: string; text: string }) {
      appendUserMessage(args);
    },
    async messageSession(args: HeadlessAgentChatMessageArgs) {
      const sessionId = args.sessionId.trim();
      const statusBefore = sessions.get(sessionId)?.status ?? "idle";
      const kind = normalizeMessageKind(args.kind);
      if (kind === "queue") {
        const result = steerMessage({ sessionId, text: args.text });
        return {
          sessionId,
          kind,
          routedAction: "steer",
          statusBefore,
          awaitingInputBefore: false,
          delivery: "queued",
          steerId: result.steerId,
          queued: true,
        };
      }
      if (kind === "interrupt-replace") {
        touchSession(sessionId);
        appendUserMessage({ sessionId, text: args.text });
        return {
          sessionId,
          kind,
          routedAction: "interrupt-replace",
          statusBefore,
          awaitingInputBefore: false,
          delivery: "sent",
        };
      }
      appendUserMessage({ sessionId, text: args.text });
      return {
        sessionId,
        kind,
        routedAction: "sendMessage",
        statusBefore,
        awaitingInputBefore: false,
        delivery: "sent",
      };
    },
    async steer(args: { sessionId: string; text: string }) {
      return steerMessage(args);
    },
    async interrupt(args: { sessionId: string }) {
      touchSession(args.sessionId);
    },
    async cancelSteer(args: {
      sessionId: string;
      steerId: string;
      requireQueued?: boolean;
    }) {
      // `steerMessage` appends immediately and reports `queued: false`, so a
      // headless steer is never sitting in a queue to pull back. This mirrors
      // the desktop service's "no live runtime" branch exactly: reject only
      // when the caller demanded the steer still be queued.
      if (args.requireQueued) throw new Error(STEER_NO_LONGER_QUEUED_MESSAGE);
      touchSession(args.sessionId);
    },
    async listSubagents(_args: { sessionId: string }) {
      // No turn loop, so no sub-agents are ever tracked. Empty is the truthful
      // answer, not a placeholder.
      return [] as never[];
    },
    async approveToolUse(args: {
      sessionId: string;
      itemId: string;
      decision: "accept" | "accept_for_session" | "decline" | "cancel";
      responseText?: string | null;
    }) {
      // Headless sessions never emit approval requests, so any itemId a caller
      // passes is unresolvable. Throw rather than silently succeed — a caller
      // that believes it approved a tool use would be wrong.
      throw new Error(
        `No pending approval found for item '${args.itemId}' (headless chat runtime raises no approvals).`,
      );
    },
    async resumeSession(args: { sessionId: string }) {
      return ensureSession({
        sessionId: args.sessionId,
        laneId: sessions.get(args.sessionId)?.laneId ?? "lane-headless",
        status: "idle",
        endedAt: null,
      });
    },
    async dispose(args: { sessionId: string }) {
      const existing = sessions.get(args.sessionId);
      sessions.delete(args.sessionId);
      transcripts.delete(args.sessionId);
      if (
        existing?.identityKey &&
        identitySessionIds.get(existing.identityKey) === args.sessionId
      ) {
        identitySessionIds.delete(existing.identityKey);
      }
    },
    async ensureIdentitySession(args: {
      identityKey: string;
      laneId: string;
      modelId?: string | null;
      reasoningEffort?: string | null;
      reuseExisting?: boolean;
      permissionMode?: string;
    }) {
      const identityKey = args.identityKey.trim();
      const existingSessionId = identitySessionIds.get(identityKey);
      if (args.reuseExisting !== false && existingSessionId) {
        const existing = sessions.get(existingSessionId);
        if (existing) {
          return ensureSession({
            sessionId: existingSessionId,
            laneId: existing.laneId,
            title: existing.title,
            identityKey,
            modelId: args.modelId,
            reasoningEffort: args.reasoningEffort,
            permissionMode: args.permissionMode,
          });
        }
      }
      return ensureSession({
        laneId: args.laneId,
        title: defaultTitle(identityKey),
        identityKey,
        modelId: args.modelId,
        reasoningEffort: args.reasoningEffort,
        permissionMode: args.permissionMode,
      });
    },
    setComputerUseArtifactBrokerService() {
      // no-op in headless mode
      void projectRoot;
    },
  };
}

export function createHeadlessLinearServices(
  args: HeadlessLinearDeps,
): HeadlessLinearServices {
  const automationSecretService = createAutomationSecretServiceImpl({
    adeDir: args.adeDir,
    logger: args.logger,
  });
  const linearCredentialService =
    createHeadlessLinearCredentialService({
      adeDir: args.adeDir,
      logger: args.logger,
      getAccountVault: args.getAccountVault,
      getAccountUserId: args.getAccountUserId,
      getDeviceId: args.getDeviceId,
    });
  const githubService = createHeadlessGitHubService(
    args.projectRoot,
    args.logger,
    {
      onStatusChanged: args.onGitHubStatusChanged,
      githubRelaySecretReader: (ref) => automationSecretService.getSecret(ref),
      getAccountAccessToken: args.getAccountAccessToken,
      getAccountVault: args.getAccountVault,
      getAccountUserId: args.getAccountUserId,
      getAccountDirectoryBaseUrl: args.getAccountDirectoryBaseUrl,
      getAccountSetting: args.getAccountSetting,
    },
  );
  const linearClient = createLinearClientImpl({
    credentials: linearCredentialService,
    logger: args.logger,
  });
  const issueTracker = createLinearIssueTrackerImpl({ client: linearClient, displayStore: args.db, logger: args.logger });
  const fileService = createFileServiceImpl({
    laneService: args.laneService,
    projectRoot: args.projectRoot,
    onLaneWorktreeMutation: () => {},
  });
  const prService = createPrServiceImpl({
    db: args.db,
    logger: args.logger,
    projectId: args.projectId,
    projectRoot: args.projectRoot,
    laneService: args.laneService,
    operationService: args.operationService,
    githubService,
    projectConfigService: args.projectConfigService,
    conflictService: args.conflictService,
    openExternal: args.openExternal ?? (async () => {}),
    // Posts the "PR opened" card (and, through the published hook, proof) onto
    // the lane's Linear issues. Without it the brain skipped Linear entirely.
    getLinearIssueTracker: () => issueTracker,
    refreshDefaultBranchAfterMerge: args.refreshDefaultBranchAfterMerge,
    onHotRefreshChanged: () => args.onPrHotRefreshChanged?.(),
    uploadHostedProofFile: args.getAccountAccessToken && args.getAccountDirectoryBaseUrl
      ? async (filePath, contentType) => {
          const baseUrl = args.getAccountDirectoryBaseUrl?.()?.trim() || "";
          if (!baseUrl) throw new Error("DAEX Cloud proof upload requires an account directory URL.");
          return await uploadHostedPrProofFile(filePath, contentType, {
            baseUrl,
            getAccessToken: () => args.getAccountAccessToken!(),
          });
        }
      : null,
  });
  const agentChatService = createHeadlessAgentChatService(
    args.projectRoot,
    githubService,
    issueTracker,
  );

  return {
    linearCredentialService,
    githubService,
    linearClient,
    linearIssueTracker: issueTracker,
    fileService,
    prService,
    agentChatService,
    dispose: () => {
      const swallow = (fn: () => void) => {
        try {
          fn();
        } catch {
          /* ignore */
        }
      };
      swallow(() => fileService.dispose());
    },
  };
}
