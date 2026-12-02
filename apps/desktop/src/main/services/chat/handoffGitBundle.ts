import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentChatCrossMachineGitBundle,
  AgentChatCrossMachineHandoffCapsule,
} from "../../../shared/types/chat";
import { runGit, runGitOrThrow } from "../git/git";
import { runGitWithGithubAuthFallback } from "../git/gitTransportAuth";
import { GIT_NO_LAZY_FETCH_ENV } from "../git/gitReadEnv";
import { CROSS_MACHINE_FORK_ENCODED_BUDGET_BYTES } from "./crossMachineForkTransport";
import { BRAND } from "../../../shared/brand";

/**
 * Moves a branch's unpublished work between machines as one `git bundle`: the
 * commits origin does not have, plus a snapshot commit of the working tree
 * built in a private index (the user's staging and refs are never touched).
 * Applying it moves an existing branch only forward, never writes into a path
 * it did not create (except a clean ADE lane the caller hands it), and undoes
 * every step it took when a later one fails.
 */

/** Raw bundle cap. Past this the branch should simply be pushed. */
export const HANDOFF_GIT_BUNDLE_MAX_BYTES = 50 * 1024 * 1024;
/** No size in the copy: the raw cap, the transport frame and the untracked precheck all refuse with it. */
export const HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE =
  "This branch's changes are too large to send. Push the branch, then hand off again.";

/**
 * Untracked bytes past which packing is refused before hashing anything. Files
 * compress, so this is generous; it exists so a stray build folder that isn't
 * ignored fails in a second instead of after hashing gigabytes.
 */
const UNTRACKED_PRECHECK_MAX_BYTES = 4 * HANDOFF_GIT_BUNDLE_MAX_BYTES;

const GIT_TIMEOUT_MS = 120_000;
const SHA_PATTERN = /^[0-9a-f]{40,64}$/i;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const GITLINK_MODE = "160000";

const SNAPSHOT_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: BRAND.NAME,
  GIT_AUTHOR_EMAIL: "handoff@ade.invalid",
  GIT_COMMITTER_NAME: BRAND.NAME,
  GIT_COMMITTER_EMAIL: "handoff@ade.invalid",
};

/** Handoff ids may contain `:`, which a ref name cannot; key refs by a hash. */
function handoffRefPrefix(handoffId: string): string {
  return `refs/ade-handoff/${createHash("sha256").update(handoffId, "utf8").digest("hex").slice(0, 32)}`;
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ade-handoff-"));
}

function removeTempDir(dir: string): void {
  try {
    // maxRetries covers Windows handles that close a moment after git exits.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Best effort: a leftover temp dir holds no user data.
  }
}

async function gitOut(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return (await runGitOrThrow(args, { cwd, timeoutMs: GIT_TIMEOUT_MS, ...(env ? { env } : {}) })).trim();
}

/**
 * Waits between tries when another live git holds the lane's `index.lock`
 * (an editor's status refresh, ADE's own git panel). `runGit` only clears a
 * lock that is stale; a live one is released within moments.
 */
const INDEX_LOCK_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

function isIndexLockBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /index\.lock/.test(message) && /File exists|Another git process seems to be running/i.test(message);
}

/**
 * A step that writes the lane's index. Git refuses before it changes anything
 * when it cannot take the lock, so the same step can run again. The other
 * writer may have changed the lane during the wait, so `recheck` runs the
 * step's safety checks again before each retry, and throws to stop it (it
 * gets the lock error, to stop with that). A step that overwrites files
 * without asking (the snapshot checkout) must check in `recheck` that the
 * lane is exactly as ADE left it, so a retry never overwrites anyone's work.
 */
async function gitWriteOutWhenLockFrees(
  cwd: string,
  args: string[],
  recheck: (lockError: unknown) => Promise<void>,
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await gitOut(cwd, args);
    } catch (error) {
      const delay = INDEX_LOCK_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isIndexLockBusyError(error)) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      await recheck(error);
    }
  }
}

/**
 * The first added path that would overwrite or delete a file only this
 * machine has. A path `commit` tracks (a directory the change turns into a
 * file, say) is git's to replace, unless an untracked or ignored local file
 * sits inside it, which the replacement would delete.
 */
async function findLocalFileCollision(
  worktreePath: string,
  commit: string,
  added: string[],
): Promise<string | undefined> {
  for (const relPath of added) {
    if (!fs.existsSync(path.join(worktreePath, relPath))) continue;
    const tracked = await gitOut(worktreePath, ["ls-tree", "-r", "--name-only", commit, "--", relPath]);
    if (!tracked) return relPath;
    const local = await gitOut(worktreePath, ["ls-files", "--others", "-z", "--", relPath]);
    if (local.replace(/\0/g, "")) return relPath;
  }
  return undefined;
}

