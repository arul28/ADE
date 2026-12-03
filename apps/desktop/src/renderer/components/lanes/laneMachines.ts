/**
 * Machine options for lane creation.
 *
 * A lane owns its machine: `lanes.worktree_path` is an absolute path on exactly
 * one machine, and chats inherit their machine through `laneId`. Lane creation
 * is therefore the only place a machine is chosen, and this module derives the
 * list of choices.
 *
 * Everything here is a pure derivation over the remote-runtime connection
 * snapshot the renderer already receives — no polling, no IPC round trip. When
 * a machine doesn't report free-disk headroom we render the row without a size
 * rather than fetching one.
 *
 * Naming rule: machines are named absolutely ("This computer", "MacBook Pro (97)").
 * The word "remote" is never user-visible here — inside the create-lane dialog
 * it already means the git base-branch source ("Use fetched upstream").
 */

import { sameRepositoryNow } from "../../state/accountProjectListStore";
import {
  normalizeGitRemoteIdentity,
  pickLiveCheckout,
  type RegisteredCheckoutRank,
} from "../../../shared/crossMachineHandoff";
import { remoteProjectBindingKey } from "../../../shared/projectIdentity";
import type {
  OpenProjectBinding,
  RecentProjectSummary,
  RemoteRuntimeConnectionStatus,
} from "../../../shared/types";
import type { MachinePlacementPreference, MachineStats } from "../../../shared/types/machineStats";

