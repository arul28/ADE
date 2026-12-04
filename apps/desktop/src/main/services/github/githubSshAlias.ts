import { execFile, spawnSync, type ExecFileException } from "node:child_process";
import { captureError } from "../../../shared/sentry/capture";
import { forwardLogToSentry } from "../../../shared/sentry/logBridge";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import {
  githubRepoRefFromSlug,
  isGithubRemoteHost,
  parseGithubRemoteUrl,
  type GithubRepoSlug,
} from "../../../shared/githubRemote";
import type { GitHubRepoRef } from "../../../shared/types/git";
import { createRepeatedFailureGate } from "../logging/repeatedFailure";
import { execFileOffThread, offThreadSpawnEnabled } from "../shared/offThreadSpawn";

/**
 * Resolves SSH host aliases that point at GitHub.
 *
 * People with two GitHub accounts often clone through an `~/.ssh/config`
 * alias (`Host github.com-work` with `HostName github.com`), so origin reads
 * `git@github.com-work:org/repo.git`. Git pushes and fetches through the alias
 * fine, but the URL alone does not say the repository is on GitHub. `ssh -G`
 * prints the configuration ssh would use for the host, including the real
 * `hostname`, without opening a connection.
 *
 * This runs in the process that owns the repository (desktop main for a local
 * project, the brain for a runtime-bound or remote one), because the alias
 * lives in that machine's ssh config.
 */

// Windows starts processes slowly (and antivirus scans each new ssh.exe), so a
// healthy but busy Windows host needs more time than 3 s to answer.
const IS_WINDOWS = process.platform === "win32";
const SSH_CONFIG_TIMEOUT_MS = IS_WINDOWS ? 10_000 : 3_000;
// The synchronous lookup blocks its process (the desktop main process, for
// the recent-projects list), so it keeps the short limit on every platform. It
// runs once for each alias host; later reads use the cache (a failure for
// FAILED_LOOKUP_TTL_MS), and refreshes go through the async lookup above.
const SSH_CONFIG_SYNC_TIMEOUT_MS = 1_500;
const SSH_CONFIG_MAX_OUTPUT_BYTES = 64 * 1024;
const CACHE_TTL_MS = 60_000;
// No ssh on PATH is retried soon, so a newly installed ssh is used promptly.
const MISSING_SSH_TTL_MS = 10_000;
// A failed lookup (timeout, broken config) is kept for a minute: re-running a
// slow or broken ssh every few seconds costs a process each time and gives
// the same answer, while a repaired config is still picked up soon.
const FAILED_LOOKUP_TTL_MS = 60_000;
const CACHE_CAPACITY = 128;
// Public forges that are never an alias of GitHub: their origins skip ssh.
const KNOWN_FORGE_HOSTS = new Set([
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "ssh.dev.azure.com",
  "vs-ssh.visualstudio.com",
  "git.sr.ht",
]);
// Host and user must not start with "-", so ssh cannot read them as options.
const SAFE_SSH_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type SshRemote = {
  user: string | null;
  host: string;
  port: string | null;
  /** The URL with the host replaced by `github.com`. */
  withGithubHost: string;
};

type CacheEntry = SshConfigLookup & {
  expiresAt: number;
  /**
   * A failure of the synchronous lookup, whose time limit is short so it does
   * not block its process. It answers synchronous reads only: the async
   * lookup, with the longer limit a slow Windows host needs, still runs and
   * replaces it.
   */
  syncFailure?: boolean;
};

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();

function parseSshRemote(remoteUrl: string): SshRemote | null {
  const value = remoteUrl.trim();
  if (/^ssh:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!url.hostname) return null;
    const rest = `${url.pathname}${url.search}${url.hash}`;
    const userPart = url.username ? `${url.username}@` : "";
    return {
      // Left percent-encoded: an encoded user fails SAFE_SSH_TOKEN and is not
      // passed to ssh, which is the same lookup ssh would make without it.
      user: url.username || null,
      host: url.hostname,
      port: url.port || null,
      // GitHub serves SSH on port 22 at github.com; the alias's port belonged to
      // the alias, so the canonical form drops it.
      withGithubHost: `ssh://${userPart}github.com${rest}`,
    };
  }
  // scp-like `[user@]host:path`. Git treats a one-letter "host" as a Windows
  // drive (`C:/repo`) and anything with a slash before the colon as a path.
  const scp = value.match(/^(?:([^@/:]+)@)?([^@/:]+):(?!\/\/)(.+)$/);
  if (!scp) return null;
  const [, user, host, path] = scp;
  if (!host || host.length < 2 || !path) return null;
  return {
    user: user ?? null,
    host,
    port: null,
    // `host:/org/repo` is the same repository as `host:org/repo`.
    withGithubHost: `${user ? `${user}@` : ""}github.com:${path.replace(/^\/+/, "")}`,
  };
}

