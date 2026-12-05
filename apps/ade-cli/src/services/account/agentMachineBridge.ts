/**
 * Ordinary agents (and a person's `ade` terminal) reaching the account's other
 * machines: `ade chat list --machine "Mac mini"` and friends.
 *
 * The CLI sends one JSON-RPC request it would otherwise send to this brain,
 * wrapped in `machines.call`. This bridge resolves the machine and the project
 * on it, attaches the caller's chat as a per-request claim, and forwards the
 * request unchanged over the agents' own paired connection. The TARGET decides:
 * it clamps the connection to `agent`, binds the claim to the paired device it
 * authenticated (`foreignCallerSessionId`), and applies its own action policy.
 * Nothing here widens what an agent may do; it only moves where it runs.
 *
 * Refused before anything is sent:
 * - methods outside `FORWARDABLE_METHODS` (machine administration, sync,
 *   account and project-registry writes stay with the person);
 * - secret-bearing actions, because the result lands in a transcript.
 */
import os from "node:os";
import { isSecretBearingAdeAction } from "../../../../desktop/src/main/services/adeActions/actionPolicy";
import { pickLiveCheckout } from "../../../../desktop/src/shared/crossMachineHandoff";
import { peerGitRemoteIdentity } from "../../../../desktop/src/main/services/github/githubSshAlias";
import type { AccountProjectView } from "../../../../desktop/src/shared/accountProject";
import { sameRepository } from "../../../../desktop/src/shared/repositoryAliases";
import { accountMachinePresence } from "../../../../desktop/src/shared/machinePresence";
import { samePathOnPlatform } from "../../../../desktop/src/shared/pathContainment";
import { githubRepoIdentityFromOrigin } from "../../../../desktop/src/shared/accountProject";
import {
  parseAccountProjectSelector,
  recordMatchesAccountProject,
  type ResolvedAccountProject,
} from "../projects/accountProjectSelector";
import type { ContainmentPlatform } from "../../../../desktop/src/shared/pathCase";
import {
  REMOTE_CALLER_PARAM,
  EXPECTED_REPOSITORY_PARAM,
  agentCallerInitializeParams,
  type RemoteCallerClaim,
} from "../../../../desktop/src/shared/runtimeClientNames";
import type { AdeAccountMachine } from "../../../../desktop/src/shared/types/account";
import { withTimeout } from "../../lib/remoteLaunchBudget";
import type { ExternalWakeDeliveryResult } from "../../../../desktop/src/main/services/chat/externalChats";
import {
  MACHINE_BRIDGE_DEFAULT_CALL_TIMEOUT_MS,
  MachineAccountSignedOutError,
  MachineCallTimeoutError,
  MachineConnectionDroppedError,
  MachineNotFoundError,
  MachineUnreachableError,
  clampMachineCallTimeout,
  createMachineConnectionPool,
  errorMessage,
  isRecord,
  machineName,
  resultByteLength,
  type MachineBridgeLogger,
  type RemoteProjectRecord,
} from "./machineBridge";
import { SYNC_REMOTE_COMMAND_RESULT_MAX_BYTES } from "../sync/syncProtocol";
import { isReplaySafeAdeAction } from "../../../../desktop/src/shared/adeActionAccess";
import { cloudRemoteUseKind, isStillWatchingCall } from "../power/cloudKeepAwake";
import { CLEANUP_ADE_TOOLS, isAdeToolWrite } from "../../adeToolAccess";
import { isRuntimeTransportTimeoutError } from "../../../../desktop/src/shared/runtimeErrors";
import { remoteActionResult } from "./agentRemoteRpc";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { CLOUD_WAKE_START_MS, WOKEN_MAC_CONNECT_WAIT_MS } from "../../../../desktop/src/shared/wokenMachine";

const AGENT_PAIRED_STORE_FILE = "agent-paired-machines.json";
/** Checkout picks one process remembers (`preferCheckoutWithCopy`): one per machine, repository and chat. */
const MAX_CHECKOUT_PICKS = 500;

/** A first clone of a large repository over a slow link. */
const MACHINE_CLONE_TIMEOUT_MS = 180_000;
/** One slow machine must not hold the roster hostage. */
const LIST_PER_MACHINE_BUDGET_MS = 15_000;

/**
 * What another machine will take from an agent here. Everything else is
 * refused locally with a message naming the method.
 */
const FORWARDABLE_METHODS: ReadonlySet<string> = new Set([
  "ade/actions/call",
  "projects.list",
  "chats.locate",
  "personalChats.call",
  // DAEX Scouts: a scout's ask and reads, on the scout's home (`botHostRouter.ts`).
  "bots.call",
]);

/** Methods that run in a project on the target and need one resolved. */
const PROJECT_SCOPED_METHODS: ReadonlySet<string> = new Set(["ade/actions/call"]);

/**
 * A root path on the target compares by the TARGET's rules (a Windows host
 * folds case and separators), whatever this machine is. The directory reports
 * either a Node platform or the sync spelling.
 */
function targetPathPlatform(platform: string | null): ContainmentPlatform {
  const value = platform?.trim().toLowerCase() ?? "";
  if (value === "win32" || value === "windows") return "win32";
  if (value === "darwin" || value === "macos" || value === "mac") return "darwin";
  if (value === "linux") return "linux";
  return "posix";
}
export type MachineCallScope =
  /** The project on the target that has this git origin (the caller's repo). */
  | { kind: "repo"; originUrl: string }
  /** A project on the target named by id, display name, or root path. */
  | { kind: "project"; selector: string }
  /** Projectless personal chats on the target. */
  | { kind: "personal" }
  /** Machine-level methods (`projects.list`). */
  | { kind: "machine" }
  /**
   * A machine-wide read that still runs through a project there (its usage
   * quota): this repository's checkout when it has one, else the project it
   * opened most recently.
   */
  | { kind: "anyProject"; originUrl: string | null };