async function gitOk(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<boolean> {
  return (await runGit(args, { cwd, timeoutMs: GIT_TIMEOUT_MS, ...(env ? { env } : {}) })).exitCode === 0;
}

async function resolveCommit(cwd: string, ref: string): Promise<string | null> {
  const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd, timeoutMs: 15_000 });
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
}

/** The commits a bundle builds on (its prerequisites), read from its header. */
export function bundlePrerequisites(content: Buffer): string[] {
  const end = content.indexOf("\n\n");
  if (end < 0) return [];
  return content.subarray(0, end).toString("utf8").split("\n")
    .filter((line) => line.startsWith("-"))
    .map((line) => line.slice(1).split(" ")[0] ?? "")
    .filter((sha) => SHA_PATTERN.test(sha));
}

/**
 * Makes sure this clone has the commits the bundle at `bundlePath` builds on:
 * a `fetch origin` first, then a fetch of each missing one by id (GitHub
 * still serves a commit that a pull request reaches after its branch was
 * deleted). True when the bundle verifies. `gitPrefix` carries hardening
 * options (`-c core.hooksPath=...`) onto every call.
 */
export async function ensureBundleBase(args: { cwd: string; bundlePath: string; content: Buffer; env?: NodeJS.ProcessEnv; gitPrefix?: string[] }): Promise<boolean> {
  const { cwd, bundlePath } = args;
  const prefix = args.gitPrefix ?? [];
  const envOpt = args.env ? { env: args.env } : {};
  // A check, never a download: on a partial clone a missing prerequisite would
  // otherwise be fetched lazily, with its whole history. The fetches below do it.
  const verified = () => gitOk(cwd, [...prefix, "bundle", "verify", "--quiet", bundlePath], { ...(args.env ?? {}), ...GIT_NO_LAZY_FETCH_ENV });
  if (await verified()) return true;
  await runGitWithGithubAuthFallback([...prefix, "fetch", "--quiet", "--no-recurse-submodules", "origin"], { cwd, timeoutMs: GIT_TIMEOUT_MS, ...envOpt });
  if (await verified()) return true;
  const wanted = bundlePrerequisites(args.content);
  if (wanted.length === 0) return false;
  // On a partial clone a missing commit is fetched below in one negotiated fetch, not here one at a time with its whole history.
  const checked = await runGit(["cat-file", "--batch-check"], { cwd, timeoutMs: 30_000, stdin: `${wanted.join("\n")}\n`, env: { ...(args.env ?? {}), ...GIT_NO_LAZY_FETCH_ENV } });
  const missing = checked.stdout.split("\n").filter((line) => line.endsWith(" missing")).map((line) => line.split(" ")[0]!).filter((sha) => SHA_PATTERN.test(sha));
  if (missing.length === 0) return false;
  await runGitWithGithubAuthFallback([...prefix, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "origin", ...missing.slice(0, 200)], { cwd, timeoutMs: GIT_TIMEOUT_MS, ...envOpt });
  return await verified();
}

/** 0 = ancestor, 1 = not an ancestor, null = undecidable (object missing). */
async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean | null> {
  const result = await runGit(["merge-base", "--is-ancestor", ancestor, descendant], { cwd, timeoutMs: 30_000 });
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  return null;
}

/**
 * The tree the working tree would commit as, untracked files included and
 * ignored files excluded. Built in a private copy of the index so the user's
 * staging is untouched; copying (rather than `read-tree HEAD`) keeps the stat
 * cache and sparse-checkout bits.
 */
export async function readHandoffWorkingTreeSha(args: { worktreePath: string }): Promise<string> {
  const topLevel = await gitOut(args.worktreePath, ["rev-parse", "--show-toplevel"]);
  const realIndex = path.resolve(topLevel, await gitOut(topLevel, ["rev-parse", "--git-path", "index"]));
  const tempDir = makeTempDir();
  try {
    const indexPath = path.join(tempDir, "index");
    const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: indexPath };
    if (fs.existsSync(realIndex)) fs.copyFileSync(realIndex, indexPath);
    else await gitOut(topLevel, ["read-tree", "HEAD"], env);
    // A personal `core.safecrlf` must not refuse a file ADE only snapshots.
    await gitOut(topLevel, ["-c", "core.safecrlf=false", "-c", "core.sparseCheckout=false", "add", "--all", "--", "."], env);
    return await gitOut(topLevel, ["write-tree"], env);
  } finally {
    removeTempDir(tempDir);
  }
}

