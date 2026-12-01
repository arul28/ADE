import { create } from "zustand";
import type { LaneSummary, OpenProjectBinding } from "../../shared/types";
import type { CrossMachineMachineLanes } from "./appStore";
import { accountScope, accountScopedCopy, onAccountScope } from "./accountScopedStorage";
import { isWebClientMode } from "../lib/webClientMode";
import { formatUpdatedAgo } from "../lib/format";
import { setBounded } from "../../shared/boundedMap";
import { machineIdOfSlot, THIS_MACHINE_ID } from "../../shared/machineIdentity";
import type { CrossMachineLaneScope } from "./crossMachineLanes";

/**
 * What the cross-machine union (`crossMachineLanes.ts`) remembers of other
 * machines' lanes, so a list can be shown before those machines answer again.
 *
 * Two copies, both keyed by repository (`repo:<normalized origin>`): a
 * repository with no proven origin is never remembered (fail closed, the same
 * rule as `retainedSlots`).
 *
 * - **In memory**, the whole slices (lanes, sessions, PRs) of each repository
 *   this window has shown. A project switch back fills the union from them.
 * - **Saved** for the next launch, per account (`accountScopedCopy`: the copy
 *   names its account and is read back only for that account; ADE Web keeps
 *   none). Lane lists only: no PRs, no sessions, no issue descriptions or
 *   bodies, presence dropped. Written only when a machine's lane list changed.
 *
 * Neither copy carries reachability. A slice filled from them starts offline,
 * and only the live connection snapshot brings it back (`applyReachability`).
 * Until its machine's lanes are read again it is "not confirmed"
 * (`useCrossMachineFreshness`), which the lists show quietly.
 *
 * A sign-out or another account drops both copies (and the union's slices,
 * see `crossMachineLanes.ts`).
 */

const STORAGE_KEY = "ade.crossMachineLanes.v1";
/** Repositories kept in the saved copy, newest first. */
const MAX_SAVED_REPOS = 12;
/** Lanes kept per machine in the saved copy. */
const MAX_SAVED_LANES_PER_MACHINE = 200;
/** The saved copy's whole JSON, at most (about 1 MB of UTF-16 in localStorage). */
const MAX_SAVED_CHARS = 500_000;
/** A saved machine list older than this is not shown. */
const SAVED_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Lane changes are written together, once the union's refill settles. */
const SAVE_DEBOUNCE_MS = 1_000;
/** Repositories kept in memory. */
const MAX_MEMORY_REPOS = 12;

type SavedMachine = {
  machineId: string;
  machineName: string;
  targetId: string | null;
  projectId: string | null;
  binding: OpenProjectBinding | null;
  computerGone?: boolean;
  lanes: LaneSummary[];
  lanesSyncedAtMs: number | null;
};

type SavedRepo = { savedAt: number; machines: SavedMachine[] };

const EMPTY_IDS: readonly string[] = [];

type FreshnessState = {
  /** Slices filled from a kept copy, and when: unconfirmed until their lanes are read again. */
  restoredAtByMachineId: Readonly<Record<string, number>>;
  /** Machines that dropped and are being redialed: still listed, not live. */
  reconnectingMachineIds: readonly string[];
};

const useCrossMachineFreshnessStore = create<FreshnessState>(() => ({
  restoredAtByMachineId: {},
  reconnectingMachineIds: EMPTY_IDS,
}));

const memoryByRepo = new Map<string, Map<string, CrossMachineMachineLanes>>();
let savedByRepo = new Map<string, SavedRepo>();
/** The lane list of each machine as last saved, by repo then machine: a save runs only when one changed. */
const savedLaneRefs = new Map<string, Map<string, LaneSummary[]>>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const restoreListeners = new Set<() => void>();
const forgetListeners = new Set<() => void>();
/**
 * The saved copy came back while no surface listed other machines (the union
 * was detached) or before the union had a scope: the next attach seeds from it.
 */