export type MachineCallRequest = {
  machine: string;
  scope: MachineCallScope;
  method: string;
  params?: Record<string, unknown>;
  caller: RemoteCallerClaim;
  timeoutMs?: number;
  /**
   * When the repository is not on the target, set it up there first
   * (`--clone`). Only for the `repo` scope; the target applies its own rules.
   */
  clone?: boolean;
  /**
   * Whether a sleeping ADE Cloud machine is started for the call. Unset: only
   * for work asked of it (`machineCallStartsComputer`); a read fails as asleep.
   * False: never (`--no-wake`, housekeeping nobody waits on such as a turn's
   * device release). True: always.
   */
  wake?: boolean;
  /** Told while a start this call made waits for the computer (`MachineWakeProgress`). */
  onWakeProgress?: (progress: MachineWakeProgress) => void;
  /**
   * Told the machine as the request is sent to it (again for a replay): the
   * caller's mark shows while the call runs there. A throw is logged, never
   * the call's failure.
   */
  onSend?: (machine: MachineCallResult["machine"]) => void;
};

export type MachineCallResult = {
  machine: { machineKey: string; name: string; platform?: string | null };
  project: { projectId: string; name: string | null; rootPath: string } | null;
  result: unknown;
};

export type AgentMachineRosterEntry = {
  machineKey: string;
  name: string;
  isThisMachine: boolean;
  online: boolean;
  presence: string;
  platform: string | null;
  lastSeenAt: string | null;
  /** Present when projects were requested and the machine answered. */
  projects?: Array<{
    projectId: string;
    name: string | null;
    rootPath: string;
    origin: string | null;
    /** What `pickLiveCheckout` ranks on, so a caller picks as the bridge does. */
    lastOpenedAt: number;
    catalogVisibility?: "recent" | "system";
    exists?: boolean;
  }>;
  /** Why `projects` is missing, when it was requested. */
  note?: string | null;
};

export type AgentMachineRoster =
  | { state: "ok"; machines: AgentMachineRosterEntry[] }
  | { state: "signed_out" | "unavailable"; message: string; machines: AgentMachineRosterEntry[] };

/**
 * How long a read waits before each new try after its connection dropped:
 * about a minute in all, the time a cloud computer takes to restart for a disk
 * grow (about 15 s measured) with room to spare.
 */
const MACHINE_DROP_REPLAY_DELAYS_MS = [1_000, 4_000, 10_000, 20_000, 25_000] as const;

/** Whether a call only reads, so running it again after a dropped connection is safe: an action the runtime pools would replay. */
function replaySafeCall(input: MachineCallRequest): boolean {
  if (input.method.trim() !== "ade/actions/call" || !isRecord(input.params)) return false;
  const toolArgs = isRecord(input.params.arguments) ? input.params.arguments : null;
  if (input.params.name !== "run_ade_action" || !toolArgs) return false;
  return typeof toolArgs.domain === "string" && typeof toolArgs.action === "string"
    && isReplaySafeAdeAction(toolArgs.domain, toolArgs.action);
}

/**
 * Whether a call may start a sleeping cloud computer: only work asked of it,
 * as that computer itself counts work (`cloudRemoteUseKind`, the tool writes
 * of `adeToolAccess.ts`). A read, a status poll, a background write, a
 * "still watching" note or a turn's own cleanup never starts one: a start
 * bills from its first minute, and a read can be asked again once it is up.
 */
export function machineCallStartsComputer(method: string, params: Record<string, unknown> | undefined): boolean {
  const call = isRecord(params) ? params : {};
  const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
  if (method === "personalChats.call") return cloudRemoteUseKind("personalChats", text(call.action), call.args) === "work";
  if (method !== "ade/actions/call") return false;
  const name = text(call.name) ?? "";
  if (name === "run_ade_action") {
    const toolArgs = isRecord(call.arguments) ? call.arguments : {};
    const domain = text(toolArgs.domain);
    const action = text(toolArgs.action);
    // A person watching a tool keeps an awake computer awake; it never starts one.
    if (isStillWatchingCall(domain, action)) return false;
    return cloudRemoteUseKind(domain, action, toolArgs.args) === "work";
  }
  if (name === "work_copy_file") return true;
  return isAdeToolWrite(name) && !CLEANUP_ADE_TOOLS.has(name);
}

/** A sleeping cloud computer this call does not start (a read, or `--no-wake`): nothing was started or run. */
export class MachineAsleepError extends Error {
  readonly code = "machine_asleep";
  constructor(readonly machineName: string, why: "read" | "no_wake") {
    super(
      why === "no_wake"
        ? `${machineName} is asleep, and --no-wake leaves it asleep, so nothing was run there. Run the command without --no-wake to start it.`
        : `${machineName} is asleep. ${BRAND.NAME} doesn't start a computer for a read, so nothing was run there. Start it with \`daex cloud wake ${JSON.stringify(machineName)}\`, then run the command again.`,
    );
  }
}

/** A cloud computer this call started that did not come online in its budget: it was started, nothing was run. */
export class MachineWakeTimeoutError extends Error {
  readonly code = "machine_wake_timeout";
  constructor(readonly machineName: string, waitedMs: number, mac: boolean) {
    const minutes = Math.round(waitedMs / 60_000);
    super(
      `${BRAND.NAME} started ${machineName}, but it didn't come online within ${minutes === 1 ? "a minute" : `${minutes} minutes`}, so nothing was run there.`
      + ` ${mac ? "A Mac can take several minutes to start. " : ""}It is still starting: run the command again in a minute.`,
    );
  }
}

