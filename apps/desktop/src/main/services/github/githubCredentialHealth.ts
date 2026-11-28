import { createHash } from "node:crypto";
import type {
  GitHubAuthFailure,
  GitHubCredentialCapability,
  GitHubCredentialSource,
  GitHubCredentialState,
  GitHubRateLimitState,
  GitHubRepoRef,
  GitHubRequestBudget,
} from "../../../shared/types";
import {
  githubRateLimitRetryAtMs,
  readGitHubRateLimitState,
} from "./githubRateLimit";
import { noteGithubCredentialAnswered, noteGithubCredentialRefused } from "./githubReadWatch";
import {
  GITHUB_OPERATION_CREDENTIAL_PRECEDENCE,
  githubOperationCredentialCapabilities,
  type GithubOperationCredentialCapability,
} from "../../../shared/githubOperationCredential";

const FALLBACK_COOLDOWN_MS = 5 * 60_000;
const SECONDARY_RATE_LIMIT_COOLDOWN_MS = 60_000;
// A GitHub 5xx deliberately gets NO cooldown. Cooldowns here are consulted by
// every operation path (githubRawRequest, githubRequest, readAuthToken), not
// just background probes, so parking a credential after one transient 502 would
// fail the user's next merge or PR read locally, without a request, for the
// whole window. The credential is not the problem, so it must stay usable the
// instant GitHub recovers.
const REPOSITORY_ACCESS_TTL_MS = 2 * 60_000;
export const GITHUB_BACKGROUND_RATE_LIMIT_RESERVE = 500;
/**
 * How recent a recorded failure must be for {@link githubRequestBudget} to
 * report its kind.
 *
 * A failure is otherwise cleared only by a success on the SAME credential and
 * resource, so a permanently-bad one (a stale `GITHUB_TOKEN`, a revoked PAT, a
 * fork the App cannot see) keeps its kind for the life of the process while
 * ADE happily serves every request from the next credential in the chain. The
 * budget is read unscoped, so that stale kind would become the process-wide
 * answer and push every project's poll ladder onto the longer base on a
 * perfectly healthy GitHub. Callers read the budget immediately after a failure
 * they just observed, so a window a little wider than their refresh cadence is
 * all the kind needs to be useful.
 */
const REQUEST_BUDGET_FAILURE_FRESHNESS_MS = 90_000;

export type GithubCredentialCandidate = {
  source: GitHubCredentialSource;
  token: string;
  capabilities: readonly GithubOperationCredentialCapability[];
  userLogin?: string | null;
};

type CredentialResourceHealth = {
  failure: GitHubAuthFailure | null;
  rateLimit: GitHubRateLimitState | null;
  cooldownUntilMs: number;
  /** When {@link failure} was recorded. Zero when there is no failure. */
  failureAtMs: number;
};

type CredentialHealth = {
  resources: Map<string, CredentialResourceHealth>;
  userLogin: string | null;
  /**
   * The GitHub user id the credential acts as, when GitHub has named it (a
   * spent quota says "rate limit exceeded for user ID <n>"). Two tokens with
   * no known login are still known to share a quota once both have said so.
   */
  userId?: string | null;
};

const healthByTokenDigest = new Map<string, CredentialHealth>();
const repositoryAccessByTokenAndRepo = new Map<string, {
  accessible: boolean;
  expiresAtMs: number;
}>();

export function githubCredentialTokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function githubCredentialInventoryKey(
  candidates: readonly GithubCredentialCandidate[],
): string {
  return candidates
    .map((candidate) => `${candidate.source}:${githubCredentialTokenDigest(candidate.token)}`)
    .join("|");
}

function repositoryAccessKey(
  candidate: GithubCredentialCandidate,
  repo: GitHubRepoRef,
): string {
  return `${githubCredentialTokenDigest(candidate.token)}:${repo.owner.trim().toLowerCase()}/${repo.name.trim().toLowerCase()}`;
}

export function githubCredentialRepositoryAccess(
  candidate: GithubCredentialCandidate,
  repo: GitHubRepoRef,
  nowMs = Date.now(),
): boolean | null {
  const key = repositoryAccessKey(candidate, repo);
  const entry = repositoryAccessByTokenAndRepo.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    repositoryAccessByTokenAndRepo.delete(key);
    return null;
  }
  return entry.accessible;
}

