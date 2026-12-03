/**
 * The reads behind "On each computer" (a provider's page) and "On this
 * computer" (a machine's page): one `provider_logins.status` per computer the
 * person can reach, through that computer's own pin, and for Claude its
 * accounts (`provider_instances.list`). DAEX Cloud is never asked: its row
 * comes from the account part (this computer's read), so drawing these
 * screens never wakes a cloud computer.
 *
 * Cost: one read per reachable computer when the page opens, and again on
 * Refresh. No timer and no poll. This computer reads again on its own
 * `providerLogins.onChanged` (a sign-in made here); another computer only on
 * Refresh. Each read keeps its answer only for the pin key it started with,
 * and only while the account that started it is still signed in
 * (`isReadStillOwned`); an account change clears every answer and reads again.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AdeAccountMachine, OpenProjectBinding } from "../../../../../shared/types";
import type { ProviderInstance } from "../../../../../shared/types/providerInstances";
import type { ProviderLoginStatus } from "../../../../../shared/types/providerLogins";
import { BRAND } from "../../../../../shared/brand";
import { fetchAccountMachines } from "../../../../lib/account";
import { accountReadStamp } from "../../../../state/accountScopedStorage";
import { isReadStillOwned, useAccountOwnedDropEpoch } from "../../../../state/accountOwnedCaches";
import { useAdeCloudEnabled } from "../../../../state/cloudAccess";
import { useRemoteConnectionSnapshot, withMachineTimeout, type ProjectMachine } from "../../../../state/projectMachines";
import { routedPageFor, settingsMachinePageFor } from "../../SettingsMachinesNav";
import { useSettingsMachines } from "../../machines/settingsMachinesContext";
import { useThisComputerColorKey } from "../../machines/machineFacts";
import { useAccountMachineNames } from "../cloud/useAccountMachineNames";
import { machinePlatform } from "../../../remoteTargets/MachineIdentity";
import { rendererRuntimeTarget } from "../../../../lib/platform";
import { DAEX_CLOUD_COMPUTER_ID, originNames, type ComputerRead, type SignInComputer } from "./computerSignInsModel";

type Target = { computer: SignInComputer; pin: OpenProjectBinding | null; read: "ask" | "offline" | "unreachable" };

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
  /** The pin each computer is read through (null: not asked). */
  pinOf: (computerId: string) => OpenProjectBinding | null;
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
  claude,
  onlyMachineId = null,
  enabled = true,
}: {
  /** Also read each computer's Claude accounts. */
  claude: boolean;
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

  const [accountMachines, setAccountMachines] = useState<readonly AdeAccountMachine[]>([]);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void fetchAccountMachines().then(
      (result) => {
        if (!cancelled && result.state === "ok") setAccountMachines(result.machines);
      },
      // Only the "last seen" words and the key match need it.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [enabled]);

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
    return [...own, { id: DAEX_CLOUD_COMPUTER_ID, name: BRAND.CLOUD_NAME, kind: "cloud", online: true, lastSeenAt: null, machineKey: null, platform: "linux" }];
  }, [cloudOn, onlyMachineId, targets]);

  // ── Reads ──
  const [answers, setAnswers] = useState<ReadonlyMap<string, { pinKey: string | null; read: ComputerRead }>>(new Map());
  const [tick, setTick] = useState(0);
  const [thisTick, setThisTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const dropEpoch = useAccountOwnedDropEpoch();
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const askKey = targets.map((target) => `${target.computer.id}|${target.read}|${target.pin?.key ?? ""}`).join("\n");
  const requestRef = useRef(0);
  const seenDropRef = useRef(dropEpoch);

  const readOne = useCallback(async (target: Target): Promise<ComputerRead> => {
    if (target.read !== "ask" || !bridge?.status) return { state: target.read === "ask" ? "failed" : target.read };
    const name = target.computer.name;
    const pin = target.pin;
    const [status, instances] = await Promise.all([
      withMachineTimeout(bridge.status({}, pin), name).catch((error: unknown) => {
        console.warn(`[providers] reading sign-ins on ${name} failed`, error);
        return null;
      }),
      claude && typeof window.ade?.providerInstances?.list === "function"
        ? withMachineTimeout(window.ade.providerInstances.list({ provider: "claude" }, pin), name).catch(() => null)
        : Promise.resolve(null),
    ]);
    return status ? { state: "ok", status, claude: instances as ProviderInstance[] | null } : { state: "failed" };
  }, [bridge, claude]);

  // Every computer on open, on Refresh, and after an account change.
  useEffect(() => {
    if (!enabled || !available) return undefined;
    const request = ++requestRef.current;
    const stamp = accountReadStamp();
    const list = targetsRef.current;
    // After an account change nothing the last account read stays on screen,
    // This computer's answer included (it holds the account's sign-ins). A
    // Refresh keeps each answer on screen until its new one lands.
    const dropped = seenDropRef.current !== dropEpoch;
    seenDropRef.current = dropEpoch;
    setAnswers((current) => {
      const next = new Map<string, { pinKey: string | null; read: ComputerRead }>();
      for (const target of list) {
        const kept = dropped ? undefined : current.get(target.computer.id);
        next.set(target.computer.id, kept && kept.pinKey === (target.pin?.key ?? null)
          ? kept
          : { pinKey: target.pin?.key ?? null, read: { state: "loading" } });
      }
      return next;
    });
    setRefreshing(true);
    let cancelled = false;
    void Promise.all(list.map(async (target) => {
      const read = await readOne(target);
      const pinKey = target.pin?.key ?? null;
      if (cancelled || !isReadStillOwned(pinKey, stamp)) return;
      setAnswers((current) => new Map(current).set(target.computer.id, { pinKey, read }));
    })).finally(() => {
      if (!cancelled && requestRef.current === request) setRefreshing(false);
    });
    return () => {
      cancelled = true;
    };
  }, [askKey, available, dropEpoch, enabled, readOne, tick]);

  // This computer only: a sign-in made here reads again at once.
  const thisTarget = targets.find((target) => target.computer.kind === "this") ?? null;
  const thisPinKey = thisTarget?.pin?.key ?? null;
  useEffect(() => {
    if (!enabled || !thisTarget || thisTarget.read !== "ask") return undefined;
    const off = bridge?.onChanged?.(() => setThisTick((value) => value + 1), thisTarget.pin);
    return () => off?.();
    // The pin's key, never the object: a rebuilt pin is the same computer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, enabled, thisPinKey]);
  useEffect(() => {
    if (thisTick === 0) return undefined;
    const target = targetsRef.current.find((entry) => entry.computer.kind === "this");
    if (!target) return undefined;
    let cancelled = false;
    void readOne(target).then((read) => {
      if (!cancelled) setAnswers((current) => new Map(current).set(target.computer.id, { pinKey: target.pin?.key ?? null, read }));
    });
    return () => {
      cancelled = true;
    };
  }, [readOne, thisTick]);

  const reads = useMemo(() => {
    const map = new Map<string, ComputerRead>();
    for (const target of targets) {
      const answer = answers.get(target.computer.id);
      map.set(target.computer.id, answer && answer.pinKey === (target.pin?.key ?? null) ? answer.read : { state: target.read === "ask" ? "loading" : target.read });
    }
    return map;
  }, [answers, targets]);

  const account = useMemo<ProviderLoginStatus | null>(() => {
    const thisRead = thisTarget ? reads.get(thisTarget.computer.id) : undefined;
    if (thisRead?.state === "ok") return thisRead.status;
    for (const read of reads.values()) if (read.state === "ok") return read.status;
    return null;
  }, [reads, thisTarget]);

  // Each computer by the name this page gives it; the rest as the account names them now.
  const names = useMemo(() => {
    const byKey = new Map(accountNames);
    for (const target of targets) if (target.computer.machineKey) byKey.set(target.computer.machineKey, target.computer.name);
    return originNames(byKey);
  }, [accountNames, targets]);

  const refresh = useCallback(() => setTick((value) => value + 1), []);
  const pinOf = useCallback((computerId: string) => targetsRef.current.find((target) => target.computer.id === computerId)?.pin ?? null, []);

  return { available, computers, reads, account, names, refreshing, refresh, pinOf };
}