let savedSeedPending = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A saved lane, or null when it is not lane-shaped (an older build's copy, or a damaged one). */
function decodeSavedLane(value: unknown): LaneSummary | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id.trim()) return null;
  if (typeof value.name !== "string" || typeof value.branchRef !== "string") return null;
  if (typeof value.laneType !== "string") return null;
  const status = value.status;
  if (!isRecord(status) || typeof status.ahead !== "number" || typeof status.behind !== "number") return null;
  return value as unknown as LaneSummary;
}

function decodeSavedBinding(value: unknown): OpenProjectBinding | null {
  if (!isRecord(value) || typeof value.key !== "string" || !value.key.trim()) return null;
  if (value.kind !== "remote" && value.kind !== "local") return null;
  return value as unknown as OpenProjectBinding;
}

function decodeSaved(value: unknown): Map<string, SavedRepo> {
  const out = new Map<string, SavedRepo>();
  if (!isRecord(value) || value.v !== 1 || !isRecord(value.repos)) return out;
  const nowMs = Date.now();
  for (const [repoKey, repo] of Object.entries(value.repos)) {
    if (!repoKey.startsWith("repo:") || !isRecord(repo) || typeof repo.savedAt !== "number") continue;
    if (nowMs - repo.savedAt > SAVED_MAX_AGE_MS || !Array.isArray(repo.machines)) continue;
    const machines: SavedMachine[] = [];
    for (const machine of repo.machines) {
      if (!isRecord(machine) || typeof machine.machineId !== "string" || !machine.machineId.trim()) continue;
      const lanes = Array.isArray(machine.lanes)
        ? machine.lanes.map(decodeSavedLane).filter((lane): lane is LaneSummary => lane != null)
        : [];
      if (lanes.length === 0) continue;
      machines.push({
        machineId: machine.machineId,
        machineName: typeof machine.machineName === "string" && machine.machineName.trim() ? machine.machineName : machine.machineId,
        targetId: typeof machine.targetId === "string" ? machine.targetId : null,
        projectId: typeof machine.projectId === "string" ? machine.projectId : null,
        binding: decodeSavedBinding(machine.binding),
        ...(machine.computerGone === true ? { computerGone: true } : {}),
        lanes,
        lanesSyncedAtMs: typeof machine.lanesSyncedAtMs === "number" ? machine.lanesSyncedAtMs : null,
      });
    }
    if (machines.length > 0) out.set(repoKey, { savedAt: repo.savedAt, machines });
  }
  return out;
}

const saved = accountScopedCopy({
  key: STORAGE_KEY,
  restore: (value) => {
    const restored = decodeSaved(value);
    // A list this window read since launch is newer than the saved one.
    for (const [repoKey, repo] of restored) {
      if (!savedByRepo.has(repoKey)) savedByRepo.set(repoKey, repo);
    }
    for (const listener of restoreListeners) listener();
  },
  forget: () => {
    forgetKeptSlices();
  },
});

/** Drops every kept slice, in memory and saved (a sign-out or another account). */
export function forgetKeptSlices(): void {
  saveWaitsForAccount = false;
  savedSeedPending = false;
  memoryByRepo.clear();
  savedByRepo = new Map();
  savedLaneRefs.clear();
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  useCrossMachineFreshnessStore.setState({ restoredAtByMachineId: {}, reconnectingMachineIds: EMPTY_IDS });
  for (const listener of forgetListeners) listener();
}


/** An issue as the saved copy keeps it: what a row shows, without its text. */
function stripIssue<T>(issue: T): T {
  if (!isRecord(issue)) return issue;
  const { description: _description, body: _body, ...rest } = issue as Record<string, unknown>;
  return rest as T;
}

function stripIssueLinks<T extends { issue: unknown }>(links: T[] | undefined): T[] | undefined {
  return links?.map((link) => ({ ...link, issue: stripIssue(link.issue) }));
}

