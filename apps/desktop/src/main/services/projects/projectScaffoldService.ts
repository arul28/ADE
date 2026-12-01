import {
  ADE_GIT_CREDENTIAL_HELPER_KEY,
  adeGitCredentialHelperValue,
  cloudAdeLauncherPath,
} from "../../../../../ade-cli/src/services/github/gitCredentialHelper";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  CloneProjectInput,
  CloneProjectResult,
  CreateProjectInput,
  CreateProjectResult,
  ListMyGitHubReposInput,
  ListMyGitHubReposResult,
  MyGitHubRepoSummary,
} from "../../../shared/types/core";
import { codedError } from "../../../shared/codedError";
import { AdeExpectedError, expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { isFsAccessRefusal } from "../../../shared/fsAccessRefusal";
import { GitTimeoutError, gitCommandError, isGitRemoteSignInFailure, resolveGitExecutable, runGit } from "../git/git";
import { GIT_HEADLESS_PROMPT_ENV, GIT_NO_LAZY_FETCH_ENV } from "../git/gitReadEnv";
import { terminateProcessTree } from "../shared/processExecution";
import { githubAuthHeaderGitEnv, githubHttpsRemoteOwner } from "../git/gitTransportAuth";
import { isAdeCloudComputer } from "../adeCloud/cloudComputerRules";
import type { Logger } from "../logging/logger";
import type { createGithubService } from "../github/githubService";
import { canonicalGitOriginUrl, resolveGithubRemoteRepo } from "../github/githubSshAlias";
import { githubRepoSlugsEqual, parseGithubRemoteUrl, type GithubRepoSlug } from "../../../shared/githubRemote";
import { pathKey } from "../shared/pathCompare";
import { readGitConfigOriginUrl } from "./recentProjectSummary";
import { resolveGitMetadataDirectory } from "./worktreeParent";
import { initializeOrRepairAdeProject } from "./adeProjectService";
import { ensureProjectLocalDatabase } from "./projectLocalDatabase";
import { redactGitOutput } from "../../utils/redaction";
import { BRAND } from "../../../shared/brand";

type GithubService = ReturnType<typeof createGithubService>;

const GITIGNORE_CONTENT = [
  "node_modules/",
  "dist/",
  "build/",
  ".DS_Store",
  ".env",
  ".env.*",
  "*.log",
  "",
].join("\n");

const REPO_LIST_CACHE_TTL_MS = 60_000;

const CLONE_TIMEOUT_MESSAGE =
  "The clone took longer than 5 minutes and was stopped. Try again on a faster connection, or clone it in a terminal and open the folder.";

/** Why a clone failed, in the closed set its analytics carry. */
export type ProjectCloneFailureKind = "timeout" | "auth" | "network" | "exists" | "other";

/** The kind of each failed `git clone`, set where git's own output is still at hand. */
const cloneFailureKinds = new WeakMap<Error, ProjectCloneFailureKind>();

/** The closed kind of a clone failure thrown by {@link createProjectScaffoldService}'s `cloneRepository`. */
export function projectCloneFailureKind(error: unknown): ProjectCloneFailureKind {
  if (!(error instanceof Error)) return "other";
  if ((error as Error & { code?: unknown }).code === "target_exists") return "exists";
  return cloneFailureKinds.get(error) ?? "other";
}

function validateProjectName(name: string): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed.length) {
    throw new Error("Project name is required.");
  }
  if (trimmed.length > 100) {
    throw new Error("Project name must be 100 characters or fewer.");
  }
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    throw new Error("Project name cannot contain path separators.");
  }
  if (trimmed.startsWith(".")) {
    throw new Error("Project name cannot start with a dot.");
  }
  if (trimmed.includes("\0")) {
    throw new Error("Project name contains an invalid character.");
  }
  return trimmed;
}

