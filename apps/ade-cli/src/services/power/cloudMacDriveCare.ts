/**
 * A DAEX Cloud Mac's drive care: the download caches go when the drive runs
 * low (stage A), and the Xcode build data of the projects in use when it runs
 * very low (stage B). A Mac keeps only `~/drive`, a fixed 20 GB of its own (its
 * own APFS container, so a statfs of it is the drive's, not the system
 * disk's), and it never grows. The repository, its dependencies, build output,
 * caches and DAEX's data all share it.
 *
 * The keep-awake's minute check calls {@link CloudMacDriveCare.check} with its
 * busy reasons (no timer of its own). Below {@link STAGE_A_START_FREE} free it
 * removes what a tool downloads or builds again by itself, in a fixed order
 * (what is usually biggest and quickest to remove first; nothing is measured
 * before), and stops once {@link STAGE_A_TARGET_FREE} is free. Below
 * {@link STAGE_B_START_FREE} free, after all of stage A, the same run also
 * removes the Xcode build data of the projects in use (the next build is a
 * full one) and the chats hear what went ({@link cloudMacDriveCareNotice}).
 * One run at a time, at most one an hour (10 minutes after a run that left a
 * cache because its tool ran), also across restarts (the last report).
 *
 * Safety, in order:
 * - Only named caches, each found where its tool keeps it; nothing else in
 *   `~/drive/.cache` and never a lane, a repository or DAEX's data.
 * - Each folder's real path must lie inside `~/drive/.cache` (or the pnpm
 *   store at the drive's root), on the drive's device, with no `.git` on its
 *   path or beside it: a cache folder that links anywhere else (a repository,
 *   `src`, DAEX's data) stays. On a Mac every cache on the drive is there.
 * - A tool's caches are skipped while one of its programs runs: the process
 *   list and the path are read again right before each folder moves, so a
 *   build that starts midway keeps the rest. A tool that starts in the moment
 *   between that read and the move can still lose a folder it just opened.
 * - A folder is renamed into the drive's trash first (one atomic step), and
 *   only then removed (a trash that is a link is never followed); a tool that starts later finds no folder and fills a
 *   new one. A folder a link may point at is made again, empty.
 * - Git only compacts (`git maintenance` loose objects and incremental
 *   repack): no prune, no filter, no reflog expiry.
 *
 * The last report stays in `<adeHome>/cloud/mac-drive-care.json`.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { removeTreeOffProcess } from "../../../../desktop/src/main/services/shared/removeTreeOffProcess";
import { parseDerivedDataInfoPlist } from "../../../../desktop/src/main/services/ios/xcodeDerivedData";
import { ADE_DIR_NAMES, isAdeDirName } from "../../../../desktop/src/shared/adeDirNames";

/** Stage A starts below this share of the drive free (the storage guard warns at 15% too). */
export const STAGE_A_START_FREE = 0.15;
/** And stops once this share is free again. */
export const STAGE_A_TARGET_FREE = 0.2;
/** Stage B: below this share free after stage A, the build data of the projects in use goes too. */
export const STAGE_B_START_FREE = 0.1;
/**
 * The agents hear the drive fill before anything goes: one note per step as
 * the free share falls under it, never again until the share is back above
 * the step by {@link WARN_STEP_MARGIN}.
 */
const WARN_STEPS: ReadonlyArray<{ below: number; note: (free: string) => string }> = [
  {
    below: 0.2,
    note: (free) => `This Mac's drive (~/drive) has ${free} free. At 15% free DAEX deletes download caches by itself, at 10% the Xcode build data (DerivedData) of the projects here (the next build is then a full one), and at 5% new agent work pauses. Keep new files, clones and build output small, and delete what the task does not need (\`du -hd1 ~/drive\` shows what uses it).`,
  },
  {
    below: 0.12,
    note: (free) => `This Mac's drive (~/drive) has only ${free} free. At 10% free DAEX deletes the Xcode build data (DerivedData) of the projects here, so the next xcodebuild is a full build. Free space now if you can: build output that git ignores, clones and files the task does not need. Never delete .git, ~/drive/.ade or ~/drive/.daex.`,
  },
  {
    below: 0.07,
    note: (free) => `This Mac's drive (~/drive) has only ${free} free. At 5% free new agent work pauses until there is space again. Delete what the task does not need, and keep the next step small.`,
  },
];
const WARN_STEP_MARGIN = 0.02;
/** A warning no chat got is tried again this much later. */
const WARN_RETRY_MS = 10 * 60_000;
/** At most one run an hour: rebuilt caches refill, and a run that freed little must not churn. */
export const STAGE_A_EVERY_MS = 60 * 60_000;
/**
 * A run that left a cache because its tool ran: the next one may come this
 * soon. Xcode's app stays open about 70 s after each xcodebuild (measured on a
 * NoMac Mac), so a run during builds would otherwise keep the Xcode data an hour.
 */
