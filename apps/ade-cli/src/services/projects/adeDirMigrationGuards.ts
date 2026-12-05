import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { defaultHomeSpellings, forgetResolvedAdeDirs, LEGACY_ADE_DIR_NAME, linkLeadsTo } from "../../../../desktop/src/shared/adeDirNames";
import { pathsEqual } from "../../../../desktop/src/main/services/shared/pathCompare";
import {
  ensureLegacyAdeDirLink,
  migrateAdeDir,
  type AdeDirMigrationOutcome,
} from "../../../../desktop/src/main/services/projects/adeDirMigration";
import { normalizeProjectRootPath } from "./projectRoots";
import { findListeningWindowsPipe, resolveMachineEndpointNames } from "./machineLayout";
import { carryClaudeKeychainLoginsOnce } from "./claudeKeychainCarry";
import { hasHomeRepointPending, repointMovedHome } from "./dataFolderRepoint";
import { isAdeCloudComputer } from "../../../../desktop/src/main/services/adeCloud/cloudComputerRules";

/**
 * When the `.ade` → `.daex` move (`adeDirMigration.ts`) may run: only when no
 * other DAEX process is working in the folder. These checks look for one; any
 * that cannot decide answers "busy", and the move waits for the next start.
 *
 * On Windows the move is also refused by the OS while any process has a file
 * or a working directory open inside the folder, so these checks are the
 * second guard there. On macOS and Linux a rename under an open file
 * succeeds, and the `.ade` link keeps that process working, so they are
 * what keeps the move to a quiet moment.
 *
 * DAEX Cloud computers never move: the account server's commands for them
 * (the home copy that leaves `~/.ade` behind, the per-project site-id and
 * socket exclusions in `computerCommands.ts`) and every released image
 * (`ADE_HOME=/home/node/.ade`) name `.ade`, and a computer runs whatever
 * runtime it was given. Their folders keep the old name until the cleanup.
 *
 * DAEX-WINDOW: delete this module with `adeDirMigration.ts`.
 */

type GuardLogger = {
  info?: (event: string, data: Record<string, unknown>) => void;
  warn?: (event: string, data: Record<string, unknown>) => void;
  /** A problem worth an error report (the brain's logger forwards these). */
  error?: (event: string, data: Record<string, unknown>) => void;
};

const SOCKET_PROBE_TIMEOUT_MS = 750;

/** Whether something accepts connections on the Unix socket `socketPath`. */
function unixSocketAnswers(socketPath: string): Promise<boolean> {
  if (!fs.existsSync(socketPath)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    const finish = (answer: boolean) => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(true), SOCKET_PROBE_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      // A socket file nobody listens on is what a brain that crashed leaves.
      finish(!(error.code === "ECONNREFUSED" || error.code === "ENOENT"));
    });
  });
}

/** Every home folder a channel may use, both names, the current one first. */
const channelHomes = (channel: "stable" | "alpha", homeDir = os.homedir()) => defaultHomeSpellings(channel === "alpha" ? "alpha" : null, homeDir);

/**
 * Whether a brain is running on the DAEX home `home` now: listening on its
 * runtime or desktop-bridge endpoint, under any name this build or an older
 * one gives it.
 */
async function isAdeHomeInUse(
  home: string,
  channel: string | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (process.platform === "win32") {
    const variants: NodeJS.ProcessEnv[] = [
      { ...env, ADE_HOME: home, ADE_RUNTIME_SERVICE_NAME: undefined, ADE_PACKAGE_CHANNEL: channel ?? undefined },
      {
        ...env,
        ADE_HOME: home,
        ADE_RUNTIME_SERVICE_NAME: channel === "alpha" ? "com.ade.runtime.alpha" : "com.ade.runtime",
        ADE_PACKAGE_CHANNEL: undefined,
      },
      { ...env, ADE_HOME: home, ADE_RUNTIME_SERVICE_NAME: undefined, ADE_PACKAGE_CHANNEL: undefined },
    ];
    for (const variant of variants) {
      const names = resolveMachineEndpointNames(variant, "win32");
      if (findListeningWindowsPipe([...names.runtime, ...names.desktopBridge])) return true;
    }
    return false;
  }
  for (const socket of [path.join(home, "sock", "ade.sock"), path.join(home, "sock", "desktop-bridge.sock")]) {
    if (await unixSocketAnswers(socket)) return true;
  }
  return false;
}