/** Refuses before hashing when untracked files are clearly too big to carry. */
export async function precheckUntrackedSize(cwd: string): Promise<void> {
  const listed = await runGit(["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd,
    timeoutMs: 30_000,
    maxOutputBytes: 16 * 1024 * 1024,
  });
  if (listed.exitCode !== 0) return; // The real pack reports a git failure.
  // A list too long to read back is already more than a handoff can carry.
  if (listed.stdoutTruncated) throw new Error(HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE);
  let total = 0;
  for (const relative of listed.stdout.split("\0")) {
    if (!relative) continue;
    try {
      total += fs.lstatSync(path.join(cwd, relative)).size;
    } catch {
      // Vanished since listing; the snapshot will not include it either.
    }
    if (total > UNTRACKED_PRECHECK_MAX_BYTES) throw new Error(HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE);
  }
}

/**
 * Paths in `git --raw -z` output (":<old mode> <new mode> <old sha> <new sha>
 * <status>\0<path>\0", possibly with empty separators between commits),
 * refusing any submodule pointer.
 */
function rawChangedPaths(raw: string): string[] {
  const fields = raw.split("\0");
  const changed: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const meta = fields[index]!;
    if (!meta.startsWith(":")) continue;
    const relative = fields[index + 1];
    index += 1;
    if (!relative) continue;
    const [oldMode, newMode] = meta.slice(1).split(" ");
    if (oldMode === GITLINK_MODE || newMode === GITLINK_MODE) {
      throw new Error("Submodule changes can't travel; commit and push them first.");
    }
    changed.push(relative);
  }
  return changed;
}

/**
 * A bundle carries Git objects only. A submodule pointer would arrive naming a
 * commit the other machine may never get, and an LFS file would arrive as a
 * pointer with no content, so both are refused instead of half-moved, whether
 * they sit in the uncommitted snapshot or in a commit origin doesn't have yet.
 * Returns the snapshot's changed paths.
 */
export async function refuseUnportablePaths(cwd: string, tip: string, snapshot: string | null, githubShas?: readonly string[]): Promise<string[]> {
  const snapshotPaths = snapshot
    ? rawChangedPaths(await gitOut(cwd, ["diff", "--raw", "--no-renames", "-z", tip, snapshot]))
    : [];
  // The commits the bundle carries: past origin's refs here, or past the
  // commits GitHub holds (`githubShas`, a lane backup) when the caller has them.
  const carried = githubShas
    ? await runGitOrThrow(
        ["log", "--raw", "-z", "--no-renames", "--format=", "--stdin"],
        { cwd, timeoutMs: GIT_TIMEOUT_MS, maxOutputBytes: 64 * 1024 * 1024, stdin: `${[tip, ...githubShas.map((sha) => `^${sha}`)].join("\n")}\n` },
      )
    : await runGitOrThrow(
        ["log", "--raw", "-z", "--no-renames", "--format=", tip, "--not", "--remotes=origin"],
        { cwd, timeoutMs: GIT_TIMEOUT_MS, maxOutputBytes: 64 * 1024 * 1024 },
      );
  const commitPaths = rawChangedPaths(carried);
  const checked = [...new Set([...snapshotPaths, ...commitPaths])];
  if (checked.length) {
    const attrs = await runGit(["check-attr", "-z", "--stdin", "filter"], {
      cwd,
      timeoutMs: 30_000,
      stdin: `${checked.join("\0")}\0`,
    });
    if (attrs.exitCode === 0) {
      // -z: "<path>\0filter\0<value>\0" per path.
      const parts = attrs.stdout.split("\0");
      for (let index = 0; index + 2 < parts.length; index += 3) {
        if (parts[index + 2] === "lfs") throw new Error("Git LFS files can't travel; push them first.");
      }
    }
  }
  return snapshotPaths;
}

/**
 * Packs what origin does not have on `branchRef` in `worktreePath`. Returns
 * null when the tree is clean and every commit is already on origin.
 *
 * Throws when the upstream (or `remoteBranchSha`, the branch as the caller
 * just read it from origin) has commits HEAD lacks, when the changes include a
 * submodule pointer or an LFS file, and over 50 MiB raw or when the base64
 * would exceed `maxEncodedBytes`.
 */