function readHostname(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.trim().match(/^hostname\s+(\S+)$/i);
    if (match) return match[1]!.toLowerCase();
  }
  return null;
}

type SshConfigLookup = {
  hostname: string | null;
  /** The lookup failed (timeout, broken config): retry soon. */
  failed: boolean;
  /** No ssh on PATH: no alias can resolve on this machine for now. */
  missing: boolean;
};

/**
 * No ssh on PATH (a Windows host without the OpenSSH client) is an expected
 * setup: no alias resolves until ssh appears, so it is not reported.
 */
function isMissingSsh(error: { code?: unknown } | null | undefined): boolean {
  return error?.code === "ENOENT";
}

// The kind each host last failed with. A slow machine times out the same way
// on every retry; the first report says all there is to say. A host that
// answers again is cleared, so its next failure is reported. A host's record
// goes when its cache entry is evicted, so this stays within CACHE_CAPACITY.
const lookupFailures = createRepeatedFailureGate();

function reportLookupFailure(
  remote: SshRemote,
  error: { code?: unknown; killed?: boolean },
  timedOut = Boolean(error.killed),
): void {
  if (isMissingSsh(error)) return;
  const kind = timedOut ? "timeout" : "failed";
  if (lookupFailures.repeated(kind, cacheKey(remote))) return;
  // ssh itself answered no, or took too long: the person's ssh config (a
  // macOS-only option such as `UseKeychain` in a Windows config, a slow
  // `Match exec`) or a busy machine, not ADE (ADE-BRAIN-8Y). The remote is
  // read as not GitHub, as before ADE read ssh config. A Sentry Log, so the
  // owner can still count it; a spawn that throws stays an issue below.
  forwardLogToSentry("warn", "github_ssh_alias.lookup_failed", {
    kind,
    code: typeof error.code === "string" ? error.code : null,
    platform: process.platform,
  });
}

function sshConfigArgs(remote: SshRemote): string[] {
  const args = ["-G"];
  if (remote.user && SAFE_SSH_TOKEN.test(remote.user)) args.push("-l", remote.user);
  if (remote.port && /^\d+$/.test(remote.port)) args.push("-p", remote.port);
  args.push(remote.host);
  return args;
}