/** A lane as the saved copy keeps it. */
function savedLane(lane: LaneSummary): LaneSummary {
  return {
    ...lane,
    ...(lane.linearIssue ? { linearIssue: stripIssue(lane.linearIssue) } : {}),
    ...(lane.linearIssueLinks ? { linearIssueLinks: stripIssueLinks(lane.linearIssueLinks) } : {}),
    ...(lane.githubIssueLinks ? { githubIssueLinks: stripIssueLinks(lane.githubIssueLinks) } : {}),
    ...(lane.jiraIssueLinks ? { jiraIssueLinks: stripIssueLinks(lane.jiraIssueLinks) } : {}),
    // Who has the lane open is a live fact, not a last-known one.
    devicesOpen: [],
  };
}

/** A save that came due before the account was known: written once it is (`onAccountScope`). */
let saveWaitsForAccount = false;

onAccountScope((_next, previous) => {
  // A sign-out or another account: the in-memory slices of the last one go
  // too (the saved copy is dropped by `accountScopedCopy` itself).
  if (previous !== undefined) {
    forgetKeptSlices();
    return;
  }
  // The account is known: the saved copy has been read back by now (copies
  // settle before this runs), so a save that waited is written over it.
  if (!saveWaitsForAccount) return;
  saveWaitsForAccount = false;
  writeSaved();
});

function writeSaved(): void {
  saveTimer = null;
  // Until the account is known, a save would stand in for that account's
  // saved copy and keep it from being read back: it waits for the answer.
  if (accountScope() === undefined) {
    saveWaitsForAccount = true;
    return;
  }
  const repos = [...savedByRepo.entries()].sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, MAX_SAVED_REPOS);
  let payload = { v: 1, repos: Object.fromEntries(repos) };
  let json = JSON.stringify(payload);
  // Over the bound: the oldest repositories go first.
  while (json.length > MAX_SAVED_CHARS && repos.length > 1) {
    repos.pop();
    payload = { v: 1, repos: Object.fromEntries(repos) };
    json = JSON.stringify(payload);
  }
  if (json.length > MAX_SAVED_CHARS) {
    saved.clear();
    return;
  }
  // A full or blocked storage costs only the copy (`accountScopedCopy` swallows it).
  saved.save(payload);
}

/**
 * Notes the union's slices for a repository. Called on every change of the
 * union's slices while it shows that repository; the saved copy is rewritten
 * only when some machine's lane list changed (lanes keep their object while
 * they are equal, `reconcileRowsById`).
 *
 * `savable` says which slices are other machines' (this computer's own
 * checkouts are not saved: the tab reads them from this disk).
 */
export function rememberRepoSlices(
  repoKey: string,
  slices: readonly CrossMachineMachineLanes[],
  savable: (slice: CrossMachineMachineLanes) => boolean,
): void {
  const memory = new Map<string, CrossMachineMachineLanes>();
  for (const slice of slices) memory.set(slice.machineId, slice);
  setBounded(memoryByRepo, repoKey, memory, MAX_MEMORY_REPOS);

  // ADE Web keeps no saved copy.
  if (isWebClientMode()) return;
  const toSave = slices.filter((slice) => slice.lanes.length > 0 && savable(slice));
  const refs = savedLaneRefs.get(repoKey);
  // Nothing to save and nothing saved this session: an empty union (a scope
  // that has not read yet) must not overwrite the saved copy.
  if (!refs && toSave.length === 0) return;
  const changed = !refs
    || refs.size !== toSave.length
    || toSave.some((slice) => refs.get(slice.machineId) !== slice.lanes);
  if (!changed) return;
  savedLaneRefs.set(repoKey, new Map(toSave.map((slice) => [slice.machineId, slice.lanes] as const)));
  if (toSave.length === 0) savedByRepo.delete(repoKey);
  else {
    savedByRepo.set(repoKey, {
      savedAt: Date.now(),
      machines: toSave.map((slice) => ({
        machineId: slice.machineId,
        machineName: slice.machineName,
        targetId: slice.targetId,
        projectId: slice.projectId,
        binding: slice.binding ?? null,
        ...(slice.computerGone ? { computerGone: true } : {}),
        lanes: slice.lanes.slice(0, MAX_SAVED_LANES_PER_MACHINE).map(savedLane),
        lanesSyncedAtMs: sliceUpdatedAtMs(slice),
      })),
    });
  }
  // One write per settled change: a refill merges each machine in turn.
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(writeSaved, SAVE_DEBOUNCE_MS);
}