export async function packHandoffGitBundle(args: {
  worktreePath: string;
  branchRef: string;
  handoffId: string;
  remoteBranchSha?: string | null;
  maxEncodedBytes?: number;
}): Promise<AgentChatCrossMachineGitBundle | null> {
  const cwd = await gitOut(args.worktreePath, ["rev-parse", "--show-toplevel"]);
  const branch = args.branchRef.replace(/^refs\/heads\//, "");
  const tip = await resolveCommit(cwd, "HEAD");
  if (!tip) throw new Error("The source lane has no commit to hand off.");
  const current = await runGit(["symbolic-ref", "--quiet", "HEAD"], { cwd, timeoutMs: 15_000 });
  if (current.exitCode !== 0 || current.stdout.trim() !== `refs/heads/${branch}`) {
    throw new Error(`The source lane is not on branch '${branch}'.`);
  }

  const divergedMessage = `'${branch}' on origin has commits this lane doesn't. Pull or rebase, then hand off again.`;
  const upstream = await resolveCommit(cwd, "@{upstream}");
  if (upstream && upstream !== tip && (await isAncestor(cwd, upstream, tip)) !== true) {
    throw new Error(divergedMessage);
  }
  const remoteSha = args.remoteBranchSha?.trim() || null;
  if (remoteSha && remoteSha !== tip && (await isAncestor(cwd, remoteSha, tip)) !== true) {
    // Missing object counts too: origin moved to something this lane never saw.
    throw new Error(divergedMessage);
  }

  await precheckUntrackedSize(cwd);
  const workingTree = await readHandoffWorkingTreeSha({ worktreePath: cwd });
  const tipTree = await gitOut(cwd, ["rev-parse", `${tip}^{tree}`]);
  const snapshotSha = workingTree === tipTree
    ? null
    : await gitOut(
        cwd,
        ["commit-tree", workingTree, "-p", tip, "-m", `${BRAND.NAME} handoff ${args.handoffId}`],
        SNAPSHOT_IDENTITY,
      );
  const head = snapshotSha ?? tip;
  const changedFileCount = (await refuseUnportablePaths(cwd, tip, snapshotSha)).length;

  // Only origin counts: the destination fetches the bundle's base from origin,
  // so a commit that exists only on some other remote must travel too.
  const toCarry = Number.parseInt(await gitOut(cwd, ["rev-list", "--count", head, "--not", "--remotes=origin"]), 10);
  if (!Number.isSafeInteger(toCarry) || toCarry <= 0) return null;
  const unpushedCommitCount = Number.parseInt(
    await gitOut(cwd, ["rev-list", "--count", tip, "--not", "--remotes=origin"]),
    10,
  );

  const ref = `${handoffRefPrefix(args.handoffId)}/head`;
  const tempDir = makeTempDir();
  try {
    await gitOut(cwd, ["update-ref", ref, head]);
    const bundlePath = path.join(tempDir, "handoff.bundle");
    await gitOut(cwd, ["bundle", "create", bundlePath, ref, "--not", "--remotes=origin"]);
    const bytes = fs.statSync(bundlePath).size;
    if (bytes > HANDOFF_GIT_BUNDLE_MAX_BYTES) throw new Error(HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE);
    const encodedBytes = Math.ceil(bytes / 3) * 4;
    if (args.maxEncodedBytes !== undefined && encodedBytes > args.maxEncodedBytes) {
      throw new Error(HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE);
    }
    return {
      contentBase64: fs.readFileSync(bundlePath).toString("base64"),
      bytes,
      branchHeadSha: tip,
      snapshotSha,
      unpushedCommitCount: Number.isSafeInteger(unpushedCommitCount) ? unpushedCommitCount : 0,
      changedFileCount,
    };
  } finally {
    await runGit(["update-ref", "-d", ref], { cwd, timeoutMs: 15_000 });
    removeTempDir(tempDir);
  }
}

/**
 * Checks `capsule.gitBundle` (when present) as it arrives from another
 * machine: well-formed, sized as declared, ending at the capsule's own commit,
 * and fitting one transport frame together with any fork history.
 */
export function validateHandoffGitBundle(
  capsule: Pick<AgentChatCrossMachineHandoffCapsule, "gitBundle" | "forkTransport" | "transcriptEnvelopes"> & {
    source: Pick<AgentChatCrossMachineHandoffCapsule["source"], "headSha">;
  },
): void {
  if (capsule.gitBundle === undefined) return;
  const bundle = capsule.gitBundle;
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("The handoff capsule has malformed branch changes.");
  }
  const validCount = (value: unknown): boolean =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000;
  const validBytes = typeof bundle.bytes === "number"
    && Number.isSafeInteger(bundle.bytes)
    && bundle.bytes > 0
    && bundle.bytes <= HANDOFF_GIT_BUNDLE_MAX_BYTES;
  if (
    typeof bundle.contentBase64 !== "string"
    || bundle.contentBase64.length > CROSS_MACHINE_FORK_ENCODED_BUDGET_BYTES
    || !BASE64_PATTERN.test(bundle.contentBase64)
    || !validBytes
    || Math.ceil(bundle.bytes / 3) * 4 !== bundle.contentBase64.length
  ) {
    throw new Error("The handoff capsule has invalid branch changes content.");
  }
  if (
    typeof bundle.branchHeadSha !== "string"
    || bundle.branchHeadSha !== capsule.source.headSha
    || (bundle.snapshotSha !== null
      && (typeof bundle.snapshotSha !== "string" || !SHA_PATTERN.test(bundle.snapshotSha)))
    || !validCount(bundle.unpushedCommitCount)
    || !validCount(bundle.changedFileCount)
  ) {
    throw new Error("The handoff capsule has invalid branch changes metadata.");
  }
  // The whole capsule rides one transport frame.
  const forkEncodedBytes = (capsule.forkTransport?.mainFile.contentBase64Gzip.length ?? 0)
    + (capsule.forkTransport?.sideFiles ?? []).reduce((total, file) => total + file.contentBase64Gzip.length, 0)
    + (capsule.transcriptEnvelopes?.contentBase64Gzip.length ?? 0);
  if (forkEncodedBytes + bundle.contentBase64.length > CROSS_MACHINE_FORK_ENCODED_BUDGET_BYTES) {
    throw new Error(HANDOFF_GIT_BUNDLE_TOO_LARGE_MESSAGE);
  }
}

