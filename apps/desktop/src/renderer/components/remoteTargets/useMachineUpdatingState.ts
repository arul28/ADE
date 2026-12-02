import { useCallback, useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import type { AdeAccountMachine, RemoteRuntimeConnectionStatus } from "../../../shared/types";
import {
  machineUpdateDisconnectMaskMs,
  machineUpdateSlowThresholdMs,
  resolveMachineUpdatingState,
  type MachineUpdatingVerdict,
} from "../../../shared/machineUpdating";
import { cachedAccountMachinesNow, cachedAccountMachinesReadAtMs, onAccountMachinesRead } from "../../lib/account";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import { remoteConnectionSnapshotNow, subscribeRemoteConnectionSnapshot } from "../../state/projectMachines";
import { accountMachineForTarget } from "./remoteMachineModel";
import { machineUpdatesNow, subscribeMachineUpdates, type MachineUpdatesState } from "./machineUpdates";
import type { MachineUpdateAttempt } from "./machineUpdateStatus";

// ---------------------------------------------------------------------------
// "Is this machine updating?" for every renderer surface: the Machines list,
// Work, the chat composer, a tab's open-failure banner, Settings.
//
// It joins three signals and lets `resolveMachineUpdatingState` decide, so
// every surface agrees and fails closed:
// 1. the machine's own announcement over the link (`connection.hostUpdating`),
// 2. the account directory's row (`updateState: "installing"`), followed from
//    the machine lists this window already reads (no read of its own),
// 3. an update this computer sent (`machineUpdates.attempts`).
// A hook holds a timer only while its machine reads as updating, for the next
// change of words ("taking longer than usual", then the end). It re-renders
// only when a field a verdict reads changes, never on every connection push.
// ---------------------------------------------------------------------------

/**
 * Directory rows this window has read, keyed on the fields that can affirm or
 * override an updating verdict (update announcement, sleep, platform, lastSeen).
 * Keeping non-installing rows too ensures a directory `sleepState: "asleep"` or
 * `platform` still overrides `hostLive` / `callerInstall` fail-closed on every
 * surface (Work, Chat, Tab banner, Needs Attention), not only the Machines list.
 */
let directoryRows: readonly AdeAccountMachine[] = [];
let directoryRowsSignature = "";
const directoryRowListeners = new Set<() => void>();

function directorySignature(machines: readonly AdeAccountMachine[]): string {
  return machines
    .map((machine) => [
      machine.machineKey,
      machine.updateState ?? "",
      machine.updateTargetVersion ?? "",
      machine.updateStateAt ?? "",
      machine.lastSeenAt ?? "",
      machine.sleepState ?? "",
      machine.sleepStateAt ?? "",
      machine.platform ?? "",
    ].join("|"))
    .join("\n");
}

function publishDirectoryRows(next: readonly AdeAccountMachine[]): void {
  const signature = directorySignature(next);
  if (signature === directoryRowsSignature) return;
  directoryRows = next;
  directoryRowsSignature = signature;
  for (const listener of directoryRowListeners) listener();
}

/** When the rows shown were read: an older list never replaces them. */
let directoryRowsReadAtMs = 0;

/**
 * Remember the account directory rows this window has read, for updating
 * verdicts (both install announcements and fail-closed overrides like sleep
 * and platform limits). Called with every good machine list this window reads,
 * with when it was read: a list noted late (the web client loads this module
 * after its first screen) never replaces one read after it.
 */
export function noteAccountMachinesForUpdating(machines: readonly AdeAccountMachine[], readAtMs: number = Date.now()): void {
  if (readAtMs < directoryRowsReadAtMs) return;
  directoryRowsReadAtMs = readAtMs;
  publishDirectoryRows(machines);
}

onAccountMachinesRead((machines) => noteAccountMachinesForUpdating(machines));
noteAccountMachinesForUpdating(cachedAccountMachinesNow() ?? [], cachedAccountMachinesReadAtMs() ?? 0);
registerAccountOwnedCache("machine updating: account directory rows", () => {
  directoryRowsReadAtMs = 0;
  publishDirectoryRows([]);
});

function subscribeDirectoryRows(listener: () => void): () => void {
  directoryRowListeners.add(listener);
  return () => directoryRowListeners.delete(listener);
}

function directoryRowsNow(): readonly AdeAccountMachine[] {
  return directoryRows;
}

/** Every directory row this window has read (installing or not; see `directoryRows`). */
function useDirectoryRows(): readonly AdeAccountMachine[] {
  return useSyncExternalStore(subscribeDirectoryRows, directoryRowsNow, directoryRowsNow);
}

/** A connection's directory row: by the caller's machine key when it has one, else the account match. */
function directoryRowFor(
  rows: readonly AdeAccountMachine[],
  connection: RemoteRuntimeConnectionStatus | null,
  machineKey: string | null = null,
): AdeAccountMachine | null {
  if (rows.length === 0) return null;
  if (machineKey) return rows.find((machine) => machine.machineKey === machineKey) ?? null;
  return connection ? accountMachineForTarget(rows, connection.target) : null;
}

/** This computer has no network at all; nothing it cannot reach reads as updating then. */
function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export type MachineUpdatingFacts = {
  nowMs: number;
  connection?: RemoteRuntimeConnectionStatus | null;
  /** The machine's account directory row, when known. */
  directory?: AdeAccountMachine | null;
  /** An update this computer sent to the machine. */
  attempt?: MachineUpdateAttempt | null;
  thisComputerOffline?: boolean;
  /** The last connect failure, when the caller holds it without the connection (an account row). */
  errorFailure?: string | null;
};

/** One machine's verdict from what this window knows about it. Pure. */
export function machineUpdatingVerdictFor(facts: MachineUpdatingFacts): MachineUpdatingVerdict {
  const { connection, directory, attempt } = facts;
  const failed = connection?.state === "error";
  return resolveMachineUpdatingState({
    nowMs: facts.nowMs,
    platform: directory?.platform ?? connection?.arch ?? null,
    connected: connection?.state === "connected" && connection.reconnectingSinceMs == null,
    currentVersion: connection?.version ?? null,
    hostStartedAt: connection?.hostStartedAt ?? null,
    thisComputerOffline: facts.thisComputerOffline === true,
    reconnectBlocked: connection?.reconnectBlocked ?? null,
    recovery: failed ? connection?.recovery ?? null : null,
    errorFailure: failed ? connection?.lastErrorInfo?.failure ?? null : facts.errorFailure ?? null,
    sleepState: directory?.sleepState ?? null,
    sleepStateAt: directory?.sleepStateAt ?? null,
    hostLive: connection?.hostUpdating ?? null,
    directory: directory ?? null,
    callerInstall: attempt?.pendingVersion
      ? { pendingVersion: attempt.pendingVersion, startedAtMs: attempt.startedAtMs, downloading: attempt.downloading }
      : null,
  });
}

/**
 * When an updating verdict next changes its words on its own (taking longer,
 * then no longer updating), or null when it is not updating. Takes the
 * earliest of every platform it may be judged by, so it is never late.
 */
export function nextMachineUpdatingChangeMs(
  verdict: MachineUpdatingVerdict,
  platforms: ReadonlyArray<string | null | undefined>,
  nowMs: number,
): number | null {
  if (!verdict.updating) return null;
  let next: number | null = null;
  for (const platform of platforms.length ? platforms : [null]) {
    const candidates = [
      verdict.takingLonger ? null : verdict.startedAt + machineUpdateSlowThresholdMs(platform),
      verdict.startedAt + machineUpdateDisconnectMaskMs(platform),
    ];
    for (const at of candidates) {
      if (at != null && at > nowMs && (next == null || at < next)) next = at;
    }
  }
  return next;
}

/**
 * One connection's verdict right now, from the stores this window holds (the
 * directory's announcements and this computer's attempts), for a read that
 * is not a render (a list built once from a snapshot).
 */
export function machineUpdatingVerdictNow(
  connection: RemoteRuntimeConnectionStatus,
  nowMs = Date.now(),
): MachineUpdatingVerdict {
  return machineUpdatingVerdictFor({
    nowMs,
    connection,
    directory: directoryRowFor(directoryRows, connection),
    attempt: machineUpdatesNow().attempts[connection.target.id] ?? null,
    thisComputerOffline: browserOffline(),
  });
}

/**
 * A saved connection's verdict right now, read once from the window's shared
 * connection feed: for a failure message, which needs no subscription.
 */
export function machineUpdatingVerdictForTargetNow(targetId: string | null | undefined): MachineUpdatingVerdict {
  if (!targetId) return NOT_UPDATING;
  const connection = remoteConnectionSnapshotNow()?.connections.find((entry) => entry.target.id === targetId);
  return connection ? machineUpdatingVerdictNow(connection) : NOT_UPDATING;
}

export type MachineUpdatingQuery = {
  /** The saved connection (`pin.targetId`). */
  targetId?: string | null;
  /** The account directory key, when the caller knows it. */
  machineKey?: string | null;
};

const NOT_UPDATING: MachineUpdatingVerdict = { updating: false };

/**
 * One machine's verdict from facts the caller already holds (the Machines
 * list has the connection, its directory row and the attempt). Holds one
 * timer, and only while the machine reads as updating, for the next change
 * of words.
 */
export function useMachineUpdatingFromFacts(facts: Omit<MachineUpdatingFacts, "nowMs"> | null): MachineUpdatingVerdict {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  // Judged at render: a signal that arrived since the last tick must not be
  // read against an older time.
  const nowMs = Date.now();
  const verdict = facts
    ? machineUpdatingVerdictFor({ ...facts, nowMs, thisComputerOffline: facts.thisComputerOffline === true || browserOffline() })
    : NOT_UPDATING;
  const next = facts
    ? nextMachineUpdatingChangeMs(
      verdict,
      [facts.connection?.hostUpdating?.platform, facts.directory?.platform, facts.connection?.arch],
      nowMs,
    )
    : null;
  useEffect(() => {
    if (next == null) return;
    const timer = window.setTimeout(tick, Math.max(0, next - Date.now()) + 250);
    return () => window.clearTimeout(timer);
  }, [next]);
  return useStableVerdict(verdict);
}

/**
 * Whether one machine reads as "updating" right now, by its saved connection
 * (`pin.targetId`) or its account machine key. Null query (this computer):
 * never. Subscribes to the shared connection feed only while a saved
 * connection is asked about.
 */
export function useMachineUpdatingVerdict(query: MachineUpdatingQuery | null): MachineUpdatingVerdict {
  const targetId = query?.targetId?.trim() || null;
  const machineKey = query?.machineKey?.trim() || null;
  const connections = useConnectionsForUpdating(targetId ?? "");
  const rows = useDirectoryRows();
  const attempts = useSyncExternalStore(subscribeMachineUpdates, machineUpdateAttemptsNow, machineUpdateAttemptsNow);
  const connection = targetId ? connections.get(targetId) ?? null : null;
  const directory = useMemo(
    () => directoryRowFor(rows, connection, machineKey),
    [rows, machineKey, connection],
  );
  const attempt = targetId ? attempts[targetId] ?? null : null;
  return useMachineUpdatingFromFacts(
    targetId != null || machineKey != null ? { connection, directory, attempt } : null,
  );
}

function machineUpdateAttemptsNow(): MachineUpdatesState["attempts"] {
  return machineUpdatesNow().attempts;
}

const NO_CONNECTIONS: ReadonlyMap<string, RemoteRuntimeConnectionStatus> = new Map();

function subscribeNothing(): () => void {
  return () => undefined;
}

/** The connection fields a verdict and its directory match read; nothing else moves it. */
function connectionUpdatingKey(connection: RemoteRuntimeConnectionStatus): string {
  return JSON.stringify([
    connection.state,
    connection.reconnectingSinceMs ?? null,
    connection.version ?? null,
    connection.hostStartedAt ?? null,
    connection.arch ?? null,
    connection.reconnectBlocked ?? null,
    connection.recovery ?? null,
    connection.lastErrorInfo?.failure ?? null,
    connection.hostUpdating ?? null,
    connection.target,
  ]);
}

/**
 * The listed connections among `idsKey` (newline-joined target ids), as the
 * same Map while no field a verdict reads changed: a push that only moves a
 * latency sample or another machine re-renders nothing here.
 */
function useConnectionsForUpdating(idsKey: string): ReadonlyMap<string, RemoteRuntimeConnectionStatus> {
  const cache = useRef<{ key: string; value: ReadonlyMap<string, RemoteRuntimeConnectionStatus> }>({
    key: "",
    value: NO_CONNECTIONS,
  });
  const subscribe = idsKey ? subscribeRemoteConnectionSnapshot : subscribeNothing;
  const read = useCallback((): ReadonlyMap<string, RemoteRuntimeConnectionStatus> => {
    if (!idsKey) return NO_CONNECTIONS;
    const connections = remoteConnectionSnapshotNow()?.connections ?? [];
    const found = new Map<string, RemoteRuntimeConnectionStatus>();
    const parts: string[] = [];
    for (const targetId of idsKey.split("\n")) {
      const connection = connections.find((entry) => entry.target.id === targetId);
      if (!connection) continue;
      found.set(targetId, connection);
      parts.push(`${targetId}\u0000${connectionUpdatingKey(connection)}`);
    }
    const key = parts.join("\u0001");
    if (cache.current.key !== key) cache.current = { key, value: found.size ? found : NO_CONNECTIONS };
    return cache.current.value;
  }, [idsKey]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The same verdict object while its fields hold, so memoized readers keep theirs. */
function useStableVerdict(verdict: MachineUpdatingVerdict): MachineUpdatingVerdict {
  const key = verdictKey(verdict);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => verdict, [key]);
}

const NO_UPDATING_MACHINES: ReadonlyMap<string, Extract<MachineUpdatingVerdict, { updating: true }>> = new Map();

/**
 * Which of several saved connections read as "updating", by target id; only
 * those that do are in the map. One subscription and at most one timer for
 * the whole list (the Work sidebar's other machines).
 */
export function useMachinesUpdating(
  targetIds: readonly string[],
): ReadonlyMap<string, Extract<MachineUpdatingVerdict, { updating: true }>> {
  const idsKey = [...new Set(targetIds.filter(Boolean))].sort().join("\n");
  const connections = useConnectionsForUpdating(idsKey);
  const rows = useDirectoryRows();
  const attempts = useSyncExternalStore(subscribeMachineUpdates, machineUpdateAttemptsNow, machineUpdateAttemptsNow);
  const [tickCount, tick] = useReducer((count: number) => count + 1, 0);
  const { verdicts, next } = useMemo(() => {
    const found = new Map<string, Extract<MachineUpdatingVerdict, { updating: true }>>();
    let earliest: number | null = null;
    if (!idsKey) return { verdicts: NO_UPDATING_MACHINES, next: null };
    const nowMs = Date.now();
    const offline = browserOffline();
    for (const targetId of idsKey.split("\n")) {
      const connection = connections.get(targetId) ?? null;
      const attempt = attempts[targetId] ?? null;
      if (!connection && !attempt) continue;
      const directory = directoryRowFor(rows, connection);
      const verdict = machineUpdatingVerdictFor({ nowMs, connection, directory, attempt, thisComputerOffline: offline });
      if (!verdict.updating) continue;
      found.set(targetId, verdict);
      const at = nextMachineUpdatingChangeMs(verdict, [connection?.hostUpdating?.platform, directory?.platform, connection?.arch], nowMs);
      if (at != null && (earliest == null || at < earliest)) earliest = at;
    }
    return { verdicts: found.size ? found : NO_UPDATING_MACHINES, next: earliest };
    // `tickCount` re-judges the list against the clock at each change of words.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, connections, rows, attempts, tickCount]);
  useEffect(() => {
    if (next == null) return;
    const timer = window.setTimeout(tick, Math.max(0, next - Date.now()) + 250);
    return () => window.clearTimeout(timer);
  }, [next]);
  // The same map while every verdict holds: a connection push that changes
  // nothing here must not re-render the list.
  const verdictsKey = [...verdicts].map(([id, verdict]) => `${id}|${verdictKey(verdict)}`).join("\n");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => verdicts, [verdictsKey]);
}

function verdictKey(verdict: MachineUpdatingVerdict): string {
  return verdict.updating
    ? `1|${verdict.targetVersion ?? ""}|${verdict.startedAt}|${verdict.takingLonger ? 1 : 0}|${verdict.source}`
    : "0";
}