export function recordGithubCredentialRepositoryAccess(
  candidate: GithubCredentialCandidate,
  repo: GitHubRepoRef,
  accessible: boolean,
  nowMs = Date.now(),
): void {
  repositoryAccessByTokenAndRepo.set(repositoryAccessKey(candidate, repo), {
    accessible,
    expiresAtMs: nowMs + REPOSITORY_ACCESS_TTL_MS,
  });
}

/** The user id GitHub names in a refusal ("... for user ID 31745423."), or null. */
export function githubUserIdFromMessage(message: string | null | undefined): string | null {
  return /\buser ID (\d+)/i.exec(message ?? "")?.[1] ?? null;
}

/**
 * Who a credential acts as on GitHub, as far as ADE knows: `token:<digest>`
 * always, `login:<login>` and `id:<user id>` once GitHub has named them.
 * Compare two only with `knownSameGithubUser` / `knownDifferentGithubUsers`.
 */
export type GithubCredentialKeys = readonly string[];

export function githubCredentialKeys(candidate: GithubCredentialCandidate): GithubCredentialKeys {
  const health = healthFor(candidate);
  const login = normalizedLogin(candidate.userLogin ?? health?.userLogin);
  const userId = health?.userId ?? null;
  return [
    `token:${githubCredentialTokenDigest(candidate.token)}`,
    ...(login ? [`login:${login}`] : []),
    ...(userId ? [`id:${userId}`] : []),
  ];
}

const keyOf = (keys: GithubCredentialKeys, kind: "token" | "login" | "id"): string | null =>
  keys.find((key) => key.startsWith(`${kind}:`)) ?? null;

/*
 * The two questions below each answer true only when ADE is sure, so with
 * too little known both answer false. The user id decides when both carry
 * one, else the login.
 */

/**
 * Known to be the same GitHub user: the same token, or the same user id or
 * login. A saved answer is replayed only to the same user, so an unknown one
 * is never the same.
 */
export function knownSameGithubUser(left: GithubCredentialKeys, right: GithubCredentialKeys): boolean {
  const token = keyOf(left, "token");
  if (token && token === keyOf(right, "token")) return true;
  const [leftId, rightId] = [keyOf(left, "id"), keyOf(right, "id")];
  if (leftId && rightId) return leftId === rightId;
  const [leftLogin, rightLogin] = [keyOf(left, "login"), keyOf(right, "login")];
  return Boolean(leftLogin && rightLogin && leftLogin === rightLogin);
}

/**
 * Known to be different GitHub users. A spent quota belongs to the user, so
 * another credential is worth trying only when it is known to be someone
 * else: an unknown one on the same machine is, in practice, the same person
 * (gh, a pasted token, the environment).
 */
export function knownDifferentGithubUsers(left: GithubCredentialKeys, right: GithubCredentialKeys): boolean {
  const [leftId, rightId] = [keyOf(left, "id"), keyOf(right, "id")];
  if (leftId && rightId) return leftId !== rightId;
  const [leftLogin, rightLogin] = [keyOf(left, "login"), keyOf(right, "login")];
  return Boolean(leftLogin && rightLogin && leftLogin !== rightLogin);
}

function normalizedLogin(login: string | null | undefined): string | null {
  const value = login?.trim().toLowerCase() ?? "";
  return value || null;
}

function healthFor(candidate: GithubCredentialCandidate): CredentialHealth | null {
  return healthByTokenDigest.get(githubCredentialTokenDigest(candidate.token)) ?? null;
}

function rateLimitResource(rateLimit: GitHubRateLimitState | null): string {
  return rateLimit?.resource?.trim().toLowerCase() || "unknown";
}

function updateResourceHealth(
  existing: CredentialHealth | undefined,
  rateLimit: GitHubRateLimitState | null,
  update: (current: CredentialResourceHealth | undefined) => CredentialResourceHealth,
): Map<string, CredentialResourceHealth> {
  const resources = new Map(existing?.resources ?? []);
  const resource = rateLimitResource(rateLimit);
  resources.set(resource, update(resources.get(resource)));
  return resources;
}

export function registerGithubCredentialIdentity(
  candidate: GithubCredentialCandidate,
  userLogin: string | null,
): void {
  const digest = githubCredentialTokenDigest(candidate.token);
  const existing = healthByTokenDigest.get(digest);
  healthByTokenDigest.set(digest, {
    resources: new Map(existing?.resources ?? []),
    userLogin: normalizedLogin(userLogin ?? candidate.userLogin),
    userId: existing?.userId ?? null,
  });
}

