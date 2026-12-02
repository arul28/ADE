import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { OpenProjectBinding } from "../../shared/types";
import type {
  MachineMemoryHogs,
  MachineMemoryPressure,
  MachineStats,
  StopProcessGroupArgs,
  StopProcessGroupResult,
} from "../../shared/types/machineStats";
import { useAppStore } from "./appStore";
import { isAccountOwnedCopyKey, isReadStillOwned, registerAccountOwnedCache } from "./accountOwnedCaches";
import { accountReadStamp } from "./accountScopedStorage";

/**
 * Machine load and capabilities (`machine_stats.get`), read through each
 * machine's pin. Read when a surface that shows or weighs them opens (Settings
 * › Machines, a machine picker), never on a timer. Answers are shared for 5 s
 * across every surface, as the brain caches its own.
 *
 * The brain answers its slow readings (CLIs, Xcode) in the background; while
 * the first is still running (`slowAt` null) a surface reads once more a few
 * seconds later, and that is the only follow-up.
 */

const TTL_MS = 5_000;
/** Past the brain's own 5 s answer cache, so the follow-up gets a new answer. */
const SLOW_FOLLOW_UP_MS = 6_000;
/** How long a cache entry survives after its read, before the sweep drops it. */
const CACHE_ENTRY_MAX_AGE_MS = 60_000;

type Entry = { at: number; value: Promise<MachineStats | null> };
const cache = new Map<string, Entry>();

/**
 * A pin's key, or for the unpinned path the tab's own binding: unpinned calls
 * reach whichever machine the tab is bound to, so two tabs (or one tab after
 * a rebind) must not share an answer.
 */
function cacheKey(pin: OpenProjectBinding | null, tabKey: string | null): string {
  return pin?.key ?? `tab:${tabKey ?? ""}`;
}

