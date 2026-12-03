/**
 * The reads behind the Providers list and a provider's page (which computers
 * each account is on) and "On this computer" (a machine's page): one
 * `provider_logins.status` per computer the person can reach, through that
 * computer's own pin, and its Claude and Codex accounts
 * (`provider_instances.list`). DAEX Cloud is never asked: its row comes from
 * the account part (this computer's read), so drawing these screens never
 * wakes a cloud computer.
 *
 * Cost: one read per reachable computer when the page opens, and again on
 * Refresh. No timer and no poll. A computer reads again by itself only when
 * its own connection comes back, and this one on its own
 * `providerLogins.onChanged` (a sign-in made here). Each read keeps its answer only for the pin key it started with,
 * and only while the account that started it is still signed in: every answer
 * holds the account's sign-ins, this computer's own too (`isAccountReadCurrent`).
 * An account change drops every answer and reads again.
 *
 * The last answers stay in memory, so a page that opens again shows them at
 * once while it asks again. Never in the web client, and never past an
 * account change.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdeAccountMachine, OpenProjectBinding } from "../../../../../shared/types";
import type { ProviderLoginStatus } from "../../../../../shared/types/providerLogins";
import { BRAND } from "../../../../../shared/brand";
import { fetchAccountMachines } from "../../../../lib/account";
import { accountReadStamp, isAccountReadCurrent } from "../../../../state/accountScopedStorage";
import { registerAccountOwnedCache, useAccountOwnedDropEpoch } from "../../../../state/accountOwnedCaches";
import { isWebClientMode } from "../../../../lib/webClientMode";
import { useAdeCloudEnabled } from "../../../../state/cloudAccess";
import { useRemoteConnectionSnapshot, withMachineTimeout, type ProjectMachine } from "../../../../state/projectMachines";
import { routedPageFor, settingsMachinePageFor } from "../../SettingsMachinesNav";
import { ADE_CLOUD_PLACE_ID } from "../../SettingsMachineScope";
import { useSettingsMachines } from "../../machines/settingsMachinesContext";
import { useThisComputerColorKey } from "../../machines/machineFacts";
import { useAccountMachineNames } from "../cloud/useAccountMachineNames";
import { machinePlatform } from "../../../remoteTargets/MachineIdentity";
import { rendererRuntimeTarget } from "../../../../lib/platform";
import { computerLabel, originNames, type ComputerRead, type SignInComputer } from "./computerSignInsModel";

type Target = { computer: SignInComputer; pin: OpenProjectBinding | null; read: "ask" | "offline" | "unreachable" };

/** A computer's answer, for the account and the copy it was read for. */
type Answer = { epoch: number; pinKey: string | null; read: ComputerRead };

/** The last answer of each computer, by its id and pin. */
const lastAnswers = new Map<string, Extract<ComputerRead, { state: "ok" }>>();
registerAccountOwnedCache("computerSignIns", () => lastAnswers.clear());

const answerKey = (target: Target) => `${target.computer.id}|${target.pin?.key ?? ""}`;

function keepAnswer(target: Target, read: ComputerRead): void {
  if (isWebClientMode()) return;
  const key = answerKey(target);
  if (read.state !== "ok") lastAnswers.delete(key);
  // A read that did not ask for the accounts keeps the ones read before.
  else lastAnswers.set(key, { ...read, instances: read.instances ?? lastAnswers.get(key)?.instances ?? null });
}

/** What to show while `target` is asked; null when nothing is kept, or not the accounts a page needs. */
function keptAnswer(target: Target, accounts: boolean): ComputerRead | null {
  const kept = target.read === "ask" ? lastAnswers.get(answerKey(target)) : undefined;
  return kept && (!accounts || kept.instances) ? kept : null;
}

export type ComputerSignIns = {
  /** False when this window can't read sign-ins at all (an older bridge). */
  available: boolean;
  /** Every computer, this one first, DAEX Cloud last (when the account has it). */
  computers: SignInComputer[];
  reads: ReadonlyMap<string, ComputerRead>;
  /** The account part: this computer's read, else the first computer that answered. */
  account: ProviderLoginStatus | null;
  names: ReturnType<typeof originNames>;
  refreshing: boolean;
  refresh: () => void;
  /** The way to a computer that can be asked; null for any other. */
  reach: (computerId: string) => { pin: OpenProjectBinding | null } | null;
  /** Ask only these computers again; settles when they answered. */
  askAgain: (computerIds: readonly string[]) => Promise<void>;
};

/** A remote machine's account machine key: its paired key, else the account row with its device id. */
function machineKeyOf(
  machine: ProjectMachine,
  pairedKeys: ReadonlyMap<string, string>,
  accountMachines: readonly AdeAccountMachine[],
  thisKey: string,
): string | null {
  if (machine.isThisMachine) return thisKey || null;
  return pairedKeys.get(machine.machineId)
    ?? (machine.deviceId ? accountMachines.find((entry) => entry.deviceId === machine.deviceId)?.machineKey ?? null : null);
}