/**
 * The last-known slices of a repository: this window's own (whole) when it
 * has shown the repository, else the saved lane lists (lanes only). Empty for
 * an unknown repository.
 */
function keptRepoSlices(
  repoKey: string | null,
  options: { savedOnly?: boolean } = {},
): CrossMachineMachineLanes[] {
  if (!repoKey) return [];
  const memory = options.savedOnly ? undefined : memoryByRepo.get(repoKey);
  if (memory && memory.size > 0) return [...memory.values()];
  const repo = savedByRepo.get(repoKey);
  if (!repo || Date.now() - repo.savedAt > SAVED_MAX_AGE_MS) return [];
  return repo.machines.map((machine) => ({
    machineId: machine.machineId,
    machineName: machine.machineName,
    targetId: machine.targetId,
    projectId: machine.projectId,
    binding: machine.binding,
    online: false,
    ...(machine.computerGone ? { computerGone: true } : {}),
    lanes: machine.lanes,
    sessions: [],
    prs: [],
    lastSyncedAtMs: machine.lanesSyncedAtMs,
    lanesSyncedAtMs: machine.lanesSyncedAtMs,
    error: null,
    failedReads: 0,
  }));
}

/** Runs when the saved copy for the signed-in account has been read back. */
export function onKeptSlicesRestored(listener: () => void): () => void {
  restoreListeners.add(listener);
  return () => restoreListeners.delete(listener);
}

/** Runs when the account signs out or changes: every kept slice is gone. */
export function onKeptSlicesForgotten(listener: () => void): () => void {
  forgetListeners.add(listener);
  return () => forgetListeners.delete(listener);
}

/* ---- Freshness of the union's slices ---- */

export function markSlicesRestored(machineIds: readonly string[], atMs: number = Date.now()): void {
  if (machineIds.length === 0) return;
  useCrossMachineFreshnessStore.setState((state) => {
    const next = { ...state.restoredAtByMachineId };
    for (const machineId of machineIds) next[machineId] = atMs;
    return { restoredAtByMachineId: next };
  });
}

/** A new scope: the marks of the last one go (its slices are not on screen any more). */
export function resetSliceFreshness(): void {
  const state = useCrossMachineFreshnessStore.getState();
  if (Object.keys(state.restoredAtByMachineId).length === 0 && state.reconnectingMachineIds.length === 0) return;
  useCrossMachineFreshnessStore.setState({ restoredAtByMachineId: {}, reconnectingMachineIds: EMPTY_IDS });
}

export function setReconnectingMachineIds(machineIds: readonly string[]): void {
  const sorted = [...machineIds].sort();
  const current = useCrossMachineFreshnessStore.getState().reconnectingMachineIds;
  if (current.length === sorted.length && current.every((id, index) => id === sorted[index])) return;
  useCrossMachineFreshnessStore.setState({ reconnectingMachineIds: sorted.length ? sorted : EMPTY_IDS });
}

type CrossMachineFreshness = {
  restoredAtByMachineId: Readonly<Record<string, number>>;
  reconnectingMachineIds: readonly string[];
};

/** When a machine's slice was last filled from a kept copy, or null. For the store's own publish rule. */
export function sliceRestoredAt(machineId: string): number | null {
  return useCrossMachineFreshnessStore.getState().restoredAtByMachineId[machineId] ?? null;
}

/** The union's freshness marks, for a list that shows other machines' rows. */
export function useCrossMachineFreshness(): CrossMachineFreshness {
  const restoredAtByMachineId = useCrossMachineFreshnessStore((state) => state.restoredAtByMachineId);
  const reconnectingMachineIds = useCrossMachineFreshnessStore((state) => state.reconnectingMachineIds);
  return { restoredAtByMachineId, reconnectingMachineIds };
}

/**
 * Whether a slice shows data that has not been confirmed: it was filled from a
 * kept copy and its lanes were not read since, or its machine is redialing.
 */