export function recordGithubCredentialSuccess(
  candidate: GithubCredentialCandidate,
  headers: Pick<Headers, "get">,
  userLogin?: string | null,
): GitHubRateLimitState | null {
  const digest = githubCredentialTokenDigest(candidate.token);
  const existing = healthByTokenDigest.get(digest);
  const rateLimit = readGitHubRateLimitState(headers);
  healthByTokenDigest.set(digest, {
    resources: updateResourceHealth(existing, rateLimit, (current) => ({
      failure: null,
      rateLimit: rateLimit ?? current?.rateLimit ?? null,
      cooldownUntilMs: 0,
      failureAtMs: 0,
    })),
    userLogin: normalizedLogin(userLogin ?? candidate.userLogin ?? existing?.userLogin),
    userId: existing?.userId ?? null,
  });
  noteGithubCredentialAnswered(githubCredentialKeys(candidate));
  return rateLimit;
}

export function recordGithubCredentialProbeSuccess(
  candidate: GithubCredentialCandidate,
  rateLimit: GitHubRateLimitState | null,
  userLogin: string | null,
): void {
  const digest = githubCredentialTokenDigest(candidate.token);
  const existing = healthByTokenDigest.get(digest);
  healthByTokenDigest.set(digest, {
    resources: updateResourceHealth(existing, rateLimit, (current) => ({
      failure: null,
      rateLimit: rateLimit ?? current?.rateLimit ?? null,
      cooldownUntilMs: 0,
      failureAtMs: 0,
    })),
    userLogin: normalizedLogin(userLogin ?? candidate.userLogin ?? existing?.userLogin),
    userId: existing?.userId ?? null,
  });
}

/**
 * Reconcile a new failure with a cooldown that is still running.
 *
 * A later failure must never *shorten* one. Kinds differ in how long they park
 * a credential — a rejected token gets five minutes, a transport error
 * deliberately gets none — and they share a resource entry, so overwriting
 * unconditionally let a transient network blip un-park a credential ADE had
 * already decided was broken, sending the next request straight back at it.
 *
 * When the older cooldown wins, its *reason* is kept with it. The deadline and
 * the reason describe the same decision, and splitting them produced an
 * incoherent state: a rejected token parked for five minutes but reported as a
 * network problem, which is precisely the misattribution that hides the
 * reconnect the user actually needs.
 */
function reconcileCooldown(
  current: CredentialResourceHealth | undefined,
  failure: GitHubAuthFailure,
  cooldownUntilMs: number,
  nowMs: number,
): Pick<CredentialResourceHealth, "failure" | "cooldownUntilMs" | "failureAtMs"> {
  const live = (current?.cooldownUntilMs ?? 0) > nowMs ? current!.cooldownUntilMs : 0;
  if (live > cooldownUntilMs && current?.failure) {
    // The preserved failure keeps its ORIGINAL timestamp. Restamping it to now
    // would refresh a stale reason's clock on every later failure, so a
    // long-dead `invalid_token` would stay inside
    // `REQUEST_BUDGET_FAILURE_FRESHNESS_MS` indefinitely as long as transient
    // blips kept arriving — and `githubRequestBudget` would keep reporting it
    // process-wide, which is exactly what that bound exists to prevent.
    return {
      failure: current.failure,
      cooldownUntilMs: live,
      failureAtMs: current.failureAtMs,
    };
  }
  return {
    failure,
    cooldownUntilMs: Math.max(cooldownUntilMs, live),
    failureAtMs: nowMs,
  };
}