export function useComputerSignIns({
  accounts,
  onlyMachineId = null,
  enabled = true,
}: {
  /** Also read each computer's Claude and Codex accounts. */
  accounts: boolean;
  /** Read only this machine (and This computer, for the account part). */
  onlyMachineId?: string | null;
  enabled?: boolean;
}): ComputerSignIns {
  const { machines, machineNames, thisMachineName } = useSettingsMachines();
  const cloudOn = useAdeCloudEnabled();
  const { snapshot } = useRemoteConnectionSnapshot(enabled);
  const thisKey = useThisComputerColorKey();
  const accountNames = useAccountMachineNames();
  const bridge = typeof window === "undefined" ? undefined : window.ade?.providerLogins;
  const available = typeof bridge?.status === "function";

  const dropEpoch = useAccountOwnedDropEpoch();
  const [machineRows, setMachineRows] = useState<{ epoch: number; machines: readonly AdeAccountMachine[] } | null>(null);
  // Another account's computers are never matched against this one's sign-ins.
  const accountMachines = useMemo(() => (machineRows?.epoch === dropEpoch ? machineRows.machines : []), [dropEpoch, machineRows]);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const stamp = accountReadStamp();
    void fetchAccountMachines().then(
      (result) => {
        if (!cancelled && result.state === "ok" && isAccountReadCurrent(stamp)) setMachineRows({ epoch: dropEpoch, machines: result.machines });
      },
      // Only the "last seen" words and the key match need it.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [dropEpoch, enabled]);

  const pairedKeys = useMemo(() => {
    const keys = new Map<string, string>();
    for (const connection of snapshot?.connections ?? []) {
      const key = connection.target.pairedMachine?.machineKey?.trim();
      if (key) keys.set(connection.target.id, key);
    }
    return keys;
  }, [snapshot]);

  const targets = useMemo<Target[]>(() => {
    const list: Target[] = [];
    // One row per computer: two entries that name the same computer (its key,
    // or This computer twice) are one row, the first.
    const seen = new Set<string>();
    for (const machine of machines) {
      if (machine.isAdeCloud) continue;
      if (onlyMachineId && machine.machineId !== onlyMachineId && !machine.isThisMachine) continue;
      const machineKey = machineKeyOf(machine, pairedKeys, accountMachines, thisKey);
      const identity = machine.isThisMachine ? "this" : machineKey ? `key:${machineKey}` : null;
      if (identity && seen.has(identity) && !(onlyMachineId && machine.machineId === onlyMachineId)) continue;
      if (identity) seen.add(identity);
      const accountRow = machineKey ? accountMachines.find((entry) => entry.machineKey === machineKey) ?? null : null;
      const computer: SignInComputer = {
        id: machine.machineId,
        name: machineNames.get(machine.machineId)
          ?? (machine.isThisMachine ? thisMachineName ?? machine.machineName : machine.machineName),
        kind: machine.isThisMachine ? "this" : "own",
        online: machine.isThisMachine || machine.online,
        lastSeenAt: accountRow?.lastSeenAt ?? null,
        machineKey,
        platform: machine.isThisMachine
          ? machinePlatform(rendererRuntimeTarget().platform)
          : machinePlatform(accountRow?.platform, machine.hostname),
      };
      if (!computer.online) {
        list.push({ computer, pin: null, read: "offline" });
        continue;
      }
      const page = routedPageFor(settingsMachinePageFor(machine));
      list.push({ computer, pin: page?.pin ?? null, read: page ? "ask" : "unreachable" });
    }
    return list;
  }, [accountMachines, machineNames, machines, onlyMachineId, pairedKeys, thisKey, thisMachineName]);

  const computers = useMemo<SignInComputer[]>(() => {
    const own = targets.map((target) => target.computer);
    if (onlyMachineId || !cloudOn) return own;
    return [...own, { id: ADE_CLOUD_PLACE_ID, name: BRAND.CLOUD_NAME, kind: "cloud", online: true, lastSeenAt: null, machineKey: null, platform: "linux" }];
  }, [cloudOn, onlyMachineId, targets]);

  // ── Reads ──
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const [tick, setTick] = useState(0);
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const askKey = targets.map((target) => `${target.computer.id}|${target.read}|${target.pin?.key ?? ""}`).join("\n");
  /** What each computer was last asked for, and its newest request. */
  const askedRef = useRef(new Map<string, string>());
  const requestsRef = useRef(new Map<string, number>());

  const readOne = useCallback(async (target: Target): Promise<ComputerRead> => {
    if (target.read !== "ask" || !bridge?.status) return { state: target.read === "ask" ? "failed" : target.read };
    const name = target.computer.name;
    const pin = target.pin;
    const [status, instances] = await Promise.all([
      withMachineTimeout(bridge.status({}, pin), name).catch((error: unknown) => {
        console.warn(`[providers] reading sign-ins on ${name} failed`, error);
        return null;
      }),
      accounts && typeof window.ade?.providerInstances?.list === "function"
        ? withMachineTimeout(window.ade.providerInstances.list({}, pin), name).catch(() => null)
        : Promise.resolve(null),
    ]);
    return status ? { state: "ok", status, instances } : { state: "failed" };
  }, [accounts, bridge]);

  /** Asks one computer. What it said stays on screen until the new one lands; only its newest request counts. */
  const ask = useCallback((target: Target): Promise<void> => {
    const id = target.computer.id;
    const stamp = accountReadStamp();
    const request = (requestsRef.current.get(id) ?? 0) + 1;
    requestsRef.current.set(id, request);
    setAsking((current) => new Set(current).add(id));
    // A computer that comes back is being asked; it has not failed again.
    setAnswers((current) => (current.get(id)?.read.state === "failed" ? new Map([...current].filter(([other]) => other !== id)) : current));
    return readOne(target).then((read) => {
      if (requestsRef.current.get(id) !== request) return;
      setAsking((current) => new Set([...current].filter((other) => other !== id)));
      if (!isAccountReadCurrent(stamp)) return;
      keepAnswer(target, read);
      setAnswers((current) => new Map(current).set(id, { epoch: dropEpoch, pinKey: target.pin?.key ?? null, read }));
    });
  }, [dropEpoch, readOne]);

  // Every computer on open, on Refresh, and after an account change; else only
  // the one whose connection changed.
  useEffect(() => {
    const asked = askedRef.current;
    if (!enabled || !available) {
      asked.clear();
      return;
    }
    for (const target of targetsRef.current) {
      const want = [target.read, target.pin?.key ?? "", dropEpoch, tick, accounts].join("|");
      if (asked.get(target.computer.id) === want) continue;
      asked.set(target.computer.id, want);
      if (target.read === "ask") void ask(target);
    }
  }, [accounts, ask, askKey, available, dropEpoch, enabled, tick]);

  // This computer only: a sign-in made here reads again at once.
  const thisTarget = targets.find((target) => target.computer.kind === "this") ?? null;
  const thisPinKey = thisTarget?.pin?.key ?? null;
  useEffect(() => {
    if (!enabled || !thisTarget || thisTarget.read !== "ask") return undefined;
    const off = bridge?.onChanged?.(() => {
      const target = targetsRef.current.find((entry) => entry.computer.kind === "this");
      if (target?.read === "ask") void ask(target);
    }, thisTarget.pin);
    return () => off?.();
    // The pin's key, never the object: a rebuilt pin is the same computer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, bridge, enabled, thisPinKey]);

  const reads = useMemo(() => {
    const map = new Map<string, ComputerRead>();
    for (const target of targets) {
      const answer = answers.get(target.computer.id);
      map.set(target.computer.id, target.read !== "ask" ? { state: target.read }
        : !available ? { state: "failed" }
          // Never another account's answer, and never another copy's.
          : answer && answer.epoch === dropEpoch && answer.pinKey === (target.pin?.key ?? null) ? answer.read
            : keptAnswer(target, accounts) ?? { state: "loading" });
    }
    return map;
  }, [accounts, answers, available, dropEpoch, targets]);

  const account = useMemo<ProviderLoginStatus | null>(() => {
    const thisRead = thisTarget ? reads.get(thisTarget.computer.id) : undefined;
    if (thisRead?.state === "ok") return thisRead.status;
    for (const read of reads.values()) if (read.state === "ok") return read.status;
    return null;
  }, [reads, thisTarget]);

  // Each computer by the name this page gives it. On one machine's own page the
  // rest keep the account's names ("this computer" would read as that machine);
  // on every computer's, one that isn't listed has no name.
  const names = useMemo(() => {
    const byKey = new Map(onlyMachineId ? accountNames : []);
    for (const target of targets) if (target.computer.machineKey) byKey.set(target.computer.machineKey, onlyMachineId ? target.computer.name : computerLabel(target.computer));
    return originNames(byKey);
  }, [accountNames, onlyMachineId, targets]);

  const refresh = useCallback(() => setTick((value) => value + 1), []);
  const reach = useCallback((computerId: string) => {
    const target = targetsRef.current.find((entry) => entry.computer.id === computerId);
    return target?.read === "ask" ? { pin: target.pin } : null;
  }, []);
  const askAgain = useCallback(async (computerIds: readonly string[]) => {
    await Promise.all(targetsRef.current
      .filter((target) => target.read === "ask" && computerIds.includes(target.computer.id))
      .map((target) => ask(target)));
  }, [ask]);

  return { available, computers, reads, account, names, refreshing: asking.size > 0, refresh, reach, askAgain };
}