function isDirectoryNonEmpty(dirPath: string): boolean {
  try {
    const entries = fs.readdirSync(dirPath);
    return entries.length > 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    if (isFsAccessRefusal(error)) {
      throw new AdeExpectedError(`${BRAND.NAME} can't read the folder ${dirPath}. Choose a folder you can open.`, "user", { cause: error });
    }
    throw error;
  }
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Make sure `dirPath` is a folder, creating it and its parents when it is not.
 * On Windows, Node's recursive mkdir of a drive root that is there (`D:\`)
 * fails with EPERM, so a folder that exists is never made again; a folder this
 * account may not create is a plain answer naming it.
 */
function ensureDirectory(dirPath: string): void {
  if (isExistingDirectory(dirPath)) return;
  try {
    fs.mkdirSync(dirPath, { recursive: true });
  } catch (error) {
    // Made meanwhile by someone else, or a root Node refused to make: it is there.
    if (isExistingDirectory(dirPath)) return;
    if (isFsAccessRefusal(error)) throw new AdeExpectedError(folderRefusalMessage(dirPath, error), "user", { cause: error });
    throw error;
  }
}

/**
 * Name the folder the refusal was about: the deepest one that is there, where
 * the new folder would have gone. A drive that is not there (`D:\projects` with
 * no `D:`) is named as missing.
 */
function folderRefusalMessage(dirPath: string, error: unknown): string {
  let existing = path.resolve((error as NodeJS.ErrnoException | null)?.path || dirPath);
  while (!isExistingDirectory(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return `${BRAND.NAME} can't find ${existing} on this computer. Pick another location.`;
    existing = parent;
  }
  return `${BRAND.NAME} can't create a folder in ${existing}. Pick another location.`;
}

type CloneTarget = {
  url: string;
  repo: GithubRepoSlug;
  parentDir: string;
  rootPath: string;
};

/** Where a clone of `input` lands, with the same checks and coded errors as the clone itself. */
async function resolveCloneTarget(input: CloneProjectInput): Promise<CloneTarget> {
  const url = (input.url ?? "").trim();
  if (!url) {
    throw codedError("Enter a GitHub repository URL.", "invalid_github_url");
  }
  const repo = await resolveGithubRemoteRepo(url);
  if (!repo) {
    throw codedError("Only GitHub repository URLs are supported.", "invalid_github_url");
  }
  const parentDir = (input.parentDir ?? "").trim();
  if (!parentDir.length) {
    throw new Error("Parent directory is required.");
  }
  const explicitName = (input.name ?? "").trim();
  const name = validateProjectName(explicitName.length > 0 ? explicitName : repo.repo);
  return { url, repo, parentDir, rootPath: path.join(parentDir, name) };
}

export type CloneRepositoryOptions = {
  /**
   * A folder that already holds a complete checkout of this repository is
   * the answer, with no clone. Without it, any folder there is `target_exists`.
   */
  reuseExistingCheckout?: boolean;
  /** Runs before a real clone only (not before a reuse or a join): a storage preflight. */
  beforeClone?: () => Promise<void>;
  /** Wraps a real clone only: a keep-awake hold. */
  wrapClone?: <T>(run: () => Promise<T>) => Promise<T>;
  /**
   * A DAEX Cloud computer's first setup: clone without file contents
   * (`cloneArgsFor`). Anywhere else, or where lazy fetches could not sign in,
   * the clone is a full one.
   */
  partialClone?: boolean;
};

/**
 * `git clone`'s arguments. A partial clone (`--filter=blob:none`) downloads
 * commits and trees only; checkout brings the files it needs, and any other
 * file version comes from GitHub when something reads it. It is used only on
 * a DAEX Cloud computer that asked for it and can record `daex git
 * credential` (`credentialLauncher`), so those later fetches sign in, a
 * plain `git` in a terminal too. A person's own computer clones in full.
 */
export function cloneArgsFor(args: { url: string; rootPath: string; partialClone: boolean; credentialLauncher: string | null }): string[] {
  const partial = args.partialClone && args.credentialLauncher !== null;
  // `--` so a URL that starts with "-" cannot be read as a git option.
  return ["clone", ...(partial ? ["--filter=blob:none"] : []), "--", args.url, args.rootPath];
}

/** The wait before a partial clone's second try at recording its sign-in helper. */
const PARTIAL_CLONE_HELPER_RETRY_MS = 1_000;

/** How long a partial clone's history fill may run, all its steps together, before it is stopped. */
const HISTORY_FILL_LIMIT_MS = 20 * 60_000;

/**
 * The filter of the fill's fetch on a git without `backfill`: one no file
 * reaches, so it takes every file. A filtered fetch's pack is marked as the
 * partial clone's own; an unfiltered one's is not, and git 2.39's gc then
 * drops every file in it again. The copy's saved filter stays blob:none.
 */
const HISTORY_FILL_FILTER = "blob:limit=4g";

type BackgroundGitRun = { exitCode: number | null; stderr: string; timedOut: boolean; missing: number };

/**
 * One git command for the history fill: lowest CPU priority, its own process
 * group off Windows (backfill and a lazy fetch run child gits that a kill of
 * the parent alone leaves running), stopped at `deadline` or when this process
 * exits. `missing` counts the stdout lines that start with "?" (rev-list's
 * `--missing=print`).
 */
function runBackgroundGit(git: string, args: string[], cwd: string, deadline: number, env: NodeJS.ProcessEnv = {}): Promise<BackgroundGitRun> {
  return new Promise((resolve) => {
    const ownGroup = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = spawn(git, args, {
        cwd,
        env: { ...process.env, ...GIT_HEADLESS_PROMPT_ENV, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: ownGroup,
      });
    } catch (error) {
      resolve({ exitCode: null, stderr: error instanceof Error ? error.message : String(error), timedOut: false, missing: 0 });
      return;
    }
    try {
      if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW);
    } catch {
      // Runs at normal priority: still in the background.
    }
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4_096) stderr += chunk.toString("utf8");
    });
    let missing = 0;
    let atLineStart = true;
    child.stdout?.on("data", (chunk: Buffer) => {
      for (const byte of chunk) {
        if (atLineStart && byte === 0x3f) missing += 1;
        atLineStart = byte === 0x0a;
      }
    });
    const stop = (): void => {
      if (ownGroup && typeof child.pid === "number") {
        try {
          process.kill(-child.pid, "SIGTERM");
          return;
        } catch {
          // The group is gone already, or never formed: stop the child itself.
        }
      }
      terminateProcessTree(child, "SIGTERM");
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, Math.max(0, deadline - Date.now()));
    timer.unref?.();
    // Detached, the group outlives this process; it must not outlive its limit.
    process.once("exit", stop);
    const settle = (exitCode: number | null, error?: string): void => {
      clearTimeout(timer);
      process.removeListener("exit", stop);
      resolve({ exitCode, stderr: error ?? stderr, timedOut, missing });
    };
    child.on("error", (error) => settle(null, error.message));
    child.on("close", (exitCode) => settle(exitCode));
  });
}