function recordGithubFailure(
  candidate: GithubCredentialCandidate,
  failure: GitHubAuthFailure,
  rateLimit: GitHubRateLimitState | null,
  cooldownUntilMs: number,
): void {
  const digest = githubCredentialTokenDigest(candidate.token);
  const existing = healthByTokenDigest.get(digest);
  const userLogin = normalizedLogin(candidate.userLogin ?? existing?.userLogin);
  const userId = githubUserIdFromMessage(failure.message) ?? existing?.userId ?? null;
  const nowMs = Date.now();
  const next: CredentialHealth = {
    resources: updateResourceHealth(existing, rateLimit, (current) => ({
      ...reconcileCooldown(current, failure, cooldownUntilMs, nowMs),
      rateLimit: rateLimit ?? current?.rateLimit ?? null,
    })),
    userLogin,
    userId,
  };
  healthByTokenDigest.set(digest, next);
  if (failure.kind === "rate_limited") noteGithubCredentialRefused(githubCredentialKeys(candidate));

  // GitHub App user tokens, OAuth tokens, and PATs used on behalf of the same
  // account share the user's primary quota. Once GitHub reports that quota as
  // exhausted, stop every credential already known to represent that account.
  // A refusal that names the user ("for user ID <n>") is the primary quota
  // too, even when the response carried no `x-ratelimit-remaining: 0`.
  const spentUserQuota = rateLimit?.remaining === 0 || githubUserIdFromMessage(failure.message) != null;
  if (failure.kind !== "rate_limited" || (!userLogin && !userId) || !spentUserQuota) return;
  const resource = rateLimitResource(rateLimit);
  for (const [candidateDigest, candidateHealth] of healthByTokenDigest) {
    const sameLogin = Boolean(userLogin) && candidateHealth.userLogin === userLogin;
    const sameId = Boolean(userId) && candidateHealth.userId === userId;
    if (!sameLogin && !sameId) continue;
    const resources = new Map(candidateHealth.resources);
    const current = resources.get(resource);
    resources.set(resource, {
      ...reconcileCooldown(current, failure, cooldownUntilMs, nowMs),
      rateLimit: rateLimit ?? current?.rateLimit ?? null,
    });
    healthByTokenDigest.set(candidateDigest, {
      ...candidateHealth,
      resources,
    });
  }
}

export function recordGithubCredentialFailure(
  candidate: GithubCredentialCandidate,
  failure: GitHubAuthFailure,
  rateLimit: GitHubRateLimitState | null,
): void {
  const now = Date.now();
  const cooldownUntilMs = failure.kind === "rate_limited"
    ? Math.max(
        now + SECONDARY_RATE_LIMIT_COOLDOWN_MS,
        githubRateLimitRetryAtMs(failure, rateLimit) ?? 0,
      )
    : failure.kind === "invalid_token" || failure.kind === "permission_denied"
      ? now + FALLBACK_COOLDOWN_MS
      : 0;
  recordGithubFailure(candidate, failure, rateLimit, cooldownUntilMs);
}

export function recordGithubOperationFailure(
  candidate: GithubCredentialCandidate,
  failure: GitHubAuthFailure,
  rateLimit: GitHubRateLimitState | null,
): void {
  const now = Date.now();
  const cooldownUntilMs = failure.kind === "rate_limited"
    ? Math.max(
        now + SECONDARY_RATE_LIMIT_COOLDOWN_MS,
        githubRateLimitRetryAtMs(failure, rateLimit) ?? 0,
      )
    : failure.kind === "invalid_token"
      ? now + FALLBACK_COOLDOWN_MS
      : 0;
  recordGithubFailure(candidate, failure, rateLimit, cooldownUntilMs);
}

function githubCredentialCooldownMatching(
  candidate: GithubCredentialCandidate,
  nowMs = Date.now(),
  options: { resource?: string | null } = {},
  matches: (failure: GitHubAuthFailure) => boolean,
): { failure: GitHubAuthFailure; rateLimit: GitHubRateLimitState | null } | null {
  const health = healthFor(candidate);
  if (!health) return null;
  const requestedResource = options.resource?.trim().toLowerCase() || null;
  const entries = requestedResource
    ? [...health.resources.entries()]
        .filter(([resource, entry]) => (
          resource === requestedResource
          || resource === "unknown"
          // A rejected token is unusable for every GitHub resource, while
          // rate-limit buckets remain scoped to the resource GitHub reported.
          || entry.failure?.kind === "invalid_token"
        ))
        .map(([, entry]) => entry)
    : [...health.resources.values()];
  const cooling = entries
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(
      entry?.failure
      && entry.cooldownUntilMs > nowMs
      && matches(entry.failure),
    ))
    .sort((left, right) => right.cooldownUntilMs - left.cooldownUntilMs)[0];
  if (!cooling?.failure) return null;
  // Skipped for a spent quota: the read was refused for this credential.
  if (cooling.failure.kind === "rate_limited") noteGithubCredentialRefused(githubCredentialKeys(candidate));
  return { failure: cooling.failure, rateLimit: cooling.rateLimit };
}