export const STAGE_A_RETRY_HELD_MS = 10 * 60_000;
/** Xcode build data of a project unused this long goes in stage A. */
const DERIVED_DATA_STALE_MS = 3 * 24 * 60 * 60_000;
/** The drive's trash, on the drive, so a rename into it is one step. */
const TRASH_NAME = ".daex-drive-care-trash";
const PS_TIMEOUT_MS = 10_000;
const PRUNE_TIMEOUT_MS = 5 * 60_000;
const GIT_MAINTENANCE_TIMEOUT_MS = 10 * 60_000;

/** A tool whose caches wait while one of its processes runs. */
type Family = "xcode" | "swiftpm" | "npm" | "pnpm" | "yarn" | "cocoapods" | "carthage" | "brew" | "pip" | "cargo" | "gradle" | "bun" | "git";

/**
 * Each family's programs, by the name of what runs: the program itself, or
 * for an interpreter the script it runs. Never a word anywhere in a command
 * line: NoMac's job runner and agents name tools in their arguments all the
 * time, and a match there would hold a cache for the whole session.
 */
const FAMILY_PROGRAMS: Record<Family, ReadonlySet<string>> = {
  xcode: new Set(["xcodebuild", "XCBBuildService", "SWBBuildService", "swift-frontend", "swift-build", "swift-package", "sourcekit-lsp", "SourceKitService", "clang", "clang++", "ld", "ibtool", "actool", "xctest", "Xcode"]),
  swiftpm: new Set(["swift", "swift-build", "swift-package", "swift-test", "swift-run", "swift-frontend", "xcodebuild", "XCBBuildService", "SWBBuildService"]),
  npm: new Set(["npm", "npx", "npm-cli.js", "npx-cli.js"]),
  pnpm: new Set(["pnpm", "pnpx", "pnpm.cjs", "pnpm.js"]),
  yarn: new Set(["yarn", "yarnpkg", "yarn.js", "yarn.cjs"]),
  cocoapods: new Set(["pod"]),
  carthage: new Set(["carthage", "xcodebuild"]),
  brew: new Set(["brew", "brew.rb"]),
  pip: new Set(["pip", "pip3"]),
  cargo: new Set(["cargo", "rustc"]),
  gradle: new Set(["gradle", "gradlew"]),
  bun: new Set(["bun"]),
  git: new Set(["git"]),
};
/** Programs that run a script: the script's name is what runs. */
const INTERPRETERS = new Set(["node", "bun", "ruby", "bash", "sh", "zsh", "env"]);
/** `python`, `python3`, `python3.12`: a Python of any version. */
const PYTHON = /^python(?:\d+(?:\.\d+)*)?$/;

/** The program a command line runs, and its interpreter's script when it has one. */
function programsOf(line: string): { names: string[]; args: string } {
  const tokens = line.split(/\s+/).filter(Boolean);
  const program = path.basename(tokens[0] ?? "");
  const names = [program];
  if (INTERPRETERS.has(program) || PYTHON.test(program)) {
    const script = tokens.slice(1).find((token) => !token.startsWith("-"));
    if (script) names.push(path.basename(script));
  }
  return { names, args: tokens.slice(1).join(" ") };
}

function familyProgram(family: Family, line: string): string | null {
  const { names, args } = programsOf(line);
  const hit = names.find((name) => FAMILY_PROGRAMS[family].has(name) || (family === "git" && /^git-[a-z-]+$/.test(name)));
  if (hit) return hit;
  // The two tools that run as a module of a general program.
  if (family === "pip" && PYTHON.test(names[0]!) && /(?:^|\s)-m pip(?:\s|$)/.test(args)) return "pip";
  if (family === "gradle" && names[0] === "java" && /\borg\.gradle\./.test(args)) return "gradle";
  return null;
}

/** What a run did with one cache: the space it freed (0 when a tool wrote as much meanwhile), or why it was left. */
export type CloudMacDriveCareItem =
  | { id: string; label: string; freedBytes: number }
  /** `by`: the program that held it (its name only: a command line can hold a secret). */
  | { id: string; label: string; skipped: "in_use"; by: string }
  | { id: string; label: string; skipped: "failed" };

export type CloudMacDriveCareReport = {
  v: 1;
  /** "B" once the run reached stage B (the drive still under {@link STAGE_B_START_FREE} free after stage A). */
  stage: "A" | "B";
  at: number;
  totalBytes: number;
  freeBefore: number;
  freeAfter: number;
  /** The caches that freed space, or that it left (in use, or a failure). */
  items: CloudMacDriveCareItem[];
};