/** What a call that starts a sleeping cloud computer reports while it waits (`MachineCallRequest.onWakeProgress`). */
export type MachineWakeProgress = {
  machine: string;
  /** `starting`: the start was asked; `waiting`: still waiting (every 15 s); `online`: it came online. */
  state: "starting" | "waiting" | "online";
  mac: boolean;
  elapsedMs: number;
  budgetMs: number;
};

/** Typed so the CLI can say "offline" without parsing prose. */
export class MachineOfflineError extends Error {
  readonly code = "machine_offline";
  constructor(readonly machineName: string, readonly lastSeenAt: string | null) {
    super(
      `${machineName} is offline${lastSeenAt ? ` (last seen ${lastSeenAt})` : ""}. Nothing was sent; try again when it is back.`,
    );
  }
}

export class MachineIsLocalError extends Error {
  readonly code = "machine_is_local";
  constructor(readonly machineName: string) {
    super(`${machineName} is this machine. Run the command without --machine.`);
  }
}

export type AgentMachineBridgeOptions = {
  appVersion: string;
  projectRoots: () => string[];
  logger?: MachineBridgeLogger | null;
  /**
   * Wakes a sleeping cloud machine (a cloud box) a call names. True when
   * it woke one; throws with the reason when it may not (the monthly cap).
   */
  wakeForUse?: (machine: AdeAccountMachine) => Promise<boolean>;
  /**
   * Whether an account machine is a cloud computer that is asleep or stopped
   * (one account read, no wake); null when it isn't a cloud computer or that
   * can't be read. A call that doesn't start it says so instead of "offline".
   */
  asleepForUse?: (machine: AdeAccountMachine) => Promise<boolean | null>;
  /**
   * The account project an id names, as this machine last read the account's
   * list: its ids after merges and its repository addresses. With it, an id
   * also finds a folder there that has no account link yet (an older brain,
   * a folder not linked, a copy still linked to a merged id), by its origin.
   */
  resolveAccountProjectId?: (id: string) => Extract<ResolvedAccountProject, { kind: "found" }> | null;
  /**
   * The signed-in account's project list as this machine last read it: a
   * checkout there under an earlier address of this repository (a rename)
   * is this repository's copy (`sameRepository`). Without it, the address
   * must match exactly.
   */
  accountProjects?: () => readonly AccountProjectView[] | null;
};

/** How long a woken machine gets to show online in the account before the call fails (`MachineWakeTimeoutError`). */
const WOKEN_MACHINE_ONLINE_WAIT_MS = 60_000;
/** A DAEX Cloud Mac's start: NoMac's session, its boot job and the brain's start take minutes, not seconds. */
const WOKEN_MAC_ONLINE_WAIT_MS = WOKEN_MAC_CONNECT_WAIT_MS;
const WOKEN_MACHINE_POLL_MS = 1_000;
/** How often a start's wait says it still waits (`onWakeProgress`). */
const WOKEN_MACHINE_PROGRESS_EVERY_MS = 15_000;
/**
 * How long connects to a just-woken machine are retried. Measured on a box
 * (2026-11-07): 20 s after a short sleep, more than 45 s after its own idle sleep.
 */
const WOKEN_MACHINE_CONNECT_RETRY_MS = 90_000;

/** What the caller of `machines.call` waits past the brain's own budgets: the reply and the hop to it. */
const MACHINE_CALL_OUTER_MARGIN_MS = 60_000;

/**
 * How long the caller of `machines.call` (the CLI) waits for its answer: every
 * budget the brain spends on it in turn, plus a margin. The command's own
 * budget (`clampMachineCallTimeout`); when the call may start a sleeping cloud
 * computer, the start request itself (`wakeForUse`: its retries, then a start
 * that answers once the computer reached its new state), the longest wait to
 * show online (a Mac's, since the caller can't tell the kind) and the
 * connects retried after it; under `--clone`, the clone there. So the caller
 * never gives up while the brain still waits or the command still runs.
 */
export function machineCallOuterBudgetMs(input: { timeoutMs?: number; label?: string | null; mayWake: boolean; clone?: boolean }): number {
  return clampMachineCallTimeout(input.timeoutMs, input.label)
    + (input.mayWake ? CLOUD_WAKE_START_MS + WOKEN_MAC_ONLINE_WAIT_MS + WOKEN_MACHINE_CONNECT_RETRY_MS : 0)
    + (input.clone ? MACHINE_CLONE_TIMEOUT_MS : 0)
    + MACHINE_CALL_OUTER_MARGIN_MS;
}

export type AgentMachineBridge = ReturnType<typeof createAgentMachineBridge>;

/**
 * The usage calls another machine answers for this brain: the reads for the
 * account-wide merge, and the spend of a reset banked there.
 */
export type AgentUsageMethod = "usage.getUsageRollup" | "usage.getLiveQuota" | "usage.consumeResetCredit";
export function isAgentUsageMethod(method: string): method is AgentUsageMethod {
  return method === "usage.getUsageRollup" || method === "usage.getLiveQuota" || method === "usage.consumeResetCredit";
}