/** One machine's stats; null when it cannot answer (an older ADE, no runtime, a failed call). */
export function readMachineStats(
  pin: OpenProjectBinding | null,
  options?: { fresh?: boolean; tabKey?: string | null },
): Promise<MachineStats | null> {
  // Evict stale entries so closed tabs / changed bindings don't leak.
  const now = Date.now();
  for (const [k, v] of cache) {
    if (now - v.at > CACHE_ENTRY_MAX_AGE_MS) cache.delete(k);
  }
  const key = cacheKey(pin, options?.tabKey ?? null);
  const hit = cache.get(key);
  if (!options?.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const api = typeof window === "undefined" ? undefined : window.ade?.machineStats;
  const value = typeof api?.get === "function"
    // A failed call shows as unknown here; main reports the failed IPC call itself (ipcCapture.ts).
    ? Promise.resolve().then(() => api.get(pin)).catch(() => null)
    : Promise.resolve(null);
  cache.set(key, { at: Date.now(), value });
  return value;
}

export type MachineStatsRequest = {
  id: string;
  /** Null reaches the tab's own machine (the unpinned path). */
  pin: OpenProjectBinding | null;
};

/**
 * Stats for several machines at once, by id: `undefined` while reading,
 * `null` when that machine could not answer. Keyed on the pins' keys, so a
 * rebuilt pin for the same machine does not read again.
 */
export function useMachineStatsMap(
  requests: readonly MachineStatsRequest[],
  active: boolean,
): { stats: ReadonlyMap<string, MachineStats | null>; refresh: () => void } {
  const [stats, setStats] = useState<ReadonlyMap<string, MachineStats | null>>(() => new Map());
  const [epoch, setEpoch] = useState(0);
  const tabKey = useAppStore((state) => state.projectBinding?.key ?? state.project?.rootPath ?? null);
  const requestsRef = useRef(requests);
  requestsRef.current = requests;
  const tabKeyRef = useRef(tabKey);
  tabKeyRef.current = tabKey;
  const signature = requests.map((request) => `${request.id}=${cacheKey(request.pin, tabKey)}`).join("|");
  const freshRef = useRef(false);

  useEffect(() => {
    if (!active || signature === "") return undefined;
    let cancelled = false;
    let followUp: ReturnType<typeof setTimeout> | null = null;
    const fresh = freshRef.current;
    freshRef.current = false;
    const readAll = (forceFresh: boolean) => {
      const current = requestsRef.current;
      return Promise.all(current.map(async (request) => [request.id, await readMachineStats(request.pin, { fresh: forceFresh, tabKey: tabKeyRef.current })] as const))
        .then((rows) => {
          if (cancelled) return rows;
          setStats(new Map(rows));
          return rows;
        });
    };
    // The slow readings (Xcode, simulators, work copies) can take longer than
    // one wait on a cold machine: read again until they arrive, a few times at most.
    const followSlow = (rows: ReadonlyArray<readonly [string, MachineStats | null]>, triesLeft: number) => {
      if (cancelled || triesLeft <= 0 || !rows.some(([, value]) => value && value.slowAt == null)) return;
      followUp = setTimeout(() => {
        void readAll(true).then((next) => followSlow(next, triesLeft - 1));
      }, SLOW_FOLLOW_UP_MS);
    };
    void readAll(fresh).then((rows) => followSlow(rows, 3));
    return () => {
      cancelled = true;
      if (followUp) clearTimeout(followUp);
    };
  }, [active, signature, epoch]);

  return useMemo(() => ({
    stats,
    refresh: () => {
      freshRef.current = true;
      setEpoch((value) => value + 1);
    },
  }), [stats]);
}

/* ---------- memory stress (`machine_stats.getMemoryPressure`) ---------- */

/*
 * One read per machine, shared by every chat header, terminal header and
 * Settings page that shows it: a machine with ten chats open polls once.
 * It polls only while something is mounted and the window is visible, once a
 * minute (the brain keeps its own 15 s answer, so two windows share that).
 * Another machine's answer belongs to the account and goes on a sign-out.
 */

const PRESSURE_POLL_MS = 60_000;
/** A newly mounted reader reads at once when the answer is older than this. */
const PRESSURE_STALE_MS = 30_000;
/** Healthy this long ends an incident a person hid; the next stress shows again. */
export const MEMORY_STRESS_QUIET_MS = 10 * 60_000;

export type MemoryPressureView = {
  /** `undefined` while the first read runs; null when the machine cannot answer (no runtime). */
  pressure: MachineMemoryPressure | null | undefined;
  /** The last read failed (offline, an older DAEX, a timeout). */
  failed: boolean;
  /** A person hid the badge for this incident. */
  hidden: boolean;
};

type PressureEntry = {
  pin: OpenProjectBinding | null;
  view: MemoryPressureView;
  at: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  request: number;
  /** Set by Hide; cleared once the machine has been healthy for the quiet period. */
  hiddenIncident: { healthySince: number | null } | null;
};

const EMPTY_VIEW: MemoryPressureView = { pressure: undefined, failed: false, hidden: false };
const pressureEntries = new Map<string, PressureEntry>();
let visibilityListening = false;

/** The copy a pressure key reads through (`tab:` keys name the tab's binding). */
function pressureCopyKey(key: string): string {
  return key.startsWith("tab:") ? key.slice(4) : key;
}

registerAccountOwnedCache("machineStats.memoryPressure", () => {
  for (const [key, entry] of pressureEntries) {
    if (!isAccountOwnedCopyKey(pressureCopyKey(key))) continue;
    entry.request += 1;
    entry.at = 0;
    entry.hiddenIncident = null;
    setView(entry, EMPTY_VIEW);
    if (entry.listeners.size > 0) readPressure(key, entry);
  }
});

function setView(entry: PressureEntry, view: MemoryPressureView): void {
  entry.view = view;
  for (const listener of entry.listeners) listener();
}

function withIncident(entry: PressureEntry, pressure: MachineMemoryPressure | null, failed: boolean): MemoryPressureView {
  const incident = entry.hiddenIncident;
  if (incident && pressure) {
    if (pressure.level !== "ok") incident.healthySince = null;
    else if (incident.healthySince === null) incident.healthySince = Date.now();
    else if (Date.now() - incident.healthySince >= MEMORY_STRESS_QUIET_MS) entry.hiddenIncident = null;
  }
  return { pressure, failed, hidden: entry.hiddenIncident !== null };
}

function readPressure(key: string, entry: PressureEntry): void {
  const api = typeof window === "undefined" ? undefined : window.ade?.machineStats;
  // A window whose bridge has no memory reads (an older preload) shows "Not available".
  const getMemoryPressure = api?.getMemoryPressure;
  if (typeof getMemoryPressure !== "function") {
    entry.at = Date.now();
    setView(entry, { ...entry.view, pressure: null, failed: false });
    return;
  }
  const request = ++entry.request;
  const stamp = accountReadStamp();
  entry.at = Date.now();
  const pin = entry.pin;
  void Promise.resolve()
    .then(() => getMemoryPressure(pin))
    .then(
      (pressure) => {
        if (request !== entry.request || !isReadStillOwned(pressureCopyKey(key), stamp)) return;
        setView(entry, withIncident(entry, pressure ?? null, false));
      },
      () => {
        if (request !== entry.request || !isReadStillOwned(pressureCopyKey(key), stamp)) return;
        // Keep the last answer on screen; say the read failed.
        setView(entry, { ...entry.view, failed: true });
      },
    );
}

function ensureVisibilityListener(): void {
  if (visibilityListening || typeof document === "undefined") return;
  visibilityListening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    for (const [key, entry] of pressureEntries) {
      if (entry.listeners.size > 0 && Date.now() - entry.at >= PRESSURE_STALE_MS) readPressure(key, entry);
    }
  });
}

