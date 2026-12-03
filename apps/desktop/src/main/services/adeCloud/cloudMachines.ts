/**
 * Cloud computers in the machine list: what each one is and how fast it uses
 * hours, and the lifecycle actions on it (sleep, wake, resize, back up, delete).
 *
 * Account-level, like the rest of the integration: every call goes to the
 * account's cloud machines, from the desktop the person is
 * using, never to the box's own brain. So none of it takes a pin, and an
 * action works the same whichever machine a project tab is bound to.
 */

import {
  CLOUD_MADE_BY_AGENT_METADATA,
  CLOUD_MADE_BY_CHAT_METADATA,
  isCloudInstanceId,
  cloudCatalogOf,
  cloudStatusAwake,
  type CloudAccountState,
  type CloudMachineActionArgs,
  type CloudMachineActionResult,
  type CloudMachinesResult,
  type CloudMacViewLink,
  readCloudInviteRefusalReason,
  type CloudInviteRedeemOutcome,
  type CloudReferralSummary,
  type CloudSponsoredIndexAnswer,
  type CloudSponsoredIndexRequest,
} from "../../../shared/adeCloud";
import { CLOUD_MACHINE_KEY_METADATA, cloudMachineOfInstance as toCloudMachine } from "../../../shared/cloudMachineOfInstance";
import type { CloudPhoneProviderChoice, CloudPhoneProviderChoiceAnswer } from "../../../shared/cloudPhone";
import { cloudMachineRefusal, runCloudMachineLifecycleAction } from "../../../shared/cloudMachineActions";
import { CLOUD_ACCESS_REFUSED, CloudProviderError, type CloudProvider, type CloudInstance } from "./cloudProvider";
import { deleteCloudInstanceConfirmed, lookUpCloudInstance } from "./cloudPendingCreates";
import { wakeThroughTransition } from "./cloudInstanceOps";
import { CLOUD_PUSH_WORK_COMMAND_MS, waitForStartedMac } from "../../../shared/wokenMachine";
import { getErrorMessage } from "../shared/utils";
import { withDeadline } from "../shared/withTimeout";
import { pushWorkCommand } from "../../../../../account-directory/src/cloud/computerCommands";
import { BRAND } from "../../../shared/brand";

type Logger = {
  info?(event: string, meta?: Record<string, unknown>): void;
  warn?(event: string, meta?: Record<string, unknown>): void;
};

/** The metadata key ADE writes once a box joins the account: its ADE machine key. */
export { CLOUD_MACHINE_KEY_METADATA } from "../../../shared/cloudMachineOfInstance";

/** The machine keys of the computers a move replaced: one copy, shared with the server's move. */
export {
  CLOUD_FORMER_MACHINE_KEYS_METADATA,
  formerMachineKeysAfterMove,
  formerMachineKeysOf,
} from "../../../../../account-directory/src/cloud/computerCommands";

/** Who a read of the account's computers was asked for, and when (`startRead`). */
export type CloudRead = { accountId: string | null; startedAtMs: number };