export type CloudMacDriveCare = {
  /**
   * The minute check: starts a run when one is due, and returns it (null when
   * none started). The keep-awake never awaits it. Never throws; the run never rejects.
   */
  check(reasons: readonly string[]): Promise<CloudMacDriveCareReport | null> | null;
};

type Space = { freeBytes: number; totalBytes: number };
type Target = { path: string; recreate: boolean };
type Item = {
  id: string;
  label: string;
  family: Family;
  /** Only below {@link STAGE_B_START_FREE} free, after every stage A item. */
  stageB?: true;
} & ({ targets: () => Target[] } | { command: () => Promise<void> });

function readSpace(drive: string): Space | null {
  try {
    const stats = fs.statfsSync(drive);
    if (!(stats.blocks > 0)) return null;
    return { freeBytes: stats.bavail * stats.bsize, totalBytes: stats.blocks * stats.bsize };
  } catch {
    return null;
  }
}

function run(file: string, args: string[], options: { cwd?: string; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout ?? ""));
    });
  });
}

/** Every process's command line (`ps`): read before each cache, never once for the run. */
async function readProcesses(): Promise<string[]> {
  const out = await run("ps", ["-axo", "args="], { timeoutMs: PS_TIMEOUT_MS });
  return out.split("\n").map((line) => line.trim()).filter(Boolean);
}

function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  return null;
}

function childDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

