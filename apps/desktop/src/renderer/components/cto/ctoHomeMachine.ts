/**
 * Where the project's one CTO lives.
 *
 * A project has a single CTO, and its memory, team and thread sit in the `.ade`
 * database of one machine. That machine is the CTO's home, chosen once and then
 * used by every CTO call from every machine the user signs in on.
 *
 * Persistence, in order of authority:
 *
 *  1. The account settings store, under the repository's account scope
 *     (`repo:<normalized origin>`, key `cto.homeMachine`). It is the per-key
 *     last-writer-wins store that already carries account-repo settings between
 *     machines through the Worker, so a choice made on the MacBook is the
 *     answer on the Mac Studio as well.
 *  2. This machine's localStorage, keyed by the same repository identity (or
 *     by the checkout path when the repo has no origin). Always written, so a
 *     signed-out machine, an unreachable brain, or a repo with no origin still
 *     remembers its own choice. It never overrides a readable account value.
 *
 * Machines are recorded by their account-wide identity — the sync device id —
 * because the ids ADE uses for routing (`this-mac`, remote target ids) are
 * local to each desktop and mean different machines on different computers.
 * SSH targets have no device id, so the host name and display name are kept as
 * a fallback join.
 */

import type { AdeCloudIndexState } from "../../state/adeCloudLaneIndex";
import { isAdeCloudProjectMachine, type ProjectMachine } from "../../state/projectMachines";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { isAccountAnsweredPin, isAdeCloudTargetId } from "../../../shared/adeCloud/binding";
import { savedChatsMachineKey } from "../../../shared/cloudSavedChats";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import type { OpenProjectBinding } from "../../../shared/types";
import {
  CTO_HOME_SETTING_KEY,
  ctoHomePullOutcome,
  isCtoHomeMachineRecord,
  type CtoHomeMachineRecord,
  type CtoHomePull,
} from "../../../shared/ctoHomeMachine";

export { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord, type CtoHomeMachineRecord };


/**
 * The machines the CTO's home can be picked from: This computer and every
 * machine with a checkout of the repo. Never offered (the present home always
 * stays listed):
 * - a cloud computer's saved chats (`cloud-saved:<key>`), a stand-in that
 *   answers only for those chats;
 * - any ADE Cloud computer (a lane's, or one made for a CTO): ADE Cloud as a
 *   home is its own row, never a computer by name;
 * - the DAEX Cloud tab binding (`__ade_cloud__`): the account answers it, not
 *   a computer, and its id is the cloud row's own. A tab falls back to it when
 *   none of the person's computers has the repo online, so offering it would
 *   draw a second, already-checked "DAEX Cloud" row that buys a computer.
 */
export function ctoHomeCandidates(
  machines: readonly ProjectMachine[],
  currentMachineId: string | null,
  cloudIndex: Pick<AdeCloudIndexState, "computers" | "cloudComputers">,
): ProjectMachine[] {
  return machines.filter((machine) => (machine.hasRepo || machine.isThisMachine)
    && !isAdeCloudTargetId(machine.machineId)
    && (machine.machineId === currentMachineId
      || (savedChatsMachineKey(machine.machineId) == null && !isAdeCloudProjectMachine(machine, cloudIndex))));
}

/** Shown while This computer's account device id is still being read. */
export const STILL_IDENTIFYING_THIS_COMPUTER = "Still identifying this computer…";
const LOCAL_STORAGE_KEY = "ade.cto.homeMachine.v1";

/**
 * The key this repository's choice is filed under, in both stores.
 *
 * `accountScope` is null when the repo has no usable origin — such a checkout
 * has no identity another machine could share, so the choice stays local.
 */
export function ctoHomeStorageKeys(args: {
  gitOriginUrl: string | null | undefined;
  binding: OpenProjectBinding | null | undefined;
}): { accountScope: string | null; localKey: string | null } {
  const accountScope = accountRepoScopeKey(args.gitOriginUrl);
  const identity = normalizeGitRemoteIdentity(args.gitOriginUrl);
  if (identity) return { accountScope, localKey: `repo:${identity}` };
  if (args.binding) return { accountScope, localKey: `binding:${args.binding.key}` };
  return { accountScope, localKey: null };
}