export function sliceUnconfirmed(
  slice: Pick<CrossMachineMachineLanes, "machineId" | "lanesSyncedAtMs">,
  freshness: CrossMachineFreshness,
): boolean {
  if (freshness.reconnectingMachineIds.includes(slice.machineId)) return true;
  const restoredAt = freshness.restoredAtByMachineId[slice.machineId];
  return restoredAt != null && (slice.lanesSyncedAtMs ?? 0) < restoredAt;
}

/* ---- What the lists say about a slice that is not current ---- */

/**
 * When a slice's list was last read: its lane read, else any read of it. One
 * order everywhere, so a banner and a row note never show two ages.
 */
export function sliceUpdatedAtMs(slice: Pick<CrossMachineMachineLanes, "lanesSyncedAtMs" | "lastSyncedAtMs"> | null | undefined): number | null {
  return slice?.lanesSyncedAtMs ?? slice?.lastSyncedAtMs ?? null;
}

/**
 * The one visible line of a machine being redialled, on its first row:
 * "Reconnecting… · updated 3 min ago", with what the rows are as its hover.
 * `noun`: what the rows are ("lanes", "chats"). Worked out when rendered.
 */
export function reconnectingRowNote(
  machineName: string,
  updatedAtMs: number | null,
  noun: string,
): { label: string; title: string } {
  return {
    label: `Reconnecting… · ${formatUpdatedAgo(updatedAtMs, Date.now(), { inline: true })}`,
    // Nothing waits: an action pressed now fails with "Can't reach …".
    title: `Reconnecting to ${machineName}. These are the ${noun} it last sent. Actions work again when it is back.`,
  };
}

/**
 * The first row of each machine in a list, in the order shown, for a note that
 * is said once per machine. `machineOf` names a row's machine (null: none).
 */
export function firstRowPerMachine<Row>(
  rows: Iterable<Row>,
  machineOf: (row: Row) => string | null,
  wanted: (machineId: string) => boolean,
): Map<string, Row> {
  const firstByMachine = new Map<string, Row>();
  for (const row of rows) {
    const machineId = machineOf(row);
    if (!machineId || firstByMachine.has(machineId) || !wanted(machineId)) continue;
    firstByMachine.set(machineId, row);
  }
  return firstByMachine;
}

/* ---- Seeding a scope's union from what is kept ---- */

/**
 * Whether a kept slice belongs in this scope's union. Never the tab's own copy
 * (the tab lists those lanes itself), and this computer's slots only where the
 * scope reads them: its main slot while the tab is on another machine. Its
 * other checkouts are never seeded: they are read from this disk.
 */
function keptSliceFitsScope(slice: CrossMachineMachineLanes, scope: CrossMachineLaneScope): boolean {
  if (machineIdOfSlot(slice.machineId) === THIS_MACHINE_ID) {
    if (slice.machineId === THIS_MACHINE_ID) return Boolean(scope.boundTargetId && scope.thisMachineBinding);
    // This computer's other checkouts are read from this disk right after the
    // switch; seeding their kept rows re-rendered every mounted Work page in
    // the switch's own commit (about +1 s with 1,000 chats per checkout).
    return false;
  }
  if (scope.boundTargetId && slice.machineId === scope.boundTargetId) return false;
  if (scope.tabBinding && slice.binding?.key === scope.tabBinding.key) return false;
  return true;
}

/** The kept slices a scope's union starts from (see `keptRepoSlices`, `keptSliceFitsScope`). */
export function keptSeedForScope(
  repoKey: string | null,
  scope: CrossMachineLaneScope,
  options: { savedOnly?: boolean } = {},
): CrossMachineMachineLanes[] {
  return keptRepoSlices(repoKey, options).filter((slice) => keptSliceFitsScope(slice, scope));
}

export function noteSavedSeedPending(): void {
  savedSeedPending = true;
}

/** Whether a seed from the saved copy is still owed; clears it. */
export function takeSavedSeedPending(): boolean {
  const pending = savedSeedPending;
  savedSeedPending = false;
  return pending;
}