function isEmptyDir(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

/** A run left a cache because one of its tool's programs ran. */
function heldByTool(report: Pick<CloudMacDriveCareReport, "items">): boolean {
  return report.items.some((item) => "skipped" in item && item.skipped === "in_use");
}

function realOrNull(target: string): string | null {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/** A DerivedData project folder's plist (XML), decoded; nothing when it can't be read (a binary plist reads as none). */
function derivedDataPlist(folder: string): { workspacePath: string | null; lastAccessedAt: string | null } {
  try {
    return parseDerivedDataInfoPlist(fs.readFileSync(path.join(folder, "info.plist"), "utf8"));
  } catch {
    return { workspacePath: null, lastAccessedAt: null };
  }
}

/** When a DerivedData project folder was last used: Xcode's own date, or its newest build log or the folder. */
function derivedDataLastUsed(folder: string, lastAccessedAt: string | null): number {
  let at = lastAccessedAt ? Date.parse(lastAccessedAt) : 0;
  for (const part of ["", "Logs/Build", "Build"]) {
    try {
      at = Math.max(at, fs.statSync(path.join(folder, part)).mtimeMs);
    } catch {
      // Not there.
    }
  }
  return at;
}

/** Only an absolute workspace path that is really missing is gone (as the DerivedData list decides). */
function workspaceGone(workspacePath: string | null): boolean {
  if (!workspacePath || !path.isAbsolute(workspacePath)) return false;
  try {
    fs.accessSync(workspacePath);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
  }
}

export function createCloudMacDriveCare(options: {
  /** `~/drive`. */
  drive: string;
  home: string;
  adeHome: string;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  logger?: { info(event: string, data?: unknown): void; warn(event: string, data?: unknown): void };
  /**
   * A note for the agents of the chats in use, ahead of their next turn: the
   * drive passed a warning step. Returns how many chats got it; none (no chat
   * in use, a project still opening) tries the step again later.
   */
  warnAgents?: (note: string) => Promise<number> | number;
}): CloudMacDriveCare {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const drive = path.resolve(options.drive);
  const home = path.resolve(options.home);
  const trash = path.join(drive, TRASH_NAME);
  const reportFile = path.join(options.adeHome, "cloud", "mac-drive-care.json");
  let running: Promise<CloudMacDriveCareReport | null> | null = null;
  let lastRunAt: number | null = null;
  /** The last run left a cache because its tool ran. */
  let lastRunHeld = false;
  /** How many warning steps the agents heard (in memory: a restart may say the deepest one again, once). */
  let warned = 0;
  /** The note on its way, with the step it counts as once a chat got it. */
  let pending: { depth: number } | null = null;
  /** After a note no chat got: the next try, so an idle Mac doesn't list its chats every minute. */
  let warnRetryAt = 0;

  const warnIfLower = (space: Space): void => {
    if (!options.warnAgents) return;
    const share = space.freeBytes / space.totalBytes;
    // The steps the share is not yet back above (by the margin): a recovery clears the rest, also while a note is on its way.
    const held = WARN_STEPS.filter((step) => share < step.below + WARN_STEP_MARGIN).length;
    warned = Math.min(warned, held);
    if (pending) {
      pending.depth = Math.min(pending.depth, held);
      return;
    }
    const deepest = WARN_STEPS.filter((step) => share < step.below).length;
    if (deepest <= warned || now() < warnRetryAt) return;
    const free = `${Math.round(share * 100)}% (${sizeText(space.freeBytes)})`;
    const mine = { depth: deepest };
    pending = mine;
    void Promise.resolve()
      .then(() => options.warnAgents!(WARN_STEPS[deepest - 1]!.note(free)))
      .then((told) => {
        if (told > 0) warned = Math.max(warned, mine.depth);
        else warnRetryAt = now() + WARN_RETRY_MS;
      }, (error: unknown) => {
        warnRetryAt = now() + WARN_RETRY_MS;
        options.logger?.warn("cloud.mac_drive_warn_failed", { error: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        pending = null;
      });
  };

  /**
   * Matches ONLY DAEX's own per-repo or per-worktree iOS Simulator DerivedData
   * directory under `~/drive/src/` (`<repo>` or `<org>/<repo>`, optionally
   * `(.ade|.daex)/worktrees/<name>`, then `(.ade|.daex)/cache/ios-simulator/DerivedData`,
   * or one direct child of `DerivedData` other than `SourcePackages`).
   */
  const isDaexIosDerivedDataPath = (driveReal: string, real: string): boolean => {
    const srcReal = path.join(driveReal, "src");
    if (realOrNull(srcReal) !== srcReal || !real.startsWith(`${srcReal}${path.sep}`)) return false;
    const rel = real.slice(srcReal.length + 1).split(path.sep);
    const matchTail = (idx: number): boolean => {
      if (
        idx + 3 >= rel.length
        || !isAdeDirName(rel[idx] ?? "")
        || rel[idx + 1] !== "cache"
        || rel[idx + 2] !== "ios-simulator"
        || rel[idx + 3] !== "DerivedData"
      ) {
        return false;
      }
      if (rel.length === idx + 4) return true;
      return rel.length === idx + 5 && rel[idx + 4] !== "SourcePackages";
    };
    for (const repoDepth of [1, 2]) {
      if (matchTail(repoDepth)) return true;
      if (
        rel.length > repoDepth + 3
        && isAdeDirName(rel[repoDepth] ?? "")
        && rel[repoDepth + 1] === "worktrees"
        && Boolean(rel[repoDepth + 2])
        && matchTail(repoDepth + 3)
      ) {
        return true;
      }
    }
    return false;
  };

  /**
   * The folder's real path when it is safe to empty: inside the drive, on the
   * drive's device, outside its protected tops and any `.git`, and a folder.
   */
  const safeTarget = (candidate: string): string | null => {
    const driveReal = realOrNull(drive);
    const real = realOrNull(candidate);
    if (!driveReal || !real) return null;
    // Only inside the drive's own cache folders (no links escaping), OR DAEX's own
    // `ios-simulator/DerivedData` cache directories under `~/drive/src/`.
    const cacheRoot = [".cache", ".pnpm-store"].map((name) => path.join(driveReal, name))
      .find((root) => realOrNull(root) === root && real.startsWith(`${root}${path.sep}`));
    const isDaexDerivedData = !cacheRoot && isDaexIosDerivedDataPath(driveReal, real);
    if (!cacheRoot && !isDaexDerivedData) return null;
    try {
      const stats = fs.lstatSync(real);
      if (!stats.isDirectory() || stats.dev !== fs.statSync(driveReal).dev) return null;
      if (cacheRoot) {
        // A repository in a cache folder (the folder itself, or one above it, so also any path through a
        // `.git`) is someone's work, not a cache.
        for (let dir = real; dir.startsWith(`${cacheRoot}${path.sep}`); dir = path.dirname(dir)) {
          if (fs.existsSync(path.join(dir, ".git"))) return null;
        }
      } else if (fs.existsSync(path.join(real, ".git"))) {
        return null;
      }
    } catch {
      return null;
    }
    return real;
  };

  const cacheDir = (envName: string, fallback: string): string => env[envName]?.trim() || fallback;
  const library = (name: string) => path.join(home, "Library", "Caches", name);
  const driveCache = (name: string) => path.join(drive, ".cache", name);
  /** A cache folder, in each place its tool may keep it; one a link points at is made again, empty. */
  const folders = (...paths: string[]): Target[] => paths.map((target) => ({ path: target, recreate: true }));

  const derivedDataRoots = (): { current: string | null; others: string[] } => {
    const current = realOrNull(path.join(home, "Library", "Developer", "Xcode", "DerivedData"));
    // NoMac links Xcode's folder to one root under `~/drive/.cache/DerivedData`; another root there is no session's now.
    // With no link (a stop erases `~/Library`, and NoMac makes it again), no root is known to be old: none goes.
    const others = current ? childDirs(driveCache("DerivedData")).filter((dir) => realOrNull(dir) !== current) : [];
    return { current, others };
  };

  /** Repo roots under `~/drive/src/` (one level `<repo>` or two `<org>/<repo>`). */
  const srcRepoDirs = (): string[] => {
    const top = childDirs(path.join(drive, "src"));
    return [...top, ...top.flatMap(childDirs)];
  };

  /** DAEX's own per-repo / per-worktree iOS Simulator DerivedData directories under `~/drive/src/`. */
  const daexIosDerivedDataRoots = (): string[] => {
    const candidates = new Set<string>();
    const collectFrom = (root: string) => {
      for (const dot of ADE_DIR_NAMES) {
        const dd = path.join(root, dot, "cache", "ios-simulator", "DerivedData");
        if (fs.existsSync(dd)) candidates.add(dd);
      }
    };
    for (const repo of srcRepoDirs()) {
      collectFrom(repo);
      for (const dot of ADE_DIR_NAMES) {
        for (const worktree of childDirs(path.join(repo, dot, "worktrees"))) {
          collectFrom(worktree);
        }
      }
    }
    return [...candidates];
  };

  const items: Item[] = [
    {
      id: "xcode_old_build_data",
      label: "Xcode build data of projects gone or unused for 3 days, or of an earlier Mac session",
      family: "xcode",
      targets: () => {
        const { current, others } = derivedDataRoots();
        const stale = current
          ? childDirs(current).filter((folder) => {
            // Only a project's own folder (it has Xcode's plist). The shared caches beside them
            // (`ModuleCache.noindex` and others) change deep inside, so their dates mislead: stage B's.
            if (!fs.existsSync(path.join(folder, "info.plist"))) return false;
            const plist = derivedDataPlist(folder);
            return workspaceGone(plist.workspacePath) || now() - derivedDataLastUsed(folder, plist.lastAccessedAt) >= DERIVED_DATA_STALE_MS;
          })
          : [];
        const staleDaexIos = daexIosDerivedDataRoots().filter(
          (folder) => now() - derivedDataLastUsed(folder, null) >= DERIVED_DATA_STALE_MS,
        );
        return [...others, ...stale, ...staleDaexIos].map((target) => ({ path: target, recreate: false }));
      },
    },
    {
      id: "xcode_index",
      label: "Xcode index data",
      family: "xcode",
      targets: () => {
        const { current } = derivedDataRoots();
        return current ? childDirs(current).map((folder) => ({ path: path.join(folder, "Index.noindex"), recreate: false })) : [];
      },
    },
    {
      id: "npm",
      label: "npm download cache",
      family: "npm",
      targets: () => [cacheDir("npm_config_cache", path.join(home, ".npm")), driveCache("npm")]
        .map((dir) => ({ path: path.join(dir, "_cacache"), recreate: false })),
    },
    { id: "yarn", label: "Yarn download cache", family: "yarn", targets: () => folders(driveCache("Yarn"), library("Yarn"), path.join(home, ".yarn", "berry", "cache")) },
    { id: "cocoapods", label: "CocoaPods download cache", family: "cocoapods", targets: () => folders(driveCache("CocoaPods"), library("CocoaPods")) },
    { id: "swiftpm", label: "Swift package cache", family: "swiftpm", targets: () => folders(driveCache("swiftpm"), library("org.swift.swiftpm")) },
    { id: "carthage", label: "Carthage cache", family: "carthage", targets: () => folders(driveCache("Carthage"), library("org.carthage.CarthageKit")) },
    { id: "homebrew", label: "Homebrew download cache", family: "brew", targets: () => folders(driveCache("Homebrew"), library("Homebrew")) },
    { id: "pip", label: "pip download cache", family: "pip", targets: () => folders(driveCache("pip"), library("pip")) },
    { id: "cargo", label: "Cargo download cache", family: "cargo", targets: () => folders(path.join(cacheDir("CARGO_HOME", path.join(home, ".cargo")), "registry", "cache")) },
    { id: "gradle", label: "Gradle caches", family: "gradle", targets: () => folders(path.join(cacheDir("GRADLE_USER_HOME", path.join(home, ".gradle")), "caches")) },
    { id: "bun", label: "Bun download cache", family: "bun", targets: () => folders(cacheDir("BUN_INSTALL_CACHE_DIR", path.join(home, ".bun", "install", "cache"))) },
    {
      id: "pnpm",
      label: "pnpm store (packages no project links)",
      family: "pnpm",
      // Never a plain delete: a project's node_modules may be hard links into the store. Its own prune only.
      command: async () => {
        const pnpm = onPath("pnpm", env);
        if (!pnpm) return;
        const stores = new Set<string>();
        // pnpm's store for projects on the drive sits at its root; the prune never deletes it.
        const rootStore = path.join(realOrNull(drive) ?? drive, ".pnpm-store");
        if (realOrNull(rootStore) === rootStore && fs.statSync(rootStore).isDirectory()) stores.add(rootStore);
        for (const candidate of [driveCache("pnpm-store"), path.join(home, "Library", "pnpm", "store")]) {
          const real = safeTarget(candidate);
          if (real) stores.add(real);
        }
        // The store's root: pnpm adds its own version folder (`v10`) under it.
        for (const store of stores) await run(pnpm, ["store", "prune", "--store-dir", store], { cwd: home, timeoutMs: PRUNE_TIMEOUT_MS });
      },
    },
    {
      id: "git",
      label: "Git objects, packed",
      family: "git",
      // Compaction only: loose objects into packs, small packs into one. Nothing unreachable goes.
      command: async () => {
        const repos = srcRepoDirs().filter((dir) => {
          try {
            return fs.lstatSync(path.join(dir, ".git")).isDirectory() && !fs.existsSync(path.join(dir, ".git", "index.lock"));
          } catch {
            return false;
          }
        });
        for (const repo of repos) {
          if (!realOrNull(repo)?.startsWith(`${realOrNull(drive)}${path.sep}`)) continue;
          await run("git", ["-C", repo, "maintenance", "run", "--task=loose-objects", "--task=incremental-repack"], { timeoutMs: GIT_MAINTENANCE_TIMEOUT_MS });
        }
      },
    },
    {
      id: "xcode_build_data",
      label: "Xcode build data of the projects in use",
      family: "xcode",
      stageB: true,
      // All of this session's DerivedData (both Xcode's and DAEX's per-worktree ios-simulator DerivedData)
      // except each project's package checkouts (`SourcePackages`, git clones a build would fetch again)
      // and its plist: the build products, logs and index, and module caches. Xcode builds it again in full.
      targets: () => {
        const { current } = derivedDataRoots();
        // A project's folder has Xcode's plist or package checkouts; the shared module caches have neither.
        const isProject = (folder: string) => fs.existsSync(path.join(folder, "info.plist")) || fs.existsSync(path.join(folder, "SourcePackages"));
        const xcodeTargets = current
          ? childDirs(current).flatMap((folder) => (isProject(folder)
            ? childDirs(folder).filter((part) => path.basename(part) !== "SourcePackages")
            : [folder]))
          : [];
        const daexIosTargets = daexIosDerivedDataRoots().flatMap((folder) => {
          const parts = childDirs(folder);
          return parts.some((part) => path.basename(part) === "SourcePackages")
            ? parts.filter((part) => path.basename(part) !== "SourcePackages")
            : [folder];
        });
        return [...xcodeTargets, ...daexIosTargets].map((target) => ({ path: target, recreate: false }));
      },
    },
  ];

  /**
   * The drive's trash, a real folder on the drive. One that is a link (or a
   * file) is removed as the link it is, never followed, and made again.
   */
  const trashDir = (): string => {
    try {
      const stats = fs.lstatSync(trash);
      if (stats.isDirectory() && realOrNull(trash) === path.join(realOrNull(drive) ?? drive, TRASH_NAME)) return trash;
      fs.unlinkSync(trash);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error;
    }
    fs.mkdirSync(trash, { mode: 0o700 });
    return trash;
  };

  /**
   * Renames the folder into the drive's trash, makes it again when asked, then
   * removes the trash. "moved": it left its place, but the trash stayed (the
   * next run's sweep removes it).
   */
  const empty = async (real: string, recreate: boolean): Promise<"removed" | "moved" | "failed"> => {
    let moved = false;
    try {
      const mode = fs.statSync(real).mode & 0o7777;
      trashDir();
      const aside = path.join(trash, `${path.basename(real)}-${now()}-${Math.random().toString(16).slice(2, 10)}`);
      fs.renameSync(real, aside);
      moved = true;
      // A tool may have made it again already: that one stays as it is.
      if (recreate) fs.mkdirSync(real, { recursive: true, mode });
      await removeTreeOffProcess(aside);
      return "removed";
    } catch (error) {
      options.logger?.warn("cloud.mac_drive_care_remove_failed", { path: real, moved, error: error instanceof Error ? error.message : String(error) });
      return moved ? "moved" : "failed";
    }
  };

  /** The program of the family that runs now (its name), or null. */
  const familyRuns = async (family: Family): Promise<string | null> => {
    try {
      for (const line of await readProcesses()) {
        const program = familyProgram(family, line);
        if (program) return program;
      }
      return null;
    } catch (error) {
      // Not knowing is running: a failed read keeps every cache.
      options.logger?.warn("cloud.mac_drive_care_ps_failed", { error: error instanceof Error ? error.message : String(error) });
      return "unknown";
    }
  };

  const writeReport = (report: CloudMacDriveCareReport): void => {
    try {
      fs.mkdirSync(path.dirname(reportFile), { recursive: true });
      const tmp = `${reportFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(report)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, reportFile);
    } catch (error) {
      options.logger?.warn("cloud.mac_drive_care_report_write_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  const careRun = async (): Promise<CloudMacDriveCareReport | null> => {
    const before = readSpace(drive);
    if (!before || before.freeBytes / before.totalBytes >= STAGE_A_START_FREE) return null;
    const startedAt = now();
    lastRunAt = startedAt;
    // A run cut short (a stop, a crash) leaves its trash: it goes first.
    try {
      for (const left of childDirs(trashDir())) await removeTreeOffProcess(left).catch(() => {});
    } catch (error) {
      options.logger?.warn("cloud.mac_drive_care_trash_failed", { error: error instanceof Error ? error.message : String(error) });
    }
    const report: CloudMacDriveCareReport = { v: 1, stage: "A", at: startedAt, totalBytes: before.totalBytes, freeBefore: before.freeBytes, freeAfter: before.freeBytes, items: [] };
    // Its time is on the drive before anything goes: a stop midway still keeps the hour.
    writeReport(report);
    for (const item of items) {
      const space = readSpace(drive);
      if (space && space.freeBytes / space.totalBytes >= STAGE_A_TARGET_FREE) break;
      if (item.stageB) {
        // Not knowing the space is not low enough: the build data of the projects in use stays.
        if (!space || space.freeBytes / space.totalBytes >= STAGE_B_START_FREE) break;
        report.stage = "B";
      }
      const targets = "targets" in item
        ? [...new Map(item.targets().flatMap((target) => {
          const real = safeTarget(target.path);
          return real ? [[real, { path: real, recreate: target.recreate }] as const] : [];
        })).values()]
        : null;
      if (targets && targets.length === 0) continue;
      const by = await familyRuns(item.family);
      if (by) {
        report.items.push({ id: item.id, label: item.label, skipped: "in_use", by });
        continue;
      }
      const freeBefore = readSpace(drive)?.freeBytes ?? 0;
      let ok = true;
      let removed = 0;
      let heldBy: string | null = null;
      if (targets) {
        for (const [index, target] of targets.entries()) {
          // Again right before each move: enough free now, a tool that started, or a path that moved, since the last folder.
          if (index > 0) {
            const spaceNow = readSpace(drive);
            if (spaceNow && spaceNow.freeBytes / spaceNow.totalBytes >= STAGE_A_TARGET_FREE) break;
            heldBy = await familyRuns(item.family);
            if (heldBy) break;
          }
          const real = safeTarget(target.path);
          // An empty folder (NoMac makes some ahead) has nothing to remove.
          if (!real || isEmptyDir(real)) continue;
          const emptied = await empty(real, target.recreate);
          if (emptied !== "failed") removed += 1;
          ok = emptied === "removed" && ok;
        }
      } else if ("command" in item) {
        ok = await item.command().then(() => true, (error: unknown) => {
          options.logger?.warn("cloud.mac_drive_care_command_failed", { id: item.id, error: error instanceof Error ? error.message : String(error) });
          return false;
        });
      }
      const freedBytes = Math.max(0, (readSpace(drive)?.freeBytes ?? 0) - freeBefore);
      // A folder that went counts even when the free space didn't move (a tool wrote as much meanwhile).
      if (freedBytes > 0 || removed > 0) report.items.push({ id: item.id, label: item.label, freedBytes });
      if (heldBy) report.items.push({ id: item.id, label: item.label, skipped: "in_use", by: heldBy });
      else if (!ok && freedBytes === 0) report.items.push({ id: item.id, label: item.label, skipped: "failed" });
    }
    report.freeAfter = readSpace(drive)?.freeBytes ?? report.freeBefore;
    writeReport(report);
    options.logger?.info("cloud.mac_drive_care", {
      stage: report.stage,
      freeBefore: report.freeBefore,
      freeAfter: report.freeAfter,
      totalBytes: report.totalBytes,
      items: report.items.map(({ label: _label, ...entry }) => entry),
    });
    lastRunHeld = heldByTool(report);
    return report;
  };

  /** The last run's start from its report on the drive: a restart or a stop keeps the hour. */
  const readLastRun = (): { at: number; held: boolean } | null => {
    try {
      const report = JSON.parse(fs.readFileSync(reportFile, "utf8")) as Partial<CloudMacDriveCareReport>;
      return typeof report.at === "number" && Number.isFinite(report.at)
        ? { at: report.at, held: Array.isArray(report.items) && heldByTool(report as CloudMacDriveCareReport) }
        : null;
    } catch {
      return null;
    }
  };

  const runOnce = (): Promise<CloudMacDriveCareReport | null> => {
    running ??= careRun().catch((error: unknown) => {
      options.logger?.warn("cloud.mac_drive_care_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    }).finally(() => {
      running = null;
    });
    return running;
  };

  return {
    check(reasons) {
      try {
        const space = readSpace(drive);
        if (space) warnIfLower(space);
        // A setup may be installing into these caches right now.
        if (running || reasons.includes("setup") || reasons.includes("lane_setup")) return null;
        if (lastRunAt == null) {
          const last = readLastRun();
          lastRunAt = last?.at ?? null;
          lastRunHeld = last?.held ?? false;
        }
        if (lastRunAt != null && now() - lastRunAt < (lastRunHeld ? STAGE_A_RETRY_HELD_MS : STAGE_A_EVERY_MS)) return null;
        if (!space || space.freeBytes / space.totalBytes >= STAGE_A_START_FREE) return null;
        return runOnce();
      } catch (error) {
        options.logger?.warn("cloud.mac_drive_care_check_failed", { error: error instanceof Error ? error.message : String(error) });
        return null;
      }
    },
  };
}

/** "1.2 GB", or "350 MB" under 1 GB (the drive's own units, 10^9). */
function sizeText(bytes: number): string {
  const gb = bytes / 1e9;
  return gb >= 1 ? `${Math.round(gb * 10) / 10} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/**
 * What a run that removed the Xcode build data in use (stage B) tells the
 * chats on the Mac: the person's notice (`message`, with the items in
 * `detail`) and the agent's note for its next turn. Null for any other run:
 * download caches come back by themselves, and the agents already heard each
 * warning step.
 */
export function cloudMacDriveCareNotice(report: CloudMacDriveCareReport): { message: string; detail: string; agentNote: string } | null {
  // Only when the build data in use went: a very low drive with nothing left to remove runs every hour,
  // and its agents already heard each warning step.
  if (report.stage !== "B" || !(report.totalBytes > 0) || !report.items.some((item) => item.id === "xcode_build_data" && "freedBytes" in item)) return null;
  const share = (bytes: number) => `${Math.round((bytes / report.totalBytes) * 100)}%`;
  const freed = report.items.flatMap((item) => ("freedBytes" in item ? [item] : []));
  const total = freed.reduce((sum, item) => sum + item.freedBytes, 0);
  const held = report.items.flatMap((item) => ("skipped" in item && item.skipped === "in_use" ? [`${item.label} (${item.by} was running)`] : []));
  const stillLow = report.freeAfter / report.totalBytes < STAGE_B_START_FREE;
  const before = `This Mac's drive had only ${sizeText(report.freeBefore)} free (${share(report.freeBefore)}).`;
  const after = `It has ${sizeText(report.freeAfter)} free now (${share(report.freeAfter)}).`;
  const message = [
    before,
    total > 0 ? `DAEX removed ${sizeText(total)} of caches and build data by itself.` : "DAEX removed caches and build data by itself.",
    after,
    "The next Xcode build is a full build and takes longer.",
    stillLow ? "That is still very little. Remove files the lane does not need, or new agent work pauses when only 5% is free." : null,
  ].filter(Boolean).join(" ");
  const detail = [
    ...freed.map((item) => (item.freedBytes > 0 ? `Removed: ${item.label}, ${sizeText(item.freedBytes)}` : `Removed: ${item.label}`)),
    ...held.map((line) => `Left: ${line}`),
  ].join("\n");
  const agentNote = [
    `DAEX's drive care ran on this Mac: its drive (~/drive) had ${share(report.freeBefore)} free, and has ${share(report.freeAfter)} free now.`,
    "It removed the Xcode build data (DerivedData) of the projects here, so the next xcodebuild is a full build. Do not treat that as a project problem.",
    stillLow ? "The drive is still almost full: keep new files, clones and build output small, and remove what the task does not need. New agent work pauses at 5% free." : null,
  ].filter(Boolean).join(" ");
  return { message, detail, agentNote };
}