export type CloudMachinesDeps = {
  /** ADE Cloud for this account, or null when it has no access. */
  client: () => Promise<CloudProvider | null>;
  /** The sentence for why `client` answered null. */
  whyNoClient?: () => Promise<string | null>;
  /**
   * ADE Cloud only when the last access answer for this account was yes,
   * without asking the server. A miss in `knowsBox` refreshes through it, so
   * a person who is not on ADE Cloud never waits on the provider.
   */
  knownClient?: () => CloudProvider | null;
  /** Removes a machine from the ADE account directory (the "Remove from ADE" half of a delete). */
  removeAccountMachine: (machineKey: string) => Promise<unknown>;
  /**
   * Every good read of the account's computers (the lane follower,
   * `cloudLaneFollow.ts`). `unconfirmed` are the computers an earlier read
   * listed and this one left out, not yet confirmed gone: keep them.
   */
  onInstancesRead?: (instances: CloudInstance[], unconfirmed: ReadonlySet<string>) => void;
  /**
   * A good read listed other computers than the good read before it, for the
   * same account: one was made or one is gone, perhaps from another device.
   * `gone` are computers confirmed gone: a read left them out and the
   * computer's own read then answered not found or deleted (one list that
   * leaves a computer out proves nothing), with the machine key each had
   * joined with (null before it joined).
   */
  onMachinesChanged?: (change: { gone: Array<{ instanceId: string; machineKey: string | null }> }) => void;
  /** The signed-in account, so a sign-in as someone else is never read as their computers going away. */
  accountId?: () => string | null;
  logger?: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** The ADE machine keys of the account's computers that still exist. */
function liveMachineKeys(instances: readonly CloudInstance[]): Set<string> {
  return new Set(
    instances
      .filter((instance) => instance.status !== "deleted")
      .map((instance) => instance.metadata[CLOUD_MACHINE_KEY_METADATA])
      .filter((key): key is string => Boolean(key)),
  );
}

/**
 * Of these computers (as the provider lists them), the ones an agent made,
 * copied or moved since UTC midnight (they carry `ade_made_by_chat` or
 * `ade_made_by_agent`).
 */
export function countAgentMadeToday(instances: readonly CloudInstance[], nowMs: number): number {
  const midnight = new Date(nowMs);
  midnight.setUTCHours(0, 0, 0, 0);
  return instances.filter((instance) => {
    const byAgent = instance.metadata[CLOUD_MADE_BY_CHAT_METADATA] || instance.metadata[CLOUD_MADE_BY_AGENT_METADATA];
    if (!byAgent || instance.created == null) return false;
    // the provider answers epoch seconds; milliseconds are accepted too.
    const createdMs = instance.created < 1e12 ? instance.created * 1000 : instance.created;
    return createdMs >= midnight.getTime();
  }).length;
}

/** One read of the computers for the known keys must not hold up a connect for long. */
const KNOWN_KEYS_READ_TIMEOUT_MS = 5_000;
/**
 * A key a good read already covered and did not list (a laptop) is not read
 * for again until the last good read is this old: a laptop's reconnects fail
 * every couple of minutes all day.
 */
const KNOWN_KEYS_NOT_LISTED_TTL_MS = 10 * 60_000;
/**
 * A key only one read left out is asked about again after this long: the
 * server keeps its list a few seconds, so only a second read later than that
 * can confirm it (`KNOWN_KEYS_NOT_LISTED_TTL_MS` from then on).
 */
const KNOWN_KEYS_UNCONFIRMED_NOT_LISTED_MS = 30_000;
/** After a read that failed, a miss waits this long before it reads again. */
const KNOWN_KEYS_FAILED_READ_PAUSE_MS = 60_000;

function emptyResult(state: CloudMachinesResult["state"], message: string | null): CloudMachinesResult {
  return {
    state,
    machines: [],
    instanceCount: null,
    runningCount: null,
    account: null,
    message,
  };
}

/** Bounded so a frozen push can't outlast the free short wake it runs in. */
const PUSH_ALL_WORK_TIMEOUT_MS = CLOUD_PUSH_WORK_COMMAND_MS;

/** The server's command (`pushWorkCommand`): it warms each worktree's `git status` first, since a wake drops the file cache. */
const PUSH_ALL_WORK_COMMAND = pushWorkCommand(false);
/**
 * Only reads which lanes have work that isn't on GitHub (`ade cloud
 * work-state`). Never `push-work --check`: an older ADE ignores the flag and
 * pushes. An older ADE refuses this command, so nothing changes there.
 */
const PUSH_WORK_CHECK_COMMAND = pushWorkCommand(true);
/** An ADE on the computer from before `work-state`: its CLI or brain doesn't know the command. */
const WORK_CHECK_UNKNOWN = /unknown (cloud )?command|method not found|can't read this computer's work/i;
const WORK_CHECK_TOO_OLD = `This computer's ${BRAND.NAME} is too old to say what isn't pushed.`;

/** One lane as `ade cloud push-work` left it (`CloudPushWorkLane` in the CLI). Older computers leave the list out. */
export type CloudPushWorkLane = {
  laneId: string;
  laneName: string;
  branchRef: string;
  primary: boolean;
  dirty: boolean;
  ahead: number;
  state: "clean" | "pushed" | "failed" | "unpushed";
  /** Why GitHub stopped a failed lane (`pushWorkGithubProblem`); null when it didn't. */
  reason: string | null;
};

export type CloudPushWorkTally = { pushed: number; failed: number; skipped: number; lanes: CloudPushWorkLane[] | null };

const PUSH_WORK_LANE_STATES = new Set<CloudPushWorkLane["state"]>(["clean", "pushed", "failed", "unpushed"]);

function readPushWorkLanes(raw: unknown): CloudPushWorkLane[] | null {
  if (!Array.isArray(raw)) return null;
  const lanes: CloudPushWorkLane[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const lane = entry as Record<string, unknown>;
    if (typeof lane.laneId !== "string") continue;
    const state = PUSH_WORK_LANE_STATES.has(lane.state as CloudPushWorkLane["state"]) ? lane.state as CloudPushWorkLane["state"] : "unpushed";
    lanes.push({
      laneId: lane.laneId,
      laneName: typeof lane.laneName === "string" ? lane.laneName : "",
      branchRef: typeof lane.branchRef === "string" ? lane.branchRef : "",
      primary: lane.primary === true,
      dirty: lane.dirty === true,
      ahead: Number(lane.ahead) || 0,
      state,
      reason: typeof lane.reason === "string" ? lane.reason : null,
    });
  }
  return lanes;
}

function readPushAllTally(stdout: string): CloudPushWorkTally | null {
  try {
    const parsed = JSON.parse(stdout.trim()) as { result?: Record<string, unknown> } & Record<string, unknown>;
    const tally = parsed.result ?? parsed;
    return {
      pushed: Number(tally.pushed) || 0,
      failed: Number(tally.failed) || 0,
      skipped: Number(tally.skipped) || 0,
      lanes: readPushWorkLanes(tally.lanes),
    };
  } catch {
    return null;
  }
}

function pushAllWorkResult(exitCode: number, tally: { pushed: number; failed: number; skipped: number } | null): CloudMachineActionResult {
  if (exitCode !== 0 || !tally) return { ok: false, blocker: null, message: `${BRAND.NAME} couldn't push this computer's work. Try again.` };
  const { pushed, failed, skipped } = tally;
  if (pushed === 0 && failed === 0) {
    return { ok: true, blocker: null, message: skipped ? `Nothing new to push. ${skipped === 1 ? "One primary lane has" : `${skipped} primary lanes have`} local work left on the computer.` : "All work is already on GitHub." };
  }
  const moved = `${pushed} ${pushed === 1 ? "lane" : "lanes"}`;
  const left = failed ? ` ${failed} couldn't be pushed; open the computer to see why.` : "";
  return { ok: failed === 0, blocker: null, message: `Pushed ${moved} to GitHub.${left}` };
}

export function createCloudMachines(deps: CloudMachinesDeps) {
  const logger = deps.logger ?? {};
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /**
   * The ADE machines the last good read showed as cloud boxes: only those are
   * worth a wake lookup. Filled by `list()`, at startup (`loadKnownMachines`)
   * and on a miss (`knowsBox`), so it never waits for the Connections pane.
   */
  let knownMachineKeys = new Set<string>();
  /** The last good read: every computer and when. Stamped by every good read. */
  let lastRead: { instances: CloudInstance[]; atMs: number } | null = null;
  /**
   * Keys a good read covered and did not list: not cloud computers, as of
   * `lastRead`. `readAtMs` is the read that first left the key out;
   * `confirmed` once a read at least `KNOWN_KEYS_UNCONFIRMED_NOT_LISTED_MS`
   * later left it out too.
   */
  const notListedKeys = new Map<string, { readAtMs: number; confirmed: boolean }>();
  let lastFailedReadAtMs = Number.NEGATIVE_INFINITY;
  let knownKeysRead: Promise<boolean> | null = null;
  /** From the last account read that worked, so a failed read doesn't bring deleted computers' rows back. */
  let lastDeletedInstanceIds: string[] = [];
  /** The newest account read whose deletions are stored: an older one finishing late must not replace them. */
  let accountReadsStarted = 0;
  let storedAccountRead = 0;
  /**
   * The computers the last good read listed (id to machine key), and for
   * which account. Null before the first good read of this process: a
   * computer deleted while the app was closed is only missing from the lists,
   * never "gone" here.
   */
  let lastListed: { accountId: string; startedAtMs: number; instances: Map<string, CloudInstance> } | null = null;
  /**
   * Computers the last good read listed that a newer read left out, until
   * their own read confirms them gone (`confirmHeld`). They stay listed, their
   * keys known and their connections saved: one short or empty list (a kept
   * answer, a server's partial read) must never make this app forget a computer.
   */
  const held = new Map<string, CloudInstance>();
  const checking = new Set<string>();

  function startRead(): CloudRead {
    return { accountId: deps.accountId?.() ?? null, startedAtMs: now() };
  }

  const machineKeyOf = (instance: CloudInstance): string | null => instance.metadata[CLOUD_MACHINE_KEY_METADATA] ?? null;

  /** Tells the listener what changed; a listener that throws changes nothing here. */
  function announce(gone: Array<{ instanceId: string; machineKey: string | null }>): void {
    if (gone.length) logger.info?.("cloud.machines_gone", { instanceIds: gone.map((machine) => machine.instanceId) });
    try {
      deps.onMachinesChanged?.({ gone });
    } catch (error) {
      logger.warn?.("cloud.machines_changed_listener_failed", { error: getErrorMessage(error) });
    }
  }

  /** Drops computers confirmed gone from every copy this module keeps; answers the ones it had. */
  function dropConfirmed(ids: readonly string[]): Array<{ instanceId: string; machineKey: string | null }> {
    const gone: Array<{ instanceId: string; machineKey: string | null }> = [];
    for (const instanceId of ids) {
      const instance = held.get(instanceId) ?? lastListed?.instances.get(instanceId);
      held.delete(instanceId);
      if (lastListed?.instances.delete(instanceId) && instance) gone.push({ instanceId, machineKey: machineKeyOf(instance) });
    }
    if (lastRead) {
      const dropped = new Set(ids);
      lastRead = { ...lastRead, instances: lastRead.instances.filter((instance) => !dropped.has(instance.id)) };
      knownMachineKeys = liveMachineKeys(lastRead.instances);
    }
    return gone;
  }

  /**
   * Asks each held computer's own read (`GET /cloud/instances/<id>`): not
   * found or deleted confirms it gone. Anything else keeps it held: still
   * there, or a check that failed, which the next read that leaves it out
   * asks again.
   */
  async function confirmHeld(accountId: string): Promise<void> {
    const ids = [...held.keys()].filter((id) => !checking.has(id));
    if (!ids.length) return;
    const client = await deps.client().catch(() => null);
    if (!client) return;
    for (const id of ids) checking.add(id);
    const gone: string[] = [];
    const live = new Map<string, CloudInstance>();
    await Promise.all(ids.map(async (id) => {
      const found = await lookUpCloudInstance(client, id, logger).finally(() => checking.delete(id));
      if (found === null || found?.status === "deleted") gone.push(id);
      else if (found) live.set(id, found);
    }));
    // Signed out or someone else since: their computers are not this account's computers going away.
    if (lastListed?.accountId !== accountId || (deps.accountId && deps.accountId() !== accountId)) return;
    // Still there: shown as its own read has it now (it may have slept or woken since the list that last had it).
    for (const [id, found] of live) {
      if (!held.has(id)) continue;
      held.set(id, found);
      lastListed.instances.set(id, found);
      if (lastRead) lastRead = { ...lastRead, instances: lastRead.instances.map((instance) => (instance.id === id ? found : instance)) };
    }
    const confirmed = dropConfirmed(gone.filter((id) => held.has(id)));
    if (confirmed.length) announce(confirmed);
  }

  /**
   * Compares one good read with the one before it. `read` is the account the
   * read was asked for and when it was asked: a read that started before the
   * last one compared is older news (a computer made since is missing from
   * it), so it changes nothing. Answers the read with the computers it left
   * out that nobody confirmed gone yet (`held`).
   */
  function noteListed(instances: readonly CloudInstance[], read: CloudRead): { shown: CloudInstance[]; announce: () => void } {
    const nothing = () => undefined;
    const { accountId, startedAtMs } = read;
    if (!accountId || (deps.accountId && deps.accountId() !== accountId)) {
      // Signed out, or the account changed while this read ran: nothing to compare with.
      lastListed = null;
      held.clear();
      return { shown: [...instances], announce: nothing };
    }
    const sameAccount = lastListed?.accountId === accountId;
    if (!sameAccount) held.clear();
    const withHeld = (): CloudInstance[] => {
      const ids = new Set(instances.map((instance) => instance.id));
      return [...instances, ...[...held.values()].filter((instance) => !ids.has(instance.id))];
    };
    if (sameAccount && startedAtMs < lastListed!.startedAtMs) return { shown: withHeld(), announce: nothing };
    const listed = new Map<string, CloudInstance>();
    const deletedNow = new Set<string>();
    for (const instance of instances) {
      if (instance.status === "deleted") deletedNow.add(instance.id);
      else listed.set(instance.id, instance);
    }
    const previous = sameAccount ? lastListed!.instances : null;
    for (const id of listed.keys()) held.delete(id);
    // The server itself says deleted: that is confirmed. Left out: held until its own read says so.
    const deleted: string[] = [];
    for (const [id, instance] of previous ?? []) {
      if (listed.has(id)) continue;
      if (deletedNow.has(id)) deleted.push(id);
      else held.set(id, instance);
    }
    for (const id of deleted) held.delete(id);
    lastListed = { accountId, startedAtMs, instances: new Map([...listed, ...held]) };
    const gone = deleted.flatMap((id) => {
      const instance = previous?.get(id);
      return instance ? [{ instanceId: id, machineKey: machineKeyOf(instance) }] : [];
    });
    const made = previous != null && [...listed.keys()].some((id) => !previous.has(id));
    return {
      shown: withHeld(),
      announce: () => {
        if (gone.length || made) announce(gone);
        if (held.size) void confirmHeld(accountId);
      },
    };
  }

  /** Every good read: answers the computers to show, the held ones included. */
  function recordRead(instances: CloudInstance[], read: CloudRead): CloudInstance[] {
    const { shown, announce: announceChanges } = noteListed(instances, read);
    knownMachineKeys = liveMachineKeys(shown);
    for (const key of knownMachineKeys) notListedKeys.delete(key);
    lastRead = { instances: shown, atMs: now() };
    try {
      deps.onInstancesRead?.(instances, new Set(held.keys()));
    } catch (error) {
      logger.warn?.("cloud.instances_read_listener_failed", { error: getErrorMessage(error) });
    }
    // After the lane follower: a lane that moved is re-pointed before its old computer is forgotten.
    announceChanges();
    return shown;
  }

  /** One bounded read of the account's computers, shared by concurrent callers. True when it worked. */
  function readKnownMachineKeys(client: CloudProvider, reason: "startup" | "miss"): Promise<boolean> {
    if (knownKeysRead) return knownKeysRead;
    const read = (async () => {
      try {
        const asked = startRead();
        recordRead(await withDeadline(
          client.listInstances(),
          KNOWN_KEYS_READ_TIMEOUT_MS,
          () => new Error(`${BRAND.CLOUD_NAME} didn't answer in ${KNOWN_KEYS_READ_TIMEOUT_MS / 1000} s.`),
        ), asked);
        return true;
      } catch (error) {
        lastFailedReadAtMs = now();
        logger.warn?.("cloud.known_machines_refresh_failed", { reason, error: getErrorMessage(error) });
        return false;
      }
    })();
    knownKeysRead = read;
    // Cleared after it is stored: a read that fails at once would otherwise
    // clear first and then be stored, settled, for good.
    void read.then(() => {
      if (knownKeysRead === read) knownKeysRead = null;
    });
    return read;
  }

  /** Every computer on the account (the server lists only the account's own). */
  async function list(): Promise<CloudMachinesResult> {
    const client = await deps.client();
    if (!client) return emptyResult("not_connected", (await deps.whyNoClient?.()) ?? null);
    const asked = startRead();
    // The plan and hours do not depend on the list: asked together, so the
    // list costs one server round trip, not two in a row inside its deadline.
    const accountReadNumber = ++accountReadsStarted;
    const accountRead = readAccount(client);
    let instances: CloudInstance[];
    try {
      instances = await client.listInstances();
    } catch (error) {
      const refused = error instanceof CloudProviderError && error.code === CLOUD_ACCESS_REFUSED;
      logger.warn?.("cloud.machines_read_failed", { error: getErrorMessage(error), refused });
      return emptyResult(refused ? "access_refused" : "unreachable", getErrorMessage(error));
    }
    const account = await accountRead;
    if (account && accountReadNumber > storedAccountRead) {
      storedAccountRead = accountReadNumber;
      lastDeletedInstanceIds = account.deletedInstanceIds;
    }
    const catalog = cloudCatalogOf(account);
    const live = recordRead(instances, asked).filter((instance) => instance.status !== "deleted");
    const machines = live.map((instance) => toCloudMachine(instance, catalog));
    return {
      state: "ok",
      machines,
      instanceCount: live.filter((instance) => instance.status !== "failed").length,
      runningCount: live.filter((instance) => cloudStatusAwake(instance.status)).length,
      account,
      deletedInstanceIds: lastDeletedInstanceIds,
      message: null,
    };
  }

  /** Plan and hours, or null when they can't be read. Unknown is not "out". */
  async function readAccount(client: CloudProvider): Promise<CloudAccountState | null> {
    return await client.getAccount().catch((error: unknown) => {
      logger.warn?.("cloud.account_read_failed", { error: getErrorMessage(error) });
      return null;
    });
  }

  async function run(args: CloudMachineActionArgs): Promise<CloudMachineActionResult> {
    const client = await deps.client();
    if (!client) return { ok: false, blocker: null, message: (await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.` };
    const instanceId = typeof args?.instanceId === "string" ? args.instanceId.trim() : "";
    if (!isCloudInstanceId(instanceId)) return { ok: false, blocker: null, message: `${BRAND.NAME} doesn't know that computer.` };
    const action = args.action;
    logger.info?.("cloud.machine_action", { instanceId, action, shape: args.shape ?? null, disk: args.disk ?? null });
    try {
      const lifecycle = await runCloudMachineLifecycleAction({
        computer: (id) => client.getInstance(id),
        sleep: (id) => client.sleepInstance(id),
        wake: (id, origin) => client.startInstance(id, origin ? { origin } : undefined),
        resize: (id, resources, computerIdle, origin) => client.resizeInstance(id, resources, computerIdle || origin ? { ...(computerIdle ? { computerIdle: true } : {}), ...(origin ? { origin } : {}) } : undefined),
        backup: (id) => client.createBackup(id),
        update: (id) => client.updateInstance(id),
      }, instanceId, args);
      if (lifecycle) return lifecycle;
      switch (action) {
        case "delete": {
          try {
            const keepLane = args.keepLane ? { branchRef: args.keepLane.branchRef ?? null } : null;
            await client.deleteInstance(instanceId, {
              who: args.who ?? null,
              reason: keepLane ? "freed" : "user",
              ...(keepLane ? { keepLane } : {}),
              ...(args.keepChats ? { keepChats: true } : {}),
              ...(typeof args.onlyIfRestedAt === "number" ? { onlyIfRestedAt: args.onlyIfRestedAt } : {}),
            });
          } catch (error) {
            // A box already gone is what a delete wants.
            if (!(error instanceof CloudProviderError && error.status === 404)) throw error;
          }
          const gone = await deleteCloudInstanceConfirmed(client, instanceId, { logger, sleep });
          if (!gone) {
            return {
              ok: false,
              blocker: null,
              message: `${BRAND.CLOUD_NAME} took the delete but hasn't finished it yet. Check again in a minute; if the computer is still there, delete it again.`,
            };
          }
          logger.info?.("cloud.machine_deleted", { instanceId });
          // Confirmed gone by this delete: no read needs to confirm it again.
          const confirmed = dropConfirmed([instanceId]);
          if (confirmed.length) announce(confirmed);
          const machineKey = typeof args.machineKey === "string" && args.machineKey.trim() ? args.machineKey.trim() : null;
          if (machineKey) {
            try {
              await deps.removeAccountMachine(machineKey);
            } catch (error) {
              logger.warn?.("cloud.deleted_box_account_row_left", { instanceId, error: getErrorMessage(error) });
              return {
                ok: true,
                blocker: null,
                accountRowLeft: true,
                message: `Deleted on ${BRAND.CLOUD_NAME}. ${BRAND.NAME} couldn't take it off your computers (${getErrorMessage(error).replace(/\.$/, "")}); use Remove from ${BRAND.NAME} on its row.`,
              };
            }
          }
          return { ok: true, blocker: null, message: `Deleted on ${BRAND.CLOUD_NAME} and removed from ${BRAND.NAME}.` };
        }
        default:
          return { ok: false, blocker: null, message: `${BRAND.NAME} can't do that to a computer.` };
      }
    } catch (error) {
      logger.warn?.("cloud.machine_action_failed", { instanceId, action, error: getErrorMessage(error) });
      return cloudMachineRefusal(action, {
        message: getErrorMessage(error),
        code: error instanceof CloudProviderError ? error.code : null,
        reason: error instanceof CloudProviderError ? error.detail.reason : null,
        detail: error instanceof CloudProviderError ? error.detail.computerLimit ?? null : null,
      });
    }
  }

  return {
    list,
    run,
    /**
     * Runs `ade cloud push-work` on the computer over exec (a check reads
     * only), for the person's own Delete or Free. It wakes a resting computer,
     * which uses hours (at 0 hours the wake is refused). Answers its tally, or
     * null with why when it couldn't run or answered nothing ADE can read.
     */
    runPushWork: async (instanceId: string, options: { check: boolean }): Promise<{ tally: CloudPushWorkTally | null; error: string | null }> => {
      const client = await deps.client();
      if (!client) return { tally: null, error: (await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.` };
      try {
        await wakeThroughTransition(client, instanceId, now);
        await waitForStartedMac(instanceId, () => client.getInstance(instanceId), { now, sleep });
        const ran = await client.exec(instanceId, options.check ? PUSH_WORK_CHECK_COMMAND : PUSH_ALL_WORK_COMMAND, { timeoutMs: PUSH_ALL_WORK_TIMEOUT_MS });
        const tally = ran.exitCode === 0 ? readPushAllTally(ran.stdout) : null;
        logger.info?.("cloud.push_work_ran", { instanceId, check: options.check, exitCode: ran.exitCode, pushed: tally?.pushed, failed: tally?.failed });
        if (tally) return { tally, error: null };
        if (options.check && ran.exitCode !== 0 && WORK_CHECK_UNKNOWN.test(`${ran.stderr}\n${ran.stdout}`)) return { tally: null, error: WORK_CHECK_TOO_OLD };
        return { tally: null, error: `${BRAND.NAME} couldn't read this computer's work.` };
      } catch (error) {
        logger.warn?.("cloud.push_work_failed", { instanceId, check: options.check, error: getErrorMessage(error) });
        return { tally: null, error: getErrorMessage(error) };
      }
    },
    pushAllWork: async (instanceId: string): Promise<CloudMachineActionResult> => {
      const client = await deps.client();
      if (!client) return { ok: false, blocker: null, message: (await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.` };
      try {
        await wakeThroughTransition(client, instanceId, now);
        await waitForStartedMac(instanceId, () => client.getInstance(instanceId), { now, sleep });
        const ran = await client.exec(instanceId, PUSH_ALL_WORK_COMMAND, { timeoutMs: PUSH_ALL_WORK_TIMEOUT_MS });
        const tally = readPushAllTally(ran.stdout);
        logger.info?.("cloud.push_all_work", { instanceId, exitCode: ran.exitCode, ...(tally ?? {}) });
        return pushAllWorkResult(ran.exitCode, tally);
      } catch (error) {
        logger.warn?.("cloud.push_all_work_failed", { instanceId, error: getErrorMessage(error) });
        return { ok: false, blocker: null, message: getErrorMessage(error) };
      }
    },
    /**
     * Whether this ADE machine is a cloud box:
     * - a key the last good read listed: yes, no call;
     * - a key a good read covered and did not list: no, with no call until
     *   the last good read is 30 s old; once a second read at least 30 s
     *   later left it out too (a laptop), until it is 10 minutes old;
     * - a key an earlier read listed and a later one left out: yes, until
     *   that computer's own read says it is gone (`held`);
     * - a key no good read covered yet (a box made or paired since): one read
     *   at once, joined with any read already running.
     * No call without a known yes to ADE Cloud access, and none for 60 s
     * after a read that failed.
     */
    knowsBox: async (machineKey: string): Promise<boolean> => {
      if (knownMachineKeys.has(machineKey)) return true;
      let read = knownKeysRead;
      if (!read) {
        const notListed = notListedKeys.get(machineKey);
        const quietMs = notListed?.confirmed ? KNOWN_KEYS_NOT_LISTED_TTL_MS : KNOWN_KEYS_UNCONFIRMED_NOT_LISTED_MS;
        if (notListed && lastRead != null && now() - lastRead.atMs < quietMs) return false;
        if (now() - lastFailedReadAtMs < KNOWN_KEYS_FAILED_READ_PAUSE_MS) return false;
        const client = deps.knownClient?.() ?? null;
        if (!client) return false;
        read = readKnownMachineKeys(client, "miss");
      }
      // A failed read covers nothing.
      if (!(await read)) return false;
      if (knownMachineKeys.has(machineKey)) return true;
      // One read that leaves a key out does not stop the asking for 10 minutes: a second, later one does.
      const readAtMs = lastRead?.atMs ?? now();
      const earlier = notListedKeys.get(machineKey);
      notListedKeys.set(machineKey, earlier && (earlier.confirmed || readAtMs - earlier.readAtMs >= KNOWN_KEYS_UNCONFIRMED_NOT_LISTED_MS)
        ? { readAtMs: earlier.readAtMs, confirmed: true }
        : { readAtMs: earlier?.readAtMs ?? readAtMs, confirmed: false });
      return false;
    },
    /** Reads the known keys once (at startup); nothing when this account has no ADE Cloud. */
    loadKnownMachines: async (): Promise<void> => {
      const client = await deps.client().catch((error: unknown) => {
        logger.warn?.("cloud.known_machines_startup_client_failed", { error: getErrorMessage(error) });
        return null;
      });
      if (client) await readKnownMachineKeys(client, "startup");
    },
    /**
     * A good read of the account's computers made elsewhere (the sleep watch):
     * compared with the last one, so a computer made or deleted from another
     * device is noticed on a read ADE makes anyway (`onMachinesChanged`).
     */
    noteInstances: (instances: CloudInstance[], read: CloudRead): void => noteListed(instances, read).announce(),
    /** The account and time to hand `noteInstances` with a read made elsewhere: taken just before that read. */
    startRead: (): CloudRead => startRead(),
    /** Every computer from the last good read, when it is at most `maxAgeMs` old; else null. */
    recentInstances: (maxAgeMs: number): CloudInstance[] | null =>
      lastRead && now() - lastRead.atMs <= maxAgeMs ? lastRead.instances : null,
    /** One box's metadata, read fresh. */
    instanceMetadata: async (instanceId: string): Promise<Record<string, string> | null> => {
      const client = await deps.client();
      return client ? (await client.getInstance(instanceId)).metadata : null;
    },
    /** Machines an agent made, copied or moved since UTC midnight that still exist (`countAgentMadeToday`). */
    agentMadeToday: async (): Promise<number> => {
      const client = await deps.client();
      if (!client) return 0;
      return countAgentMadeToday(await client.listInstances(), now());
    },
    /** Plan and hours (a costly action from elsewhere checks them). */
    account: async (): Promise<CloudAccountState | null> => {
      const client = await deps.client();
      return client ? await client.getAccount() : null;
    },
    /** An agent's Index search (`cloud.recommend`); no pick without ADE Cloud here. */
    sponsoredIndex: async (input: CloudSponsoredIndexRequest): Promise<CloudSponsoredIndexAnswer> => {
      const client = await deps.client();
      if (!client) return { pick: null, reason: "unavailable" };
      return await client.sponsoredIndex(input);
    },
    /**
     * A tester's pick of who runs their phones (`ade cloud phone-provider`).
     * Account level: no pin, any folder. The server refuses anyone not on the
     * iPhone's beta list with its own sentence (`phone_not_on_account`).
     */
    setPhoneProvider: async (provider: CloudPhoneProviderChoice): Promise<CloudPhoneProviderChoiceAnswer> => {
      const client = await deps.client();
      if (!client) throw new Error((await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.`);
      if (!client.setPhoneProvider) throw new Error(`This ${BRAND.CLOUD_NAME} can't change the cloud iPhone provider yet.`);
      const answer = await client.setPhoneProvider(provider);
      logger.info?.("cloud.phone_provider_set", { provider: answer.provider });
      return answer;
    },
    /**
     * A link to a running DAEX Cloud Mac's screen, signed for this account
     * (`CloudProvider.macView`): watch only unless `control`. It never starts
     * the Mac; the server's refusal (`mac_not_running`, `not_a_mac`) is thrown
     * with its own sentence. Null when the provider or server has no Mac
     * screen, so the pane keeps its own video. An account call: no pin.
     */
    macView: async (instanceId: string, input?: { control?: boolean }): Promise<CloudMacViewLink | null> => {
      const client = await deps.client();
      if (!client) throw new Error((await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.`);
      if (!client.macView) return null;
      const link = await client.macView(instanceId, { control: input?.control === true });
      if (link) logger.info?.("cloud.mac_view_opened", { instanceId, control: link.control });
      return link;
    },
    /** The account's invite link and what it earned; null without ADE Cloud here. */
    referral: async (): Promise<CloudReferralSummary | null> => {
      const client = await deps.client();
      return client ? await client.readReferral() : null;
    },
    /**
     * Enters someone's invite (a link or a code) for the account: the one path
     * for the desktop's Settings and the `invite_redeem` action. A refusal
     * (`invite_refused`) answers `{ ok: false, reason, message }`; any other
     * failure throws. Logs whether it was taken, never the code.
     */
    redeemInvite: async (code: string): Promise<CloudInviteRedeemOutcome> => {
      const client = await deps.client();
      if (!client) throw new Error((await deps.whyNoClient?.()) ?? `${BRAND.CLOUD_NAME} isn't available on this account yet.`);
      try {
        const result = await client.redeemInvite(code);
        logger.info?.("cloud.invite_redeemed", { rewarded: result.rewarded });
        return { ok: true, rewarded: result.rewarded, referral: result.referral };
      } catch (error) {
        const reason = error instanceof CloudProviderError && error.code === "invite_refused" ? readCloudInviteRefusalReason(error.detail.reason) : null;
        logger.info?.("cloud.invite_refused", { reason: reason ?? "unavailable" });
        if (!reason) throw error;
        return { ok: false, reason, message: getErrorMessage(error) };
      }
    },
  };
}

/**
 * Records the box's ADE machine on the box itself (`ade_machine_key`), so
 * every computer on the account can match the box to its row, whatever the
 * row is named. the provider replaces metadata on write, so the rest is kept.
 */
export async function recordCloudMachineKey(
  client: CloudProvider,
  instanceId: string,
  machineKey: string,
  logger?: Logger,
): Promise<void> {
  try {
    const instance = await client.getInstance(instanceId);
    if (instance.metadata[CLOUD_MACHINE_KEY_METADATA] === machineKey) return;
    await client.setInstanceMetadata(instanceId, { ...instance.metadata, [CLOUD_MACHINE_KEY_METADATA]: machineKey });
  } catch (error) {
    // The hostname still matches the box to its row; this only makes it sure.
    logger?.warn?.("cloud.machine_key_record_failed", { instanceId, error: getErrorMessage(error) });
  }
}