export function createAgentMachineBridge(options: AgentMachineBridgeOptions) {
  const pool = createMachineConnectionPool({
    poolId: "agent",
    pairedStoreFile: AGENT_PAIRED_STORE_FILE,
    deviceName: () => `${BRAND.NAME} agents on ${os.hostname()}`,
    initializeParams: agentCallerInitializeParams,
    appVersion: options.appVersion,
    projectRoots: options.projectRoots,
    who: "agents",
    requestNoun: "requests from other machines' agents",
    logPrefix: "agent_cross_machine",
    requiredCapability: "agentRemoteCallers",
    logger: options.logger ?? null,
  });

  const lastSeen = (machine: AdeAccountMachine): string | null =>
    machine.lastSeenAt ? new Date(machine.lastSeenAt).toISOString() : null;

  const projectSummary = (record: RemoteProjectRecord) => ({
    projectId: record.projectId,
    name: record.displayName,
    rootPath: record.rootPath,
  });

  /**
   * A checkout there of the repository `origin` names: the same address, or,
   * with `aliases` (a machine that checks `EXPECTED_REPOSITORY_PARAM` itself),
   * another address of it in the account's list (a rename). The machine then
   * runs the call only when its own proof agrees.
   */
  const holdsRepositoryVia = (record: RemoteProjectRecord, origin: string, aliases: boolean): boolean => {
    const theirs = peerGitRemoteIdentity(record.gitOriginUrl);
    if (theirs === origin) return true;
    return aliases && sameRepository(theirs, origin, options.accountProjects?.() ?? null);
  };

  const resolveProject = (
    machine: AdeAccountMachine,
    records: RemoteProjectRecord[],
    scope: MachineCallScope,
    aliases = false,
  ): RemoteProjectRecord => {
    const holdsRepository = (record: RemoteProjectRecord, origin: string) => holdsRepositoryVia(record, origin, aliases);
    if (scope.kind === "anyProject") {
      const origin = scope.originUrl ? peerGitRemoteIdentity(scope.originUrl) : null;
      const sameRepo = origin
        ? pickLiveCheckout(records.filter((record) => holdsRepository(record, origin)))
        : null;
      const match = sameRepo ?? pickLiveCheckout(records);
      if (match) return match;
      throw new Error(`${machineName(machine)} has no project open in ${BRAND.NAME}, so it can't answer this. Open any project there once.`);
    }
    if (scope.kind === "repo") {
      const origin = peerGitRemoteIdentity(scope.originUrl);
      if (!origin) {
        throw new Error(
          `This project has no git origin remote, so ${BRAND.NAME} can't find it on another machine. Pass --project <name|path|id>.`,
        );
      }
      // Several checkouts of one repository: the same pick as the desktop's.
      const match = pickLiveCheckout(records.filter((record) => holdsRepository(record, origin)));
      if (match) return match;
      throw new Error(
        `${machineName(machine)} doesn't have this repository (${origin}). Run the command again with --clone to clone it there, or pass --project <name|path|id>.`,
      );
    }
    if (scope.kind !== "project") throw new Error("This request needs a project on the other machine.");
    const selector = scope.selector.trim();
    const needle = selector.toLowerCase();
    const byId = records.find((record) => record.projectId === selector);
    if (byId) return byId;
    // An account project id (the caller followed its merges) or a GitHub
    // `owner/name`: that machine's copy, picked as the desktop picks.
    const account = parseAccountProjectSelector(selector);
    if (account) {
      const listedProject = account.kind === "id" ? options.resolveAccountProjectId?.(account.id) ?? null : null;
      const copy = pickLiveCheckout(records.filter((record) =>
        account.kind === "id"
          ? record.accountProjectId === account.id
          : githubRepoIdentityFromOrigin(record.gitOriginUrl)?.repoKey.toLowerCase() === account.repoKey))
        // By the account's own view of the id: a merged-from link or the origin.
        ?? (listedProject ? pickLiveCheckout(records.filter((record) => recordMatchesAccountProject(record, listedProject))) : null);
      if (copy) return copy;
      if (account.kind === "id") {
        throw new Error(`${machineName(machine)} has no copy of ${selector}. \`daex projects list --account\` shows where its copies are.`);
      }
    }
    const platform = targetPathPlatform(machine.platform ?? null);
    const byPath = records.find((record) => samePathOnPlatform(record.rootPath, selector, platform));
    if (byPath) return byPath;
    const byName = records.filter((record) => record.displayName?.toLowerCase() === needle);
    if (byName.length === 1) return byName[0]!;
    const known = records.map((record) => record.displayName ?? record.rootPath).join(", ");
    if (byName.length > 1) {
      throw new Error(
        `"${selector}" names ${byName.length} projects on ${machineName(machine)}. Pass a project id or root path: ${byName.map((record) => `${record.projectId} (${record.rootPath})`).join(", ")}.`,
      );
    }
    throw new Error(
      `${machineName(machine)} has no project "${selector}".${known ? ` Projects there: ${known}.` : ""}`,
    );
  };

  /**
   * A call to a sleeping cloud machine wakes it, then waits for the account to
   * show it online (its brain reconnects a few seconds after the wake), for as
   * long as that kind of computer takes to start: a Mac takes minutes. Null
   * when nothing was started (not a cloud computer); a start that never comes
   * online in time fails as such (`MachineWakeTimeoutError`), never as
   * "offline, nothing was sent".
   */
  const wakeIfSleepingCloudMachine = async (
    machine: AdeAccountMachine,
    onProgress?: (progress: MachineWakeProgress) => void,
  ): Promise<AdeAccountMachine | null> => {
    if (!options.wakeForUse || !(await options.wakeForUse(machine))) return null;
    const mac = targetPathPlatform(machine.platform ?? null) === "darwin";
    const budgetMs = mac ? WOKEN_MAC_ONLINE_WAIT_MS : WOKEN_MACHINE_ONLINE_WAIT_MS;
    const startedAt = Date.now();
    const report = (state: MachineWakeProgress["state"]) => {
      try {
        onProgress?.({ machine: machineName(machine), state, mac, elapsedMs: Date.now() - startedAt, budgetMs });
      } catch {
        // A progress line is never why a call fails.
      }
    };
    options.logger?.info("agent_cross_machine.cloud_machine_woken", { machineKey: machine.machineKey, mac, budgetMs });
    report("starting");
    let reportedAt = startedAt;
    while (Date.now() - startedAt < budgetMs) {
      await new Promise((resolve) => setTimeout(resolve, WOKEN_MACHINE_POLL_MS));
      const fresh = (await pool.listAccountMachines(true).catch(() => [])).find((candidate) => candidate.machineKey === machine.machineKey);
      if (fresh?.online) {
        report("online");
        return fresh;
      }
      if (Date.now() - reportedAt >= WOKEN_MACHINE_PROGRESS_EVERY_MS) {
        reportedAt = Date.now();
        report("waiting");
      }
    }
    options.logger?.warn("agent_cross_machine.cloud_machine_wake_timed_out", { machineKey: machine.machineKey, mac, budgetMs });
    throw new MachineWakeTimeoutError(machineName(machine), budgetMs, mac);
  };

  /** Whether the machine is a cloud computer at rest (one account read, no wake); null when that can't be said. */
  const asleepForUse = async (machine: AdeAccountMachine): Promise<boolean> =>
    (await options.asleepForUse?.(machine).catch(() => null)) === true;

  /**
   * A machine that just woke shows online when its brain reopens the relay,
   * a few seconds before the relay carries calls (measured 5 s on a box), so
   * the first connect can miss. Retry it for a while before failing as usual.
   */
  const acquireWokenMachine = async (machine: AdeAccountMachine) => {
    const deadline = Date.now() + WOKEN_MACHINE_CONNECT_RETRY_MS;
    for (;;) {
      try {
        return await pool.acquire(machine);
      } catch (error) {
        if (Date.now() + WOKEN_MACHINE_POLL_MS >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, WOKEN_MACHINE_POLL_MS));
      }
    }
  };

  /**
   * Connects to a machine, starting a sleeping cloud computer first when the
   * call `mayWake`. The account still lists a cloud computer online for a few
   * minutes after it falls asleep, so the first dial can time out: it is
   * started then, once, and dialed again. A call that may not wake asks
   * `refuseIfAsleep` (which throws to refuse) before it fails. Null when the
   * machine is offline and nothing started it.
   */
  const acquireWaking = async (
    target: AdeAccountMachine,
    args: {
      mayWake: boolean;
      wake: (machine: AdeAccountMachine) => Promise<AdeAccountMachine | null>;
      refuseIfAsleep?: (machine: AdeAccountMachine) => Promise<void>;
    },
  ): Promise<{ machine: AdeAccountMachine; entry: Awaited<ReturnType<typeof pool.acquire>> } | null> => {
    const woke = !target.online && args.mayWake ? await args.wake(target) : null;
    const machine = woke ?? target;
    if (!machine.online) {
      if (!args.mayWake) await args.refuseIfAsleep?.(machine);
      return null;
    }
    try {
      return { machine, entry: woke ? await acquireWokenMachine(machine) : await pool.acquire(machine) };
    } catch (error) {
      if (!woke && !args.mayWake) await args.refuseIfAsleep?.(machine);
      const late = woke || !args.mayWake ? null : await args.wake(machine);
      if (!late) throw error;
      return { machine: late, entry: await acquireWokenMachine(late) };
    }
  };

  const assertForwardable = (method: string, params: Record<string, unknown>): void => {
    if (!FORWARDABLE_METHODS.has(method)) {
      throw new Error(`${method} can't run on another machine from here.`);
    }
    if (method !== "ade/actions/call") return;
    const args = isRecord(params.arguments) ? params.arguments : {};
    if (
      params.name === "run_ade_action"
      && typeof args.domain === "string"
      && typeof args.action === "string"
      && isSecretBearingAdeAction(args.domain, args.action)
    ) {
      throw new Error(
        `${args.domain}.${args.action} returns secrets, so it can't run from another machine. Ask the user to read it in Settings.`,
      );
    }
  };

  /**
   * Which checkout a chat's calls land in, when a machine holds several of one
   * repository (`~/ADE` and a sandbox clone): the one that holds the chat's
   * work copy there, asked of that machine once (`find_remote_work_copy`)
   * and then kept, so the pick no longer moves with "last opened" and orphans
   * a copy. Keyed on machine, repository and chat; this process only, the
   * newest `MAX_CHECKOUT_PICKS` kept.
   */
  const checkoutPicks = new Map<string, string>();
  const rememberCheckoutPick = (key: string, projectId: string): void => {
    checkoutPicks.delete(key);
    checkoutPicks.set(key, projectId);
    if (checkoutPicks.size > MAX_CHECKOUT_PICKS) {
      const oldest = checkoutPicks.keys().next().value;
      if (oldest !== undefined) checkoutPicks.delete(oldest);
    }
  };
  const preferCheckoutWithCopy = async (
    machine: AdeAccountMachine,
    entry: Awaited<ReturnType<typeof pool.acquire>>,
    records: RemoteProjectRecord[],
    picked: RemoteProjectRecord,
    origin: string | null,
    caller: RemoteCallerClaim,
    aliases: boolean,
  ): Promise<RemoteProjectRecord> => {
    const chat = caller.chatSessionId;
    if (!origin || !chat) return picked;
    const candidates = records.filter((record) => record.exists !== false && holdsRepositoryVia(record, origin, aliases));
    if (candidates.length < 2) return picked;
    const key = `${machine.machineKey}\u0000${origin}\u0000${chat}`;
    const kept = candidates.find((record) => record.projectId === checkoutPicks.get(key));
    if (kept) {
      rememberCheckoutPick(key, kept.projectId);
      return kept;
    }
    let choice = picked;
    try {
      const answer = await pool.request(machine, entry, "find_remote_work_copy", "ade/actions/call", {
        name: "find_remote_work_copy",
        arguments: {},
        projectId: picked.projectId,
        [REMOTE_CALLER_PARAM]: caller,
      }, 8_000);
      const value = remoteActionResult(answer);
      const roots = Array.isArray(value?.projectRoots)
        ? value.projectRoots.filter((root): root is string => typeof root === "string")
        : [];
      const platform = targetPathPlatform(machine.platform ?? null);
      const holdsCopy = (record: RemoteProjectRecord) => roots.some((root) => samePathOnPlatform(record.rootPath, root, platform));
      // The usual pick when it holds a copy too: a second copy elsewhere must not move the chat.
      choice = holdsCopy(picked) ? picked : candidates.find(holdsCopy) ?? picked;
    } catch (error) {
      options.logger?.info("agent_cross_machine.checkout_pick_unknown", { machineKey: machine.machineKey, error: errorMessage(error) });
      // No answer (timed out, connection dropped): the usual pick this once,
      // asked again next call, so a slow moment never pins the wrong checkout.
      if (error instanceof MachineCallTimeoutError || error instanceof MachineConnectionDroppedError) return picked;
      // An older ADE there has no such tool: the usual pick, kept from now on.
    }
    rememberCheckoutPick(key, choice.projectId);
    return choice;
  };

  /**
   * A call whose connection dropped mid-way. A write may or may not have run
   * there, so it is never sent twice. A read the runtime pools would replay
   * (`isReplaySafeAdeAction`) runs again while the machine comes back: a disk
   * grow or an update restarts it in well under a minute, and "it may or may
   * not have run there" is no answer an agent can act on for a read.
   */
  const call = async (input: MachineCallRequest): Promise<MachineCallResult> => {
    let attempt = 0;
    // A replay goes to the machine the first try picked, by its id: a name the
    // directory matches to another machine meanwhile must not move it.
    let pinned: string | null = null;
    for (;;) {
      try {
        return await callOnce(pinned ? { ...input, machine: pinned } : input, (machineKey) => { pinned ??= machineKey; });
      } catch (error) {
        const comingBack = error instanceof MachineConnectionDroppedError
          || (attempt > 0 && (error instanceof MachineUnreachableError || error instanceof MachineOfflineError));
        if (!comingBack || !replaySafeCall(input) || attempt >= MACHINE_DROP_REPLAY_DELAYS_MS.length) throw error;
        options.logger?.info("agent_cross_machine.read_replayed_after_drop", { method: input.method, attempt: attempt + 1 });
        await new Promise((resolve) => setTimeout(resolve, MACHINE_DROP_REPLAY_DELAYS_MS[attempt]));
        attempt += 1;
      }
    }
  };

  const callOnce = async (input: MachineCallRequest, picked?: (machineKey: string) => void): Promise<MachineCallResult> => {
    const method = input.method.trim();
    const params = isRecord(input.params) ? { ...input.params } : {};
    assertForwardable(method, params);
    const selected = await pool.selectMachine(input.machine);
    picked?.(selected.machineKey);
    if (pool.isThisMachine(selected)) throw new MachineIsLocalError(machineName(selected));
    // Only work asked of it starts a sleeping cloud computer; a read says it is asleep.
    const acquired = await acquireWaking(selected, {
      mayWake: input.wake ?? machineCallStartsComputer(method, params),
      wake: (target) => wakeIfSleepingCloudMachine(target, input.onWakeProgress),
      refuseIfAsleep: async (target) => {
        if (await asleepForUse(target)) {
          throw new MachineAsleepError(machineName(target), input.wake === false ? "no_wake" : "read");
        }
      },
    });
    if (!acquired) throw new MachineOfflineError(machineName(selected), lastSeen(selected));
    const { machine, entry } = acquired;
    let project: RemoteProjectRecord | null = null;
    let records: RemoteProjectRecord[] = [];
    // A checkout under another address of the repository is picked only on a
    // machine that proves it itself before running the call.
    const aliases = entry.capabilities?.expectedRepositoryCheck === true;
    // The project lookup runs before the call is sent: a connection lost here sent nothing,
    // and is a drop a replay-safe read may run again after.
    const listProjectsHere = async (fresh?: boolean): Promise<RemoteProjectRecord[]> => {
      try {
        return await pool.listProjects(entry, fresh);
      } catch (error) {
        if (!entry.client.isClosed() && !isRuntimeTransportTimeoutError(error)) throw error;
        throw new MachineConnectionDroppedError(
          `The connection to ${machineName(machine)} dropped before ${method} was sent, so nothing ran there (${errorMessage(error)}).`,
          { cause: error },
        );
      }
    };
    if (PROJECT_SCOPED_METHODS.has(method)) {
      if (input.scope.kind === "personal" || input.scope.kind === "machine") {
        throw new Error(`${method} runs in a project; pass --project, or use --personal commands.`);
      }
      records = await listProjectsHere();
      const setUpThere = () => pool.request(
        machine,
        entry,
        "machines.cloneForAgent",
        "machines.cloneForAgent",
        { originUrl: input.scope.kind === "repo" ? input.scope.originUrl : undefined },
        MACHINE_CLONE_TIMEOUT_MS,
      );
      try {
        project = resolveProject(machine, records, input.scope, aliases);
        // An explicit --clone of a checkout an earlier agent clone left hidden
        // from the machine's project list: the same call lists it.
        if (input.clone && input.scope.kind === "repo" && project.catalogVisibility === "system") {
          await setUpThere().catch((error) => {
            options.logger?.warn("agent_cross_machine.clone_promote_failed", {
              machineKey: machine.machineKey,
              error: errorMessage(error),
            });
          });
        }
      } catch (error) {
        // A project opened there in the last minute is not in the cache yet.
        records = await listProjectsHere(true);
        try {
          project = resolveProject(machine, records, input.scope, aliases);
        } catch {
          if (!input.clone || input.scope.kind !== "repo") throw error;
          await setUpThere();
          records = await listProjectsHere(true);
          project = resolveProject(machine, records, input.scope, aliases);
        }
      }
    }
    const local = pool.thisMachine();
    const localListed = pool.peekDirectory()?.machines.find(pool.isThisMachine) ?? null;
    const callerClaim = {
      chatSessionId: input.caller.chatSessionId?.trim() || null,
      machineKey: local?.machineKey ?? localListed?.machineKey ?? null,
      machineName: localListed ? machineName(localListed) : os.hostname(),
      permissionLevel: input.caller.permissionLevel ?? null,
      ...(input.caller.turnId ? { turnId: input.caller.turnId } : {}),
    } satisfies RemoteCallerClaim;
    if (project && input.scope.kind === "repo") {
      project = await preferCheckoutWithCopy(machine, entry, records, project, peerGitRemoteIdentity(input.scope.originUrl), callerClaim, aliases);
    }
    if (project) params.projectId = project.projectId;
    else delete params.projectId;
    // Picked under another address of the caller's repository: the machine
    // there runs it only if its own proof says that checkout is that repository.
    const callerOrigin = input.scope.kind === "repo" || input.scope.kind === "anyProject" ? input.scope.originUrl : null;
    const callerIdentity = callerOrigin ? peerGitRemoteIdentity(callerOrigin) : null;
    if (project && callerIdentity && peerGitRemoteIdentity(project.gitOriginUrl) !== callerIdentity
      && sameRepository(peerGitRemoteIdentity(project.gitOriginUrl), callerIdentity, options.accountProjects?.() ?? null)) {
      params[EXPECTED_REPOSITORY_PARAM] = `repo:${callerIdentity}`;
    } else {
      delete params[EXPECTED_REPOSITORY_PARAM];
    }
    params[REMOTE_CALLER_PARAM] = {
      ...callerClaim,
      // Only on a request that starts the caller's own child: the target keeps
      // it with that child and hands it back with every report.
      ...(input.caller.wakeToken ? { wakeToken: input.caller.wakeToken } : {}),
    } satisfies RemoteCallerClaim;

    const label = method === "ade/actions/call" && isRecord(params.arguments)
      && typeof params.arguments.domain === "string" && typeof params.arguments.action === "string"
      ? `${params.arguments.domain}.${params.arguments.action}`
      : method;
    // A long verb (an iOS build, a Gradle install, a test run) gets the
    // budget it has on that machine itself, not the three-minute cap.
    const timeoutMs = clampMachineCallTimeout(input.timeoutMs, label);
    try {
      input.onSend?.({ machineKey: machine.machineKey, name: machineName(machine), platform: machine.platform ?? null });
    } catch (error) {
      options.logger?.warn("agent_cross_machine.on_send_failed", { method, error: errorMessage(error) });
    }
    const raw = await pool.request(machine, entry, label, method, params, timeoutMs);
    // An action answer is checked (refusal and size) by the pool; any other
    // answer gets the same size cap here.
    const result = method === "ade/actions/call"
      ? pool.checkActionResponse(machineName(machine), label, raw, machine.machineKey)
      : raw;
    if (method !== "ade/actions/call") {
      const bytes = resultByteLength(result);
      if (bytes > SYNC_REMOTE_COMMAND_RESULT_MAX_BYTES) {
        throw new Error(
          `${machineName(machine)} returned ${label} at ${bytes} bytes, over the ${SYNC_REMOTE_COMMAND_RESULT_MAX_BYTES}-byte limit. Narrow the request.`,
        );
      }
    }
    return {
      machine: { machineKey: machine.machineKey, name: machineName(machine), platform: machine.platform ?? null },
      project: project ? projectSummary(project) : null,
      result,
    };
  };

  /**
   * `projectsBudgetMs` shortens how long one machine gets to list its
   * projects (never past the default): `ade devices` lists an asleep machine
   * the account still shows online as "did not answer" instead of waiting.
   */
  const listMachines = async (listOptions: { includeProjects?: boolean; projectsBudgetMs?: number } = {}): Promise<AgentMachineRoster> => {
    const projectsBudgetMs = typeof listOptions.projectsBudgetMs === "number" && listOptions.projectsBudgetMs > 0
      ? Math.min(listOptions.projectsBudgetMs, LIST_PER_MACHINE_BUDGET_MS)
      : LIST_PER_MACHINE_BUDGET_MS;
    let machines: AdeAccountMachine[];
    try {
      machines = await pool.listAccountMachines(true);
    } catch (error) {
      return {
        state: error instanceof MachineAccountSignedOutError ? "signed_out" : "unavailable",
        message: errorMessage(error),
        machines: [],
      };
    }
    const rows = await Promise.all(machines.map(async (machine): Promise<AgentMachineRosterEntry> => {
      const local = pool.isThisMachine(machine);
      const base: AgentMachineRosterEntry = {
        machineKey: machine.machineKey,
        name: machineName(machine),
        isThisMachine: local,
        online: local ? true : machine.online,
        presence: local ? "online" : accountMachinePresence(machine),
        platform: machine.platform ?? null,
        lastSeenAt: lastSeen(machine),
      };
      if (!listOptions.includeProjects || local) return base;
      if (!machine.online) return { ...base, note: "Offline; projects not checked." };
      try {
        const records = await withTimeout(
          pool.acquire(machine).then((entry) => pool.listProjects(entry)),
          projectsBudgetMs,
          `${machineName(machine)} did not answer in time.`,
        );
        return {
          ...base,
          projects: records.map((record) => ({
            ...projectSummary(record),
            // The identity the routing matches (`holdsRepositoryVia`), so a
            // caller naming the project a call went to finds the same one:
            // an ssh-over-443 origin is GitHub here too.
            origin: peerGitRemoteIdentity(record.gitOriginUrl),
            lastOpenedAt: record.lastOpenedAt,
            ...(record.catalogVisibility ? { catalogVisibility: record.catalogVisibility } : {}),
            ...(record.exists !== undefined ? { exists: record.exists } : {}),
          })),
        };
      } catch (error) {
        return { ...base, note: errorMessage(error) };
      }
    }));
    return { state: "ok", machines: rows };
  };

  /**
   * Wake a parent on another machine with a child's completion. The target
   * refuses unless its own brain started that child (see `crossScopeChats`).
   *
   * A notice (`wake.notice`, "the child waits on the user") goes only to a
   * brain that advertises `externalWakeNotices`. An older brain ignores the
   * field and files the notice as the child's finished turn, so it gets
   * nothing, as before notices existed; it still gets the real completion.
   *
   * A parent on a sleeping DAEX Cloud computer (Linux or Mac) is started for
   * the report, as work asked of it is (`callOnce`): the report is what the
   * parent waits on. Any other offline machine, a start the account refuses
   * (credits, the cap), or one that does not come online in time is
   * "failed", and the outbox tries again later.
   */
  const deliverWake = async (
    machineKey: string,
    payload: unknown,
  ): Promise<ExternalWakeDeliveryResult> => {
    let selected: AdeAccountMachine;
    try {
      selected = await pool.selectMachine(machineKey);
    } catch (error) {
      // The live account directory confirmed this machine is gone (deleted or
      // removed from the account). Stop retrying instead of spamming every minute.
      if (error instanceof MachineNotFoundError) {
        options.logger?.info("agent_cross_machine.wake_target_gone", {
          machineKey,
          reason: "machine_not_found",
        });
        return "parent_gone";
      }
      throw error;
    }
    const acquired = await acquireWaking(selected, {
      mayWake: true,
      wake: (target) => wakeIfSleepingCloudMachine(target).catch((error: unknown) => {
        options.logger?.warn("agent_cross_machine.wake_delivery_start_failed", { machineKey, error: errorMessage(error) });
        return null;
      }),
    });
    if (!acquired) return "failed";
    const { machine, entry } = acquired;
    const notice = isRecord(payload) && isRecord(payload.wake) ? payload.wake.notice : undefined;
    if (notice !== undefined && entry.capabilities?.externalWakeNotices !== true) {
      options.logger?.info("agent_cross_machine.wake_notice_skipped", {
        machineKey,
        notice: String(notice),
        reason: "target_too_old",
      });
      return "delivered";
    }
    const answer = await pool.request(
      machine,
      entry,
      "machines.deliverWake",
      "machines.deliverWake",
      { payload },
      MACHINE_BRIDGE_DEFAULT_CALL_TIMEOUT_MS,
    );
    return answer === "delivered" || answer === "parent_gone" || answer === "refused" || answer === "pending"
      ? answer
      : "failed";
  };

  /**
   * Whether a chat still exists on its machine: `chats.locate` there, never a
   * boot. Null when the machine is offline or the answer is lost, so a caller
   * never mistakes silence for "gone".
   */
  const locateChat = async (
    machineKey: string,
    sessionId: string,
  ): Promise<{ found: boolean; archived: boolean } | null> => {
    try {
      const machine = await pool.selectMachine(machineKey);
      if (!machine.online) return null;
      const entry = await pool.acquire(machine);
      const answer = await pool.request(machine, entry, "chats.locate", "chats.locate", { sessionId }, MACHINE_BRIDGE_DEFAULT_CALL_TIMEOUT_MS);
      if (!isRecord(answer) || typeof answer.found !== "boolean") return null;
      return { found: answer.found, archived: answer.archived === true };
    } catch (error) {
      options.logger?.warn("agent_cross_machine.locate_chat_failed", {
        machineKey,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  /**
   * One machine's usage rollup, for this brain's account-wide usage merge.
   *
   * Rides the agents' paired connection because the brain owns the rollup
   * store and has no other client for its peers; the desktop app's fan-out only
   * reaches machines its own window happens to be connected to, so a brain with
   * no window open (or one whose window is bound elsewhere) never heard from
   * the rest of the account. The answer is aggregates only and is validated
   * and bounded by the caller (`createAccountRollupFetcher`).
   *
   * A usage read is optional background work, so it only rides a connection
   * that is already open: it never dials, pairs or re-pairs a machine. One
   * without an open connection keeps its last durable rollup. A reset spend is
   * the exception: it may open the paired connection again.
   */
  const fetchUsageMethod = async (
    machineKey: string,
    method: AgentUsageMethod,
    timeoutMs: number,
    params: Record<string, unknown> = {},
  ): Promise<unknown> => {
    const machines = await pool.listAccountMachines();
    const machine = machines.find((candidate) => candidate.machineKey === machineKey);
    if (!machine) throw new Error(`This computer is no longer on your ${BRAND.NAME} account.`);
    if (pool.isThisMachine(machine)) throw new MachineIsLocalError(machineName(machine));
    if (!machine.online) throw new MachineOfflineError(machineName(machine), lastSeen(machine));
    // A spend is a user's click, not background work, so it may open the
    // paired connection when the idle one closed.
    const entry = pool.liveConnection(machineKey)
      ?? (method === "usage.consumeResetCredit" ? await pool.acquire(machine) : null);
    if (!entry) throw new Error(`${machineName(machine)} is not connected from here right now.`);
    return await pool.request(
      machine,
      entry,
      method,
      method,
      params,
      clampMachineCallTimeout(timeoutMs),
    );
  };

  return {
    call,
    listMachines,
    deliverWake,
    locateChat,
    /** One machine's usage rollup or live quota, over an already-open connection only. */
    fetchUsageMethod,
    /** Whether this brain already holds an open connection to the machine; never dials. */
    hasLiveConnection: (machineKey: string): boolean => pool.hasLiveConnection(machineKey),
    /** The account directory, cached briefly; throws when signed out or unreadable. */
    listAccountMachines: () => pool.listAccountMachines(),
    /** This computer's account machine key, or null before it has one. */
    localMachineKey: (): string | null => pool.thisMachine()?.machineKey ?? null,
  };
}