function runSshConfigLookupSync(remote: SshRemote): SshConfigLookup {
  try {
    const result = spawnSync("ssh", sshConfigArgs(remote), {
      timeout: SSH_CONFIG_SYNC_TIMEOUT_MS,
      maxBuffer: SSH_CONFIG_MAX_OUTPUT_BYTES,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.error || result.status !== 0) {
      const error = (result.error ?? {}) as { code?: unknown };
      const timedOut = (result.error as { code?: unknown } | undefined)?.code === "ETIMEDOUT" || result.signal != null;
      reportLookupFailure(remote, error, timedOut);
      return { hostname: null, failed: !isMissingSsh(error), missing: isMissingSsh(error) };
    }
    return { hostname: readHostname(String(result.stdout ?? "")), failed: false, missing: false };
  } catch (error) {
    captureError(error, { fingerprint: ["github-ssh-alias", "spawn"], tags: { kind: "spawn" } });
    return { hostname: null, failed: true, missing: false };
  }
}

function runSshConfigLookup(remote: SshRemote): Promise<SshConfigLookup> {
  const args = sshConfigArgs(remote);
  if (offThreadSpawnEnabled()) {
    return execFileOffThread("ssh", args, {
      timeoutMs: SSH_CONFIG_TIMEOUT_MS,
      maxBuffer: SSH_CONFIG_MAX_OUTPUT_BYTES,
    })
      .then((res) => {
        if (res.error || res.exitCode !== 0) {
          const err = (res.error ?? Object.assign(new Error(`ssh exited with code ${res.exitCode}`), {
            code: res.timedOut ? "ETIMEDOUT" : res.exitCode,
          })) as { code?: unknown };
          reportLookupFailure(remote, err, Boolean(res.timedOut));
          return { hostname: null, failed: !isMissingSsh(err), missing: isMissingSsh(err) };
        }
        return { hostname: readHostname(res.stdout), failed: false, missing: false };
      })
      .catch((error) => {
        captureError(error, { fingerprint: ["github-ssh-alias", "spawn"], tags: { kind: "spawn" } });
        return { hostname: null, failed: true, missing: false };
      });
  }
  return new Promise((resolve) => {
    try {
      execFile(
        "ssh",
        args,
        {
          timeout: SSH_CONFIG_TIMEOUT_MS,
          maxBuffer: SSH_CONFIG_MAX_OUTPUT_BYTES,
          windowsHide: true,
          encoding: "utf8",
        },
        (error, stdout) => {
          // The alias stays unresolved and the remote is treated as not
          // GitHub, as before ADE read ssh config.
          if (error) {
            resolve({ hostname: null, failed: !isMissingSsh(error), missing: isMissingSsh(error) });
            reportLookupFailure(remote, error);
            return;
          }
          resolve({ hostname: readHostname(String(stdout ?? "")), failed: false, missing: false });
        },
      );
    } catch (error) {
      resolve({ hostname: null, failed: true, missing: false });
      captureError(error, { fingerprint: ["github-ssh-alias", "spawn"], tags: { kind: "spawn" } });
    }
  });
}

function cacheKey(remote: SshRemote): string {
  return `${remote.user ?? ""}\u0000${remote.host.toLowerCase()}\u0000${remote.port ?? ""}`;
}

function evictLookup(key: string): void {
  cache.delete(key);
  lookupFailures.clear(key);
}

function storeLookup(key: string, result: SshConfigLookup, options: { sync?: boolean } = {}): void {
  const previous = cache.get(key);
  // A failed refresh keeps the last answer, so the repository key does not
  // flip back to the alias while ssh is briefly unable to answer.
  const kept = (result.failed || result.missing) && previous?.hostname
    ? { ...previous, failed: false, missing: false }
    : result;
  const keepsPrevious = kept !== result;
  if (!result.failed && !result.missing) lookupFailures.clear(key);
  cache.delete(key);
  if (cache.size >= CACHE_CAPACITY) {
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= Date.now()) evictLookup(entryKey);
    }
  }
  if (cache.size >= CACHE_CAPACITY) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) evictLookup(oldest);
  }
  // A kept answer is refreshed on the normal schedule.
  const ttlMs = keepsPrevious || !(result.failed || result.missing)
    ? CACHE_TTL_MS
    : result.missing ? MISSING_SSH_TTL_MS : FAILED_LOOKUP_TTL_MS;
  const syncFailure = options.sync === true && !keepsPrevious && result.failed;
  cache.set(key, { ...kept, expiresAt: Date.now() + ttlMs, ...(syncFailure ? { syncFailure } : {}) });
}

function resolveSshHostname(remote: SshRemote): Promise<string | null> {
  const key = cacheKey(remote);
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now() && !cached.syncFailure) return Promise.resolve(cached.hostname);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const lookup = runSshConfigLookup(remote)
    .then((result) => {
      storeLookup(key, result);
      // The kept answer: a failed refresh still returns the last good one.
      return cache.get(key)?.hostname ?? result.hostname;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, lookup);
  return lookup;
}

/**
 * The remote URL with its host replaced by `github.com` when it is an SSH
 * alias whose ssh config `HostName` is GitHub, or null when it is not one.
 * A URL that already names GitHub returns null: there is nothing to resolve.
 */
