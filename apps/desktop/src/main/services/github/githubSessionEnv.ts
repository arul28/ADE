import fs from "node:fs";
import path from "node:path";
import { ghConfigDir } from "../../../../../ade-cli/src/services/credentials/ghConfigDir";
import { appGrantAllowsCapability, type AppGrantReader } from "../../../shared/github/githubAppGrant";
import { GH_TOKEN_USE_GIT, GH_TOKEN_USE_UPLOAD, githubShellShimEnv, setGithubShellTokenAnswer, type GithubShellTokenUse } from "./githubShellShim";

/**
 * `GH_TOKEN` for the `gh` CLI in agent shells, CLI sessions and chats, from
 * the ADE account: its GitHub App sign-in (`account_app`), else the account's
 * copy of a `gh` login from another machine (`account_gh`,
 * githubGhAccountSync.ts).
 *
 * ADE adds it only when `gh` would otherwise have no GitHub sign-in at all:
 * - the session's environment has no GitHub token of its own, and
 * - `gh` has no login for github.com on this machine (its `hosts.yml` does
 *   not list the host; a keyring login is listed there too).
 *
 * Then the token is the account App token when it is current and the owner
 * of the project's repository has an installation of the App that the user
 * can reach. Read rights are enough: on a write the installation refuses,
 * `gh` prints GitHub's own message. A file upload (`gh --attach`) is the one
 * exception: GitHub refuses App tokens there whatever the App may do, so the
 * endpoint answers an upload only with the `gh` login copy
 * (`GH_TOKEN_USE_UPLOAD`). With no such installation, the token is
 * the account's copy of a `gh` login, when the account holds one: the same
 * login `gh` would use on the machine that shared it. This is what makes `gh`
 * work on an ADE Cloud computer for an organization without the App.
 *
 * How the token reaches `gh` and `git`:
 * - Normally through the per-call shim (githubShellShim.ts): a `gh` first on
 *   PATH and a git credential helper, which ask this process for the CURRENT
 *   token on every run. A shell that runs for days keeps working across the
 *   server's renewals. No token is in the session's environment.
 * - Where the shim is off (the process did not turn it on, its folder is not
 *   private, or the Windows launcher is missing), `GH_TOKEN` is the token
 *   current when the process starts. It dies at the server's renewal (8
 *   hours at most); a new shell or chat gets the new one.
 *
 * `ADE_GH_TOKEN_SOURCE=account_app` marks a `GH_TOKEN` ADE set (the fallback,
 * or the shim for its child), so an ADE process started from such a shell
 * does not take it as an "environment" token. It names who set the token
 * (ADE), not which of the account's two it is: the App token and the `gh`
 * login copy both come from the account, and the shim asks again on each run.
 * The login copy reaches every session here, automations too, as the same
 * login does through `gh` on the machine that shared it.
 */

/** How long a shell waits on the App token when the account's `gh` login copy can answer instead. */
const APP_LOOKUP_WITH_FALLBACK_MS = 20_000;

export const GH_TOKEN_SOURCE_ENV = "ADE_GH_TOKEN_SOURCE";
export const GH_TOKEN_SOURCE_ACCOUNT_APP = "account_app";

/** Every variable `gh` reads a token from (`gh help environment`). */
const GH_TOKEN_ENV_KEYS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"] as const;

/** A cached installation answer the synchronous path may still use. */
const GRANT_STALE_MAX_MS = 24 * 60 * 60_000;

/** True when `env` carries a GitHub token that ADE did not add. */
export function envHasOwnGithubToken(env: NodeJS.ProcessEnv): boolean {
  if (env[GH_TOKEN_SOURCE_ENV] === GH_TOKEN_SOURCE_ACCOUNT_APP) {
    return GH_TOKEN_ENV_KEYS.some((key) => key !== "GH_TOKEN" && Boolean(env[key]?.trim()));
  }
  return GH_TOKEN_ENV_KEYS.some((key) => Boolean(env[key]?.trim()));
}

/**
 * True when `gh` has a login for github.com: `hosts.yml` lists the host. The
 * file holds the user name for a keyring login and the token for a file
 * login; either way `gh` uses it.
 */