export function githubCredentialCooldown(
  candidate: GithubCredentialCandidate,
  nowMs = Date.now(),
  options: { resource?: string | null } = {},
): { failure: GitHubAuthFailure; rateLimit: GitHubRateLimitState | null } | null {
  return githubCredentialCooldownMatching(candidate, nowMs, options, () => true);
}

export function githubCredentialRateLimitCooldown(
  candidate: GithubCredentialCandidate,
  nowMs = Date.now(),
  options: { resource?: string | null } = {},
): { failure: GitHubAuthFailure; rateLimit: GitHubRateLimitState | null } | null {
  return githubCredentialCooldownMatching(
    candidate,
    nowMs,
    options,
    (failure) => failure.kind === "rate_limited",
  );
}

export function githubCredentialNonRateLimitCooldown(
  candidate: GithubCredentialCandidate,
  nowMs = Date.now(),
  options: { resource?: string | null } = {},
): { failure: GitHubAuthFailure; rateLimit: GitHubRateLimitState | null } | null {
  return githubCredentialCooldownMatching(
    candidate,
    nowMs,
    options,
    (failure) => failure.kind !== "rate_limited",
  );
}

export function clearGithubCredentialHealth(token?: string): void {
  if (token) {
    const digest = githubCredentialTokenDigest(token);
    healthByTokenDigest.delete(digest);
    for (const key of repositoryAccessByTokenAndRepo.keys()) {
      if (key.startsWith(`${digest}:`)) repositoryAccessByTokenAndRepo.delete(key);
    }
    return;
  }
  healthByTokenDigest.clear();
  repositoryAccessByTokenAndRepo.clear();
}

export function githubCredentialStates(args: {
  candidates: readonly GithubCredentialCandidate[];
  availableSources: ReadonlySet<GitHubCredentialSource>;
  sourceFailures: ReadonlyMap<GitHubCredentialSource, {
    authFailure: GitHubAuthFailure;
    rateLimit: GitHubRateLimitState | null;
  }>;
  activeReadSource: GitHubCredentialSource | null;
  activeWriteSource: Exclude<GitHubCredentialSource, "app"> | null;
}): GitHubCredentialState[] {
  const bySource = new Map(args.candidates.map((candidate) => [candidate.source, candidate]));
  const sources: readonly GitHubCredentialSource[] = GITHUB_OPERATION_CREDENTIAL_PRECEDENCE;
  return sources.map((source) => {
    const candidate = bySource.get(source) ?? null;
    const health = candidate ? healthFor(candidate) : null;
    const cooling = candidate ? githubCredentialCooldown(candidate) : null;
    const sourceFailure = args.sourceFailures.get(source) ?? null;
    // Settings shows read/write; `issue-write` is an operation detail.
    const capabilities = githubOperationCredentialCapabilities(source)
      .filter((capability): capability is GitHubCredentialCapability => capability !== "issue-write");
    const activeFor: GitHubCredentialCapability[] = [];
    if (args.activeReadSource === source) activeFor.push("read");
    if (args.activeWriteSource === source) activeFor.push("write");
    let state: GitHubCredentialState["state"] = "unavailable";
    if (args.availableSources.has(source)) state = "ready";
    if (cooling || sourceFailure) state = "cooldown";
    if (activeFor.length > 0) state = "active";
    return {
      source,
      available: args.availableSources.has(source),
      capabilities,
      activeFor,
      state,
      failure: cooling?.failure ?? sourceFailure?.authFailure ?? null,
      rateLimit: cooling?.rateLimit
        ?? [...(health?.resources.values() ?? [])].find((entry) => entry.rateLimit)?.rateLimit
        ?? sourceFailure?.rateLimit
        ?? null,
    };
  });
}

/**
 * Whether a quota bucket is one PR reads actually spend from. Search has its
 * own small independent bucket and must never pause PR refresh; `unknown` only
 * counts when the reported limit is large enough to be a primary bucket.
 */
function protectsPullRequestReads(
  resource: string,
  rateLimit: GitHubRateLimitState | null,
): boolean {
  return resource === "core"
    || resource === "graphql"
    || (resource === "unknown" && (rateLimit?.limit ?? 0) >= 1_000);
}

function healthEntriesFor(
  candidates?: readonly GithubCredentialCandidate[],
): CredentialHealth[] {
  return candidates
    ? candidates
        .map((candidate) => healthFor(candidate))
        .filter((health): health is CredentialHealth => health != null)
    : [...healthByTokenDigest.values()];
}