/**
 * Marks the copy's `maintenance.auto = false` as the history fill's own,
 * written with it and removed with it, so a later brain can take back a value
 * a killed fill left and never one the person set.
 */
const HISTORY_FILL_MARKER_KEY = "daex.historyFill";
const HISTORY_FILL_MARKER_VALUE = "running";

/** Folders whose history fill runs in this process now. */
const fillsRunning = new Set<string>();

/**
 * At a DAEX Cloud brain's start, for each of its projects: a history fill
 * that died with an earlier brain left automatic maintenance off. When the
 * marker says this fill set it and no fill runs, both keys go. The fill is
 * not started again.
 */
export async function clearStaleHistoryFillPause(rootPath: string, logger: Pick<Logger, "info" | "warn">): Promise<void> {
  if (fillsRunning.has(rootPath)) return;
  const configure = (args: string[]) => runGit(["config", "--local", ...args], { cwd: rootPath, timeoutMs: 10_000 })
    .catch(() => ({ exitCode: 1, stdout: "" }));
  const marker = await configure(["--get", HISTORY_FILL_MARKER_KEY]);
  if (marker.exitCode !== 0 || marker.stdout.trim() !== HISTORY_FILL_MARKER_VALUE) return;
  const maintenance = await configure(["--get", "maintenance.auto"]);
  if (maintenance.exitCode === 0 && maintenance.stdout.trim() === "false") await configure(["--unset", "maintenance.auto"]);
  await configure(["--unset", HISTORY_FILL_MARKER_KEY]);
  logger.info("project_scaffold.history_fill_pause_cleared", { rootPath });
}

/**
 * Fills a partial clone's history in the background, so `log -p`, blame and
 * diffs of old commits stop fetching one file at a time (on git 2.39 a blame
 * of a file with 221 revisions took 76 s that way). Called once per DAEX Cloud
 * lane setup, after its launch is set up and its chat started.
 *
 * `git backfill` (git 2.49 and newer) where git has it; otherwise one fetch
 * of the default branch's whole history with every file (`--refetch`). Either
 * way the history of HEAD is then checked for missing objects. Lowest CPU
 * priority, its own process group, stopped at its time limit or when this
 * process exits, never retried, not on the computer's busy list (it keeps
 * nothing awake), and one log line with the outcome. The copy stays a partial
 * clone: other branches' files still come as they are read.
 *
 * While it runs, git's automatic maintenance is off in the copy: each lazy
 * fetch an agent's command makes would otherwise start a background repack.
 * The default comes back when the fill ends, whatever its outcome, or when
 * this process exits; after a crash, at the next brain start
 * (`clearStaleHistoryFillPause`). The marker key says the setting is ours.
 */