function pressureEntry(key: string, pin: OpenProjectBinding | null): PressureEntry {
  let entry = pressureEntries.get(key);
  if (!entry) {
    entry = { pin, view: EMPTY_VIEW, at: 0, listeners: new Set(), timer: null, request: 0, hiddenIncident: null };
    pressureEntries.set(key, entry);
  }
  // The newest pin for the same key (same machine and copy) is the one to call.
  entry.pin = pin;
  return entry;
}

function subscribePressure(key: string, pin: OpenProjectBinding | null, listener: () => void): () => void {
  const entry = pressureEntry(key, pin);
  entry.listeners.add(listener);
  if (entry.listeners.size === 1) {
    ensureVisibilityListener();
    const visible = typeof document === "undefined" || document.visibilityState === "visible";
    if (visible && Date.now() - entry.at >= PRESSURE_STALE_MS) readPressure(key, entry);
    entry.timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      readPressure(key, entry);
    }, PRESSURE_POLL_MS);
  }
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size === 0 && entry.timer) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
  };
}

/** The key one surface's pin reads under: the pin's, or the tab's own binding for the unpinned path. */
export function useMemoryPressureKey(pin: OpenProjectBinding | null): string {
  const tabKey = useAppStore((state) => state.projectBinding?.key ?? state.project?.rootPath ?? null);
  return cacheKey(pin, tabKey);
}

/**
 * One machine's memory stress, shared by every surface showing it. Effects
 * key on the pin's key, never the pin object. `enabled: false` reads nothing.
 */
export function useMachineMemoryPressure(
  pin: OpenProjectBinding | null,
  enabled = true,
): MemoryPressureView & { key: string; refresh: () => void; hide: () => void; showAgain: () => void } {
  const key = useMemoryPressureKey(pin);
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const subscribe = useCallback(
    (listener: () => void) => (enabled ? subscribePressure(key, pinRef.current, listener) : () => {}),
    [enabled, key],
  );
  const view = useSyncExternalStore(
    subscribe,
    () => (enabled ? pressureEntries.get(key)?.view ?? EMPTY_VIEW : EMPTY_VIEW),
    () => EMPTY_VIEW,
  );
  return useMemo(() => ({
    ...view,
    key,
    refresh: () => readPressure(key, pressureEntry(key, pinRef.current)),
    hide: () => hideMemoryStress(key),
    showAgain: () => showMemoryStressAgain(key),
  }), [view, key]);
}

/** Hides the badge until the machine has been healthy for {@link MEMORY_STRESS_QUIET_MS}. */
export function hideMemoryStress(key: string): void {
  const entry = pressureEntries.get(key);
  if (!entry) return;
  entry.hiddenIncident = { healthySince: entry.view.pressure?.level === "ok" ? Date.now() : null };
  setView(entry, { ...entry.view, hidden: true });
}

export function showMemoryStressAgain(key: string): void {
  const entry = pressureEntries.get(key);
  if (!entry) return;
  entry.hiddenIncident = null;
  setView(entry, { ...entry.view, hidden: false });
}

/** A fresh answer from elsewhere (a Close's `memoryAfter`) shown at once. */
export function noteMemoryPressure(key: string, pressure: MachineMemoryPressure | null): void {
  const entry = pressureEntries.get(key);
  if (!entry || !pressure) return;
  entry.request += 1;
  entry.at = Date.now();
  setView(entry, withIncident(entry, pressure, false));
}

/** The biggest memory users on a machine; read fresh each time a list opens. Throws when it cannot be read. */
export async function readMemoryHogs(pin: OpenProjectBinding | null, limit = 6): Promise<MachineMemoryHogs> {
  const api = typeof window === "undefined" ? undefined : window.ade?.machineStats;
  if (typeof api?.listMemoryHogs !== "function") throw new Error("This window can't read the machine's processes.");
  return await api.listMemoryHogs({ limit }, pin);
}

/** Closes one app on a machine. Callers confirm with the person first. */
export async function stopMachineProcessGroup(
  pin: OpenProjectBinding | null,
  args: StopProcessGroupArgs,
): Promise<StopProcessGroupResult> {
  const api = typeof window === "undefined" ? undefined : window.ade?.machineStats;
  if (typeof api?.stopProcessGroup !== "function") throw new Error("This window can't close apps on that machine.");
  return await api.stopProcessGroup(args, pin);
}