// Machine identity is shared, not per-module: five copies of these constants
// with two different id values is what made the divergence guard able to warn
// that This computer diverged from itself. Re-exported here for existing callers.
import { machineIdOfSlot, THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import {
  adeCloudCloudComputersNow,
  adeCloudLaneComputerForMachine,
  adeCloudMachineLabel,
  isAdeCloudComputer,
  type AdeCloudIndexState,
  type AdeCloudLaneComputer,
  type AdeCloudMachineRef,
} from "../../state/adeCloudLaneIndex";
import { isAdeCloudTargetId } from "../../../shared/adeCloud/binding";
export { THIS_MACHINE_ID, THIS_MACHINE_NAME };

/**
 * One of the account's ADE Cloud computers: a lane's own (one lane per
 * computer), or one made without a lane (a CTO's home). It is never a place
 * for a NEW lane: pickers that make a lane drop it (only the single "ADE
 * Cloud" entry, a new computer, shows there) and Auto never picks it. Pickers
 * that open an existing lane or its chat keep it. The "ADE Cloud" entry itself
 * (`ADE_CLOUD_MACHINE_ID`) is not one: it is where a new lane goes.
 *
 * `computers` defaults to the last read of the account's lane computers.
 */
export function isAdeCloudLaneComputer(
  machine: AdeCloudMachineRef,
  computers?: readonly AdeCloudLaneComputer[],
): boolean {
  const keySlot = machine.machineKey?.trim() ? machineIdOfSlot(machine.machineKey.trim()) : null;
  const targetSlot = machine.targetId?.trim() ? machineIdOfSlot(machine.targetId.trim()) : null;
  if (isAdeCloudTargetId(keySlot) || isAdeCloudTargetId(targetSlot)) return false;
  if (adeCloudLaneComputerForMachine(machine, computers) != null) return true;
  return isAdeCloudComputer(machine, computers ? { computers, cloudComputers: adeCloudCloudComputersNow() } : undefined);
}

/** The machines a NEW lane may go on: every one but a lane's own ADE Cloud computer. */
export function withoutAdeCloudLaneComputers<T extends AdeCloudMachineRef>(
  machines: readonly T[],
  computers?: readonly AdeCloudLaneComputer[],
): T[] {
  return machines.filter((machine) => !isAdeCloudLaneComputer(machine, computers));
}

/**
 * Free-disk headroom below which a machine row reads as a warning. Matches the
 * `warningBytes` threshold the main-process disk-pressure monitor uses.
 */
export const LANE_MACHINE_LOW_DISK_BYTES = 12 * 1024 ** 3;

/**
 * Whether a machine holds a checkout of the repo lanes are being created for.
 * `unknown` means we could not prove it either way from in-memory state; such
 * machines stay selectable because absence of proof is not proof of absence.
 */
export type LaneMachineRepoMatch = "matched" | "missing" | "unknown";

export type LaneMachineProjectRef = {
  /** Project id on the owning machine; null for local projects. */
  projectId: string | null;
  rootPath: string;
  displayName: string;
  /**
   * How this checkout was tied to the current repo. `"origin"` is proof (a
   * matching account project id, or a matching git origin); `"name"` is a
   * guess from the folder name and must not, on its own, drive an action that
   * rebinds the app to this project.
   */
  matchedBy: "origin" | "name";
};

export type LaneMachineOption = {
  /** `THIS_MACHINE_ID`, or the remote-runtime target id. */
  id: string;
  /** Absolute machine name, e.g. "This computer" or "MacBook Pro (97)". */
  name: string;
  /** Remote-runtime target id; null for the machine ADE runs on. */
  targetId: string | null;
  hostname: string | null;
  /** Remote transport; legacy target records default to SSH. */
  transport?: "ssh" | "paired";
  /** ADE version reported by the machine, when known. */
  version: string | null;
  /** Free disk headroom, when the snapshot already carries it. Never fetched. */
  freeBytes: number | null;
  /**
   * Lanes already running on this machine, when the caller already has them.
   * Null means "not counted": it adds no load in the placement comparison and
   * is never read as proof the machine is idle.
   */
  activeLaneCount: number | null;
  repoMatch: LaneMachineRepoMatch;
  /** The machine's checkout of this repo, when we could resolve it. */
  project: LaneMachineProjectRef | null;
  /** True for the machine the active project is currently bound to. */
  isBound: boolean;
  /**
   * Account machine key (the tile colour key): the paired machine's key, or
   * the target id for an SSH target; null for This computer until the caller
   * knows it. Preferences are filed under it.
   */
  machineKey?: string | null;
  /** Its load and capabilities (`machine_stats.get`), once read; null when it could not answer. */
  stats?: MachineStats | null;
  /** How often new work should go here. Missing reads as Normal. */
  preference?: MachinePlacementPreference;
  /**
   * The tab's machine dropped and ADE is dialing it again. It stays the
   * draft's machine meanwhile; a send waits for it or comes back not sent.
   */
  reconnecting?: boolean;
};

export type LaneMachineDerivationInput = {
  /** Connections from the remote-runtime snapshot; only `connected` are listed. */
  connections: readonly RemoteRuntimeConnectionStatus[];
  /** Target id of the machine the active project is bound to; null = this computer. */
  boundTargetId: string | null;
  /** The bound machine's checkout of this repo, from the active project binding. */
  boundProject?: LaneMachineProjectRef | null;
  /** `origin` URL of the repo lanes are created for, when known. */
  repoOriginUrl?: string | null;
  /**
   * The account project (`ap_…`) of the repo, when the tab's machine reports
   * one. A machine joins when its project row has the same id OR the same
   * origin; the id never removes an origin join.
   */
  repoAccountProjectId?: string | null;
  /** Repo folder name — the fallback identity when no origin URL is known. */
  repoDisplayName?: string | null;
  /** Local project roots already open in this window (in-memory state only). */
  localProjectRoots?: readonly string[];
  /**
   * Known local projects, including unopened recents. Their git origins let a
   * remote-bound tab address the matching checkout on This computer without forcing
   * the user to open it once just to establish identity.
   */
  localProjects?: readonly RecentProjectSummary[];
  /** Free disk headroom on this computer, when a caller already has it. */
  thisMachineFreeBytes?: number | null;
  /** This computer's account machine key, when known. */
  thisMachineKey?: string | null;
  /**
   * Lanes already in flight per machine id, when the caller has the
   * cross-machine lane union in hand. Optional: with no counts the placement
   * falls back to free-disk headroom alone, and never treats a missing count
   * as zero.
   */
  machineActiveLaneCounts?: Readonly<Record<string, number | null>> | null;
  /**
   * The account's ADE Cloud computers, as a React caller subscribes to them
   * (`useAdeCloudLaneComputers`); defaults to the last read. An ADE Cloud
   * computer reads "ADE Cloud", never its instance id.
   */
  cloudIndex?: Pick<AdeCloudIndexState, "computers" | "cloudComputers">;
};

/**
 * `normalizeGitRemoteIdentity` is a URL/regex parse; machine lists re-derive on
 * every snapshot tick, so results are cached by raw URL.
 */
const IDENTITY_CACHE_LIMIT = 256;
const identityCache = new Map<string, string | null>();

export function cachedGitRemoteIdentity(url: string | null | undefined): string | null {
  if (typeof url !== "string" || !url.trim()) return null;
  const cached = identityCache.get(url);
  if (cached !== undefined) return cached;
  const identity = normalizeGitRemoteIdentity(url);
  // Bounded cache: a renderer session sees a handful of origins, and clearing
  // wholesale keeps this a plain Map without LRU bookkeeping.
  if (identityCache.size >= IDENTITY_CACHE_LIMIT) identityCache.clear();
  identityCache.set(url, identity);
  return identity;
}

/** Test seam — the identity cache is module state. */
export function resetGitRemoteIdentityCache(): void {
  identityCache.clear();
}

const originByLocalRoot = new Map<string, string>();
const originByRemoteKey = new Map<string, string>();
let originMemoryVersion = 0;
const originMemoryListeners = new Set<() => void>();

/** Calls `listener` after the origin memory changes. Returns the unsubscribe. */
export function subscribeProjectOriginMemory(listener: () => void): () => void {
  originMemoryListeners.add(listener);
  return () => originMemoryListeners.delete(listener);
}

/** A number that moves each time the origin memory changes (a `useSyncExternalStore` snapshot). */
export function projectOriginMemoryVersion(): number {
  return originMemoryVersion;
}

/**
 * Recents and connection snapshots are the union's origin source. Local tab
 * bindings do not carry `gitOriginUrl`, so Work retain has to look here.
 *
 * `replace: true` is a complete snapshot (`listRecent` / `forgetRecent`):
 * omitted checkouts leave, and a blank origin deletes that key. Incremental
 * connection.projects merges: a proven origin is kept when a snapshot later
 * arrives blank, because a machine that has not reported origin yet is not
 * proof the checkout has none.
 */
export function rememberProjectOriginSummaries(
  projects: readonly Pick<RecentProjectSummary, "rootPath" | "kind" | "remote" | "gitOriginUrl">[],
  options?: { replace?: boolean },
): void {
  const before = originMemorySignature();
  if (options?.replace) {
    originByLocalRoot.clear();
    originByRemoteKey.clear();
  }
  try {
    rememberOrigins(projects, options);
  } finally {
    if (originMemorySignature() !== before) {
      originMemoryVersion += 1;
      for (const listener of originMemoryListeners) listener();
    }
  }
}

function originMemorySignature(): string {
  return JSON.stringify([[...originByLocalRoot], [...originByRemoteKey]]);
}

function rememberOrigins(
  projects: readonly Pick<RecentProjectSummary, "rootPath" | "kind" | "remote" | "gitOriginUrl">[],
  options?: { replace?: boolean },
): void {
  for (const project of projects) {
    const origin = (project.gitOriginUrl ?? project.remote?.gitOriginUrl ?? "").trim();
    const remote = project.kind === "remote" ? project.remote : undefined;
    if (remote) {
      const key = remoteProjectBindingKey(remote.targetId, remote.projectId);
      if (origin) originByRemoteKey.set(key, origin);
      else if (options?.replace) originByRemoteKey.delete(key);
      continue;
    }
    if (origin) originByLocalRoot.set(project.rootPath, origin);
    else if (options?.replace) originByLocalRoot.delete(project.rootPath);
  }
}

/** The origin the memory holds for a folder on this computer, or null. */
export function rememberedLocalOrigin(rootPath: string | null | undefined): string | null {
  return rootPath ? originByLocalRoot.get(rootPath) ?? null : null;
}

/** Origin stamped on the binding, else the recents/snapshot identity for that checkout. */
export function originUrlForBinding(
  binding: OpenProjectBinding | null | undefined,
): string | null {
  if (!binding) return null;
  const stamped = typeof binding.gitOriginUrl === "string" ? binding.gitOriginUrl.trim() : "";
  if (stamped) return stamped;
  if (binding.kind === "local") return originByLocalRoot.get(binding.rootPath) ?? null;
  return originByRemoteKey.get(binding.key) ?? null;
}

/** Test seam — origin memory is module state. */
export function resetProjectOriginMemory(): void {
  originByLocalRoot.clear();
  originByRemoteKey.clear();
}

function pathBaseName(rootPath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function sameRepoName(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Free-disk headroom as reported by the connection snapshot. Hosts that don't
 * report storage simply render without a size — we never fetch one, and this
 * lights up automatically once the transport carries it.
 */
type ConnectionStorageLike = { freeBytes?: number | null } | null | undefined;

function connectionFreeBytes(connection: RemoteRuntimeConnectionStatus): number | null {
  const storage = (connection as RemoteRuntimeConnectionStatus & { storage?: ConnectionStorageLike })
    .storage;
  const value = storage?.freeBytes;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function resolveProjectMatch(
  projects: ReadonlyArray<{
    projectId: string;
    rootPath: string;
    displayName: string;
    gitOriginUrl: string | null;
    accountProjectId?: string;
  } & RegisteredCheckoutRank>,
  repoIdentity: string | null,
  repoDisplayName: string | null,
  repoAccountProjectId: string | null = null,
): LaneMachineProjectRef | null {
  // Two checkouts are one repository when their account project ids are equal
  // OR their origins are equal. The id adds a join (a rename or transfer seen on
  // one machine only); it never removes the origin join, so machines signed in
  // to different accounts still join on the origin, as before. Both joins rank
  // as one set, so a deleted checkout that carries the id cannot hide a live
  // one that matches only on the origin.
  if (repoAccountProjectId || repoIdentity) {
    // Same rule as `--machine` calls from the CLI: the live checkout, not the
    // first registry entry, which is often a deleted temp copy of the repo.
    const joined = pickLiveCheckout(projects.filter((project) =>
      (!!repoAccountProjectId && project.accountProjectId === repoAccountProjectId)
      || (!!repoIdentity && sameRepositoryNow(cachedGitRemoteIdentity(project.gitOriginUrl), repoIdentity)),
    ));
    if (joined) {
      return {
        projectId: joined.projectId,
        rootPath: joined.rootPath,
        displayName: joined.displayName,
        matchedBy: "origin",
      };
    }
  }
  const byName = pickLiveCheckout(projects.filter((project) => {
    const nameMatches =
      sameRepoName(project.displayName, repoDisplayName)
      || sameRepoName(pathBaseName(project.rootPath), repoDisplayName);
    if (!nameMatches) return false;
    // A folder name is not an identity. When both sides have a known origin and
    // those origins disagree, matching names are proof the repos are DIFFERENT
    // — `~/src/api` for two unrelated `api` checkouts is common. Selecting such
    // a machine rebinds the whole app tab to the wrong repository, so a
    // contradicted candidate must never be offered as a match.
    const candidateIdentity = cachedGitRemoteIdentity(project.gitOriginUrl);
    if (repoIdentity && candidateIdentity && !sameRepositoryNow(candidateIdentity, repoIdentity)) return false;
    return true;
  }));
  if (!byName) return null;
  return {
    projectId: byName.projectId,
    rootPath: byName.rootPath,
    displayName: byName.displayName,
    // Records that identity was never proven — only the folder name lined up.
    // Callers that mutate global state on selection must not act on this alone.
    matchedBy: "name",
  };
}

/**
 * Every other checkout of the repository on one machine, beside `keepProjectId`
 * (the one already read for it). Only proven joins count (the account project
 * id or the git origin), and only folders that exist and that a person opened,
 * so a deleted temp copy or a folder something ran ADE in adds no rows.
 */
export function otherMatchedCheckouts(
  projects: ReadonlyArray<{
    projectId: string;
    rootPath: string;
    displayName: string;
    gitOriginUrl: string | null;
    accountProjectId?: string;
  } & RegisteredCheckoutRank>,
  repoIdentity: string | null,
  repoAccountProjectId: string | null,
  keepProjectId: string | null,
): Array<{ projectId: string; rootPath: string; displayName: string }> {
  if (!repoIdentity && !repoAccountProjectId) return [];
  return projects
    .filter((project) =>
      project.projectId !== keepProjectId
      && project.exists !== false
      && project.catalogVisibility !== "system"
      && (
        (!!repoAccountProjectId && project.accountProjectId === repoAccountProjectId)
        || (!!repoIdentity && sameRepositoryNow(cachedGitRemoteIdentity(project.gitOriginUrl), repoIdentity))
      ))
    .map((project) => ({ projectId: project.projectId, rootPath: project.rootPath, displayName: project.displayName }))
    .sort((a, b) => a.projectId.localeCompare(b.projectId));
}

function repoMatchFor(
  project: LaneMachineProjectRef | null,
  canProveAbsence: boolean,
): LaneMachineRepoMatch {
  // Only a matching git origin proves two checkouts are the same repository.
  // A folder-name hit is reported as `unknown` — it may well be right, but it
  // is not evidence, and callers that rebind the app on selection must be able
  // to tell the difference.
  if (project) return project.matchedBy === "origin" ? "matched" : "unknown";
  return canProveAbsence ? "missing" : "unknown";
}

/**
 * This computer. Its checkout can't be matched by git origin — local projects aren't
 * in the connection snapshot — so it matches on the repo folder name against
 * the project tabs already open in this window.
 */
function thisMachineOption(input: LaneMachineDerivationInput): LaneMachineOption {
  const isBound = input.boundTargetId === null;
  const repoIdentity = cachedGitRemoteIdentity(input.repoOriginUrl);
  const repoDisplayName = input.repoDisplayName ?? null;
  const localRoots = input.localProjectRoots ?? [];
  let project: LaneMachineProjectRef | null = isBound ? (input.boundProject ?? null) : null;
  if (!project && repoIdentity) {
    const matches = (input.localProjects ?? []).filter((candidate) =>
      candidate.kind !== "remote"
      && candidate.exists !== false
      && sameRepositoryNow(cachedGitRemoteIdentity(candidate.gitOriginUrl), repoIdentity));
    const matched = matches.find((candidate) => candidate.isMain) ?? matches[0];
    if (matched) {
      project = {
        projectId: null,
        rootPath: matched.rootPath,
        displayName: matched.displayName,
        matchedBy: "origin",
      };
    }
  }
  // Once the caller supplied an exact repository identity and a catalog of
  // local checkouts, that catalog is authoritative. Falling back to a
  // same-named open folder after it disproved the origin match can route a
  // launch into an unrelated repository.
  const hasAuthoritativeOriginCatalog = Boolean(
    repoIdentity && input.localProjects !== undefined,
  );
  if (!project && !hasAuthoritativeOriginCatalog) {
    const matchedRoot = localRoots.find((rootPath) =>
      sameRepoName(pathBaseName(rootPath), repoDisplayName),
    );
    if (matchedRoot) {
      project = {
        projectId: null,
        rootPath: matchedRoot,
        displayName: pathBaseName(matchedRoot),
        matchedBy: "name",
      };
    }
  }
  // We can only claim the repo is absent from this computer when we know what we're
  // looking for and have the local project list to look in.
  const canProveAbsence = !isBound && (
    repoIdentity
      ? input.localProjects !== undefined
      : !!repoDisplayName && localRoots.length > 0
  );
  const freeBytes = input.thisMachineFreeBytes;
  return {
    id: THIS_MACHINE_ID,
    name: THIS_MACHINE_NAME,
    targetId: null,
    hostname: null,
    version: null,
    freeBytes:
      typeof freeBytes === "number" && Number.isFinite(freeBytes) && freeBytes >= 0
        ? freeBytes
        : null,
    activeLaneCount: activeLaneCountFor(input, THIS_MACHINE_ID),
    repoMatch: isBound ? "matched" : repoMatchFor(project, canProveAbsence),
    project,
    isBound,
    machineKey: input.thisMachineKey?.trim() || null,
  };
}

/** A count the caller supplied for a machine id, or null when uncounted. */
function activeLaneCountFor(input: LaneMachineDerivationInput, machineId: string): number | null {
  const counts = input.machineActiveLaneCounts;
  if (!counts) return null;
  const value = counts[machineId];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Connected machines a lane can be created on, this computer first. Machines that
 * are pairing, erroring, or idle are omitted entirely — you can only create a
 * lane on a machine ADE is talking to right now.
 */
export function deriveLaneMachineOptions(
  input: LaneMachineDerivationInput,
): LaneMachineOption[] {
  const repoIdentity = cachedGitRemoteIdentity(input.repoOriginUrl);
  const repoDisplayName = input.repoDisplayName ?? null;
  const options: LaneMachineOption[] = [thisMachineOption(input)];

  for (const connection of input.connections) {
    if (connection.state !== "connected") continue;
    const isBound = input.boundTargetId === connection.target.id;
    const matched = resolveProjectMatch(
      connection.projects ?? [],
      repoIdentity,
      repoDisplayName,
      input.repoAccountProjectId?.trim() || null,
    );
    const project = isBound ? (input.boundProject ?? matched) : matched;
    const hostname = connection.target.hostname ?? null;
    const machineKey = connection.target.pairedMachine?.machineKey?.trim() || connection.target.id;
    options.push({
      id: connection.target.id,
      name: adeCloudMachineLabel({ hostname, machineKey, targetId: connection.target.id }, input.cloudIndex) ?? connection.target.name,
      targetId: connection.target.id,
      hostname: connection.target.hostname ?? null,
      transport: connection.target.transport ?? "ssh",
      version: connection.version ?? null,
      freeBytes: connectionFreeBytes(connection),
      activeLaneCount: activeLaneCountFor(input, connection.target.id),
      repoMatch: isBound
        ? "matched"
        : repoMatchFor(project, !!repoIdentity || !!repoDisplayName),
      project,
      isBound,
      machineKey: connection.target.pairedMachine?.machineKey?.trim() || connection.target.id,
    });
  }

  return options;
}

/** The machine a freshly opened create-lane dialog should start on. */
export function defaultLaneMachineId(options: readonly LaneMachineOption[]): string {
  return (options.find((option) => option.isBound) ?? options[0])?.id ?? THIS_MACHINE_ID;
}

/**
 * The machine a load-balanced new lane (or chat) should land on.
 *
 * Machines are classified, never the work: each one gets a headroom score
 * from what its own brain reports (`machine_stats.get`) — idle CPU, available
 * memory, a little for more cores, less for builds running there, much less
 * on battery or for a laptop ADE does not keep awake — scaled by its
 * placement preference (Prefer ×1.5, Normal ×1, Less often ×0.5). A machine
 * without stats scores as moderately busy, so a machine that proved it is
 * idle beats one that did not answer, and one that proved it is busy loses.
 *
 * Order of judgement: healthy disk beats a disk below the warning threshold;
 * a clearly higher score wins; then fewer running lanes, more free disk, and
 * the machine the tab is already bound to, so balance never moves work for
 * nothing.
 *
 * "Manual only" machines are never picked, whatever their stats say or
 * whether they answered at all. With fewer than two machines able to host the
 * repo there is nothing to balance.
 */
function chooseLaneMachineByLoad(options: readonly LaneMachineOption[]): string | null {
  const eligible = options.filter(canAutoPlaceOnMachine);
  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0]!.id;
  return [...eligible].sort(compareLaneMachineLoad)[0]?.id ?? null;
}

/**
 * The machine an "Auto — least loaded" choice would pick, or null when fewer
 * than two machines can host this repo (nothing to balance) or every one that
 * can is Manual only.
 */
export function autoLaneMachine(options: readonly LaneMachineOption[]): LaneMachineOption | null {
  if (options.filter((option) => canCreateLaneOnMachine(option) && !isAdeCloudLaneComputer(option)).length < 2) return null;
  const id = chooseLaneMachineByLoad(options);
  return id ? options.find((machine) => machine.id === id) ?? null : null;
}

/**
 * A machine automatic placement may choose: it can host the lane, is not
 * Manual only, and is not a lane's own ADE Cloud computer.
 */
export function canAutoPlaceOnMachine(option: LaneMachineOption): boolean {
  return canCreateLaneOnMachine(option) && option.preference !== "manual" && !isAdeCloudLaneComputer(option);
}

const PREFERENCE_WEIGHT: Record<Exclude<MachinePlacementPreference, "manual">, number> = {
  prefer: 1.5,
  normal: 1,
  "less-often": 0.5,
};

/** What a machine that has not answered counts as: moderately busy. */
const UNKNOWN_HEADROOM = 0.35;
/** Scores closer than this are a tie, so two idle machines do not flap. */
const SCORE_TIE = 0.05;

/**
 * 0–1: how much room the machine has for one more lane right now, from its
 * own stats. Null when it has not reported any.
 */
function machineHeadroom(stats: MachineStats | null | undefined): number | null {
  if (!stats) return null;
  const cpuFree = stats.cpu.busyPercent == null ? 0.5 : 1 - stats.cpu.busyPercent / 100;
  const memFree = stats.memory.totalBytes > 0
    ? Math.min(1, Math.max(0, stats.memory.availableBytes / stats.memory.totalBytes))
    : 0.5;
  let headroom = cpuFree * 0.6 + memFree * 0.4 + Math.min(stats.cpu.cores, 16) / 160;
  const builds = stats.builds?.reduce((sum, build) => sum + build.count, 0) ?? 0;
  headroom -= Math.min(0.45, builds * 0.15);
  if (stats.power?.onBattery) headroom -= 0.3;
  else if (stats.power?.hasBattery && stats.sleep && !stats.sleep.keptAwake) headroom -= 0.1;
  return Math.max(0, Math.min(1, headroom));
}

/** Headroom scaled by the machine's preference; what "Least loaded" compares. */
function machinePlacementScore(option: Pick<LaneMachineOption, "stats" | "preference">): number {
  const preference = option.preference ?? "normal";
  if (preference === "manual") return 0;
  return (machineHeadroom(option.stats) ?? UNKNOWN_HEADROOM) * PREFERENCE_WEIGHT[preference];
}

function compareLaneMachineLoad(a: LaneMachineOption, b: LaneMachineOption): number {
  const lowDiskDelta = Number(isLowLaneMachineDisk(laneMachineFreeBytes(a))) - Number(isLowLaneMachineDisk(laneMachineFreeBytes(b)));
  if (lowDiskDelta !== 0) return lowDiskDelta;
  const scoreDelta = machinePlacementScore(b) - machinePlacementScore(a);
  if (Math.abs(scoreDelta) > SCORE_TIE) return scoreDelta;
  // A missing count is not a count of zero. Only compare load when BOTH
  // machines report one; otherwise an uncounted machine would sort as idle and
  // win the tie, which the input contract forbids. Fall through to disk.
  if (a.activeLaneCount !== null && b.activeLaneCount !== null) {
    const loadDelta = a.activeLaneCount - b.activeLaneCount;
    if (loadDelta !== 0) return loadDelta;
  }
  if (a.isBound !== b.isBound) return a.isBound ? -1 : 1;
  const freeDelta = (laneMachineFreeBytes(b) ?? 0) - (laneMachineFreeBytes(a) ?? 0);
  if (freeDelta !== 0) return freeDelta;
  return 0;
}

/** Free disk from the snapshot, else from the machine's own stats. */
export function laneMachineFreeBytes(option: Pick<LaneMachineOption, "freeBytes" | "stats">): number | null {
  return option.freeBytes ?? option.stats?.disk?.freeBytes ?? null;
}

/**
 * The pin that reaches a machine's brain for its stats: null for the machine
 * the tab is bound to (the unpinned path), that machine's checkout otherwise,
 * "unreachable" when no checkout of it is known. Stats are machine-wide, so
 * any project there answers the same.
 */
export function laneMachineStatsPin(option: LaneMachineOption): OpenProjectBinding | null | "unreachable" {
  if (option.isBound) return null;
  const checkout = option.project;
  if (option.targetId) {
    if (!checkout?.projectId) return "unreachable";
    return {
      kind: "remote",
      key: remoteProjectBindingKey(option.targetId, checkout.projectId),
      targetId: option.targetId,
      runtimeName: option.name,
      ...(option.transport ? { transport: option.transport } : {}),
      ...(option.hostname ? { hostname: option.hostname } : {}),
      projectId: checkout.projectId,
      rootPath: checkout.rootPath,
      displayName: checkout.displayName,
    };
  }
  if (!checkout?.rootPath) return "unreachable";
  return { kind: "local", key: `local:${checkout.rootPath}`, rootPath: checkout.rootPath, displayName: checkout.displayName };
}

/** A machine can host a new lane unless we know the repo isn't there. */
export function canCreateLaneOnMachine(option: LaneMachineOption): boolean {
  return option.repoMatch !== "missing";
}

/** True when the machine's free-disk headroom should read as a warning. */
export function isLowLaneMachineDisk(freeBytes: number | null): boolean {
  return typeof freeBytes === "number" && freeBytes <= LANE_MACHINE_LOW_DISK_BYTES;
}

/** What a lane action says when its lane has no machine to send to. */
export const LANE_MACHINE_NOT_CONNECTED = "This lane's computer is not connected.";

/**
 * The pin of a lane write, or a clear error when the lane has no machine to
 * send to. A write is never sent without a pin: that would reach whatever
 * machine the tab happens to be on.
 */
export function requireLanePin(pin: OpenProjectBinding | null | undefined): OpenProjectBinding {
  if (!pin) throw new Error(LANE_MACHINE_NOT_CONNECTED);
  return pin;
}