export function ghHasOwnGithubLogin(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const raw = fs.readFileSync(path.join(ghConfigDir(env), "hosts.yml"), "utf8");
    return raw.split(/\r?\n/).some((line) => /^["']?github\.com["']?\s*:/.test(line));
  } catch {
    return false;
  }
}

/** The environment token value for the "environment" credential, ignoring one ADE added for `gh`. */
export function readOwnEnvironmentGithubToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const fromAde = env[GH_TOKEN_SOURCE_ENV] === GH_TOKEN_SOURCE_ACCOUNT_APP;
  for (const key of ["ADE_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] as const) {
    if (key === "GH_TOKEN" && fromAde) continue;
    const value = env[key]?.trim();
    if (value) return value;
  }
  return null;
}

export type GithubSessionEnv = Record<string, string>;

export function createGithubSessionEnv(deps: {
  /** The account App token, asking the server when the cache is stale. */
  readAccountAppToken: () => Promise<string | null>;
  /** The cached account App token, no request. */
  peekAccountAppToken: () => string | null;
  /** The account's copy of a `gh` login adopted on this machine, no request. */
  peekAccountGhToken?: () => string | null;
  /** The stored personal access token (local or synced from account), no request. */
  peekAccountPatToken?: () => string | null;
  readGrant: AppGrantReader;
  /** The owner of the project's GitHub repository, or null. */
  readRepoOwner: () => Promise<string | null>;
  /**
   * The owner from the repository's own config file, no process started; null
   * when it does not say. Lets the first chat of a project know the owner.
   */
  peekRepoOwner?: () => string | null;
  hasOwnGhLogin?: (env: NodeJS.ProcessEnv) => boolean;
  now?: () => number;
  /**
   * False for a service with no account App client (a repository lookup with
   * no account). It must not replace the process-wide shell answer: running
   * shells would then get no token while the account is still connected.
   */
  answersShells?: boolean;
}) {
  const now = deps.now ?? (() => Date.now());
  const hasOwnGhLogin = deps.hasOwnGhLogin ?? ghHasOwnGithubLogin;
  let lastOwner: string | null = null;
  let warming: Promise<unknown> | null = null;

  /** The per-call shim for `owner` (or ownerless session when null), or null when the shim is off. */
  const shimFor = (env: NodeJS.ProcessEnv, owner: string | null): GithubSessionEnv | null => {
    const shim = githubShellShimEnv(env, owner);
    if (!shim) return null;
    // A frozen token an older ADE parent left would outlive its renewal: empty it.
    if (env[GH_TOKEN_SOURCE_ENV] === GH_TOKEN_SOURCE_ACCOUNT_APP) {
      return { ...shim, GH_TOKEN: "", [GH_TOKEN_SOURCE_ENV]: "" };
    }
    return shim;
  };
  const envFor = (token: string, env: NodeJS.ProcessEnv, owner: string): GithubSessionEnv =>
    shimFor(env, owner) ?? frozenEnv(token);
  /** The token in the session's environment, marked as ADE's (no per-call shim). */
  const frozenEnv = (token: string): GithubSessionEnv => ({ GH_TOKEN: token, [GH_TOKEN_SOURCE_ENV]: GH_TOKEN_SOURCE_ACCOUNT_APP });
  const accountGhToken = (): string | null => {
    try {
      return deps.peekAccountGhToken?.()?.trim() || null;
    } catch {
      return null;
    }
  };
  const accountPatToken = (): string | null => {
    try {
      const value = deps.peekAccountPatToken?.()?.trim() || null;
      // GitHub's upload endpoint refuses App tokens (`ghu_` / `ghs_`), so never hand one out here.
      return value && !/^gh[us]_/.test(value) ? value : null;
    } catch {
      return null;
    }
  };
  /** The account App token when the owner's installation exists, with whether it can write git. */
  const appTokenGrantFor = async (owner: string): Promise<{ token: string; canWriteGit: boolean } | null> => {
    const token = await deps.readAccountAppToken();
    if (!token) return null;
    const grant = await deps.readGrant(owner, token, { identity: "account_app" });
    if (!grant?.installed) return null;
    return { token, canWriteGit: appGrantAllowsCapability(grant, "git") };
  };

  /**
   * The App token for `owner`, else the account's `gh` login copy (and for
   * git transport, the stored PAT), else null. For git transport, prefer a
   * write-capable App token, then a write-capable `gh`/PAT fallback, and keep
   * a read-only App token available when no fallback exists so private
   * `git fetch`/`pull`/`clone` still work. With a fallback to answer instead,
   * a slow App renewal does not hold the caller past `APP_LOOKUP_WITH_FALLBACK_MS`
   * (under the shim's own 48 s wait).
   */
  const appTokenOrCopy = async (owner: string | null, capability: "read" | "git" = "read"): Promise<string | null> => {
    const readFallback = () => (capability === "git" ? (accountGhToken() ?? accountPatToken()) : accountGhToken());
    const fallback = readFallback();
    const lookup = owner ? appTokenGrantFor(owner).catch(() => null) : Promise.resolve(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const appGrant = fallback
      ? await Promise.race([lookup, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), APP_LOOKUP_WITH_FALLBACK_MS); })])
        .finally(() => clearTimeout(timer))
      : await lookup;
    // Read again: a copy removed during the wait is not handed out.
    const currentFallback = fallback ? readFallback() : null;
    if (capability === "git") {
      if (appGrant?.canWriteGit) return appGrant.token;
      return currentFallback ?? appGrant?.token ?? null;
    }
    return appGrant?.token ?? currentFallback;
  };

  /**
   * The shim's question, on every `gh` or `git` run: the current account App
   * token when the owner's installation allows the operation, else the
   * account's `gh` login copy (and for `git`, the saved PAT), else null (the
   * shim steps aside). Cached answers mostly: the token client and the grant
   * reader keep theirs, so a run costs no request. An upload gets only a
   * non-App token (`gh` login copy or PAT), with no request at all.
   */
  const tokenForOwner = async (requestedOwner: string | null, options?: { use?: GithubShellTokenUse }): Promise<string | null> => {
    if (options?.use === GH_TOKEN_USE_UPLOAD) return accountGhToken() ?? accountPatToken();
    if (options?.use === GH_TOKEN_USE_GIT) return await appTokenOrCopy(requestedOwner ?? lastOwner, "git");
    return await appTokenOrCopy(requestedOwner ?? lastOwner, "read");
  };
  if (deps.answersShells !== false) setGithubShellTokenAnswer(tokenForOwner);

  const needsToken = (env: NodeJS.ProcessEnv): boolean => !envHasOwnGithubToken(env) && !hasOwnGhLogin(env);

  /** For a process about to start (a shell or a CLI session). Never throws. */
  const forSession = async (env: NodeJS.ProcessEnv): Promise<GithubSessionEnv | null> => {
    try {
      if (!needsToken(env)) return null;
      const owner = await deps.readRepoOwner();
      lastOwner = owner;
      // No GitHub owner (no remote yet, or a scout workspace): still attach
      // the live shim when the account holds any git/gh credential, else
      // fall back to the frozen `gh` login copy.
      if (!owner) {
        const ghCopy = accountGhToken();
        if (ghCopy || accountPatToken() || deps.peekAccountAppToken()) {
          const shim = shimFor(env, null);
          if (shim) return shim;
        }
        return ghCopy ? frozenEnv(ghCopy) : null;
      }
      const token = await appTokenOrCopy(owner);
      if (token) return envFor(token, env, owner);
      return accountPatToken() ? shimFor(env, owner) : null;
    } catch {
      return null;
    }
  };

  const warm = (env: NodeJS.ProcessEnv): void => {
    if (warming) return;
    warming = forSession(env).finally(() => {
      warming = null;
    });
  };

  /**
   * For a synchronous environment build (a chat's): cached values only. With
   * the owner known but the token or the installation answer not cached, the
   * chat still gets the shim, which asks for the token on each run (and steps
   * aside while ADE has none). With no owner yet, or the shim off, a cold
   * cache answers null. Either way the cache fills itself for the next process.
   */
  const peekForSession = (env: NodeJS.ProcessEnv): GithubSessionEnv | null => {
    try {
      if (!needsToken(env)) return null;
      if (!lastOwner) lastOwner = deps.peekRepoOwner?.() ?? null;
      const owner = lastOwner;
      if (!owner) {
        warm(env);
        const ghCopy = accountGhToken();
        if (ghCopy || accountPatToken() || deps.peekAccountAppToken()) {
          const shim = shimFor(env, null);
          if (shim) return shim;
        }
        return ghCopy ? frozenEnv(ghCopy) : null;
      }
      const token = deps.peekAccountAppToken();
      const cached = token ? deps.readGrant.peek?.(owner, "account_app", token) ?? null : null;
      if (!token || !cached || now() - cached.checkedAt > GRANT_STALE_MAX_MS) {
        warm(env);
        const ghCopy = accountGhToken();
        return ghCopy ? envFor(ghCopy, env, owner) : shimFor(env, owner);
      }
      if (cached.stale) warm(env);
      const answer = cached.grant?.installed ? token : accountGhToken();
      if (answer) return envFor(answer, env, owner);
      return accountPatToken() ? shimFor(env, owner) : null;
    } catch {
      return null;
    }
  };

  return { forSession, peekForSession, tokenForOwner };
}

export type GithubSessionEnvProvider = ReturnType<typeof createGithubSessionEnv>;