export async function resolveGithubSshAliasUrl(remoteUrl: string | null | undefined): Promise<string | null> {
  const value = typeof remoteUrl === "string" ? remoteUrl.trim() : "";
  if (!value || parseGithubRemoteUrl(value)) return null;
  const remote = parseSshRemote(value);
  if (!remote || !SAFE_SSH_TOKEN.test(remote.host)) return null;
  if (isGithubRemoteHost(remote.host) || KNOWN_FORGE_HOSTS.has(remote.host.toLowerCase())) return null;
  const hostname = await resolveSshHostname(remote);
  if (!hostname || !isGithubRemoteHost(hostname)) return null;
  return parseGithubRemoteUrl(remote.withGithubHost) ? remote.withGithubHost : null;
}

/**
 * The synchronous form of the alias lookup, for code that reads an origin on
 * a synchronous path (recent projects, the project registry, account scope
 * keys). An expired entry is still used while a background lookup refreshes
 * it, so only the first read of an alias host waits for ssh.
 */
function resolveSshHostnameSync(remote: SshRemote): SshConfigLookup {
  const key = cacheKey(remote);
  const cached = cache.get(key);
  if (cached) {
    if (cached.expiresAt <= Date.now() && !inFlight.has(key)) void resolveSshHostname(remote);
    return { hostname: cached.hostname, failed: cached.failed, missing: cached.missing };
  }
  const result = runSshConfigLookupSync(remote);
  storeLookup(key, result, { sync: true });
  return result;
}

/**
 * An alias's answer only when ssh already gave one (an expired one still
 * counts while a background lookup refreshes it); null after starting a
 * background lookup when there is none. Never waits for ssh.
 */
function cachedSshHostname(remote: SshRemote): SshConfigLookup | null {
  const key = cacheKey(remote);
  const cached = cache.get(key);
  if (!cached) {
    if (!inFlight.has(key)) void resolveSshHostname(remote).catch(() => null);
    return null;
  }
  // A failure of the short synchronous lookup is retried at once with the
  // async lookup's longer limit (a slow Windows host), not after it expires.
  if ((cached.expiresAt <= Date.now() || cached.syncFailure) && !inFlight.has(key)) void resolveSshHostname(remote).catch(() => null);
  return { hostname: cached.hostname, failed: cached.failed, missing: cached.missing };
}

export type CanonicalGitOrigin = {
  /** The origin with an alias host replaced by `github.com`, else the input. */
  url: string | null;
  /**
   * True when ssh could not answer (a failed lookup, or no ssh on PATH), so
   * `url` may still be an unresolved alias.
   */
  lookupFailed: boolean;
};

type CanonicalLookupMode = {
  /**
   * "none" never resolves an alias: for an origin another machine sent. Its
   * host names that machine's ssh config, and the same alias name can point
   * somewhere else here.
   *
   * "cached" uses an alias answer ssh already gave and never waits for ssh: an
   * alias with no answer yet starts a background lookup and comes back with
   * `lookupFailed`, so a hot synchronous path (the brain's project list) can
   * fall back to what it already knows.
   */
  lookup?: "spawn" | "none" | "cached";
};

/** Canonical origins that needed no ssh lookup, by origin text. Bounded like the lookup cache. */
const SETTLED_CANONICAL_ORIGIN_LIMIT = 128;
const settledCanonicalOrigins = new Map<string, string>();

function settleCanonicalOrigin(value: string, url: string): string {
  if (settledCanonicalOrigins.size >= SETTLED_CANONICAL_ORIGIN_LIMIT) settledCanonicalOrigins.clear();
  settledCanonicalOrigins.set(value, url);
  return url;
}