export function githubBackgroundRequestPauseUntilMs(
  nowMs = Date.now(),
  candidates?: readonly GithubCredentialCandidate[],
): number | null {
  let pauseUntilMs: number | null = null;
  for (const health of healthEntriesFor(candidates)) {
    for (const [resource, resourceHealth] of health.resources) {
      const rateLimit = resourceHealth.rateLimit;
      if (!protectsPullRequestReads(resource, rateLimit)) continue;
      const remaining = rateLimit?.remaining;
      const resetAt = rateLimit?.resetAt ? Date.parse(rateLimit.resetAt) : NaN;
      if (remaining == null || remaining > GITHUB_BACKGROUND_RATE_LIMIT_RESERVE) continue;
      if (!Number.isFinite(resetAt) || resetAt <= nowMs) continue;
      pauseUntilMs = Math.max(pauseUntilMs ?? 0, resetAt);
    }
  }
  return pauseUntilMs;
}

/**
 * Rank of a failure kind by how long a stand-down it justifies.
 *
 * Contract with `ladderBaseMs` in
 * `renderer/components/prs/state/githubPollGovernor.ts`: the budget reports the
 * worst kind currently recorded, and "worst" has to mean the same thing in both
 * modules or a multi-credential chain reports the kind that asks for the
 * *shorter* wait. Change one, change both.
 */
const REQUEST_BUDGET_FAILURE_SEVERITY: Record<GitHubAuthFailure["kind"], number> = {
  rate_limited: 6,
  service_unavailable: 5,
  invalid_token: 4,
  permission_denied: 3,
  network: 2,
  unknown: 1,
  // Last: ADE renewing its own credential is the one "failure" here that GitHub
  // never refused, and it clears in seconds. Any real refusal outranks it.
  renewing: 0,
};

/**
 * The reserve and the worst recorded failure kind, for automatic GitHub readers
 * deciding their cadence before spending a request.
 *
 * Takes no credential inventory, and that is load-bearing rather than a
 * shortcut: resolving one can shell out to `gh auth token`, decrypt the
 * credential store (a PowerShell subprocess under DPAPI on Windows), or refresh
 * an expired App user token *over the network* — and this runs on a timer and
 * again on every failed poll group, during exactly the outage it exists to
 * survive. Reading every credential this process knows rather than one
 * project's is also the safe direction: the primary quota is per-account, so
 * over-throttling is conservative and under-throttling is the bug. It matches
 * `prPollingService`, which calls `githubBackgroundRequestPauseUntilMs()`
 * unscoped for the same reason.
 */
export function githubRequestBudget(
  nowMs = Date.now(),
  candidates?: readonly GithubCredentialCandidate[],
): GitHubRequestBudget {
  const pauseUntilMs = githubBackgroundRequestPauseUntilMs(nowMs, candidates);
  let failure: GitHubAuthFailure | null = null;
  for (const health of healthEntriesFor(candidates)) {
    for (const [resource, resourceHealth] of health.resources) {
      // Deliberately NOT `protectsPullRequestReads`. That filter exists to stop
      // the tiny `search` bucket from pausing PR refresh, and its `limit >= 1000`
      // clause makes it a statement about a quota bucket. A failure kind is a
      // statement about GitHub, and the failures that matter most here — a hung
      // request, a DNS failure, an edge 5xx — carry no `x-ratelimit-*` headers
      // at all, so they land under `unknown` with no limit and were being
      // dropped. That left the classified ladder inert for exactly the outage
      // shape it was written for: the governor saw `failureKind: null` and held
      // a flat 30-second rung instead of climbing to the five-minute ceiling.
      if (resource === "search") continue;
      const current = nowMs - resourceHealth.failureAtMs <= REQUEST_BUDGET_FAILURE_FRESHNESS_MS
        ? resourceHealth.failure
        : null;
      if (
        current
        && (
          !failure
          || REQUEST_BUDGET_FAILURE_SEVERITY[current.kind]
            > REQUEST_BUDGET_FAILURE_SEVERITY[failure.kind]
        )
      ) {
        failure = current;
      }
    }
  }
  return {
    pausedUntil: pauseUntilMs == null ? null : new Date(pauseUntilMs).toISOString(),
    failureKind: failure?.kind ?? null,
    retryAt: failure?.retryAt ?? null,
  };
}