export type HandoffGitBundleTarget =
  /**
   * The caller creates the checkout for the (now present) branch, e.g. ADE's
   * lane import, and returns how to undo it.
   */
  | {
      kind: "attach";
      attach: (branchRef: string) => Promise<{ worktreePath: string; undo: () => Promise<void> }>;
    }
  /**
   * A worktree already on `branchRef`. Must be clean and at or behind the
   * handed-off tip; it is fast-forwarded. A worktree that already holds this
   * exact handoff is left as it is (a retry after success).
   */
  | { kind: "existing_worktree"; worktreePath: string };

/**
 * Applies a bundle so `branchRef` ends at `bundle.branchHeadSha` and the
 * snapshot's changes are uncommitted (unstaged) in the worktree. Any failing
 * step undoes the earlier ones; temporary refs and files never outlive it.
 */
export async function applyHandoffGitBundle(args: {
  projectRoot: string;
  handoffId: string;
  branchRef: string;
  bundle: AgentChatCrossMachineGitBundle;
  target: HandoffGitBundleTarget;
  /** Env for `git fetch origin` (destination credentials, no prompts). */
  fetchEnv?: NodeJS.ProcessEnv;
  /**
   * The bundle comes from another person (a lane share move). Every git call
   * here then runs with hooks off (an empty `core.hooksPath`, so a hook the
   * arriving tree carries, such as `.husky/_/post-checkout`, never runs) and
   * without submodule recursion. Only the `attach` target is allowed: the
   * work lands in a new lane, never in an existing checkout.
   */
  untrusted?: boolean;
}): Promise<void> {
  const { projectRoot, bundle } = args;
  if (args.untrusted && args.target.kind !== "attach") {
    throw new Error("Work from another person lands only in a new lane.");
  }
  const branch = args.branchRef.replace(/^refs\/heads\//, "");
  const tip = bundle.branchHeadSha;
  const snapshot = bundle.snapshotSha;
  if (!SHA_PATTERN.test(tip) || (snapshot !== null && !SHA_PATTERN.test(snapshot))) {
    throw new Error("The handed-off changes name an invalid commit.");
  }
  const content = Buffer.from(bundle.contentBase64, "base64");
  if (content.length !== bundle.bytes || content.length > HANDOFF_GIT_BUNDLE_MAX_BYTES) {
    throw new Error("The handed-off changes arrived damaged. Hand off again.");
  }

  const tempRef = `${handoffRefPrefix(args.handoffId)}/head`;
  const tempDir = makeTempDir();
  // Untrusted: hooks point at an empty folder; no submodule is fetched or checked out.
  let hardening: string[] = [];
  if (args.untrusted) {
    const noHooks = path.join(tempDir, "no-hooks");
    fs.mkdirSync(noHooks);
    hardening = ["-c", `core.hooksPath=${noHooks}`, "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false"];
  }
  const g = (gitArgs: string[]): string[] => [...hardening, ...gitArgs];
  const undo: Array<() => Promise<void>> = [];
  // Set when a wait for the index lock found the lane changed by another
  // writer. The rollback of an existing lane (a hard reset, removing the
  // arriving files) would then delete that writer's work, so it is skipped:
  // the lane keeps what it has, and the handoff fails with the lock error.
  let laneChangedDuringWait = false;
  const ignore = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch {
      // Rollback is best effort per step; keep undoing the rest.
    }
  };
  try {
    const bundlePath = path.join(tempDir, "handoff.bundle");
    fs.writeFileSync(bundlePath, content);

    // The bundle builds on commits origin has; fetch them when missing here.
    if (!(await ensureBundleBase({ cwd: projectRoot, bundlePath, content, gitPrefix: hardening, ...(args.fetchEnv ? { env: args.fetchEnv } : {}) }))) {
      throw new Error(
        "This machine lacks the commits the handed-off changes build on, even after fetching origin. Push the branch on the source machine, then hand off again.",
      );
    }
    const heads = (await gitOut(projectRoot, g(["bundle", "list-heads", bundlePath])))
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .filter((parts) => parts.length === 2 && SHA_PATTERN.test(parts[0]!));
    const expectedHead = snapshot ?? tip;
    if (heads.length !== 1 || heads[0]![0] !== expectedHead) {
      throw new Error("The handed-off changes don't match what was sent.");
    }
    // From another person: the one head must be the handoff ref the packer writes, nothing else.
    if (args.untrusted && !/^refs\/ade-handoff\/[0-9a-f]{32}\/head$/.test(heads[0]![1] ?? "")) {
      throw new Error(`The moved work carries a branch ${BRAND.NAME} did not expect.`);
    }
    // Deleted in `finally`, success or not.
    await gitOut(projectRoot, g(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", bundlePath, `+${heads[0]![1]}:${tempRef}`]));
    if ((await resolveCommit(projectRoot, tempRef)) !== expectedHead) {
      throw new Error("The handed-off changes don't match what was sent.");
    }
    if (snapshot !== null) {
      const parents = (await gitOut(projectRoot, ["rev-list", "--parents", "-n", "1", snapshot])).split(/\s+/).slice(1);
      if (parents.length !== 1 || parents[0] !== tip) {
        throw new Error("The handed-off snapshot is not on top of the branch tip.");
      }
    }

    let worktreePath: string;
    let landedOnExistingLane = false;

    if (args.target.kind === "existing_worktree") {
      worktreePath = args.target.worktreePath;
      const onBranch = await runGit(["symbolic-ref", "--quiet", "HEAD"], { cwd: worktreePath, timeoutMs: 15_000 });
      if (onBranch.exitCode !== 0 || onBranch.stdout.trim() !== `refs/heads/${branch}`) {
        throw new Error(`The destination lane is not on '${branch}'.`);
      }
      const current = await resolveCommit(worktreePath, "HEAD");
      const status = await gitOut(worktreePath, ["status", "--porcelain=v1"]);
      const dirtyLaneError = (): Error => new Error(
        `The destination lane on '${branch}' has uncommitted changes. Commit or discard them there, then hand off again.`,
      );
      if (status) {
        const alreadyApplied = current === tip
          && (await readHandoffWorkingTreeSha({ worktreePath }))
            === (await gitOut(worktreePath, ["rev-parse", `${expectedHead}^{tree}`]));
        if (alreadyApplied) return;
        throw dirtyLaneError();
      }
      if (!current) throw new Error("The destination lane has no readable commit.");
      if (current !== tip) {
        if ((await isAncestor(worktreePath, current, tip)) !== true) {
          throw new Error(
            `'${branch}' on this machine has commits the handed-off work lacks. Reconcile the branches, then hand off again.`,
          );
        }
        // "Clean" ignores ignored files, and a fast-forward overwrites one
        // that an arriving commit adds (a later reset could not bring it
        // back). Refuse before the branch moves.
        const added = (await gitOut(worktreePath, ["diff", "--name-only", "--diff-filter=A", "-z", current, tip]))
          .split("\0")
          .filter(Boolean);
        const refuseLocalCollision = async (): Promise<void> => {
          const collision = await findLocalFileCollision(worktreePath, current, added);
          if (collision) {
            throw new Error(
              `The destination lane already has '${collision}' (an ignored or untracked file) where the handed-off commits add one. Move it aside, then hand off again.`,
            );
          }
        };
        await refuseLocalCollision();
        // Another git held the lock: the lane must still be clean, at the
        // same commit, with no new file in the way, before the retry.
        await gitWriteOutWhenLockFrees(worktreePath, ["merge", "--ff-only", "--quiet", tip], async () => {
          if ((await resolveCommit(worktreePath, "HEAD")) !== current) {
            throw new Error(`'${branch}' moved on this machine during the handoff. Hand off again.`);
          }
          if (await gitOut(worktreePath, ["status", "--porcelain=v1"])) throw dirtyLaneError();
          await refuseLocalCollision();
        });
      }
      // The lane was clean, so a hard reset back loses nothing of the user's.
      landedOnExistingLane = true;
      undo.push(async () => {
        if (laneChangedDuringWait) return;
        await ignore(() => runGit(["reset", "--hard", "--quiet", current], { cwd: worktreePath, timeoutMs: GIT_TIMEOUT_MS }));
      });
    } else {
      const ref = `refs/heads/${branch}`;
      const existing = await resolveCommit(projectRoot, ref);
      // From another person: never move a branch this machine already has.
      if (existing && args.untrusted) {
        throw new Error(`'${branch}' already exists on this machine. Move again to land on a new branch.`);
      }
      if (existing) {
        const worktrees = await gitOut(projectRoot, ["worktree", "list", "--porcelain"]);
        if (worktrees.split(/\r?\n/).some((line) => line.trim() === `branch ${ref}`)) {
          throw new Error(
            `'${branch}' is checked out in another worktree on this machine. Switch that checkout off it, then hand off again.`,
          );
        }
        if (existing !== tip) {
          if ((await isAncestor(projectRoot, existing, tip)) !== true) {
            throw new Error(
              `'${branch}' on this machine has commits the handed-off work lacks. Reconcile the branches, then hand off again.`,
            );
          }
          // Compare-and-swap: fails if the branch moved since it was read.
          await gitOut(projectRoot, ["update-ref", ref, tip, existing]);
          undo.push(() => ignore(() => runGit(["update-ref", ref, existing, tip], { cwd: projectRoot, timeoutMs: 15_000 })));
        }
      } else {
        // Empty old value: create only, never clobber a branch that just appeared.
        await gitOut(projectRoot, ["update-ref", ref, tip, ""]);
        undo.push(() => ignore(() => runGit(["update-ref", "-d", ref, tip], { cwd: projectRoot, timeoutMs: 15_000 })));
        // Track origin's copy when it has one, so nothing tries to publish it again.
        if (await resolveCommit(projectRoot, `refs/remotes/origin/${branch}`)) {
          await ignore(() => runGit(["branch", "--set-upstream-to", `origin/${branch}`, branch], { cwd: projectRoot, timeoutMs: 15_000 }));
          undo.push(() => ignore(() => runGit(["branch", "--unset-upstream", branch], { cwd: projectRoot, timeoutMs: 15_000 })));
        }
      }

      const attached = await args.target.attach(branch);
      worktreePath = attached.worktreePath;
      undo.push(() => ignore(attached.undo));
      if ((await resolveCommit(worktreePath, "HEAD")) !== tip) {
        throw new Error("The new checkout is not at the handed-off commit.");
      }
    }

    if (snapshot !== null) {
      // Never overwrite a file that exists only on this machine (ignored or stray).
      const added = (await gitOut(worktreePath, ["diff", "--no-renames", "--name-only", "-z", "--diff-filter=A", tip, snapshot]))
        .split("\0")
        .filter(Boolean);
      const collision = await findLocalFileCollision(worktreePath, tip, added);
      if (collision) {
        throw new Error(
          `'${collision}' already exists in the destination lane and would be overwritten. Move it aside, then hand off again.`,
        );
      }
      if (landedOnExistingLane) {
        undo.push(async () => {
          if (laneChangedDuringWait) return;
          for (const relative of added) {
            await ignore(async () => fs.rmSync(path.join(worktreePath, relative), { force: true }));
          }
        });
      }
      // The working tree as it was, then the index back on the tip so every
      // change shows as uncommitted. Another git holding the index lock (an
      // editor's status refresh) gets a short wait. The checkout overwrites
      // tracked files without asking, so it runs again only on a lane still
      // at the tip with nothing changed and no new file in the way.
      const stopIfLaneChanged = (lockError: unknown): never => {
        laneChangedDuringWait = true;
        throw lockError;
      };
      await gitWriteOutWhenLockFrees(worktreePath, g(["checkout", "--no-overlay", snapshot, "--", "."]), async (lockError) => {
        if ((await resolveCommit(worktreePath, "HEAD")) !== tip) stopIfLaneChanged(lockError);
        if (await gitOut(worktreePath, ["status", "--porcelain=v1"])) stopIfLaneChanged(lockError);
        if (await findLocalFileCollision(worktreePath, tip, added)) stopIfLaneChanged(lockError);
      });
      // The reset changes only the index. After the checkout the lane is not
      // clean, so the check is that the index and the files still match the
      // snapshot exactly: nothing staged or edited by anyone else.
      await gitWriteOutWhenLockFrees(worktreePath, g(["reset", "--quiet", tip]), async (lockError) => {
        if ((await resolveCommit(worktreePath, "HEAD")) !== tip) stopIfLaneChanged(lockError);
        if (!(await gitOk(worktreePath, ["diff", "--cached", "--quiet", snapshot, "--"]))) stopIfLaneChanged(lockError);
        if (!(await gitOk(worktreePath, ["diff", "--quiet", "--"]))) stopIfLaneChanged(lockError);
      });
    }
    undo.length = 0;
  } catch (error) {
    // Another writer changed the lane during a wait for the index lock: no
    // undo step runs. Deleting a new lane, its branch or the arriving files
    // would delete that writer's work with them.
    if (!laneChangedDuringWait) for (const step of undo.reverse()) await step();
    undo.length = 0;
    throw error;
  } finally {
    await runGit(["update-ref", "-d", tempRef], { cwd: projectRoot, timeoutMs: 15_000 });
    removeTempDir(tempDir);
  }
}

/** The lane fields landing needs; ADE's `LaneSummary` satisfies it. */
export type HandoffBundleLane = {
  id: string;
  worktreePath: string;
  laneType?: string | null;
};

/**
 * Lands `capsule.gitBundle` in a lane: the branch at the handed-off tip and
 * the snapshot's changes uncommitted. Reuses `existingLane` (clean, at or
 * behind the tip, or already holding this exact handoff); otherwise imports a
 * new lane, which is deleted again if a later step fails.
 *
 * Never lands in a primary checkout: that is the person's own working copy on
 * this machine, and a move must not rewrite it. The caller passes no primary
 * lane, and one handed in anyway is refused.
 */
/**
 * One landing at a time per destination branch. Two moves of the same branch
 * into one checkout would otherwise interleave their clean checks, applies and
 * `reset --hard` rollbacks, and one rollback could erase the other's arriving
 * changes. Acceptance runs in this one brain, so an in-process queue is the
 * whole lock.
 */
const landingQueues = new Map<string, Promise<unknown>>();

export async function landHandoffGitBundle<Lane extends HandoffBundleLane>(
  args: LandHandoffGitBundleArgs<Lane>,
): Promise<Lane> {
  const key = `${path.resolve(args.projectRoot)}\0${args.branchRef}`;
  const previous = landingQueues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(() => landHandoffGitBundleNow(args));
  landingQueues.set(key, run);
  try {
    return await run;
  } finally {
    if (landingQueues.get(key) === run) landingQueues.delete(key);
  }
}

type LandHandoffGitBundleArgs<Lane extends HandoffBundleLane> = {
  projectRoot: string;
  /** A move's capsule, or a batch lane import's bundle with its lane name and source machine. */
  capsule: {
    gitBundle?: AgentChatCrossMachineHandoffCapsule["gitBundle"];
    source: Pick<AgentChatCrossMachineHandoffCapsule["source"], "laneName" | "machineName">;
  };
  handoffId: string;
  branchRef: string;
  existingLane: Lane | null;
  fetchEnv?: NodeJS.ProcessEnv;
  /** From another person: hooks off, new lane only (see `applyHandoffGitBundle`). */
  untrusted?: boolean;
  importLane: (input: { branchRef: string; name: string; description: string }) => Promise<Lane>;
  deleteLane: (laneId: string) => Promise<void>;
  /**
   * Called the moment the lane is chosen (an existing one, or a new one as
   * soon as it exists), before any change lands in it, so a crash mid-apply
   * retries into that lane instead of refusing it as someone else's work.
   */
  onLaneImported: (laneId: string) => void;
};

async function landHandoffGitBundleNow<Lane extends HandoffBundleLane>(
  args: LandHandoffGitBundleArgs<Lane>,
): Promise<Lane> {
  const bundle = args.capsule.gitBundle;
  if (!bundle) throw new Error("The handoff carries no branch changes to land.");
  if (args.existingLane?.laneType === "primary") {
    throw new Error("Handed-off changes never land in this machine's primary checkout.");
  }
  if (args.untrusted && args.existingLane) {
    throw new Error("Work from another person lands only in a new lane.");
  }
  if (args.existingLane) {
    args.onLaneImported(args.existingLane.id);
    await applyHandoffGitBundle({
      projectRoot: args.projectRoot,
      handoffId: args.handoffId,
      branchRef: args.branchRef,
      bundle,
      ...(args.fetchEnv ? { fetchEnv: args.fetchEnv } : {}),
      target: { kind: "existing_worktree", worktreePath: args.existingLane.worktreePath },
    });
    return args.existingLane;
  }
  let imported: Lane | null = null;
  await applyHandoffGitBundle({
    projectRoot: args.projectRoot,
    handoffId: args.handoffId,
    branchRef: args.branchRef,
    bundle,
    ...(args.fetchEnv ? { fetchEnv: args.fetchEnv } : {}),
    ...(args.untrusted ? { untrusted: true } : {}),
    target: {
      kind: "attach",
      attach: async (branch) => {
        const lane = await args.importLane({
          branchRef: branch,
          name: args.capsule.source.laneName,
          description: `Received from ${args.capsule.source.machineName}`,
        });
        imported = lane;
        // Binding the lane to the handoff record can fail; the apply only
        // learns how to undo the lane from this return, so undo it here.
        try {
          args.onLaneImported(lane.id);
        } catch (error) {
          await args.deleteLane(lane.id).catch(() => {});
          throw error;
        }
        return {
          worktreePath: lane.worktreePath,
          // The bundle apply restores the branch ref itself.
          undo: () => args.deleteLane(lane.id),
        };
      },
    },
  });
  if (!imported) throw new Error(`${BRAND.NAME} could not create the destination lane for the handed-off changes.`);
  return imported;
}