/** {@link canonicalGitOriginUrl}, and whether the ssh lookup failed. */
export function resolveCanonicalGitOrigin(
  remoteUrl: string | null | undefined,
  mode: CanonicalLookupMode = {},
): CanonicalGitOrigin {
  const value = typeof remoteUrl === "string" ? remoteUrl.trim() : "";
  if (!value) return { url: null, lookupFailed: false };
  // Main asks this for the window's project on every window-session read. An
  // answer that needed no ssh lookup depends on the text alone, so it is kept.
  const settled = settledCanonicalOrigins.get(value);
  if (settled !== undefined) return { url: settled, lookupFailed: false };
  const remote = parseSshRemote(value);
  if (parseGithubRemoteUrl(value)) {
    // GitHub's port-443 host is the same service: one repository, one key.
    const viaSshHost = remote && remote.host.toLowerCase() === "ssh.github.com" && parseGithubRemoteUrl(remote.withGithubHost);
    return { url: settleCanonicalOrigin(value, viaSshHost ? remote.withGithubHost : value), lookupFailed: false };
  }
  if (
    !remote
    || !SAFE_SSH_TOKEN.test(remote.host)
    || isGithubRemoteHost(remote.host)
    || KNOWN_FORGE_HOSTS.has(remote.host.toLowerCase())
  ) {
    return { url: settleCanonicalOrigin(value, value), lookupFailed: false };
  }
  // From here the answer can depend on this machine's ssh config: never kept.
  if (mode.lookup === "none") return { url: value, lookupFailed: false };
  const lookup = mode.lookup === "cached" ? cachedSshHostname(remote) : resolveSshHostnameSync(remote);
  if (!lookup) return { url: value, lookupFailed: true };
  if (lookup.hostname && isGithubRemoteHost(lookup.hostname) && parseGithubRemoteUrl(remote.withGithubHost)) {
    return { url: remote.withGithubHost, lookupFailed: false };
  }
  return { url: value, lookupFailed: lookup.failed || lookup.missing };
}

/**
 * The origin URL that names the repository, for identity and display: an SSH
 * alias of GitHub becomes its `github.com` form, and every other value comes
 * back unchanged. Two checkouts of one GitHub repository then get the same
 * repository key (`normalizeGitRemoteIdentity`) whether origin goes through
 * `github.com-work` or `https://github.com`.
 *
 * Run it on the machine that owns the checkout, where the alias is defined.
 * Do not give the result to git as a remote: git on this machine needs the
 * alias to pick the right SSH key.
 */
export function canonicalGitOriginUrl(remoteUrl: string | null | undefined): string | null {
  return resolveCanonicalGitOrigin(remoteUrl).url;
}

/**
 * `normalizeGitRemoteIdentity` of the canonical origin. Main-process and brain
 * code that compares repositories uses this; renderer code gets origins that
 * the owning machine already made canonical.
 */
export function gitRemoteIdentity(remoteUrl: string | null | undefined): string | null {
  return normalizeGitRemoteIdentity(canonicalGitOriginUrl(remoteUrl));
}

/**
 * The identity of an origin that another machine sent. It never resolves an
 * alias: the host belongs to the sender's ssh config, and a current sender
 * already sends the canonical form. `ssh.github.com` still folds to GitHub.
 */
export function peerGitRemoteIdentity(remoteUrl: string | null | undefined): string | null {
  return normalizeGitRemoteIdentity(resolveCanonicalGitOrigin(remoteUrl, { lookup: "none" }).url);
}

/**
 * True when this machine's origin and an origin from another machine name one
 * repository. The raw comparison keeps an older ADE working: it sends the
 * alias as written, which matches a checkout here that uses the same alias.
 */
export function isSameGitRepository(
  localOrigin: string | null | undefined,
  peerOrigin: string | null | undefined,
): boolean {
  const local = gitRemoteIdentity(localOrigin);
  if (local && local === peerGitRemoteIdentity(peerOrigin)) return true;
  const rawLocal = normalizeGitRemoteIdentity(localOrigin);
  return Boolean(rawLocal && rawLocal === normalizeGitRemoteIdentity(peerOrigin));
}

/** `parseGithubRemoteUrl`, plus SSH aliases that resolve to GitHub. */
export async function resolveGithubRemoteRepo(remoteUrl: string | null | undefined): Promise<GithubRepoSlug | null> {
  const direct = parseGithubRemoteUrl(remoteUrl);
  if (direct) return direct;
  const aliased = await resolveGithubSshAliasUrl(remoteUrl);
  return aliased ? parseGithubRemoteUrl(aliased) : null;
}

/** `resolveGithubRemoteRepo` in the `{ owner, name }` shape GitHub API code uses. */
export async function resolveGithubRepoRef(remoteUrl: string | null | undefined): Promise<GitHubRepoRef | null> {
  return githubRepoRefFromSlug(await resolveGithubRemoteRepo(remoteUrl));
}