function registryListsProject(home: string, projectRoot: string): boolean | null {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(home, "projects.json"), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : null;
  }
  try {
    const parsed = JSON.parse(raw) as { projects?: unknown };
    const projects = Array.isArray(parsed.projects) ? parsed.projects : [];
    const wanted = normalizeProjectRootPath(projectRoot);
    return projects.some((entry) => {
      const root = entry && typeof entry === "object" ? (entry as { rootPath?: unknown }).rootPath : null;
      return typeof root === "string" && normalizeProjectRootPath(root) === wanted;
    });
  } catch {
    return null;
  }
}

/** Whether `a` and `b` are one folder (one may be the other's link). */
const sameRealFolder = (a: string, b: string): boolean => pathsEqual(a, b) || linkLeadsTo(a, b);

/**
 * Whether a brain on another DAEX home on this computer (the other channel, or
 * a home under its other name) has this project registered and is running.
 */
async function isProjectOpenInAnotherBrain(
  projectRoot: string,
  ownHome: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const checked: string[] = [];
  for (const channel of ["stable", "alpha"] as const) {
    for (const home of channelHomes(channel)) {
      if (!fs.existsSync(home)) continue;
      if (sameRealFolder(home, ownHome) || checked.some((done) => sameRealFolder(done, home))) continue;
      checked.push(home);
      const listed = registryListsProject(home, projectRoot);
      if (listed === false) continue;
      // Unreadable registry: assume it lists the project.
      if (await isAdeHomeInUse(home, channel === "alpha" ? "alpha" : null, env)) return true;
    }
  }
  return false;
}

/**
 * DAEX-WINDOW: moves this machine's default home from `~/.ade` to `~/.daex`
 * (`~/.ade-alpha` to `~/.daex-alpha`) at a desktop or brain start, before the
 * process opens anything in it. Only a channel's default home: unset
 * `ADE_HOME`, or one that names a default home under either name (services and
 * Alpha pass it explicitly). Any other `ADE_HOME` (a scratch home, a test, a
 * dev machine) is the person's folder and stays as it is. Skipped while any
 * brain or desktop bridge runs on the home. A machine with no home yet gets
 * `~/.daex` and its link now, so nothing in this first run starts a separate
 * `~/.ade`.
 */