export function startPartialCloneBackfill(rootPath: string, logger: Pick<Logger, "info" | "warn">): void {
  void (async () => {
    const startedAt = Date.now();
    const deadline = startedAt + HISTORY_FILL_LIMIT_MS;
    const configure = (args: string[]) => runGit(["config", "--local", ...args], { cwd: rootPath, timeoutMs: 10_000 })
      .catch(() => ({ exitCode: 1, stdout: "" }));
    // A full clone (the fallback when its sign-in helper could not be recorded) has nothing to fill.
    if ((await configure(["--get", "remote.origin.partialclonefilter"])).exitCode !== 0) return;
    let git: string;
    try {
      git = await resolveGitExecutable();
    } catch (error) {
      logger.warn("project_scaffold.history_fill", { rootPath, outcome: "failed", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    // Only a value this fill set is taken back; a person's own stays. The
    // marker goes first, so a crash between the two writes leaves nothing
    // that is not recognizably ours.
    const pausedMaintenance = (await configure(["--get", "maintenance.auto"])).exitCode === 1
      && (await configure([HISTORY_FILL_MARKER_KEY, HISTORY_FILL_MARKER_VALUE])).exitCode === 0
      && (await configure(["maintenance.auto", "false"])).exitCode === 0;
    // At this process's exit there is no time for an async git: the same two unsets, synchronously.
    const restoreAtExit = (): void => {
      for (const key of ["maintenance.auto", HISTORY_FILL_MARKER_KEY]) {
        spawnSync(git, ["config", "--local", "--unset", key], { cwd: rootPath, stdio: "ignore", timeout: 5_000, windowsHide: true });
      }
    };
    fillsRunning.add(rootPath);
    if (pausedMaintenance) process.once("exit", restoreAtExit);
    let method: "backfill" | "refetch" = "backfill";
    let missing: number | null = null;
    let run: BackgroundGitRun;
    try {
      run = await runBackgroundGit(git, ["backfill"], rootPath, deadline);
      if (run.exitCode !== 0 && !run.timedOut && /is not a git command/i.test(run.stderr)) {
        method = "refetch";
        run = await runBackgroundGit(
          git,
          ["fetch", "--quiet", "--refetch", "--no-tags", "--no-write-fetch-head", `--filter=${HISTORY_FILL_FILTER}`, "origin", "HEAD"],
          rootPath,
          deadline,
        );
      }
      if (run.exitCode === 0) {
        // A check of what is here, never a download of what is not.
        const check = await runBackgroundGit(git, ["rev-list", "--objects", "--missing=print", "HEAD"], rootPath, deadline, GIT_NO_LAZY_FETCH_ENV);
        if (check.exitCode === 0) missing = check.missing;
        else run = check;
      }
    } finally {
      process.removeListener("exit", restoreAtExit);
      if (pausedMaintenance) await configure(["--unset", "maintenance.auto"]);
      // Also when it was written alone (the second write failed).
      await configure(["--unset", HISTORY_FILL_MARKER_KEY]);
      fillsRunning.delete(rootPath);
    }
    const outcome = run.timedOut ? "timed_out" : run.exitCode !== 0 ? "failed" : missing === 0 ? "done" : "incomplete";
    const fields = {
      rootPath,
      method,
      outcome,
      ms: Date.now() - startedAt,
      ...(missing !== null ? { missing } : {}),
      ...(outcome === "failed" || outcome === "timed_out" ? { exitCode: run.exitCode, error: redactGitOutput(run.stderr.trim()).slice(-300) } : {}),
    };
    if (outcome === "done") logger.info("project_scaffold.history_fill", fields);
    else logger.warn("project_scaffold.history_fill", fields);
  })();
}

/**
 * Clones running in this process, by target folder. Module-wide because every
 * caller (desktop IPC, phone, CLI, brain RPC) makes its own service, and two
 * clones into one folder would race: the loser's rollback deletes the
 * winner's folder mid-clone.
 */
const clonesInFlight = new Map<string, { repo: GithubRepoSlug; result: Promise<CloneProjectResult> }>();

/**
 * True when `rootPath` is itself a complete checkout whose `origin` is `repo`
 * (https, ssh or an alias, any case). A clone killed part-way is not one.
 */
async function isCompleteCheckoutOf(rootPath: string, repo: GithubRepoSlug, logger: Logger): Promise<boolean> {
  // Reads `rootPath/.git` only, so a plain folder inside another checkout never
  // answers with that checkout's origin.
  const origin = readGitConfigOriginUrl(rootPath);
  if (!githubRepoSlugsEqual(parseGithubRemoteUrl(canonicalGitOriginUrl(origin)), repo)) return false;
  // `git clone` writes HEAD before it checks files out; the index appears only
  // when the checkout finishes, and `index.lock` is there while it runs.
  const gitDir = resolveGitMetadataDirectory(rootPath);
  if (!gitDir || !fs.existsSync(path.join(gitDir, "index")) || fs.existsSync(path.join(gitDir, "index.lock"))) return false;
  try {
    const head = await runGit(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: rootPath, timeoutMs: 10_000 });
    return head.exitCode === 0;
  } catch (error) {
    // A real checkout then answers target_exists; say why.
    logger.warn("project_scaffold.clone_reuse_check_failed", {
      rootPath,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 16);
}

export function createProjectScaffoldService({
  logger,
  githubService,
}: {
  logger: Logger;
  githubService: GithubService;
}) {
  let cachedRepos: { tokenHash: string; expiresAt: number; repos: MyGitHubRepoSummary[] } | null = null;

  const warmLocalDatabase = async (rootPath: string, eventName: string): Promise<void> => {
    try {
      await ensureProjectLocalDatabase(rootPath, logger);
    } catch (dbErr) {
      logger.warn(eventName, {
        rootPath,
        error: dbErr instanceof Error ? dbErr.message : String(dbErr),
      });
    }
  };

  const createLocalProject = async (input: CreateProjectInput): Promise<CreateProjectResult> => {
    const name = validateProjectName(input.name);
    const parentDir = (input.parentDir ?? "").trim();
    if (!parentDir.length) {
      throw new Error("Parent directory is required.");
    }

    const rootPath = path.join(parentDir, name);

    if (fs.existsSync(rootPath) && isDirectoryNonEmpty(rootPath)) {
      throw codedError("A folder already exists at that path.", "target_exists");
    }

    // Track whether WE created the dir so failures only roll back our own work.
    // Without this, a partial scaffold (git init or README write) leaves a
    // non-empty dir that the `target_exists` guard rejects on retry.
    const preexisted = fs.existsSync(rootPath);
    ensureDirectory(rootPath);

    try {
      const initRes = await runGit(["init", "--initial-branch=main"], { cwd: rootPath, timeoutMs: 15_000 });
      if (initRes.exitCode !== 0) {
        const fallbackInit = await runGit(["init"], { cwd: rootPath, timeoutMs: 15_000 });
        if (fallbackInit.exitCode !== 0) {
          const raw = fallbackInit.stderr.trim();
          throw gitCommandError(raw, `git init failed: ${redactGitOutput(raw) || `exit ${fallbackInit.exitCode}`}`);
        }
        const symbolicRef = await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], {
          cwd: rootPath,
          timeoutMs: 5_000,
        });
        if (symbolicRef.exitCode !== 0) {
          logger.warn("project_scaffold.symbolic_ref_failed", {
            rootPath,
            stderr: symbolicRef.stderr.trim(),
          });
        }
      }

      fs.writeFileSync(path.join(rootPath, "README.md"), `# ${name}\n`, "utf8");
      fs.writeFileSync(path.join(rootPath, ".gitignore"), GITIGNORE_CONTENT, "utf8");
      initializeOrRepairAdeProject(rootPath, { logger, mode: "shared" });
      await warmLocalDatabase(rootPath, "project_scaffold.local_db_warm_failed");

      return { rootPath };
    } catch (err) {
      if (!preexisted) {
        try {
          fs.rmSync(rootPath, { recursive: true, force: true });
        } catch (cleanupErr) {
          logger.warn("project_scaffold.create_rollback_failed", {
            rootPath,
            error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
          });
        }
      }
      throw err;
    }
  };

  /**
   * Clone `input` into its folder. A second clone into a folder whose clone
   * is still running waits for that one and gets the same folder (another
   * repository there is `target_exists`). `options` say what a real clone
   * needs; a join uses the running clone's.
   */
  const cloneRepository = async (
    input: CloneProjectInput,
    options: CloneRepositoryOptions = {},
  ): Promise<CloneProjectResult> => {
    const target = await resolveCloneTarget(input);
    return await joinOrClone(input, target, options, true);
  };

  const joinOrClone = async (
    input: CloneProjectInput,
    target: CloneTarget,
    options: CloneRepositoryOptions,
    retryAfterFailedJoin: boolean,
  ): Promise<CloneProjectResult> => {
    const key = pathKey(path.resolve(target.rootPath));
    const running = clonesInFlight.get(key);
    if (running) {
      if (!githubRepoSlugsEqual(running.repo, target.repo)) {
        throw codedError("A folder already exists at that path.", "target_exists");
      }
      if (!retryAfterFailedJoin) return await running.result;
      try {
        return await running.result;
      } catch (error) {
        // The joined clone failed with its own settings (another GitHub
        // sign-in, say). This request runs once with its own, and never again.
        logger.info("project_scaffold.clone_join_failed_retrying", {
          rootPath: target.rootPath,
          error: error instanceof Error ? error.message : String(error),
        });
        if (clonesInFlight.get(key) === running) clonesInFlight.delete(key);
        return await joinOrClone(input, target, options, false);
      }
    }
    const wrapClone = options.wrapClone ?? (<T,>(run: () => Promise<T>) => run());
    // No await between the lookup above and the set below, so two clones can't both start.
    const entry = {
      repo: target.repo,
      result: (async (): Promise<CloneProjectResult> => {
        if (options.reuseExistingCheckout && await isCompleteCheckoutOf(target.rootPath, target.repo, logger)) {
          return { rootPath: target.rootPath };
        }
        return await wrapClone(async () => {
          await options.beforeClone?.();
          return await cloneIntoTarget(input, target, options.partialClone === true);
        });
      })(),
    };
    clonesInFlight.set(key, entry);
    try {
      return await entry.result;
    } finally {
      // A failure is shared with whoever joined, then forgotten, so a retry clones again.
      if (clonesInFlight.get(key) === entry) clonesInFlight.delete(key);
    }
  };

  /**
   * Whether this computer has a GitHub sign-in git can use for this owner's
   * repository: environment, gh, the saved token, or the account's sign-ins
   * (the App sign-in only where the owner's installation lets it write).
   */
  const hasOwnGithubSignIn = async (owner: string | null): Promise<boolean> => {
    try {
      await githubService.getGitTransportTokenOrThrowAsync({ owner });
      return true;
    } catch (error) {
      logger.info("project_scaffold.clone_no_own_github_sign_in", { error: error instanceof Error ? error.name : "unknown" });
      return false;
    }
  };

  /**
   * On an ADE Cloud computer only: the clone's local config gets an empty
   * `credential.https://github.com.helper` (no system or global helper runs,
   * or stores ADE's token, for this clone), then `ade git credential` by its
   * launcher's absolute path, so a plain `git push` in a terminal there signs
   * in (`gitCredentialHelper.ts`). On a person's own computer nothing is
   * recorded: ADE's own git passes the token per command, and the person's
   * git setup works as in any repository. Best effort: a failure is logged.
   * True when the helper is recorded.
   */
  const recordCloudCredentialHelper = async (rootPath: string, launcher: string | null): Promise<boolean> => {
    if (!isAdeCloudComputer()) return false;
    if (!launcher) {
      logger.warn("project_scaffold.clone_credential_helper_skipped", { reason: "no_launcher" });
      return false;
    }
    const configure = (args: string[]) => runGit(["config", "--local", ...args], { cwd: rootPath, timeoutMs: 10_000 })
      .catch((error: unknown) => ({ exitCode: 1, stderr: error instanceof Error ? error.message : String(error) }));
    for (const [index, value] of ["", adeGitCredentialHelperValue(launcher)].entries()) {
      const result = await configure(["--add", ADE_GIT_CREDENTIAL_HELPER_KEY, value]);
      if (result.exitCode === 0) continue;
      logger.warn("project_scaffold.clone_credential_helper_failed", { step: index === 0 ? "reset" : "helper", error: redactGitOutput(String(result.stderr ?? "")).slice(0, 200) });
      // A reset with no helper after it would leave this clone with none at
      // all, not even the person's own: undo it (the clone is fresh, so these
      // entries are only ours).
      if (index > 0) {
        const undo = await configure(["--unset-all", ADE_GIT_CREDENTIAL_HELPER_KEY]);
        if (undo.exitCode !== 0) {
          logger.warn("project_scaffold.clone_credential_helper_undo_failed", { error: redactGitOutput(String(undo.stderr ?? "")).slice(0, 200) });
        }
      }
      return false;
    }
    return true;
  };

  const cloneIntoTarget = async (input: CloneProjectInput, target: CloneTarget, partialClone: boolean): Promise<CloneProjectResult> => {
    const { url, parentDir, rootPath } = target;

    if (fs.existsSync(rootPath) && isDirectoryNonEmpty(rootPath)) {
      throw codedError("A folder already exists at that path.", "target_exists");
    }

    ensureDirectory(parentDir);

    // `git clone` may create rootPath and partially populate it before failing
    // (auth prompt aborted, network drop, signature check). Without rollback,
    // the partial dir trips `target_exists` on retry. Only clean up dirs we
    // created ourselves.
    const preexistedRoot = fs.existsSync(rootPath);

    // Inject the available GitHub token via http.extraheader so private-repo
    // clones work in environments without a system credential helper. Using
    // the basic-auth shape (x-access-token:<token>) is the GitHub-recommended
    // form and avoids leaking the token via the URL in process listings.
    // A header from another computer (`input.githubAuthHeader`, a one-shot
    // clone sent here) is used for this clone only and never stored here.
    let authHeader = (input.githubAuthHeader ?? "").trim();
    const borrowedHeader = authHeader.length > 0;
    if (!authHeader) {
      try {
        const storedToken = await githubService.getGitTransportTokenOrThrowAsync({ owner: githubHttpsRemoteOwner(url) });
        const basic = Buffer.from(`x-access-token:${storedToken}`, "utf8").toString("base64");
        authHeader = `basic ${basic}`;
      } catch {
        authHeader = "";
      }
    }

    // The header goes to this one command through Git's config environment
    // (Git 2.31+, the same on every platform), never as `git clone -c …`:
    // that form saves it in the new repository's .git/config, where any
    // process, agent or copy of the folder can read the token. It also stays
    // out of the command line that process listings show. The empty entry
    // first resets a global header, so GitHub never sees two. Later, ADE's
    // own fetch and push pass this computer's token the same way
    // (`runGitWithGithubAuthFallback`); a computer with none of its own has
    // nothing to pass, which the result says (`githubSignInMissing`).
    const cloneEnv: NodeJS.ProcessEnv = authHeader ? githubAuthHeaderGitEnv(authHeader) : {};
    const credentialLauncher = isAdeCloudComputer() ? cloudAdeLauncherPath(resolveMachineAdeDir()) : null;
    const cloneArgs = cloneArgsFor({ url, rootPath, partialClone, credentialLauncher });
    const partial = cloneArgs.includes("--filter=blob:none");
    if (partialClone) logger.info("project_scaffold.clone_mode", { partial, ...(partial ? {} : { reason: "no_credential_helper" }) });

    /** Runs one `git clone`; a failure throws with its closed kind recorded. */
    const runClone = async (args: string[]): Promise<void> => {
      const cloneRes = await runGit(args, {
        cwd: parentDir,
        timeoutMs: 5 * 60_000,
        env: cloneEnv,
      });
      if (cloneRes.timedOut) {
        // Git's output then is only "Cloning into '…'…", which says nothing.
        const error = markExpected(new GitTimeoutError(CLONE_TIMEOUT_MESSAGE, cloneRes.stalled === true), "network");
        cloneFailureKinds.set(error, "timeout");
        throw error;
      }
      if (cloneRes.exitCode !== 0) {
        // `gitCommandError` scrubs git's text (it repeats the clone URL, query
        // and all), adds the sign-in hint, and marks an unreachable remote expected.
        const raw = cloneRes.stderr.trim() || `git clone failed (exit ${cloneRes.exitCode})`;
        const error = gitCommandError(raw);
        const signIn = isGitRemoteSignInFailure(raw);
        if (signIn && !expectedErrorKind(error)) markExpected(error, "user");
        cloneFailureKinds.set(error, signIn ? "auth" : expectedErrorKind(error) === "network" ? "network" : "other");
        throw error;
      }
    };

    try {
      await runClone(cloneArgs);

      let helperRecorded = await recordCloudCredentialHelper(rootPath, credentialLauncher);
      if (partial && !helperRecorded) {
        // Usually a moment's `.git/config.lock`: one more try.
        await new Promise((resolve) => setTimeout(resolve, PARTIAL_CLONE_HELPER_RETRY_MS));
        helperRecorded = await recordCloudCredentialHelper(rootPath, credentialLauncher);
      }
      if (partial && !helperRecorded) {
        // A partial copy fetches the file contents it lacks later, as they are
        // read, and the clone's sign-in lasted one command: with no helper a
        // private repository's would fail. Clone it whole instead.
        logger.warn("project_scaffold.partial_clone_without_credential_helper", { rootPath, fallback: "full_clone" });
        fs.rmSync(rootPath, { recursive: true, force: true });
        await runClone(cloneArgsFor({ url, rootPath, partialClone: false, credentialLauncher }));
        await recordCloudCredentialHelper(rootPath, credentialLauncher);
      }

      initializeOrRepairAdeProject(rootPath, { logger, mode: "shared" });
      await warmLocalDatabase(rootPath, "project_scaffold.clone_local_db_warm_failed");

      // Cloned with another computer's header: without a sign-in of its own,
      // this computer's fetch and push won't sign in. The caller says so.
      if (borrowedHeader && !await hasOwnGithubSignIn(githubHttpsRemoteOwner(url))) return { rootPath, githubSignInMissing: true };
      return { rootPath };
    } catch (err) {
      if (!preexistedRoot) {
        try {
          fs.rmSync(rootPath, { recursive: true, force: true });
        } catch (cleanupErr) {
          logger.warn("project_scaffold.clone_rollback_failed", {
            rootPath,
            error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
          });
        }
      }
      throw err;
    }
  };

  const listMyGitHubRepos = async (input: ListMyGitHubReposInput): Promise<ListMyGitHubReposResult> => {
    let token: string;
    try {
      token = await githubService.getReadTokenOrThrowAsync();
    } catch (err) {
      const wrapped = new Error("GitHub is not connected. Run gh auth login or add a PAT in Settings.") as Error & { code?: string };
      wrapped.code = "github_not_connected";
      (wrapped as any).cause = err;
      throw wrapped;
    }

    const tokenHash = hashToken(token);
    const now = Date.now();
    let repos: MyGitHubRepoSummary[];
    if (cachedRepos && cachedRepos.tokenHash === tokenHash && cachedRepos.expiresAt > now) {
      repos = cachedRepos.repos;
    } else {
      const collected: MyGitHubRepoSummary[] = [];
      const perPage = 100;
      const maxPages = 5;
      for (let page = 1; page <= maxPages; page += 1) {
        const { data } = await githubService.apiRequest<Array<Record<string, unknown>>>({
          method: "GET",
          path: "/user/repos",
          query: {
            per_page: perPage,
            sort: "pushed",
            affiliation: "owner,collaborator,organization_member",
            page,
          },
        });
        const items = Array.isArray(data) ? data : [];
        for (const item of items) {
          const owner = (item.owner as Record<string, unknown> | undefined)?.login;
          const fullName = item.full_name;
          const repoName = item.name;
          if (typeof owner !== "string" || typeof fullName !== "string" || typeof repoName !== "string") {
            continue;
          }
          collected.push({
            owner,
            name: repoName,
            fullName,
            isPrivate: Boolean(item.private),
            pushedAt: typeof item.pushed_at === "string" ? item.pushed_at : null,
            defaultBranch: typeof item.default_branch === "string" ? item.default_branch : "main",
            htmlUrl: typeof item.html_url === "string" ? item.html_url : "",
            cloneUrl: typeof item.clone_url === "string" ? item.clone_url : "",
            sshUrl: typeof item.ssh_url === "string" ? item.ssh_url : "",
          });
        }
        if (items.length < perPage) break;
      }
      repos = collected;
      cachedRepos = { tokenHash, expiresAt: now + REPO_LIST_CACHE_TTL_MS, repos };
    }

    const search = (input.search ?? "").trim().toLowerCase();
    const filtered = search.length > 0
      ? repos.filter((r) => r.fullName.toLowerCase().includes(search))
      : repos;

    return { repos: filtered };
  };

  const getDefaultParentDir = (recentProjects: { rootPath: string }[]): string => {
    const first = recentProjects?.[0]?.rootPath;
    if (typeof first === "string" && first.length > 0) {
      return path.dirname(first);
    }
    return path.join(os.homedir(), "Projects");
  };

  return {
    createLocalProject,
    cloneRepository,
    listMyGitHubRepos,
    getDefaultParentDir,
  };
}

export type ProjectScaffoldService = ReturnType<typeof createProjectScaffoldService>;