function readLocalMap(): Record<string, unknown> {
  try {
    const raw = window.localStorage?.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function readLocalCtoHome(localKey: string | null): CtoHomeMachineRecord | null {
  if (!localKey) return null;
  const value = readLocalMap()[localKey];
  return isCtoHomeMachineRecord(value) ? value : null;
}

export function writeLocalCtoHome(localKey: string | null, record: CtoHomeMachineRecord): void {
  if (!localKey) return;
  try {
    const map = readLocalMap();
    map[localKey] = record;
    window.localStorage?.setItem(LOCAL_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // A full or missing localStorage costs only the offline fallback.
  }
}

/**
 * Read the account's choice. `null` value means "the account has none";
 * `available: false` means the store could not be asked (signed out, no brain,
 * no origin), and the caller should fall back to the local copy. `failed`
 * marks a read that was tried and broke (the call threw, or the store
 * refused), as opposed to one with no account to ask.
 */
export async function readAccountCtoHome(
  accountScope: string | null,
  pin: OpenProjectBinding | null,
  options?: { syncFirst?: boolean },
): Promise<{ available: boolean; value: CtoHomeMachineRecord | null; failed?: true; pulled?: CtoHomePull }> {
  if (!accountScope) return { available: false, value: null };
  const cto = typeof window === "undefined" ? null : window.ade?.cto;
  // The machine that holds the checkout reads it: it proves the repository's
  // addresses itself (a rename keeps the choice; an old address another
  // repository took never answers). The renderer never joins addresses. A
  // pin the account answers (a DAEX Cloud tab) refuses that call, so the
  // account store is read directly: the choice belongs to the account.
  if (cto?.getHomeMachine && pin && !isAccountAnsweredPin(pin)) {
    try {
      return await cto.getHomeMachine({ syncFirst: options?.syncFirst === true }, pin);
    } catch {
      return { available: false, value: null, failed: true };
    }
  }
  // A client without that call (the hosted web client), or a pin the account
  // answers: this address only.
  const api = typeof window === "undefined" ? null : window.ade?.accountSettings;
  if (!api?.get) return { available: false, value: null };
  try {
    const sync = options?.syncFirst && api.sync ? await api.sync().catch(() => null) : undefined;
    const result = await api.get({ scope: accountScope, key: CTO_HOME_SETTING_KEY });
    if (!result.ok) return { available: false, value: null, failed: true };
    const value = isCtoHomeMachineRecord(result.value) ? result.value : null;
    if (sync === undefined) return { available: true, value };
    // This path serves tabs the account answers (DAEX Cloud) and the hosted
    // web client: both need a signed-in account, so a pull that did not reach
    // "ready" failed (`{ ok: true, value: "failed" }` is a failed pull too).
    return { available: true, value, pulled: ctoHomePullOutcome(sync?.ok ? sync.value : null, true) };
  } catch {
    return { available: false, value: null, failed: true };
  }
}

/** Write the choice everywhere it is kept. Local first, so it sticks offline. */
export async function persistCtoHome(args: {
  accountScope: string | null;
  /** The checkout's machine: it writes the choice under the repository's current address, as it proved it. */
  pin: OpenProjectBinding | null;
  localKey: string | null;
  record: CtoHomeMachineRecord;
}): Promise<{ synced: boolean }> {
  writeLocalCtoHome(args.localKey, args.record);
  if (!args.accountScope) return { synced: false };
  const cto = typeof window === "undefined" ? null : window.ade?.cto;
  if (cto?.setHomeMachine && args.pin && !isAccountAnsweredPin(args.pin)) {
    try {
      return await cto.setHomeMachine({ record: args.record }, args.pin);
    } catch {
      return { synced: false };
    }
  }
  // A client without that call (the hosted web client), or a pin the account
  // answers: this address only.
  const api = typeof window === "undefined" ? null : window.ade?.accountSettings;
  if (!api?.set) return { synced: false };
  try {
    const result = await api.set({
      scope: args.accountScope,
      key: CTO_HOME_SETTING_KEY,
      value: args.record,
    });
    return { synced: result.ok === true };
  } catch {
    return { synced: false };
  }
}

/**
 * The record for choosing `machine` as home. This computer is recorded under
 * its real device name, so other machines can name it.
 */
export function ctoHomeRecordFor(
  machine: ProjectMachine,
  thisMachineDeviceName: string | null,
  now: () => number = Date.now,
): CtoHomeMachineRecord {
  const name = machine.isThisMachine
    ? (thisMachineDeviceName?.trim() || machine.machineName)
    : machine.machineName;
  return {
    version: 1,
    deviceId: machine.deviceId,
    name,
    hostname: machine.hostname,
    chosenAt: new Date(now()).toISOString(),
  };
}

/**
 * Find the home machine in this desktop's machine list.
 *
 * Device id is the only proof. The host-name and name joins exist for SSH
 * targets, which carry no device id; they are only tried when the record has
 * no device id either, so a paired machine can never be matched by a lookalike
 * name.
 */
export function resolveCtoHomeMachine(
  record: CtoHomeMachineRecord,
  machines: readonly ProjectMachine[],
): ProjectMachine | null {
  if (record.deviceId) {
    return machines.find((machine) => machine.deviceId === record.deviceId) ?? null;
  }
  const hostname = record.hostname?.trim().toLowerCase();
  if (hostname) {
    const byHost = machines.find(
      (machine) => !machine.isThisMachine && machine.hostname?.trim().toLowerCase() === hostname,
    );
    if (byHost) return byHost;
  }
  const name = record.name.trim().toLowerCase();
  return machines.find(
    (machine) => !machine.isThisMachine && machine.deviceId == null && machine.machineName.trim().toLowerCase() === name,
  ) ?? null;
}