export async function migrateMachineHomeAtStart(args: {
  env?: NodeJS.ProcessEnv;
  logger?: GuardLogger | null;
} = {}): Promise<AdeDirMigrationOutcome | null> {
  const env = args.env ?? process.env;
  if (isAdeCloudComputer(env)) return null;
  const homeDir = os.homedir();
  const explicit = env.DAEX_HOME?.trim() || env.ADE_HOME?.trim();
  let channel: "alpha" | null = null;
  if (explicit) {
    const matches = (candidate: "stable" | "alpha") => channelHomes(candidate, homeDir).some((home) => pathsEqual(home, explicit));
    if (matches("stable")) channel = null;
    else if (matches("alpha")) channel = "alpha";
    else return null;
  }
  const [currentHome, legacyHome] = channelHomes(channel === "alpha" ? "alpha" : "stable", homeDir);
  const isHomeBusy = async (): Promise<boolean> => {
    for (const home of [currentHome, legacyHome]) {
      if (fs.existsSync(home) && await isAdeHomeInUse(home, channel, env)) return true;
    }
    return false;
  };
  const outcome = await migrateAdeDir({
    parentDir: homeDir,
    kind: "home",
    channel,
    logger: args.logger,
    isBusy: isHomeBusy,
  });
  if (outcome.action === "moved" || outcome.action === "current") {
    // If an explicit default env var named the legacy folder (`~/.ade` or
    // `~/.ade-alpha`), advance it to the canonical moved folder so subsequent
    // startup steps open handles under `.daex*` directly.
    if (env.ADE_HOME?.trim() && pathsEqual(env.ADE_HOME.trim(), legacyHome)) {
      env.ADE_HOME = currentHome;
    }
    if (env.DAEX_HOME?.trim() && pathsEqual(env.DAEX_HOME.trim(), legacyHome)) {
      env.DAEX_HOME = currentHome;
    }
    if (outcome.action === "current") {
      // Another process may have moved the home after early startup cached `~/.ade`.
      forgetResolvedAdeDirs();
    }
  }
  if (outcome.action === "moved" || (outcome.action === "current" && outcome.linked)) {
    // macOS keeps each DAEX Claude account's login under a name hashed from
    // its folder path, which the move changed (`claudeKeychainCarry.ts`).
    // Also at a later start: a home that moved without the carry gets it,
    // at most `MAX_CARRY_ATTEMPTS` times. After that, one file read. The log
    // lines hold counts only: a folder path names the person.
    try {
      const carry = carryClaudeKeychainLoginsOnce(legacyHome, currentHome);
      if (carry?.carried) {
        args.logger?.info?.("daex_dir.claude_keychain_carried", {
          carried: carry.carried,
          ...(carry.repaired ? { repaired: carry.repaired } : {}),
        });
      }
      if (carry?.rollbackFailed) {
        args.logger?.warn?.("daex_dir.claude_keychain_carry_rollback_failed", {
          operation: "rollback_overflow_slot",
          outcome: "keychain_did_not_answer",
          rollbackFailed: carry.rollbackFailed,
          attempts: carry.attempts,
        });
      }
      if (carry?.state === "trying") args.logger?.warn?.("daex_dir.claude_keychain_carry_failed", { attempts: carry.attempts });
      if (carry?.state === "gave-up") args.logger?.warn?.("daex_dir.claude_keychain_carry_gave_up", { attempts: carry.attempts });
    } catch (error) {
      args.logger?.warn?.("daex_dir.claude_keychain_carry_failed", { error: (error as NodeJS.ErrnoException)?.code ?? "threw" });
    }
  }
  if (outcome.action === "moved" || (outcome.action === "current" && hasHomeRepointPending({ legacyHome, currentHome }))) {
    // Paths the home keeps about itself, and the history of chats whose
    // working folder is inside it (`dataFolderRepoint.ts`). On a home that was
    // already current, skip while a brain or desktop bridge is running so we
    // never rewrite JSON files or rename agent folders underneath it.
    try {
      if (outcome.action === "moved" || !(await isHomeBusy())) {
        repointMovedHome({ legacyHome, currentHome, logger: args.logger });
      }
    } catch (error) {
      args.logger?.warn?.("daex_dir.home_repoint_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  if (outcome.action === "fresh" && !explicit) {
    try {
      fs.mkdirSync(currentHome, { recursive: true, mode: 0o700 });
      const linked = ensureLegacyAdeDirLink({ parentDir: homeDir, kind: "home", channel, logger: args.logger });
      forgetResolvedAdeDirs();
      return { action: "current", linked };
    } catch (error) {
      args.logger?.warn?.("daex_dir.home_create_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }
  return outcome;
}

/**
 * Whether `projectRoot`'s `.ade` is a machine home, not a project's folder:
 * the home folder itself (a CLI run from a folder under it that is in no
 * project resolves the project there), or any folder whose `.ade` holds a
 * machine's project list.
 */
function holdsMachineHome(projectRoot: string): boolean {
  if (pathsEqual(path.resolve(projectRoot), path.resolve(os.homedir()))) return true;
  return fs.existsSync(path.join(projectRoot, LEGACY_ADE_DIR_NAME, "projects.json"));
}

/**
 * DAEX-WINDOW: moves a project's `.ade` to `.daex` as its runtime starts,
 * before anything opens files in it, unless a brain on another home has it
 * open. Never a machine home: only `migrateMachineHomeAtStart` moves that,
 * with the steps a home needs (the Claude Keychain carry, the home repoint).
 */
export async function migrateProjectAdeDirAtOpen(args: {
  projectRoot: string;
  ownHome: string;
  env?: NodeJS.ProcessEnv;
  logger?: GuardLogger | null;
}): Promise<AdeDirMigrationOutcome | null> {
  if (isAdeCloudComputer(args.env ?? process.env)) return null;
  if (holdsMachineHome(args.projectRoot)) return null;
  return migrateAdeDir({
    parentDir: args.projectRoot,
    kind: "project",
    logger: args.logger,
    isBusy: () => isProjectOpenInAnotherBrain(args.projectRoot, args.ownHome, args.env),
  });
}
