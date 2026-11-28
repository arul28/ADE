/**
 * The cross-machine Work union.
 *
 * The Work sidebar shows every chat in flight on *every* connected machine,
 * always — independent of which machine the project tab is bound to. The tab's
 * machine stays the global execution context (Lanes/PRs/Files/Git/Run); this
 * module only widens what the sidebar can *see*.
 *
 * Shape of the model, which everything here follows:
 * - A lane owns its machine (`lanes.worktree_path` is an absolute path on
 *   exactly one machine). Chats inherit their machine through `laneId`, so
 *   machines are tagged onto LANES and never onto chats.
 * - Machines are named absolutely (`THIS_MACHINE_NAME`, "MacBook Pro (97)").
 *   The word "remote" is never a machine name: once the tab's machine can
 *   change, "remote" has no fixed referent.
 * - A machine that drops is dimmed, not deleted. Its lanes and chats stay on
 *   screen, collapsed and inert, marked with the machine that owns them. Rows
 *   leave the sidebar for two reasons only: the machine is gone from the
 *   registry, or it has been unreachable for a full day.
 *
 * Performance shape: the active binding has its own event-driven refresh. Other
 * machines do not have a renderer change feed, so one shared, ref-counted
 * fallback refresh keeps them current while the window is visible. Change
 * events can request that refresh, but never pull a foreign read ahead of its
 * bounded cadence. Reads are timed out, generation-cancellable, and never gate
 * the local list.
 */

import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { remoteProjectBindingKey } from "../../shared/projectIdentity";
import { decorateLifecycleSlices, useLifecycleRowDecorator } from "./sessionLifecycleOptimism";
import { forwardSignalToSentry } from "../../shared/sentry/logBridge";
import type {
  AgentChatSession,
  LaneSummary,
  ListSessionsArgs,
  OpenProjectBinding,
  PrSummary,
  RecentProjectSummary,
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeConnectionState,
  RemoteRuntimeConnectionStatus,
  TerminalSessionSummary,
} from "../../shared/types";
import { buildOptimisticChatSessionSummary, isChatToolType } from "../lib/sessions";
import {
  checkoutSlotId,
  machineIdForBinding,
  machineIdOfSlot,
  THIS_MACHINE_ID,
  THIS_MACHINE_NAME,
} from "../../shared/machineIdentity";
import { normalizeGitRemoteIdentity } from "../../shared/crossMachineHandoff";
import {
  EMPTY_MACHINE_BRANCH_STATES,
  toMachineBranchState,
  type MachineBranchState,
} from "../../shared/laneDivergence";
import {
  cachedGitRemoteIdentity,
  deriveLaneMachineOptions,
  originUrlForBinding,
  otherMatchedCheckouts,
  rememberProjectOriginSummaries,
  type LaneMachineOption,
} from "../components/lanes/laneMachines";
import {
  compareWorkLanes,
  type WorkLaneOrderInput,
  type WorkLaneSortMode,
} from "../components/terminals/workLaneOrder";
import {
  projectStateKeyForBinding,
  rootAppStoreApi,
  selectActiveProjectStateKey,
  useAppStore,
  useRootAppStore,
  type AppState,
  type CrossMachineMachineLanes,
} from "./appStore";
import { chatLaunchBindingKey, noteChatLaunchSourceRead } from "./chatLaunchStore";
import {
  forgetKeptSlices,
  keptRepoSlices,
  markSlicesRestored,
  onKeptSlicesForgotten,
  onKeptSlicesRestored,
  rememberRepoSlices,
  resetSliceFreshness,
  setReconnectingMachineIds,
  useCrossMachineFreshness,
} from "./crossMachineLaneMemory";
import { shouldRefreshSessionListForChatEvent } from "../lib/chatSessionEvents";
import type { TerminalSessionChangedEvent } from "../../shared/types/sessions";
import { isAdeAvailable } from "../lib/adeAvailability";
import { isWebClientMode } from "../lib/webClientMode";
import { subscribeAdeCloudAccess } from "./cloudAccess";
import { claimSessionsLiveFirst, machineIsCloudResting, rowShowsConnected } from "./cloudRestingRows";
import { sessionTurnLive } from "../../shared/sessionStatusPresentation";
import { useStableBinding } from "./laneMachineRouting";
import { cloudConnectionMachineKey, isCloudConnectionTarget, isSavedChatsMachineId } from "./cloudSavedChats";
import { isAdeCloudBinding } from "../../shared/adeCloud/binding";
import { cloudMachineResting } from "../../shared/adeCloud";
import { cloudBoxForMachine } from "../components/remoteTargets/cloudMachineModel";
import { readWebAccountMachineKeys } from "./webAccountMachineKeys";
import { scheduleCloudSavedChatsRefresh, type SavedChatsContext } from "./cloudSavedChatsSync";
import { adeCloudLaneComputersNow, isAdeCloudLaneComputerMachine, machineLabelForMachine, subscribeAdeCloudLaneComputers, useAdeCloudLaneComputers, type AdeCloudLaneComputer } from "./adeCloudLaneIndex";

/** Coalescing window for burst-y event sources (lane lifecycle, session churn). */
const REFRESH_COALESCE_MS = 400;
/** A machine that stops answering must never stall the sidebar. */
const MACHINE_READ_TIMEOUT_MS = 8_000;
/**
 * The same read on a slow link (`shared/slowLinkMode.ts`): as long as the main
 * process gives a read before it tries again (25 s). A 300 KB list takes 3.3 s
 * on a quiet 700 ms satellite link, but more while a picture or a paste shares
 * it, and an answer that comes at 9 s is worth the wait: giving up threw away
 * what the link had already carried and counted a failure toward the notice.
 */
const SLOW_LINK_MACHINE_READ_TIMEOUT_MS = 25_000;

function machineReadTimeoutMs(targetId: string): number {
  const connection = runtime.connections.find((candidate) => candidate.target.id === targetId);
  return connection?.slowLink?.active === true ? SLOW_LINK_MACHINE_READ_TIMEOUT_MS : MACHINE_READ_TIMEOUT_MS;
}
/**
 * Failed reads in a row before Work says a machine's chats could not load. The
 * first read after a reconnect often times out while that machine is still
 * waking; the next one, ten seconds later, usually succeeds.
 */
export const MACHINE_READ_FAILURE_NOTICE_THRESHOLD = 2;
/** Upper bound on machines read at once, so ten paired machines can't fan out. */
const MAX_PARALLEL_MACHINE_READS = 4;
/**
 * Fallback change feed for machines other than the active binding, and only
 * while the window is visible. Chats are what move between ticks; see
 * `FOREIGN_LANE_REFRESH_MS` for why the lane read runs at its own, slower rate.
 */
const FOREIGN_MACHINE_REFRESH_MS = 10_000;
/**
 * How often a foreign machine's lane list is re-read. `lane.list` with
 * `includeStatus` resolves a git status and a worktree probe per lane and
 * writes a state snapshot row per lane, on the OTHER machine, every time. Lane
 * records themselves change on the scale of minutes, so paying that cost at the
 * chat cadence bought nothing; a chat that appears on a lane we have never seen
 * still forces an immediate lane read (`readMachine`).
 */
const FOREIGN_LANE_REFRESH_MS = 30_000;
/**
 * How a refresh is allowed to read lanes.
 *
 * `status` resolves a git status and a worktree probe per lane and writes a
 * `lane_state_snapshots` row per lane on the machine being read. Those writes
 * replicate, and a replicated write is itself a change notification — so a
 * change-driven refresh that reads with status feeds the next change, forever.
 * Change feeds therefore ask for `identity`: the same lane rows, no git work,
 * no snapshot writes. Full status is paid on a timer and when the surface is
 * actually looked at, which is when a stale badge would be visible.
 */
type LaneReadDepth = "identity" | "status";
const EMPTY_WORK_LANE_ORDER: readonly string[] = [];
const OFFLINE_DIVERGENCE_MAX_AGE_MS = 60_000;
/**
 * Floor on how long a drop must persist before Work shows a machine as offline.
 * `connect()` publishes `connecting` before every automatic redial and a single
 * failed liveness ping publishes `error`, so believing the first non-connected
 * snapshot would dim a machine on every websocket blip. One connect candidate
 * alone is allowed ten seconds and candidates are tried in sequence, so this
 * floor sits above a full dial cycle.
 */
const UNREACHABLE_FLOOR_MS = 40_000;
/**
 * Backstop for a machine that never completes a reconnect attempt at all — a
 * dial wedged past its own timeout, or a target whose autoconnect sweep never
 * arrives. Without it, "wait for a failed attempt" would hold a dead machine
 * bright forever.
 */
const UNREACHABLE_CEILING_MS = 120_000;
/**
 * How long an unreachable machine keeps its rows. A laptop that is shut for the
 * night is still a machine you own with work on it; a machine you have not seen
 * for a day is clutter.
 */
const OFFLINE_RETENTION_MS = 24 * 60 * 60 * 1000;
/**
 * How long after a drop a machine this app is still redialling counts as
 * reconnecting rather than offline: the main process redials a dropped link
 * every 2 s for 3 minutes (`FAST_REDIAL_WINDOW_MS` in
 * `remoteConnectionService.ts`), and reaches most links again inside it. The
 * Lanes list keeps such a machine's rows (dimmed, "Reconnecting…") until then,
 * instead of hiding them at the 40 s floor that dims them.
 */
const REDIAL_ROWS_WINDOW_MS = 3 * 60_000;

/**
 * When the dropped connection of a machine went away, while this app is still
 * dialling it again on its own; null when nothing redials it (the person
 * disconnected it, it waits for a fix or for Reconnect, it is idle).
 */
function redialingSinceMs(targetId: string, recordedDropMs: number | null): number | null {
  const connection = runtime.connections.find((candidate) => candidate.target.id === targetId);
  if (!connection || connection.reconnectBlocked === "disconnected") return null;
  const redialing = connection.state === "connecting"
    || (connection.state === "error" && connection.recovery === "reconnecting")
    || typeof connection.reconnectingSinceMs === "number";
  if (!redialing) return null;
  if (typeof connection.reconnectingSinceMs === "number") return connection.reconnectingSinceMs;
  if (typeof connection.disconnectedAt === "number") return connection.disconnectedAt;
  return recordedDropMs;
}
/**
 * Foreign session reads are a sidebar preview, not an archive. Archived rows are
 * left out on the remote side (`includeArchived: false`), so they cannot use up the
 * page: a pile of archived shells once pushed a live chat past it, and opening
 * that chat from the Lanes tab found nothing.
 */
const FOREIGN_SESSION_LIMIT = 200;
/**
 * Settled rows are capped on their own (`settledLimit`), so every chat still
 * working on that machine fits the page. A newest-first page of 60 once dropped
 * a long-running coordinator chat behind ~100 newer, settled agent chats, and it
 * blinked in and out of the Work list. Older brains ignore the cap and return
 * the plain newest page of `FOREIGN_SESSION_LIMIT`.
 */
const FOREIGN_SETTLED_SESSION_LIMIT = 40;
const FOREIGN_SESSION_LIST_ARGS: ListSessionsArgs = {
  limit: FOREIGN_SESSION_LIMIT,
  settledLimit: FOREIGN_SETTLED_SESSION_LIMIT,
  includeArchived: false,
};
/**
 * The page a brain gets once it has shown it ignores `settledLimit` (more
 * settled rows came back than the cap): the old 60, so an older brain is not
 * asked for 200 summaries on every tick.
 */
const LEGACY_FOREIGN_SESSION_LIST_ARGS: ListSessionsArgs = { limit: 60, includeArchived: false };
/** Match the local optimistic-session window while a foreign list catches up. */
const FOREIGN_OPTIMISTIC_SESSION_TTL_MS = 2 * 60 * 1000;

type PendingForeignOptimisticSession = {
  session: TerminalSessionSummary;
  createdAtMs: number;
};

const pendingForeignOptimisticSessionsByBinding = new Map<
  string,
  Map<string, PendingForeignOptimisticSession>
>();

export function resolveThisMachineBindingForOrigin(
  projects: readonly RecentProjectSummary[],
  originUrl: string | null | undefined,
): Extract<OpenProjectBinding, { kind: "local" }> | null {
  const originIdentity = normalizeGitRemoteIdentity(originUrl);
  if (!originIdentity) return null;
  const localProject = projects.find((candidate) =>
    candidate.kind !== "remote"
    && candidate.exists !== false
    && normalizeGitRemoteIdentity(candidate.gitOriginUrl) === originIdentity);
  if (!localProject) return null;
  return {
    kind: "local",
    key: `local:${localProject.rootPath}`,
    rootPath: localProject.rootPath,
    displayName: localProject.displayName,
    gitOriginUrl: localProject.gitOriginUrl ?? null,
  };
}

/**
 * This computer's checkouts of the repository, other than `exceptRootPath`.
 * Lane worktrees and folders that are gone are not checkouts.
 */
export function resolveThisMachineCheckoutsForOrigin(
  projects: readonly RecentProjectSummary[],
  originUrl: string | null | undefined,
  exceptRootPath: string | null,
): Array<Extract<OpenProjectBinding, { kind: "local" }>> {
  const originIdentity = normalizeGitRemoteIdentity(originUrl);
  if (!originIdentity) return [];
  return projects
    .filter((candidate) =>
      candidate.kind !== "remote"
      && candidate.exists !== false
      && !candidate.worktreeOf
      && candidate.rootPath !== exceptRootPath
      && normalizeGitRemoteIdentity(candidate.gitOriginUrl) === originIdentity)
    .map((candidate) => ({
      kind: "local" as const,
      key: `local:${candidate.rootPath}`,
      rootPath: candidate.rootPath,
      displayName: candidate.displayName,
      gitOriginUrl: candidate.gitOriginUrl ?? null,
    }))
    .sort((a, b) => a.rootPath.localeCompare(b.rootPath));
}

// ── Derived rows ────────────────────────────────────────────────────────────

export type CrossMachineLaneRow = {
  lane: LaneSummary;
  machineId: string;
  /** Absolute machine name; safe to show verbatim. */
  machineName: string;
  online: boolean;
  /**
   * The machine is an ADE Cloud computer that is asleep (or stopped) and still
   * exists: not connected, but its chats are saved copies a send wakes it for.
   * It looks like a connected machine (`rowShowsConnected`); `online` stays
   * false for the guards. A deleted computer's saved chats never set it.
   */
  cloudResting?: boolean;
  /**
   * The machine was an ADE Cloud computer that has been deleted: its lane and
   * saved chats stay listed and look like an asleep computer's
   * (`rowShowsConnected`), with one "Computer deleted" mark. A send in one of
   * its chats makes a new computer through the account's queue; nothing is
   * ever sent to the machine. `online` stays false.
   */
  computerGone?: boolean;
  isThisMachine: boolean;
  /** True for the tab-bound machine whose lanes already render in the primary list. */
  isActiveBinding: boolean;
  /** Sessions belonging to this lane. Empty for local rows (the local list owns them). */
  sessions: TerminalSessionSummary[];
  /** Remote-runtime target id + project id, for "open this on that machine". */
  targetId: string | null;
  projectId: string | null;
  binding: OpenProjectBinding | null;
};

/**
 * Everything the Work sidebar is allowed to see.
 *
 * Rows for a machine that has dropped are present and flagged `online: false`,
 * not removed: the sidebar dims them and collapses their contents. Deciding
 * what has actually left happens once, in `applyReachability`, at the store —
 * so there is still no filter for a consumer here to get wrong.
 */
export type CrossMachineUnion = {
  /** Rows on machines other than this one, reachable first, then by activity. */
  foreignRows: CrossMachineLaneRow[];
  /**
   * Lane id → marker, present ONLY for lanes that are not on this machine.
   * Absence is the common case and costs nothing to render.
   */
  markersByLaneId: Map<string, CrossMachineLaneMarker>;
};

/**
 * The machine marker.
 *
 * ONE rule, and it is the whole vocabulary of this indicator: a marker exists
 * for a lane if and only if that lane is not on the physical Mac this app is
 * running on. Absence therefore means "this work is here" — which only reads as
 * information because the rule has no exceptions. It is deliberately blind to
 * the project tab's binding: the tab can point anywhere, and a badge that moved
 * with it would be answering a question nobody asked.
 *
 * The form is always a bare glyph; the name is on hover. An earlier version
 * promoted the name inline when a glyph alone looked ambiguous (offline, two
 * foreign machines, same branch elsewhere), which meant a row's shape changed
 * for reasons the reader could not see. A single resting form that never moves
 * beat a cleverer one that did. `mode` survives as a field because the command
 * palette renders the name — it has no lane header to disambiguate a glyph
 * against — and that exception is worth being explicit about rather than
 * implicit in a second component.
 *
 * Only an OFFLINE machine's marker is drawn (`isMachineMarkerShown`): a dimmed
 * tower that says why those rows went quiet. An online machine's work just works
 * wherever it lives, and the top bar's connection dot already says the machines
 * are linked. Online markers are still resolved, because the session hover card
 * names the machine and the Files pane labels whose disk it shows.
 */
export type CrossMachineLaneMarker = {
  machineId: string;
  machineName: string;
  /** False while the owning machine is unreachable; the row reads as dimmed. */
  online: boolean;
  /**
   * Always `"glyph"` from `resolveCrossMachineLaneMarkers`. Surfaces with no
   * lane header of their own (the command palette) override it to `"name"`.
   */
  mode: "glyph" | "name";
  /** Always the machine name — the glyph form still exposes it on hover. */
  title: string;
  /**
   * True when the same branch exists as a lane on another machine. No longer
   * changes the marker's form; the push-divergence guard reasons about the same
   * condition and this is the cheapest place to surface it.
   */
  sameBranchElsewhere: boolean;
};

const EMPTY_ROWS: CrossMachineLaneRow[] = [];
const EMPTY_SESSION_IDS: ReadonlySet<string> = new Set<string>();
const EMPTY_MARKERS = new Map<string, CrossMachineLaneMarker>();
export const EMPTY_CROSS_MACHINE_UNION: CrossMachineUnion = {
  foreignRows: EMPTY_ROWS,
  markersByLaneId: EMPTY_MARKERS,
};
const EMPTY_LANES: LaneSummary[] = [];

type RetainedCrossMachineSlices = {
  projectStateKey: string | null;
  /** Normalized git origin, or null when this checkout has none yet. */
  repoKey: string | null;
  machinesById: Map<string, CrossMachineMachineLanes>;
  /** Fallback for older callers that have not supplied authoritative scope intent yet. */
  pendingMachineIds: Set<string> | null;
};

function repoKeyForBinding(binding: OpenProjectBinding | null | undefined): string | null {
  return cachedGitRemoteIdentity(originUrlForBinding(binding));
}

function emptyRetainedSlices(
  projectStateKey: string | null,
  repoKey: string | null,
): RetainedCrossMachineSlices {
  return {
    projectStateKey,
    repoKey,
    machinesById: new Map(),
    pendingMachineIds: null,
  };
}

function retainSlotKey(repoKey: string | null, projectStateKey: string | null): string {
  if (repoKey) return `repo:${repoKey}`;
  if (projectStateKey) return `tab:${projectStateKey}`;
  return "unknown";
}

/**
 * Last retain pass, one slot per proven origin (or per tab when origin is
 * unknown). Git mounting during refill reads the same slot Work already filled,
 * instead of starting empty and wiping it. A second project tab cannot prune
 * this repo's Studio slice: it writes a different slot.
 */
const retainedSlots = new Map<string, RetainedCrossMachineSlices>();

function retainedEntryForPin(pin: OpenProjectBinding): CrossMachineMachineLanes | null {
  for (const retained of retainedSlots.values()) {
    for (const entry of retained.machinesById.values()) {
      if (entry.binding?.key === pin.key) return entry;
    }
  }
  return null;
}

function retainedSlotFor(
  repoKey: string | null,
  projectStateKey: string | null,
): RetainedCrossMachineSlices {
  const key = retainSlotKey(repoKey, projectStateKey);
  const existing = retainedSlots.get(key);
  if (existing) return existing;
  const tabKey = retainSlotKey(null, projectStateKey);
  const pending = repoKey && tabKey !== key ? retainedSlots.get(tabKey) : undefined;
  if (pending) {
    retainedSlots.delete(tabKey);
    pending.repoKey = repoKey;
    retainedSlots.set(key, pending);
    return pending;
  }
  const created = emptyRetainedSlices(projectStateKey, repoKey);
  retainedSlots.set(key, created);
  return created;
}

/**
 * One retained cross-machine slice lifecycle for both Work rows and runtime pins.
 *
 * `crossMachineLanesByMachineId` is replace-on-refill. The separate intended-id
 * list is the authoritative membership contract: an absent but intended machine
 * is still loading, while an id removed from that list is gone immediately.
 * Keeping complete slices here means the session index, lane index, and binding
 * index cannot disagree during a partial refill.
 */
export function useRetainedCrossMachineSlices(): readonly CrossMachineMachineLanes[] {
  const projectStateKey = useAppStore(selectActiveProjectStateKey);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const crossMachineLanesByMachineId = useRootAppStore((s) => s.crossMachineLanesByMachineId) ?? {};
  const intendedMachineIds = useRootAppStore((s) => s.crossMachineLaneIntendedMachineIds);
  const unionScopeKey = useRootAppStore((s) => s.crossMachineLaneScopeKey);

  return useMemo(() => {
    const nextRepoKey = repoKeyForBinding(projectBinding);
    let retained = retainedSlotFor(nextRepoKey, projectStateKey);
    // The live union is one repository. A background tab for another repo must
    // not copy those machines into its slot (or prune its own with that intent).
    const ownsUnion = unionScopeKey == null || unionScopeKey === projectStateKey;
    if (!ownsUnion) {
      return Array.from(retained.machinesById.values());
    }
    if (retained.projectStateKey !== projectStateKey) {
      // The project state key is the tab's binding key, so a same-repo machine
      // switch changes it and also clears the live store. Keep slices only when
      // both sides resolve to the same origin (binding stamp or recents).
      // Local tabs do not carry gitOriginUrl; guessing "unknown means same
      // repo" leaked repo A's PTYs into repo B. Fail closed unless the
      // identities match.
      const sameKnownRepo = nextRepoKey != null
        && retained.repoKey != null
        && nextRepoKey === retained.repoKey;
      if (intendedMachineIds != null && sameKnownRepo) {
        retained = {
          ...retained,
          projectStateKey,
          repoKey: nextRepoKey ?? retained.repoKey,
        };
      } else {
        retained = emptyRetainedSlices(projectStateKey, nextRepoKey);
      }
      retainedSlots.set(retainSlotKey(retained.repoKey, projectStateKey), retained);
    }

    const machines = Object.values(crossMachineLanesByMachineId);
    if (intendedMachineIds != null) {
      const intended = new Set(intendedMachineIds);
      for (const machineId of retained.machinesById.keys()) {
        if (!intended.has(machineId)) retained.machinesById.delete(machineId);
      }
      for (const machine of machines) {
        if (intended.has(machine.machineId)) {
          retained.machinesById.set(machine.machineId, machine);
        }
      }
      // Authoritative intent makes arrival bookkeeping unnecessary: absence is
      // pending until membership says otherwise, however many peers arrive first.
      retained.pendingMachineIds = null;
    } else if (machines.length === 0) {
      // Compatibility fallback while scope identity is still unresolved. Once
      // intent is published, the branch above becomes the only lifecycle rule.
      if (retained.machinesById.size > 0 && retained.pendingMachineIds == null) {
        retained.pendingMachineIds = new Set(retained.machinesById.keys());
      }
    } else {
      const presentMachineIds = new Set(machines.map((machine) => machine.machineId));
      if (retained.pendingMachineIds == null) {
        for (const machineId of retained.machinesById.keys()) {
          if (!presentMachineIds.has(machineId)) retained.machinesById.delete(machineId);
        }
      }
      for (const machine of machines) {
        retained.machinesById.set(machine.machineId, machine);
        retained.pendingMachineIds?.delete(machine.machineId);
      }
      if (retained.pendingMachineIds?.size === 0) retained.pendingMachineIds = null;
    }

    const slices = Array.from(retained.machinesById.values());
    return slices;
  }, [crossMachineLanesByMachineId, intendedMachineIds, projectBinding, projectStateKey, unionScopeKey]);
}

function pickPinnedMachineEntry(
  pin: OpenProjectBinding | null | undefined,
  live: CrossMachineMachineLanes | null,
  retained: readonly CrossMachineMachineLanes[],
): CrossMachineMachineLanes | null {
  if (!pin) return null;
  if (live && live.lanes.length > 0) return live;
  const kept = retained.find((entry) => entry.binding?.key === pin.key)
    ?? retainedEntryForPin(pin)
    ?? null;
  if (kept) return kept;
  return live;
}

/**
 * The union slice owned by a pinned machine, or null when the pin is absent
 * (the chat lives on the tab's own binding) or that machine has not been read
 * into the union yet.
 *
 * A binding key — not a machine id — is the join: `machineId` is only known
 * once a machine has answered, while a pin carries its routing target from the
 * moment a chat is selected.
 *
 * `state` MUST be ROOT state. `crossMachineLanesByMachineId` is written only to
 * the root store (every writer goes through `rootAppStoreApi`) and
 * `createProjectAppStore` does not copy it, so a project-scoped store sees an
 * empty record forever. React callers must use {@link useMachineEntryForBinding}
 * rather than passing a `useAppStore` state here.
 */
export function machineEntryForBinding(
  state: Pick<AppState, "crossMachineLanesByMachineId">,
  pin: OpenProjectBinding | null | undefined,
): CrossMachineMachineLanes | null {
  if (!pin) return null;
  for (const entry of Object.values(state.crossMachineLanesByMachineId ?? {})) {
    if (entry.binding?.key === pin.key) return entry;
  }
  return null;
}

function laneCacheKeyForPin(pin: OpenProjectBinding): string {
  return pin.kind === "remote" ? pin.key : pin.rootPath;
}

/**
 * The pinned machine's union slice, read from the ROOT store, then the
 * retained Work slices when a same-repo tab switch has already wiped the live
 * map.
 *
 * This is the only correct React reading of {@link machineEntryForBinding}:
 * under `AppStoreProvider` a plain `useAppStore` resolves to the project-scoped
 * store, which never carries `crossMachineLanesByMachineId` at all.
 */
export function useMachineEntryForBinding(
  pin: OpenProjectBinding | null | undefined,
): CrossMachineMachineLanes | null {
  const live = useRootAppStore((state) => machineEntryForBinding(state, pin));
  const retained = useRetainedCrossMachineSlices();
  return useMemo(
    () => pickPinnedMachineEntry(pin, live, retained),
    [live, pin, retained],
  );
}

/**
 * A session's lane, found on some OTHER machine.
 *
 * A chat selected from another machine is absent from this tab's session list,
 * so its lane — and with it its machine — is only knowable from the
 * cross-machine union. `presentLocally` short-circuits the scan for the common
 * case: the tab already holds the session, so its lane is already known.
 */
export function useForeignSessionLaneId(
  sessionId: string | null,
  presentLocally: boolean,
): string | null {
  const liveId = useRootAppStore((state) => {
    if (!sessionId || presentLocally) return null;
    for (const machine of Object.values(state.crossMachineLanesByMachineId ?? {})) {
      const session = machine.sessions.find((candidate) => candidate.id === sessionId);
      if (session) return session.laneId;
    }
    return null;
  });
  const retained = useRetainedCrossMachineSlices();
  return useMemo(() => {
    if (liveId) return liveId;
    if (!sessionId || presentLocally) return null;
    for (const machine of retained) {
      const session = machine.sessions.find((candidate) => candidate.id === sessionId);
      if (session) return session.laneId;
    }
    return null;
  }, [liveId, presentLocally, retained, sessionId]);
}

/**
 * Whether a call with this pin goes to the copy the tab is bound to: no pin, or
 * a pin that names the tab's copy. UI branches that mean "the tab's machine"
 * read this, never a null pin.
 */
export function usePinTargetsTab(pin: { key: string } | null | undefined): boolean {
  const key = pin?.key ?? null;
  return useAppStore((state) => key == null || key === state.projectBinding?.key);
}

/**
 * The ONLY lane list a pinned lane id may be resolved against: the pinned
 * machine's own, from the live union, the retained Work slices during a
 * same-repo refill, or its warm cache.
 *
 * Never `state.lanes`. Lane ids are unique per machine, not globally, so
 * falling back to the tab-bound machine's list can match a *different* lane
 * that happens to share the id — and then hand its worktree path to a tool
 * about to drive the other machine. An unread machine yields an empty list,
 * which surfaces as "not found" rather than as the wrong lane.
 *
 * Returns null for an absent pin so callers keep their own unpinned source
 * (`state.lanes`, `availableLanes`, …) explicitly rather than by accident.
 *
 * Each half is read from the store that actually owns it: the union from the
 * root store, the warm lane cache from the surrounding (project-scoped) store.
 * A single `useAppStore` read of both would resolve the union against a scoped
 * store and see nothing at all.
 */
export function useLanesForPin(
  pin: OpenProjectBinding | null | undefined,
): LaneSummary[] | null {
  const entry = useMachineEntryForBinding(pin);
  // A pin that names the tab's own copy reads the tab's live lane list.
  const tabLanes = useAppStore((state) =>
    (pin && pin.key === state.projectBinding?.key ? state.lanes : null));
  const cached = useAppStore((state) =>
    (pin ? state.laneCacheByProject[laneCacheKeyForPin(pin)] ?? null : null));
  return useMemo(
    () => (!pin ? null : tabLanes ?? entry?.lanes ?? cached?.lanes ?? EMPTY_LANES),
    [cached, entry, pin, tabLanes],
  );
}

const EMPTY_SESSIONS: TerminalSessionSummary[] = [];

/**
 * The pinned machine's sessions, the twin of {@link useLanesForPin}: the union
 * slice when the Work tab has loaded one, else the project-scoped session cache
 * that `useWorkSessions` keeps for the same checkout. A local chat often has no
 * union slice at all, so reading only the slice left every chat id unresolved.
 */
export function useSessionsForPin(
  pin: OpenProjectBinding | null | undefined,
): TerminalSessionSummary[] | null {
  const entry = useMachineEntryForBinding(pin);
  const cached = useAppStore((state) =>
    (pin ? state.sessionsCacheByProject[projectStateKeyForBinding(pin)] ?? null : null));
  return useMemo(
    () => (!pin ? null : entry?.sessions ?? cached ?? EMPTY_SESSIONS),
    [cached, entry, pin],
  );
}

/**
 * Immediately projects a foreign launch into its owning machine slice. The
 * periodic union refresh replaces this optimistic summary by stable session id.
 *
 * Every optimistic launch has to land on the machine that owns its lane, not on
 * whichever machine the tab happens to be bound to. Lane ids only resolve
 * against their own machine's lane list, so a row filed under the wrong machine
 * has no lane to group under: the sidebar renders it as a loose, laneless
 * "orphaned session" named by the raw lane UUID. Chats and CLI/shell sessions
 * both reach this through {@link seedCrossMachineOptimisticSession}.
 */
export function seedCrossMachineOptimisticSession(
  session: TerminalSessionSummary,
  binding: OpenProjectBinding,
): void {
  const store = rootAppStoreApi.getState();
  const existing = machineEntryForBinding(store, binding);
  const machineId = existing?.machineId ?? (
    binding.kind === "remote" ? binding.targetId : THIS_MACHINE_ID
  );
  const machineName = existing?.machineName ?? (
    binding.kind === "remote" ? binding.runtimeName : THIS_MACHINE_NAME
  );
  // The caller resolved the lane name against the ACTIVE binding's lane list,
  // which by construction does not contain a foreign lane — so it fell back to
  // the raw id. The owning slice is the only list that can name it.
  const optimistic = session.laneName.trim() && session.laneName !== session.laneId
    ? session
    : {
        ...session,
        laneName: existing?.lanes.find((lane) => lane.id === session.laneId)?.name
          ?? session.laneName,
      };
  const pending = pendingForeignOptimisticSessionsByBinding.get(binding.key) ?? new Map();
  pending.set(session.id, { session: optimistic, createdAtMs: Date.now() });
  pendingForeignOptimisticSessionsByBinding.set(binding.key, pending);
  store.mergeCrossMachineLanes({
    machineId,
    machineName,
    targetId: binding.kind === "remote" ? binding.targetId : null,
    projectId: binding.kind === "remote" ? binding.projectId : null,
    binding,
    online: true,
    sessions: [
      optimistic,
      ...(existing?.sessions ?? []).filter((candidate) => candidate.id !== session.id),
    ],
    error: null,
  });
}

/**
 * Show a pin change on another machine's rows at once. The write goes to that
 * machine; the next read of its chats confirms or replaces this.
 */
export function patchCrossMachineSessionsPinned(
  binding: OpenProjectBinding,
  sessionIds: ReadonlySet<string>,
  pinned: boolean,
  writing = false,
): string | null {
  // Held until that machine's read agrees, so a read that started before the
  // write cannot flip the row back.
  const held = pendingForeignPinsByBinding.get(binding.key) ?? new Map();
  const expiresAtMs = Date.now() + FOREIGN_PENDING_PIN_TTL_MS;
  const optimistic = pendingForeignOptimisticSessionsByBinding.get(binding.key);
  for (const id of sessionIds) {
    held.set(id, { pinned, expiresAtMs, writing });
    const entry = optimistic?.get(id);
    if (entry && Boolean(entry.session.pinned) !== pinned) {
      optimistic?.set(id, { ...entry, session: { ...entry.session, pinned } });
    }
  }
  pendingForeignPinsByBinding.set(binding.key, held);
  const store = rootAppStoreApi.getState();
  const existing = machineEntryForBinding(store, binding);
  if (!existing) return null;
  let changed = false;
  const sessions = existing.sessions.map((session) => {
    if (!sessionIds.has(session.id) || Boolean(session.pinned) === pinned) return session;
    changed = true;
    return { ...session, pinned };
  });
  if (changed) {
    store.mergeCrossMachineLanes({
      machineId: existing.machineId,
      machineName: existing.machineName,
      sessions,
    });
  }
  return existing.machineId;
}

/** A pin shown before its write lands, per machine binding and session id. */
const pendingForeignPinsByBinding = new Map<string, Map<string, { pinned: boolean; expiresAtMs: number; writing: boolean }>>();
const FOREIGN_PENDING_PIN_TTL_MS = 15_000;

/** Keep a pin the person just set over a read of that machine that predates it. */
function applyPendingForeignPins(
  binding: OpenProjectBinding,
  sessions: TerminalSessionSummary[],
  nowMs: number,
): TerminalSessionSummary[] {
  const held = pendingForeignPinsByBinding.get(binding.key);
  if (!held?.size) return sessions;
  for (const [id, entry] of held) {
    if (!entry.writing && entry.expiresAtMs <= nowMs) held.delete(id);
  }
  let changed = false;
  const next = sessions.map((session) => {
    const entry = held.get(session.id);
    if (!entry) return session;
    if (Boolean(session.pinned) === entry.pinned) {
      if (!entry.writing) held.delete(session.id);
      return session;
    }
    changed = true;
    return { ...session, pinned: entry.pinned };
  });
  if (held.size === 0) pendingForeignPinsByBinding.delete(binding.key);
  return changed ? next : sessions;
}

/** Chat-shaped entry point for {@link seedCrossMachineOptimisticSession}. */
export function seedCrossMachineOptimisticChatSession(
  session: AgentChatSession,
  binding: OpenProjectBinding,
  laneName?: string | null,
): void {
  seedCrossMachineOptimisticSession(
    buildOptimisticChatSessionSummary({
      session,
      laneName: laneName ?? session.laneId,
    }),
    binding,
  );
}

/** Removes a foreign optimistic row after a successful pinned delete. */
export function cancelCrossMachineOptimisticChatSession(
  binding: OpenProjectBinding,
  sessionId: string,
): void {
  const pending = pendingForeignOptimisticSessionsByBinding.get(binding.key);
  pending?.delete(sessionId);
  if (pending && pending.size === 0) {
    pendingForeignOptimisticSessionsByBinding.delete(binding.key);
  }
  const store = rootAppStoreApi.getState();
  const existing = machineEntryForBinding(store, binding);
  if (existing?.sessions.some((session) => session.id === sessionId)) {
    store.mergeCrossMachineLanes({
      machineId: existing.machineId,
      machineName: existing.machineName,
      sessions: existing.sessions.filter((session) => session.id !== sessionId),
    });
  }
}

/** Retains foreign optimistic rows across stale in-flight list responses. */
export function reconcileCrossMachineOptimisticSessions(
  binding: OpenProjectBinding,
  incoming: TerminalSessionSummary[],
  nowMs: number = Date.now(),
): TerminalSessionSummary[] {
  const sessions = applyPendingForeignPins(binding, incoming, nowMs);
  const pending = pendingForeignOptimisticSessionsByBinding.get(binding.key);
  if (!pending?.size) return sessions;
  const authoritativeIds = new Set(sessions.map((session) => session.id));
  const retained: TerminalSessionSummary[] = [];
  for (const [sessionId, entry] of pending) {
    if (authoritativeIds.has(sessionId)) {
      pending.delete(sessionId);
    } else if (nowMs - entry.createdAtMs > FOREIGN_OPTIMISTIC_SESSION_TTL_MS) {
      pending.delete(sessionId);
    } else {
      retained.push(entry.session);
    }
  }
  if (pending.size === 0) {
    pendingForeignOptimisticSessionsByBinding.delete(binding.key);
  }
  return retained.length > 0 ? [...retained, ...sessions] : sessions;
}

/** `refs/heads/x`, `x`, and `  x  ` are the same branch (matches laneDivergence). */
function normalizeBranchRef(branchRef: string | null | undefined): string {
  const trimmed = typeof branchRef === "string" ? branchRef.trim() : "";
  if (!trimmed) return "";
  return trimmed.replace(/^refs\/heads\//, "");
}

function laneLastActivityMs(row: CrossMachineLaneRow): number | null {
  let latest: number | null = null;
  for (const session of row.sessions) {
    const at = Date.parse(session.lastActivityAt ?? session.startedAt ?? "");
    if (!Number.isNaN(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

function crossMachineLaneId(row: CrossMachineLaneRow): string {
  return `${row.machineId}:${row.lane.id}`;
}

function crossMachineLaneOrderInput(row: CrossMachineLaneRow): WorkLaneOrderInput {
  return {
    id: crossMachineLaneId(row),
    name: row.lane.name,
    laneType: row.lane.laneType,
    createdAt: row.lane.createdAt,
    lastActivityMs: laneLastActivityMs(row),
    // Foreign pin/shelving state is renderer-local and is applied after this
    // sync-layer order. Keeping these false preserves that layer boundary.
    quiet: false,
    pinned: false,
  };
}

/**
 * Builds the union rows: this machine's lanes plus every machine slice held in
 * the store, offline ones included. The builder stays policy-free about
 * reachability on purpose — that is decided in exactly one place
 * (`useCrossMachineLaneUnion`), and keeping the raw shape here lets tests assert
 * store retention separately from what renders. The one policy it does own is
 * `localSessionIds` below, because "one session renders once" has to hold before
 * anything downstream reads a row's sessions.
 */
export function buildCrossMachineLaneRows(input: {
  localLanes: readonly LaneSummary[];
  machines: Readonly<Record<string, CrossMachineMachineLanes>>;
  activeBinding?: OpenProjectBinding | null;
  /**
   * Session ids the active binding's own roster already renders. Machine-level
   * exclusion below cannot catch these: it drops the bound machine's slice, but
   * a single session can still reach both lists — an optimistic launch injected
   * locally while its owning machine also reports it. The sidebar then showed
   * one new chat as two rows, each with its own elapsed clock.
   *
   * Local wins, the same precedence `sessionsById` and `buildThreadIndex` use:
   * a click resolves against the local record, so surviving as the union's copy
   * would render one row and open another. Omit it to get the raw shape.
   */
  localSessionIds?: ReadonlySet<string>;
  /** The ADE Cloud lane index the caller follows; decides which offline machines are only asleep. */
  cloudLaneComputers?: readonly AdeCloudLaneComputer[];
}): CrossMachineLaneRow[] {
  const rows: CrossMachineLaneRow[] = [];
  const activeBinding = input.activeBinding ?? null;
  const activeMachineId = activeBinding?.kind === "remote"
    ? activeBinding.targetId
    : THIS_MACHINE_ID;
  const activeMachineName = activeBinding?.kind === "remote"
    ? activeBinding.runtimeName
    : THIS_MACHINE_NAME;
  const activeRemoteBinding = activeBinding?.kind === "remote" ? activeBinding : null;
  // The active target's retained slice is omitted from the union below to avoid
  // duplicate rows, but it is still the source of truth for a dropped target.
  // A local binding (and an active target without a retained slice) stays live
  // until the connection snapshot has recorded otherwise.
  const activeMachineOnline = activeRemoteBinding
    ? input.machines[activeRemoteBinding.targetId]?.online ?? true
    : true;
  for (const lane of input.localLanes) {
    rows.push({
      lane,
      machineId: activeMachineId,
      machineName: activeMachineName,
      online: activeMachineOnline,
      isThisMachine: activeMachineId === THIS_MACHINE_ID,
      isActiveBinding: true,
      sessions: [],
      targetId: activeRemoteBinding?.targetId ?? null,
      projectId: activeRemoteBinding?.projectId ?? null,
      binding: activeRemoteBinding,
    });
  }
  // One session renders once. Seeded with the ids the active binding's roster
  // already owns, then carried ACROSS machines so two slices reporting the same
  // session cannot both claim it either — the same shape `buildThreadIndex`
  // uses for the command palette. Deduping here rather than at render time is
  // what makes every consumer agree on what a machine contributes: the render
  // list, the headerless/shape rules, and the quiet-expansion check. A lane
  // left with no sessions is dropped downstream by the rule that already drops
  // a filtered-out one.
  // The active binding is already represented by `localLanes`. The sync
  // cache may also contain that remote machine, so drop its stale/duplicate
  // slice instead of rendering the same lane twice.
  const entries = Object.values(input.machines).filter((entry) => entry.machineId !== activeMachineId);
  // Only lanes this machine actually reports become rows below, so a session
  // naming a lane it does not have renders nothing here. Claiming it anyway
  // would block the machine that DOES have that lane from rendering it, and
  // the session would vanish from the sidebar entirely — worse than the
  // duplicate this dedupe exists to remove. A machine that reports the chat
  // itself owns it over a saved copy (`claimSessionsLiveFirst`).
  const laneIdsByMachineId = new Map(entries.map((entry) => [entry.machineId, new Set(entry.lanes.map((lane) => lane.id))]));
  const sessionsByMachineId = new Map<string, Map<string, TerminalSessionSummary[]>>();
  for (const { entry, session } of claimSessionsLiveFirst(entries, {
    claimed: input.localSessionIds ?? [],
    laneFilter: (owner, laneId) => laneIdsByMachineId.get(owner.machineId)?.has(laneId) === true,
  })) {
    const laneId = session.laneId!;
    let sessionsByLaneId = sessionsByMachineId.get(entry.machineId);
    if (!sessionsByLaneId) {
      sessionsByLaneId = new Map();
      sessionsByMachineId.set(entry.machineId, sessionsByLaneId);
    }
    const list = sessionsByLaneId.get(laneId);
    if (list) list.push(session);
    else sessionsByLaneId.set(laneId, [session]);
  }
  // A tab bound to ADE Cloud has no own computer online: an own computer that
  // is offline lists nothing there. Its lanes come back when it connects.
  const onAdeCloud = isAdeCloudBinding(activeBinding);
  for (const entry of entries) {
    const cloudResting = machineIsCloudResting(entry, input.cloudLaneComputers);
    if (
      onAdeCloud
      && !entry.online
      && !cloudResting
      && !isSavedChatsMachineId(entry.machineId)
      && !isCloudConnectionTarget(entry.machineId)
    ) continue;
    const sessionsByLaneId = sessionsByMachineId.get(entry.machineId);
    for (const lane of entry.lanes) {
      rows.push({
        lane,
        machineId: entry.machineId,
        machineName: entry.machineName,
        online: entry.online,
        ...(cloudResting ? { cloudResting: true } : {}),
        ...(entry.computerGone === true ? { computerGone: true } : {}),
        isThisMachine: machineIdOfSlot(entry.machineId) === THIS_MACHINE_ID,
        isActiveBinding: false,
        sessions: sessionsByLaneId?.get(lane.id) ?? [],
        targetId: entry.targetId,
        projectId: entry.projectId,
        binding: entry.binding ?? null,
      });
    }
  }
  return rows;
}

/**
 * Sidebar order for foreign rows: reachable machines first, then the same raw
 * Work sort mode used by the local lane list. Foreign shelving and pin state
 * are applied later by SessionListPane, so this comparator deliberately keeps
 * those presentation-only concerns out of the sync layer.
 *
 * Activity is therefore opt-in. The default is creation order, which prevents
 * terminal output (`lastActivityAt`) from moving a shell between two renders.
 * The final machine/lane key makes equal sort values total across refreshes.
 */
export function orderCrossMachineRows(
  rows: readonly CrossMachineLaneRow[],
  mode: WorkLaneSortMode = "created",
  manualOrder: readonly string[] = EMPTY_WORK_LANE_ORDER,
): CrossMachineLaneRow[] {
  const manualIndex = new Map<string, number>();
  manualOrder.forEach((id, index) => {
    if (!manualIndex.has(id)) manualIndex.set(id, index);
  });
  return rows
    .map((row) => ({ row, input: crossMachineLaneOrderInput(row) }))
    .sort((left, right) => {
      const leftShown = rowShowsConnected(left.row);
      if (leftShown !== rowShowsConnected(right.row)) return leftShown ? -1 : 1;
      const modeDelta = compareWorkLanes(left.input, right.input, mode, manualIndex);
      if (modeDelta !== 0) return modeDelta;
      return crossMachineLaneId(left.row).localeCompare(crossMachineLaneId(right.row));
    })
    .map(({ row }) => row);
}

/** Whether a marker is drawn at all: only for a machine that is offline. */
export function isMachineMarkerShown(marker: CrossMachineLaneMarker): boolean {
  return !marker.online;
}

/**
 * Resolves the marker for every lane that is not on this physical Mac. Rows on
 * this machine get no entry at all, so on a single-machine setup this map is
 * empty. Whether a resolved marker is drawn is `isMachineMarkerShown`'s call.
 *
 * Note what this does NOT consult: `isActiveBinding`. A lane on the machine the
 * project tab happens to point at is still foreign work if you are sitting at a
 * different Mac, and it gets a marker like any other.
 *
 * Offline machines are included, and their branches still count toward
 * "same branch elsewhere": a branch you cannot see right now is exactly the one
 * you are most likely to strand commits behind.
 */
export function resolveCrossMachineLaneMarkers(
  rows: readonly CrossMachineLaneRow[],
  /** The lane index's computers, to name ADE Cloud computers "ADE Cloud" (the hook passes its subscribed list). */
  cloudLaneComputers: readonly AdeCloudLaneComputer[] = adeCloudLaneComputersNow(),
): Map<string, CrossMachineLaneMarker> {
  const foreign = rows.filter((row) => !row.isThisMachine);
  if (foreign.length === 0) return EMPTY_MARKERS;

  // Same-branch-elsewhere: a branch held as a lane on two or more machines. The
  // push-divergence guard reasons about the same condition; carrying it on the
  // marker means a consumer that wants to warn does not have to recompute it.
  const machinesByBranch = new Map<string, Set<string>>();
  for (const row of rows) {
    const branch = normalizeBranchRef(row.lane.branchRef);
    if (!branch) continue;
    const set = machinesByBranch.get(branch);
    if (set) set.add(row.machineId);
    else machinesByBranch.set(branch, new Set([row.machineId]));
  }

  const markers = new Map<string, CrossMachineLaneMarker>();
  for (const row of foreign) {
    const branch = normalizeBranchRef(row.lane.branchRef);
    const sameBranchElsewhere = (machinesByBranch.get(branch)?.size ?? 0) >= 2;
    // Active-binding lanes render through the primary lane list, whose key is
    // the bare lane id. Other machines render through composite union rows.
    const markerKey = row.isActiveBinding
      ? row.lane.id
      : `${row.machineId}:${row.lane.id}`;
    markers.set(markerKey, {
      machineId: row.machineId,
      // An ADE Cloud computer reads "ADE Cloud"; its own name stays in the title for support.
      machineName: machineLabelForMachine({
        hostname: row.binding?.kind === "remote" ? row.binding.hostname ?? null : null,
        machineKey: row.machineId,
        name: row.machineName,
      }, cloudLaneComputers),
      // A sleeping (or deleted) cloud computer is not marked offline: a send wakes it, or makes a new one.
      online: rowShowsConnected(row),
      // Always the resting form. Offline is expressed by `online: false`, which
      // dims the glyph and the whole row — a shape change on top of that would
      // be a second signal for one fact.
      mode: "glyph",
      title: row.machineName,
      sameBranchElsewhere,
    });
  }
  return markers;
}

// ── Push-divergence producer ────────────────────────────────────────────────

type BranchStateCacheKey = {
  lanes: readonly LaneSummary[];
  machines: Readonly<Record<string, CrossMachineMachineLanes>>;
  projectBinding: OpenProjectBinding | null;
  laneId: string;
  expiresAtMs: number | null;
  value: MachineBranchState[] | readonly MachineBranchState[];
};

let branchStateCache: BranchStateCacheKey | null = null;

/**
 * Cross-machine branch state for the push-divergence guard.
 *
 * `detectPushDivergence` has been receiving an empty `others` list because
 * nothing in the renderer produced cross-machine branch state. The union is that
 * producer: every union lane on the SAME branch and a DIFFERENT machine becomes
 * one `MachineBranchState`.
 *
 * Grounded in `branchRef` + `status.ahead`/`behind` exactly as
 * `toMachineBranchState` expects — no lane record in ADE carries a head sha, so
 * `headSha` stays null and the guard's ahead-based rule does the deciding.
 *
 * Offline machines are deliberately included: a machine being unreachable does
 * not make its unpushed commits safe to strand — it makes them *less* visible,
 * which is exactly when the warning is worth the most.
 */
export function selectOtherMachineBranchStates(
  state: Pick<AppState, "lanes" | "crossMachineLanesByMachineId" | "projectBinding">,
  laneId: string,
): readonly MachineBranchState[] {
  const trimmedLaneId = laneId?.trim() ?? "";
  if (!trimmedLaneId) return EMPTY_MACHINE_BRANCH_STATES;

  const cached = branchStateCache;
  if (
    cached
    && cached.laneId === trimmedLaneId
    && cached.lanes === state.lanes
    && cached.machines === state.crossMachineLanesByMachineId
    && cached.projectBinding === state.projectBinding
    && (cached.expiresAtMs == null || Date.now() < cached.expiresAtMs)
  ) {
    return cached.value;
  }

  const remember = (
    value: MachineBranchState[] | readonly MachineBranchState[],
    expiresAtMs: number | null = null,
  ): readonly MachineBranchState[] => {
    branchStateCache = {
      lanes: state.lanes,
      machines: state.crossMachineLanesByMachineId,
      projectBinding: state.projectBinding,
      laneId: trimmedLaneId,
      expiresAtMs,
      value,
    };
    return value;
  };

  const activeMachineId = state.projectBinding?.kind === "remote"
    ? state.projectBinding.targetId
    : THIS_MACHINE_ID;
  const activeMachineName = state.projectBinding?.kind === "remote"
    ? state.projectBinding.runtimeName
    : THIS_MACHINE_NAME;

  // Resolve the lane and, with it, the machine that owns it. `state.lanes`
  // belongs to the active tab binding, which may be a remote machine.
  let subjectBranch = "";
  let subjectMachineId = "";
  const localLane = state.lanes.find((lane) => lane.id === trimmedLaneId);
  if (localLane) {
    subjectBranch = normalizeBranchRef(localLane.branchRef);
    subjectMachineId = activeMachineId;
  } else {
    for (const entry of Object.values(state.crossMachineLanesByMachineId)) {
      const match = entry.lanes.find((lane) => lane.id === trimmedLaneId);
      if (!match) continue;
      subjectBranch = normalizeBranchRef(match.branchRef);
      subjectMachineId = entry.machineId;
      break;
    }
  }
  if (!subjectBranch || !subjectMachineId) return remember(EMPTY_MACHINE_BRANCH_STATES);

  const others: MachineBranchState[] = [];
  let expiresAtMs: number | null = null;
  for (const entry of Object.values(state.crossMachineLanesByMachineId)) {
    // `state.lanes` is the authoritative active-binding slice. Ignore any
    // retained union copy of that machine and add the live slice below only
    // when it is genuinely "other" than the subject.
    if (
      entry.machineId === subjectMachineId
      || entry.machineId === activeMachineId
    ) {
      continue;
    }
    if (
      !entry.online
      && (
        entry.lastSyncedAtMs == null
        || Date.now() - entry.lastSyncedAtMs > OFFLINE_DIVERGENCE_MAX_AGE_MS
      )
    ) {
      continue;
    }
    for (const lane of entry.lanes) {
      if (normalizeBranchRef(lane.branchRef) !== subjectBranch) continue;
      if (!entry.online && entry.lastSyncedAtMs != null) {
        const entryExpiresAtMs = entry.lastSyncedAtMs + OFFLINE_DIVERGENCE_MAX_AGE_MS;
        expiresAtMs = expiresAtMs == null
          ? entryExpiresAtMs
          : Math.min(expiresAtMs, entryExpiresAtMs);
      }
      others.push(
        toMachineBranchState({
          machineId: entry.machineId,
          machineName: entry.machineName,
          lane,
        }),
      );
    }
  }
  // A lane outside the active binding compares against the active binding too;
  // `state.lanes` is not necessarily This computer.
  if (subjectMachineId !== activeMachineId) {
    for (const lane of state.lanes) {
      if (normalizeBranchRef(lane.branchRef) !== subjectBranch) continue;
      others.push(
        toMachineBranchState({
          machineId: activeMachineId,
          machineName: activeMachineName,
          lane,
        }),
      );
    }
  }
  return remember(
    others.length === 0 ? EMPTY_MACHINE_BRANCH_STATES : others,
    expiresAtMs,
  );
}

/** Test seam — the branch-state memo is module state. */
export function resetCrossMachineBranchStateCacheForTest(): void {
  branchStateCache = null;
}

// ── Sync engine ─────────────────────────────────────────────────────────────

export type CrossMachineLaneScope = {
  /** Project state key of the tab whose repo the union describes. */
  scopeKey: string | null;
  /** Repo folder name, used to find the same checkout on other machines. */
  repoDisplayName: string | null;
  /** Verified local origin URL; null means this repo has no usable origin. */
  repoOriginUrl: string | null;
  /**
   * The account project id of the tab's checkout, when its machine reports
   * one. A machine joins when its project row has the same id OR the same
   * origin. Null keeps the origin join alone.
   */
  repoAccountProjectId?: string | null;
  /** Target id the tab is bound to; null when the tab is on this computer. */
  boundTargetId: string | null;
  /** Project id on the bound machine, when the tab is bound to a remote one. */
  boundProjectId: string | null;
  /** Verified local checkout of the same repo, while the tab is remote-bound. */
  thisMachineBinding?: Extract<OpenProjectBinding, { kind: "local" }> | null;
  /**
   * This computer's other checkouts of the repository: beside the tab's own
   * folder when the tab is local, beside `thisMachineBinding` when it is not.
   * Each one is read into its own slice.
   */
  thisMachineOtherBindings?: readonly Extract<OpenProjectBinding, { kind: "local" }>[];
  /** The tab's copy: its change feeds are subscribed on this address. Null: no feed. */
  tabBinding?: OpenProjectBinding | null;
};

type SyncRuntime = {
  connections: readonly RemoteRuntimeConnectionStatus[];
  scope: CrossMachineLaneScope;
  refCount: number;
  generation: number;
  /**
   * Bumped only by teardown and scope change — NOT by each refresh, the way
   * `generation` is. An in-flight read is stale as soon as a newer refresh
   * starts, but the first connection snapshot is not: it stays valid until the
   * runtime is actually torn down or retargeted.
   */
  lifecycle: number;
  disposers: Array<() => void>;
  timer: ReturnType<typeof setTimeout> | null;
  refreshTimer: ReturnType<typeof setTimeout> | null;
  refreshInFlight: boolean;
  refreshQueued: boolean;
  refreshQueuedStatus: boolean;
  /** Start time of the most recent foreign refresh, used to rate-limit events. */
  lastRefreshStartedAtMs: number | null;
  /** Open drop record per machine that is currently not connected. */
  dropsByMachineId: Map<string, MachineDrop>;
  /** Re-evaluates reachability when the next drop deadline lapses. */
  graceTimer: ReturnType<typeof setTimeout> | null;
  /** Last `lane.list` read of any depth per machine, keyed as the store is. */
  laneReadAtMsByMachineId: Map<string, number>;
  /**
   * Last `lane.list` read that asked for status, tracked separately so a run of
   * cheap identity reads cannot keep taking the cadence slot and leave every
   * machine's status frozen at whatever the first read happened to see.
   */
  laneStatusReadAtMsByMachineId: Map<string, number>;
  /**
   * Depth the next refresh may read at. Raised to `status` by the triggers that
   * mean "a person is looking at this now, or the timer came round"; left at
   * `identity` by change feeds. Consumed and reset by each refresh.
   */
  pendingLaneReadDepth: LaneReadDepth;
  /** Lane ids a completed lane read did not explain, so we stop re-asking. */
  unresolvedLaneIdsByMachineId: Map<string, Set<string>>;
  /** Machines whose brain ignored `settledLimit`; they get the legacy page. */
  legacySessionPageMachineIds: Set<string>;
  /** `connectionsReadSignature` of the last snapshot that forced a read. */
  connectionsReadSignature: string | null;
  /** The change feeds of the tab's copy, and the address they follow. */
  tabFeed: { key: string; dispose: () => void } | null;
  /**
   * Chat lifecycle listeners on each other machine the union reads, by pin key
   * (see `syncForeignChatFeeds`). They ride that copy's shared event pump.
   */
  foreignChatFeeds: Map<string, { slotId: string; dispose: () => void }>;
  /** Machines a chat event asked to read again, read together after `REFRESH_COALESCE_MS`. */
  eventReadMachineIds: Set<string>;
  /**
   * Sessions a `terminal_session_changed` event named, by machine: read one by
   * one (`session.get`) in the same window instead of the whole list.
   */
  sessionChangesByMachineId: Map<string, Map<string, TerminalSessionChangedEvent["reason"]>>;
  /** The next refresh reads every machine's whole session page (see `scheduleRefresh`). */
  fullSessionReadRequested: boolean;
  eventReadTimer: ReturnType<typeof setTimeout> | null;
};

/**
 * What we know about one machine's current disconnection.
 *
 * A drop is believed only once a reconnect attempt has run to completion and
 * failed — `connecting` seen while dropped, then a non-connected state — because
 * that is the difference between "the link blipped" and "the machine is gone".
 * `lastAttemptedAt` cannot answer this on its own: a failed RPC over an already
 * established connection stamps it too (`markCallFailure`), which is the very
 * event that starts most drops.
 */
type MachineDrop = {
  droppedAtMs: number;
  /** A dial has been observed since the drop. */
  sawAttempt: boolean;
  /** That dial has since finished without reaching `connected`. */
  attemptFailed: boolean;
};

const runtime: SyncRuntime = {
  connections: [],
  scope: {
    scopeKey: null,
    repoDisplayName: null,
    repoOriginUrl: null,
    repoAccountProjectId: null,
    boundTargetId: null,
    boundProjectId: null,
    thisMachineBinding: null,
  },
  refCount: 0,
  generation: 0,
  lifecycle: 0,
  disposers: [],
  timer: null,
  refreshTimer: null,
  refreshInFlight: false,
  refreshQueued: false,
  refreshQueuedStatus: false,
  lastRefreshStartedAtMs: null,
  dropsByMachineId: new Map(),
  graceTimer: null,
  laneReadAtMsByMachineId: new Map(),
  laneStatusReadAtMsByMachineId: new Map(),
  pendingLaneReadDepth: "identity",
  unresolvedLaneIdsByMachineId: new Map(),
  legacySessionPageMachineIds: new Set(),
  connectionsReadSignature: null,
  tabFeed: null,
  foreignChatFeeds: new Map(),
  eventReadMachineIds: new Set(),
  sessionChangesByMachineId: new Map(),
  fullSessionReadRequested: false,
  eventReadTimer: null,
};

/**
 * The read clocks of the last scope, kept across a detach. Every surface that
 * lists other machines can be parked at once (Work parks when Lanes shows, and
 * Lanes unmounts when Work shows), which detaches the union for a moment; the
 * re-attach of the same scope must not pay a full status read of every
 * machine again. A machine's kept clock counts only while its connection is
 * the same one (`connectedAt`) and connected: the first read after a
 * reconnect is never skipped. A scope change drops them.
 */
type KeptReadClocks = {
  scopeKey: string | null;
  byMachineId: Map<string, { laneReadAtMs?: number; statusReadAtMs?: number; connectedAt: string }>;
};
let keptReadClocks: KeptReadClocks | null = null;

function keepReadClocks(): void {
  const byMachineId: KeptReadClocks["byMachineId"] = new Map();
  const machineIds = new Set([
    ...runtime.laneReadAtMsByMachineId.keys(),
    ...runtime.laneStatusReadAtMsByMachineId.keys(),
  ]);
  for (const machineId of machineIds) {
    byMachineId.set(machineId, {
      laneReadAtMs: runtime.laneReadAtMsByMachineId.get(machineId),
      statusReadAtMs: runtime.laneStatusReadAtMsByMachineId.get(machineId),
      connectedAt: connectedAtOf(machineIdOfSlot(machineId)),
    });
  }
  keptReadClocks = byMachineId.size > 0 ? { scopeKey: runtime.scope.scopeKey, byMachineId } : null;
}

/** A kept clock for this machine that may still stand in for a live one, or undefined. */
function keptReadClock(machineId: string, kind: "lanes" | "status"): number | undefined {
  const kept = keptReadClocks;
  // Before this attach's first snapshot the connections are the old ones:
  // nothing proves the machine has not reconnected since.
  if (!kept || !connectionSnapshotSeen || kept.scopeKey !== runtime.scope.scopeKey) return undefined;
  const entry = kept.byMachineId.get(machineId);
  if (!entry) return undefined;
  const slotMachineId = machineIdOfSlot(machineId);
  if (slotMachineId !== THIS_MACHINE_ID) {
    const connection = runtime.connections.find((candidate) => candidate.target.id === slotMachineId);
    if (
      !connection
      || connection.state !== "connected"
      || typeof connection.reconnectingSinceMs === "number"
      || String(connection.connectedAt ?? "") !== entry.connectedAt
    ) {
      kept.byMachineId.delete(machineId);
      return undefined;
    }
  }
  return kind === "lanes" ? entry.laneReadAtMs : entry.statusReadAtMs;
}

/** `repo:<normalized origin>` of a scope, or null: a repository with no proven origin is never remembered. */
function scopeRepoKey(scope: CrossMachineLaneScope = runtime.scope): string | null {
  const identity = cachedGitRemoteIdentity(scope.repoOriginUrl ?? resolveBoundRepoOriginUrl(scope));
  return identity ? `repo:${identity}` : null;
}

/**
 * Whether a kept slice belongs in this scope's union. Never the tab's own copy
 * (the tab lists those lanes itself), and this computer's slots only where the
 * scope reads them: its main slot while the tab is on another machine, its
 * other checkouts while the scope names them.
 */
function keptSliceFitsScope(slice: CrossMachineMachineLanes, scope: CrossMachineLaneScope): boolean {
  if (machineIdOfSlot(slice.machineId) === THIS_MACHINE_ID) {
    if (slice.machineId === THIS_MACHINE_ID) return Boolean(scope.boundTargetId && scope.thisMachineBinding);
    return (scope.thisMachineOtherBindings ?? []).some(
      (binding) => checkoutSlotId(THIS_MACHINE_ID, binding.rootPath) === slice.machineId,
    );
  }
  if (scope.boundTargetId && slice.machineId === scope.boundTargetId) return false;
  if (scope.tabBinding && slice.binding?.key === scope.tabBinding.key) return false;
  return true;
}

/**
 * Fills the union from the scope's kept slices: on a scope change in place of
 * an empty union, and after the saved copy comes back (only machines with no
 * slice yet). Seeded slices start offline and unconfirmed; the connection
 * snapshot decides which are reachable.
 */
function seedKeptSlices(scope: CrossMachineLaneScope, intendedMachineIds: readonly string[] | undefined, options: { savedOnly?: boolean } = {}): void {
  const seed = keptRepoSlices(scopeRepoKey(scope), options).filter((slice) => keptSliceFitsScope(slice, scope));
  const store = rootAppStoreApi.getState();
  store.applyCrossMachineLaneScope(scope.scopeKey, intendedMachineIds, seed);
  if (seed.length === 0) return;
  const live = rootAppStoreApi.getState().crossMachineLanesByMachineId;
  // Only the slices that went in: a machine this scope already read keeps its own.
  const inserted = seed.filter((slice) => live[slice.machineId]?.lanes === slice.lanes && live[slice.machineId]?.online === false);
  markSlicesRestored(inserted.map((slice) => slice.machineId));
  if (inserted.length > 0 && connectionSnapshotSeen) applyReachability();
}

/** Notes the union's slices for its repository (memory, and the saved copy for the next launch). */
function rememberUnionSlices(): void {
  const state = rootAppStoreApi.getState();
  const repoKey = scopeRepoKey();
  if (!repoKey || state.crossMachineLaneScopeKey !== runtime.scope.scopeKey) return;
  rememberRepoSlices(
    repoKey,
    Object.values(state.crossMachineLanesByMachineId),
    // This computer's own checkouts are read from this disk; only other machines are saved.
    (slice) => machineIdOfSlot(slice.machineId) !== THIS_MACHINE_ID,
  );
}

// The saved copy for this account came back: the union shows its machines
// before they answer (only machines with no slice yet).
// The copy can come back while no surface lists other machines (the union is
// detached), or before the union has a scope: the next attach seeds from it.
let savedSeedPending = false;
onKeptSlicesRestored(() => {
  const store = rootAppStoreApi.getState();
  if (runtime.refCount === 0 || store.crossMachineLaneScopeKey !== runtime.scope.scopeKey) {
    savedSeedPending = true;
    return;
  }
  savedSeedPending = false;
  seedKeptSlices(runtime.scope, undefined, { savedOnly: true });
});

// A sign-out or another account: no slice of the last one may stay on screen.
onKeptSlicesForgotten(() => {
  const store = rootAppStoreApi.getState();
  const machineIds = Object.keys(store.crossMachineLanesByMachineId);
  if (machineIds.length > 0) store.dropCrossMachineLanes(machineIds);
  retainedSlots.clear();
  runtime.laneReadAtMsByMachineId.clear();
  runtime.laneStatusReadAtMsByMachineId.clear();
  keptReadClocks = null;
  savedSeedPending = false;
  if (runtime.refCount > 0) scheduleRefresh("status");
});

/**
 * Nobody is looking at the sidebar, so nothing is worth reading for it. The
 * union's whole cost is remote reads on other people's machines; a hidden window
 * pays it for a list that will be refreshed the moment it comes back.
 */
function isDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

function bindingKeysOf(bindings: readonly OpenProjectBinding[] | null | undefined): string {
  return (bindings ?? []).map((binding) => binding.key).join("\n");
}

function sameScope(a: CrossMachineLaneScope, b: CrossMachineLaneScope): boolean {
  return (
    a.scopeKey === b.scopeKey
    && a.repoDisplayName === b.repoDisplayName
    && a.repoOriginUrl === b.repoOriginUrl
    && (a.repoAccountProjectId ?? null) === (b.repoAccountProjectId ?? null)
    && a.boundTargetId === b.boundTargetId
    && a.boundProjectId === b.boundProjectId
    && a.thisMachineBinding?.key === b.thisMachineBinding?.key
    && bindingKeysOf(a.thisMachineOtherBindings) === bindingKeysOf(b.thisMachineOtherBindings)
    && (a.tabBinding?.key ?? null) === (b.tabBinding?.key ?? null)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decodes a foreign `lane.list` payload. Foreign data is untrusted input from
 * another process: anything that isn't lane-shaped is dropped rather than
 * rendered as a half-lane.
 */
export function decodeForeignLanes(result: unknown): LaneSummary[] {
  const list = Array.isArray(result)
    ? result
    : isRecord(result) && Array.isArray(result.lanes)
      ? result.lanes
      : [];
  const lanes: LaneSummary[] = [];
  for (const candidate of list) {
    if (!isRecord(candidate)) continue;
    if (typeof candidate.id !== "string" || !candidate.id.trim()) continue;
    if (typeof candidate.name !== "string") continue;
    if (typeof candidate.branchRef !== "string") continue;
    lanes.push(candidate as unknown as LaneSummary);
  }
  return lanes;
}

/**
 * Same contract as `decodeForeignLanes`, for `pr.listAll`.
 *
 * Validates every field the badge path actually reads, not just the joining
 * ones: a peer on an older build that omits `githubPrNumber` would render
 * "PR #undefined", and one that omits `githubUrl` would render a badge whose
 * click is a silent no-op (the foreign click-through has nowhere else to go).
 * Dropping the row shows no badge, which is honest; a half-decoded one is not.
 */
export function decodeForeignPrs(result: unknown): PrSummary[] {
  const list = Array.isArray(result)
    ? result
    : isRecord(result) && Array.isArray(result.prs)
      ? result.prs
      : [];
  const prs: PrSummary[] = [];
  for (const candidate of list) {
    if (!isRecord(candidate)) continue;
    if (typeof candidate.id !== "string" || !candidate.id.trim()) continue;
    if (typeof candidate.laneId !== "string" || !candidate.laneId.trim()) continue;
    if (typeof candidate.headBranch !== "string") continue;
    if (typeof candidate.githubPrNumber !== "number") continue;
    if (typeof candidate.githubUrl !== "string" || !candidate.githubUrl.trim()) continue;
    if (typeof candidate.state !== "string") continue;
    prs.push(candidate as unknown as PrSummary);
  }
  return prs;
}

/** Same contract as `decodeForeignLanes`, for `session.list`. */
export function decodeForeignSessions(result: unknown): TerminalSessionSummary[] {
  const list = Array.isArray(result)
    ? result
    : isRecord(result) && Array.isArray(result.sessions)
      ? result.sessions
      : [];
  const sessions: TerminalSessionSummary[] = [];
  for (const candidate of list) {
    if (!isRecord(candidate)) continue;
    if (typeof candidate.id !== "string" || !candidate.id.trim()) continue;
    if (typeof candidate.laneId !== "string" || !candidate.laneId.trim()) continue;
    // Work lists live work; the remote's archived rows (its archived lanes'
    // shells and CLIs) stay out, as they do for this machine's rows.
    if (typeof candidate.archivedAt === "string" && candidate.archivedAt) continue;
    const session = candidate as unknown as TerminalSessionSummary;
    // Older/partial remote runtimes can omit the chat projection fields. A
    // persisted chat remains `status: "running"` between turns, so an absent
    // runtimeState must not turn a quiet remote chat into an apparently active
    // row (which hides Settle from its context menu). Mirror the main-process
    // projection fallback, but never override an explicit runtime state.
    if (
      candidate.status === "running"
      && typeof candidate.toolType === "string"
      && isChatToolType(candidate.toolType)
      && candidate.runtimeState == null
    ) {
      sessions.push({
        ...session,
        runtimeState: session.pendingInputItemId ? "waiting-input" : "idle",
        currentTurnStartedAt: null,
        chatIdleSinceAt: session.chatIdleSinceAt ?? null,
      });
    } else {
      sessions.push(session);
    }
  }
  return sessions;
}

function foreignSessionListArgs(machineId: string): ListSessionsArgs {
  return runtime.legacySessionPageMachineIds.has(machineId)
    ? LEGACY_FOREIGN_SESSION_LIST_ARGS
    : FOREIGN_SESSION_LIST_ARGS;
}

function noteForeignSessionPage(machineId: string, sessions: readonly TerminalSessionSummary[]): void {
  if (runtime.legacySessionPageMachineIds.has(machineId)) return;
  let settled = 0;
  for (const session of sessions) if (session.settledAt) settled += 1;
  if (settled > FOREIGN_SETTLED_SESSION_LIMIT) runtime.legacySessionPageMachineIds.add(machineId);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Remote calls still running per machine. Giving up at `MACHINE_READ_TIMEOUT_MS`
 * does not cancel the call: the main process keeps it open for up to 25s. A
 * new read every tick on top of it piles work onto a machine that is already
 * slow (a cold Windows brain after an update), so its reads time out again
 * and Work says it could not load its chats. A machine with a call still
 * running sits the tick out instead.
 */
let machineCallsInFlight = new Map<string, number>();

function trackMachineCall<T>(machineId: string, promise: Promise<T>): Promise<T> {
  // A call that outlives a detach settles against the map it was counted in.
  const counts = machineCallsInFlight;
  counts.set(machineId, (counts.get(machineId) ?? 0) + 1);
  const settle = () => {
    const left = (counts.get(machineId) ?? 1) - 1;
    if (left > 0) counts.set(machineId, left);
    else counts.delete(machineId);
  };
  promise.then(settle, settle);
  return promise;
}

/** The origin URL of the repo the tab is showing, when the bound machine knows it. */
function resolveBoundRepoOriginUrl(scope: CrossMachineLaneScope): string | null {
  if (!scope.boundTargetId || !scope.boundProjectId) return null;
  const connection = runtime.connections.find(
    (candidate) => candidate.target.id === scope.boundTargetId,
  );
  const project = connection?.projects?.find(
    (candidate) => candidate.projectId === scope.boundProjectId,
  );
  return project?.gitOriginUrl ?? null;
}

/** Eligibility truth as of the newest snapshot this runtime has seen. */
function isMachineEligibleNow(machineId: string): boolean {
  if (machineIdOfSlot(machineId) !== machineId) {
    return resolveOtherCheckoutTargets().some((target) => target.slotId === machineId);
  }
  return resolveEligibleMachines().some((option) => option.id === machineId);
}

/** The two lane-read clocks are one fact; they are never forgotten separately. */
function forgetLaneReads(machineId: string): void {
  runtime.laneReadAtMsByMachineId.delete(machineId);
  runtime.laneStatusReadAtMsByMachineId.delete(machineId);
  keptReadClocks?.byMachineId.delete(machineId);
}

/**
 * Whether this tick should re-read a machine's lanes as well as its chats.
 * First read always does; after that the lane list has its own slow cadence.
 * A clock kept across a detach of the same scope counts as the first read's
 * (`keptReadClock`), so coming back to a page does not re-read every machine.
 */
function shouldReadLanes(machineId: string): boolean {
  const readAtMs = runtime.laneReadAtMsByMachineId.get(machineId) ?? keptReadClock(machineId, "lanes");
  return readAtMs == null || Date.now() - readAtMs >= FOREIGN_LANE_REFRESH_MS;
}

/**
 * Whether this tick may pay for a machine's lane status. Same cadence as the
 * lane read itself, on its own clock: identity reads do not count as having
 * refreshed status.
 */
function shouldReadLaneStatus(machineId: string, depth: LaneReadDepth): boolean {
  if (depth !== "status") return false;
  const readAtMs = runtime.laneStatusReadAtMsByMachineId.get(machineId) ?? keptReadClock(machineId, "status");
  return readAtMs == null || Date.now() - readAtMs >= FOREIGN_LANE_REFRESH_MS;
}

/**
 * Carries each lane's last known status across an identity read.
 *
 * `lane.list` with `includeStatus: false` still returns a `status` — a default
 * placeholder — so taking the payload at face value would blank every badge on
 * the machine. Same contract the local lane store keeps for its own metadata-
 * only refreshes.
 */
function withPreservedLaneStatus(machineId: string, lanes: LaneSummary[]): LaneSummary[] {
  const previous = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId]?.lanes;
  if (!previous?.length) return lanes;
  const previousById = new Map(previous.map((lane) => [lane.id, lane] as const));
  return lanes.map((lane) => {
    const prior = previousById.get(lane.id);
    return prior
      ? { ...lane, status: prior.status }
      : lane;
  });
}

/**
 * A chat on a lane we have no row for, that a lane read has not already failed
 * to explain.
 *
 * The second half is load-bearing. `session.list` does not filter on lane
 * status while `lane.list` asks for `includeArchived: false`, so a chat on an
 * archived lane is permanently unresolvable — and without remembering that, it
 * would demand a fresh lane read on every single tick, which is exactly the cost
 * this cadence exists to remove.
 */
function hasUnknownLaneReference(
  machineId: string,
  sessions: readonly TerminalSessionSummary[],
): boolean {
  const known = new Set(
    (rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId]?.lanes ?? [])
      .map((lane) => lane.id),
  );
  const unexplained = runtime.unresolvedLaneIdsByMachineId.get(machineId);
  return sessions.some((session) =>
    session.laneId && !known.has(session.laneId) && !unexplained?.has(session.laneId));
}

/**
 * Applies the lane cadence to one machine's read and records what it settled.
 *
 * Both read paths share this because the invariant they must not drift on is
 * "stamp the cadence only when lanes were actually read" — get that wrong on one
 * side and that machine pays the full `includeStatus` cost on every tick forever.
 */
async function resolveLaneCadence(
  machineId: string,
  prefetched: LaneSummary[] | null,
  sessions: readonly TerminalSessionSummary[],
  generation: number,
  catchUp: () => Promise<LaneSummary[]>,
  statusRead: boolean,
): Promise<LaneSummary[] | null> {
  const lanes = prefetched
    ?? (hasUnknownLaneReference(machineId, sessions) ? await catchUp() : null);
  if (!lanes) return null;
  // The catch-up read awaits the network, and a scope change in that window has
  // already cleared these maps for the new scope. Re-populating them here would
  // suppress that scope's first lane read for a full cadence.
  if (generation !== runtime.generation) return null;
  runtime.laneReadAtMsByMachineId.set(machineId, Date.now());
  // Only a read that actually resolved status may stamp the status clock. The
  // catch-up read never does — it exists to name a lane, not to price it.
  if (statusRead && prefetched) runtime.laneStatusReadAtMsByMachineId.set(machineId, Date.now());
  const known = new Set(lanes.map((lane) => lane.id));
  const unexplained = new Set<string>();
  for (const session of sessions) {
    if (session.laneId && !known.has(session.laneId)) unexplained.add(session.laneId);
  }
  if (unexplained.size > 0) runtime.unresolvedLaneIdsByMachineId.set(machineId, unexplained);
  else runtime.unresolvedLaneIdsByMachineId.delete(machineId);
  return lanes;
}

/**
 * Whether a machine's session events can be trusted to carry its session
 * lifecycle, so the cadence tick need not read its whole session page.
 *
 * The renderer cannot see its event pump's polls, so health is what it can
 * prove:
 * - this union holds a `terminal_session_changed` listener on that copy
 *   (`syncForeignChatFeeds`; dropped with the feed);
 * - the connection is connected, not inside a reconnect window, and is the
 *   same connection (`connectedAt`) the last full page was read on: a
 *   reconnect, or a drop that lost events, reads the whole page again at once;
 * - a full page was read since the listener started (`verifiedAtMs`), and the
 *   last full page agreed with what the events had said. A running row that
 *   ended, went away or appeared without an event (older than
 *   `SESSION_EVENT_GRACE_MS`) means the feed missed it: unhealthy until the
 *   next event from that machine proves it delivers again.
 * A feed that stops delivering silently is caught by the next full page,
 * which comes at most `HEALTHY_FULL_SESSION_LIST_MS` after the last one.
 */
type SessionFeedHealth = {
  verifiedAtMs: number | null;
  connectedAt: string;
  missedAtMs: number | null;
  lastEventAtMs: number | null;
};
const sessionFeedHealthByMachineId = new Map<string, SessionFeedHealth>();
/**
 * The whole session page, while the feed is healthy: once a minute, as the
 * Work list's own safety read of a remote machine
 * (`REMOTE_RUNNING_SESSION_REFRESH_INTERVAL_MS`). It bounds how stale a row
 * can be if the feed silently stops, and it is what a printing shell costs:
 * its rows change on every read, so the page never comes back "not modified".
 */
const HEALTHY_FULL_SESSION_LIST_MS = 60_000;
/** A change younger than this may still have its event on the way. */
const SESSION_EVENT_GRACE_MS = 5_000;
/** Running rows a cadence tick re-reads at most, oldest read first. */
const MAX_RUNNING_SESSION_READS = 4;
const runningRowReadAtMs = new Map<string, number>();

function noteSessionFeedEvent(machineId: string): void {
  const health = sessionFeedHealthByMachineId.get(machineId);
  if (health) health.lastEventAtMs = Date.now();
}

function sessionFeedHealthy(machineId: string, targetId: string): boolean {
  const health = sessionFeedHealthByMachineId.get(machineId);
  if (!health || health.verifiedAtMs == null) return false;
  const connection = runtime.connections.find((candidate) => candidate.target.id === targetId);
  if (!connection || connection.state !== "connected" || typeof connection.reconnectingSinceMs === "number") return false;
  if (String(connection.connectedAt ?? "") !== health.connectedAt) return false;
  if (health.missedAtMs != null && (health.lastEventAtMs ?? 0) <= health.missedAtMs) return false;
  return true;
}

/** Whether this tick must read the machine's whole session page. */
function fullSessionListDue(machineId: string, targetId: string): boolean {
  if (!sessionFeedHealthy(machineId, targetId)) return true;
  const verifiedAtMs = sessionFeedHealthByMachineId.get(machineId)?.verifiedAtMs ?? 0;
  return Date.now() - verifiedAtMs >= HEALTHY_FULL_SESSION_LIST_MS;
}

/** A full page came back: it re-verifies the feed, or shows it missed a change. */
function noteFullSessionList(
  machineId: string,
  targetId: string,
  previous: readonly TerminalSessionSummary[] | undefined,
  next: readonly TerminalSessionSummary[],
): void {
  const health = sessionFeedHealthByMachineId.get(machineId);
  if (!health) return;
  const nowMs = Date.now();
  if (health.verifiedAtMs != null && previous) {
    const olderThanGrace = (iso: string | null | undefined) => {
      const ms = iso ? Date.parse(iso) : Number.NaN;
      return Number.isFinite(ms) && nowMs - ms > SESSION_EVENT_GRACE_MS;
    };
    const nextById = new Map(next.map((session) => [session.id, session] as const));
    const previousIds = new Set(previous.map((session) => session.id));
    const missed = previous.some((session) => {
      if (session.status !== "running") return false;
      const now = nextById.get(session.id);
      // A running row that ended without an event (ends announce themselves).
      return now != null && now.status !== "running" && olderThanGrace(now.endedAt);
    }) || next.some((session) => !previousIds.has(session.id) && session.status === "running" && olderThanGrace(session.startedAt));
    if (missed) health.missedAtMs = nowMs;
  }
  health.verifiedAtMs = nowMs;
  health.connectedAt = connectedAtOf(targetId);
}

/**
 * The volatile part of a machine's running rows (the preview line and the
 * activity time a card shows): those rows only, one `session.get` each,
 * oldest read first, at most `MAX_RUNNING_SESSION_READS`. Their lifecycle
 * comes by event. With no running row nothing is read. Null when a read
 * failed: the caller reads the whole page instead.
 */
async function readRunningSessions(
  machineId: string,
  binding: OpenProjectBinding,
  track: <T>(promise: Promise<T>) => Promise<T>,
  readTimeoutMs: number,
): Promise<TerminalSessionSummary[] | null> {
  const getSession = window.ade?.sessions?.get;
  const slice = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId];
  if (!slice || !isAdeAvailable(getSession)) return null;
  const running = slice.sessions.filter((session) => session.status === "running" && !session.archivedAt);
  if (running.length === 0) return slice.sessions;
  const picked = running
    .map((session) => ({ session, readAtMs: runningRowReadAtMs.get(`${machineId}\u0000${session.id}`) ?? 0 }))
    .sort((a, b) => a.readAtMs - b.readAtMs)
    .slice(0, MAX_RUNNING_SESSION_READS)
    .map(({ session }) => session.id);
  let fresh: Array<TerminalSessionSummary | null>;
  try {
    fresh = await Promise.all(picked.map((sessionId) => withTimeout(
      track(getSession(sessionId, binding)),
      readTimeoutMs,
      `session.get on ${slice.machineName}`,
    ).then((session) => (session ?? null) as TerminalSessionSummary | null)));
  } catch {
    return null;
  }
  const nowMs = Date.now();
  const byId = new Map<string, TerminalSessionSummary | null>();
  if (runningRowReadAtMs.size > 1_000) runningRowReadAtMs.clear();
  picked.forEach((sessionId, index) => {
    runningRowReadAtMs.set(`${machineId}\u0000${sessionId}`, nowMs);
    byId.set(sessionId, fresh[index] ?? null);
  });
  const current = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId]?.sessions ?? slice.sessions;
  const out: TerminalSessionSummary[] = [];
  for (const session of current) {
    if (!byId.has(session.id)) {
      out.push(session);
      continue;
    }
    const next = byId.get(session.id);
    // Gone or archived since: its event may still be on the way; drop it now.
    if (next && !next.archivedAt) out.push(next);
  }
  return out;
}

async function readMachine(
  machineId: string,
  machineName: string,
  targetId: string,
  projectId: string,
  binding: Extract<OpenProjectBinding, { kind: "remote" }>,
  generation: number,
  depth: LaneReadDepth,
  /** `full`: read the whole session page. `auto`: the cadence tick, which may read running rows only. */
  sessionRead: "full" | "auto" = "full",
): Promise<void> {
  const store = rootAppStoreApi.getState();
  // The pinned reads route by the binding on every client: the desktop
  // preload sends them through the same remote-runtime IPC (and its
  // conditional-read cache) as any other pinned call, and ADE Web's federated
  // proxy sends them to that machine's own adapter. A raw `callAction` would
  // exist only on the desktop, and the union would read nothing on the web.
  const listLanes = window.ade?.lanes?.list;
  const listSessions = window.ade?.sessions?.list;
  const listPrs = window.ade?.prs?.listAll;
  if (!isAdeAvailable(listLanes) || !isAdeAvailable(listSessions)) {
    reportMissingMachineReadBridge(machineId, machineName, targetId, projectId, generation);
    return;
  }
  if (machineCallsInFlight.has(machineId)) return;
  const readTimeoutMs = machineReadTimeoutMs(targetId);
  const track = <T,>(promise: Promise<T>): Promise<T> => trackMachineCall(machineId, promise);
  const readLanes = (includeStatus: boolean) =>
    withTimeout(
      track(listLanes({ includeArchived: false, includeStatus }, binding)),
      readTimeoutMs,
      `lane.list on ${machineName}`,
    );
  const decodeLanes = (result: unknown, includeStatus: boolean): LaneSummary[] => {
    // An ADE Cloud lane computer exists for its one lane: its main checkout is
    // only the clone the lane came from, so the lists leave it out.
    // A computer reached through the relay has the relay's host name, so its
    // account key decides as well. The lane lists decide again when they are
    // built (`listedLanesOfMachine`): this read can come before the index knows
    // the computer.
    const connection = runtime.connections.find((candidate) => candidate.target.id === targetId);
    const cloudLaneComputer = isAdeCloudLaneComputerMachine({
      hostname: binding.hostname,
      machineKey: connection ? cloudKeyOfConnection(connection) : null,
      targetId,
    });
    const decoded = decodeForeignLanes(result);
    const lanes = cloudLaneComputer ? decoded.filter((lane) => lane.laneType !== "primary") : decoded;
    return includeStatus ? lanes : withPreservedLaneStatus(machineId, lanes);
  };
  // PRs ride the lane cadence, not the chat cadence. A PR is only ever rendered
  // by joining it to a lane, it changes on the same slow scale a lane does, and
  // the read is a foreign round trip — paying for it every ten seconds would
  // buy a fresher check dot at the cost this cadence exists to avoid.
  // Best-effort: a machine that answers `lane.list` but fails `pr.listAll` (an
  // older build, a transient error) must still contribute its lanes and chats.
  // No bound-machine skip needed: `isEligibleMachineOption` already excludes the
  // tab's machine from every target this function is called with, so the rows
  // read here are always a machine `useLanePrsByLaneId` cannot answer itself.
  const readPrs = async (): Promise<PrSummary[] | null> => {
    if (!isAdeAvailable(listPrs)) return null;
    try {
      const response = await withTimeout(
        track(listPrs(binding)),
        readTimeoutMs,
        `pr.listAll on ${machineName}`,
      );
      return decodeForeignPrs(response);
    } catch {
      return null;
    }
  };
  try {
    // A read counts toward a pinned launch's bridge only if it began after the launch
    // started (`noteChatLaunchSourceRead`), so its start is taken before anything else.
    const readStartedAtMs = Date.now();
    const statusDue = shouldReadLaneStatus(machineId, depth);
    const lanesDue = statusDue || shouldReadLanes(machineId);
    const readSessionList = () => withTimeout(
      track(listSessions(foreignSessionListArgs(machineId), binding)),
      readTimeoutMs,
      `session.list on ${machineName}`,
    );
    // While this machine's event feed is healthy, a cadence tick reads only
    // its running rows (the volatile part a card shows) instead of the whole
    // list; the list stays the safety net (`fullSessionListDue`).
    const fullList = sessionRead === "full" || fullSessionListDue(machineId, targetId);
    const previousSessions = store.crossMachineLanesByMachineId[machineId]?.sessions;
    const readSessions = async (): Promise<{ result: unknown; full: boolean }> => {
      if (!fullList) {
        const narrow = await readRunningSessions(machineId, binding, track, readTimeoutMs);
        if (narrow) return { result: narrow, full: false };
      }
      return { result: await readSessionList(), full: true };
    };
    const [laneResult, sessionRead_, duePrs] = await Promise.all([
      lanesDue ? readLanes(statusDue) : null,
      readSessions(),
      lanesDue ? readPrs() : null,
    ]);
    // Cancellation: a scope change or a newer snapshot bumped the generation
    // while this read was in flight, so its answer is about a different world.
    if (generation !== runtime.generation) return;
    const sessions = decodeForeignSessions(sessionRead_.result);
    if (sessionRead_.full) {
      noteForeignSessionPage(machineId, sessions);
      noteFullSessionList(machineId, targetId, previousSessions, sessions);
    }
    // A chat is rendered under its lane, so a chat launched on a lane this
    // machine has never reported would be invisible until the slow lane cadence
    // came round. Seeing one is the signal to pay for the lane read now.
    const lanes = await resolveLaneCadence(
      machineId,
      laneResult ? decodeLanes(laneResult, statusDue) : null,
      sessions,
      generation,
      async () => decodeLanes(await readLanes(false), false),
      statusDue,
    );
    if (generation !== runtime.generation) return;
    // On a cadence tick the PR read already went out alongside the lane read, so
    // it costs no extra latency. Only the off-cadence catch-up (a chat on a lane
    // we had never seen forces a lane read mid-tick) has to fetch here — without
    // it that lane renders with no PR badge until the next 30s tick, the exact
    // blank this change exists to remove. Deliberately NOT a blanket sequential
    // read: that would hold this machine's lanes and chats out of the store
    // behind an 8s PR timeout, and stall every other machine's cadence with it.
    const prResult = duePrs ?? (lanes && !lanesDue ? await readPrs() : null);
    if (generation !== runtime.generation) return;
    store.mergeCrossMachineLanes({
      machineId,
      machineName,
      targetId,
      projectId,
      binding,
      // Confirm reachable, never resurrect. Reachability is owned by the
      // connection snapshot and its drop deadlines; a read that was in flight
      // across a disconnect must not flip a machine the snapshot path already
      // dimmed back on — nothing would dim it again until the next snapshot
      // happens to fire. Omitting the flag retains that verdict.
      ...(isMachineEligibleNow(machineId) ? { online: true } : {}),
      ...(lanes ? { lanes } : {}),
      // Same retention contract as lanes: a PR read that failed or was not due
      // this tick omits the key, so the machine keeps what it last reported.
      ...(prResult ? { prs: prResult } : {}),
      sessions: reconcileCrossMachineOptimisticSessions(binding, sessions),
      error: null,
    });
    // Only a full page can say a launched chat is absent from it.
    if (sessionRead_.full) {
      noteChatLaunchSourceRead(chatLaunchBindingKey(binding), readStartedAtMs, new Set(sessions.map((session) => session.id)));
    }
  } catch (error) {
    if (generation !== runtime.generation) return;
    // Record the failure WITHOUT lanes/sessions: retention is the point. A
    // machine we briefly couldn't reach keeps everything it last told us.
    // Reachability follows the snapshot exactly as on success, so a machine
    // that is connected but refuses its very first read (a project folder that
    // is gone there) is a live machine with an error, which Work shows, not an
    // offline one it hides.
    const message = error instanceof Error ? error.message : String(error);
    store.mergeCrossMachineLanes({
      machineId,
      machineName,
      targetId,
      projectId,
      ...(isMachineEligibleNow(machineId) ? { online: true } : {}),
      error: message,
    });
    reportPersistentMachineReadFailure(machineId, message);
  }
}

/**
 * A client whose `window.ade` lacks the pinned list reads cannot read another
 * machine at all. That used to return silently, and the union stayed empty
 * with no trace (ADE Web before it routed pinned reads). Now the machine
 * carries the error, Work shows it, and Sentry hears of it on the signal budget.
 */
function reportMissingMachineReadBridge(
  machineId: string,
  machineName: string,
  targetId: string,
  projectId: string,
  generation: number,
): void {
  if (generation !== runtime.generation) return;
  const message = "This window cannot read other machines' lanes.";
  rootAppStoreApi.getState().mergeCrossMachineLanes({
    machineId,
    machineName,
    targetId,
    projectId,
    ...(isMachineEligibleNow(machineId) ? { online: true } : {}),
    error: message,
  });
  forwardSignalToSentry("work.machine_read_bridge_missing", { error: message });
}

/** Sends a machine's read failure to Sentry once, when Work starts showing it. */
function reportPersistentMachineReadFailure(machineId: string, message: string): void {
  const entry = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId];
  if (entry?.failedReads !== MACHINE_READ_FAILURE_NOTICE_THRESHOLD) return;
  forwardSignalToSentry("work.machine_read_failed", {
    error: message,
    failedReads: entry.failedReads,
    online: entry.online,
    hasRetainedSessions: entry.sessions.length > 0,
  });
}

async function readThisMachine(
  binding: Extract<OpenProjectBinding, { kind: "local" }>,
  generation: number,
  depth: LaneReadDepth,
  slotId: string = THIS_MACHINE_ID,
): Promise<void> {
  const store = rootAppStoreApi.getState();
  const readLanes = async (includeStatus: boolean) => {
    const lanes = await withTimeout(
      window.ade.lanes.list(
        { includeArchived: false, includeStatus },
        binding,
      ),
      MACHINE_READ_TIMEOUT_MS,
      "lane.list on This computer",
    );
    return includeStatus ? lanes : withPreservedLaneStatus(slotId, lanes);
  };
  // See `readMachine`: PRs ride the lane cadence for the same reasons, and the
  // read is best-effort — a machine that fails only this read must still
  // contribute its lanes and chats rather than falling into the error path and
  // blanking the whole slice. No active-binding skip here: this function only
  // runs when the tab is bound to a REMOTE machine (see its one caller), so
  // This Mac is never the machine `useLanePrsByLaneId` already answers.
  const readPrs = async (): Promise<PrSummary[] | null> => {
    try {
      return await withTimeout(
        window.ade.prs.listAll(binding),
        MACHINE_READ_TIMEOUT_MS,
        "pr.listAll on This Mac",
      );
    } catch {
      return null;
    }
  };
  try {
    const readStartedAtMs = Date.now();
    const statusDue = shouldReadLaneStatus(slotId, depth);
    const lanesDue = statusDue || shouldReadLanes(slotId);
    const [laneResult, sessions, duePrs] = await Promise.all([
      lanesDue ? readLanes(statusDue) : null,
      withTimeout(
        window.ade.sessions.list(
          foreignSessionListArgs(slotId),
          binding,
        ),
        MACHINE_READ_TIMEOUT_MS,
        "session.list on This computer",
      ),
      lanesDue ? readPrs() : null,
    ]);
    if (generation !== runtime.generation) return;
    noteForeignSessionPage(slotId, sessions);
    const lanes = await resolveLaneCadence(
      slotId,
      laneResult,
      sessions,
      generation,
      () => readLanes(false),
      statusDue,
    );
    if (generation !== runtime.generation) return;
    // See `readMachine`: parallel on a cadence tick, sequential only for the
    // off-cadence catch-up, so a slow PR read never holds back lanes and chats.
    const prs = duePrs ?? (lanes && !lanesDue ? await readPrs() : null);
    if (generation !== runtime.generation) return;
    store.mergeCrossMachineLanes({
      machineId: slotId,
      machineName: THIS_MACHINE_NAME,
      targetId: null,
      projectId: null,
      binding,
      online: true,
      ...(lanes ? { lanes } : {}),
      ...(prs ? { prs } : {}),
      sessions: reconcileCrossMachineOptimisticSessions(binding, sessions),
      error: null,
    });
    noteChatLaunchSourceRead(chatLaunchBindingKey(binding), readStartedAtMs, new Set(sessions.map((session) => session.id)));
  } catch (error) {
    if (generation !== runtime.generation) return;
    const message = error instanceof Error ? error.message : String(error);
    store.mergeCrossMachineLanes({
      machineId: slotId,
      machineName: THIS_MACHINE_NAME,
      targetId: null,
      projectId: null,
      binding,
      online: true,
      error: message,
    });
    reportPersistentMachineReadFailure(slotId, message);
  }
}

/**
 * The desktop reads a computer's project list when it connects, and then only
 * when something asks. A repository added there later (also one removed and
 * added again) never reached the union, so its chats stayed missing. Each
 * refresh re-reads, at most every 30 s, the list of a connected computer that
 * does not host this repository. ADE Web needs none of this: each computer
 * pushes its catalog to the tab when it changes.
 */
const PROJECT_LIST_REREAD_MS = 30_000;
const projectListReadAtMs = new Map<string, number>();

function rereadProjectListsWithoutRepo(): void {
  if (isWebClientMode()) return;
  const listProjects = window.ade?.remoteRuntime?.listProjects;
  if (!isAdeAvailable(listProjects)) return;
  const nowMs = Date.now();
  for (const option of resolveMachineOptions()) {
    if (option.repoMatch !== "missing" || !option.targetId || option.id === THIS_MACHINE_ID) continue;
    if (nowMs - (projectListReadAtMs.get(option.targetId) ?? 0) < PROJECT_LIST_REREAD_MS) continue;
    projectListReadAtMs.set(option.targetId, nowMs);
    // The read updates the connection snapshot, which re-runs the union.
    void listProjects(option.targetId).catch(() => {});
  }
}

async function runRefresh(): Promise<void> {
  rereadProjectListsWithoutRepo();
  const generation = ++runtime.generation;
  const depth = runtime.pendingLaneReadDepth;
  runtime.pendingLaneReadDepth = "identity";
  // A person is looking again (show, focus, mount, a new machine): every
  // machine's whole session page. Only the bare cadence tick may read less.
  const sessionRead: "full" | "auto" = runtime.fullSessionReadRequested ? "full" : "auto";
  runtime.fullSessionReadRequested = false;
  const scope = runtime.scope;
  const store = rootAppStoreApi.getState();
  const targets = resolveReadTargets();
  store.applyCrossMachineLaneScope(
    scope.scopeKey,
    resolveRefillIntendedMachineIds(targets, true),
  );

  // The event feeds first: a page read with its feed already listening is
  // what verifies that feed (`noteFullSessionList`).
  syncForeignChatFeeds(targets);

  // Bounded fan-out. Reads are independent, so a wedged machine costs one slot
  // for at most `MACHINE_READ_TIMEOUT_MS` and never blocks the others.
  let cursor = 0;
  const workers = new Array(Math.min(MAX_PARALLEL_MACHINE_READS, targets.length))
    .fill(null)
    .map(async () => {
      for (;;) {
        const target = targets[cursor++];
        if (!target) return;
        if (generation !== runtime.generation) return;
        await readUnionTarget(target, generation, depth, sessionRead);
      }
    });
  await Promise.all([
    ...workers,
    ...(scope.boundTargetId && scope.thisMachineBinding
      ? [readThisMachine(scope.thisMachineBinding, generation, depth)]
      : []),
    ...thisMachineOtherCheckouts().map(({ slotId, binding }) =>
      readThisMachine(binding, generation, depth, slotId)),
  ]);
}

/** The pin of one checkout the union reads on another computer. */
function bindingForUnionTarget(target: UnionReadTarget): Extract<OpenProjectBinding, { kind: "remote" }> {
  const { option, checkout } = target;
  return {
    kind: "remote",
    key: remoteProjectBindingKey(option.targetId as string, checkout.projectId),
    targetId: option.targetId as string,
    runtimeName: option.name,
    transport: option.transport ?? "ssh",
    ...(option.hostname ? { hostname: option.hostname } : {}),
    projectId: checkout.projectId,
    rootPath: checkout.rootPath,
    displayName: checkout.displayName,
  };
}

function readUnionTarget(
  target: UnionReadTarget,
  generation: number,
  depth: LaneReadDepth,
  sessionRead: "full" | "auto" = "full",
): Promise<void> {
  return readMachine(
    target.slotId,
    target.option.name,
    target.option.targetId as string,
    target.checkout.projectId,
    bindingForUnionTarget(target),
    generation,
    depth,
    sessionRead,
  );
}

/**
 * Chat lifecycle on another machine (a turn started or ended, an approval, a
 * new chat) reads that machine's chats again within `REFRESH_COALESCE_MS`
 * instead of waiting for the next `FOREIGN_MACHINE_REFRESH_MS` tick. Text
 * streaming, shell output and other events are not a reason
 * (`shouldRefreshSessionListForChatEvent`). The poll stays as the safety net.
 *
 * Each listener rides the copy's shared event pump: every online copy of the
 * project already has one for its PR events (`usePrEventToasts`), so a remote
 * copy pays no new poll for it. A copy no other listener pumps gets one
 * (5 s idle poll for a remote copy, a 45 s keep-alive for a local one).
 */
function syncForeignChatFeeds(targets: readonly UnionReadTarget[] = resolveReadTargets()): void {
  const subscribeChat = window.ade?.agentChat?.onEvent;
  const subscribeSessions = window.ade?.sessions?.onChanged;
  const wanted = new Map<string, { slotId: string; binding: OpenProjectBinding }>();
  if (runtime.refCount > 0 && (isAdeAvailable(subscribeChat) || isAdeAvailable(subscribeSessions))) {
    for (const target of targets) {
      const binding = bindingForUnionTarget(target);
      wanted.set(binding.key, { slotId: target.slotId, binding });
    }
    const scope = runtime.scope;
    if (scope.boundTargetId && scope.thisMachineBinding) {
      wanted.set(scope.thisMachineBinding.key, { slotId: THIS_MACHINE_ID, binding: scope.thisMachineBinding });
    }
    for (const { slotId, binding } of thisMachineOtherCheckouts()) wanted.set(binding.key, { slotId, binding });
    // The tab's own copy has its own feed (`retargetTabFeed`).
    if (scope.tabBinding) wanted.delete(scope.tabBinding.key);
  }
  for (const [key, feed] of runtime.foreignChatFeeds) {
    if (wanted.get(key)?.slotId === feed.slotId) continue;
    try {
      feed.dispose();
    } catch {
      // A subscription that already tore itself down is not an error here.
    }
    runtime.foreignChatFeeds.delete(key);
    // No listener, no trust: the next tick reads that machine's whole page.
    sessionFeedHealthByMachineId.delete(feed.slotId);
  }
  for (const [key, { slotId, binding }] of wanted) {
    if (runtime.foreignChatFeeds.has(key)) continue;
    const disposers: Array<() => void> = [];
    // Chat lifecycle (a turn started or ended, an approval, a new chat).
    if (isAdeAvailable(subscribeChat)) {
      disposers.push(subscribeChat((envelope) => {
        if (!shouldRefreshSessionListForChatEvent(envelope)) return;
        noteSessionFeedEvent(slotId);
        requestMachineEventRead(slotId);
      }, binding, { forcePinned: true }));
    }
    // Session lifecycle, for every kind of session and every provider's CLI:
    // ADE's own `terminal_session_changed` (created, deleted, meta-updated: a
    // rename, an archive, a settle or snooze, a status or activity change the
    // brain wrote from whatever signal the CLI gave it). PTY output and
    // resizes ride another stream and are never heard here.
    if (isAdeAvailable(subscribeSessions)) {
      disposers.push(subscribeSessions((event) => {
        noteSessionFeedEvent(slotId);
        requestMachineSessionChange(slotId, event);
      }, binding));
      // Not trusted until a whole page has been read with it listening.
      sessionFeedHealthByMachineId.set(slotId, { verifiedAtMs: null, connectedAt: "", missedAtMs: null, lastEventAtMs: null });
    }
    runtime.foreignChatFeeds.set(key, {
      slotId,
      dispose: () => {
        for (const dispose of disposers) dispose();
      },
    });
  }
}

/** Reads one machine's chats (and its lanes, when its cadence says so) after a chat event there. */
function requestMachineEventRead(slotId: string): void {
  if (runtime.refCount === 0) return;
  runtime.eventReadMachineIds.add(slotId);
  scheduleMachineEventReads();
}

/** Notes one session a machine said changed; read with the others named in the same window. */
function requestMachineSessionChange(slotId: string, event: TerminalSessionChangedEvent): void {
  if (runtime.refCount === 0 || !event?.sessionId) return;
  const changes = runtime.sessionChangesByMachineId.get(slotId) ?? new Map<string, TerminalSessionChangedEvent["reason"]>();
  // A delete is final; any other change of the same session is one re-read.
  if (changes.get(event.sessionId) !== "deleted") changes.set(event.sessionId, event.reason);
  runtime.sessionChangesByMachineId.set(slotId, changes);
  scheduleMachineEventReads();
}

function scheduleMachineEventReads(): void {
  if (runtime.eventReadTimer) return;
  runtime.eventReadTimer = setTimeout(runMachineEventReads, REFRESH_COALESCE_MS);
}

/** More sessions than this changed at once: one list read costs less than as many single reads. */
const MAX_SESSION_READS_PER_WINDOW = 6;

/** The pin a union slot is read through, or null when the scope no longer reads that slot. */
function bindingForUnionSlot(slotId: string, targets: readonly UnionReadTarget[]): OpenProjectBinding | null {
  const target = targets.find((candidate) => candidate.slotId === slotId);
  if (target) return bindingForUnionTarget(target);
  const scope = runtime.scope;
  if (slotId === THIS_MACHINE_ID && scope.boundTargetId && scope.thisMachineBinding) return scope.thisMachineBinding;
  return thisMachineOtherCheckouts().find((checkout) => checkout.slotId === slotId)?.binding ?? null;
}

function runMachineEventReads(): void {
  runtime.eventReadTimer = null;
  if (runtime.refCount === 0 || !isDocumentVisible()) {
    // Hidden: the visibility refresh reads every machine on the way back.
    runtime.eventReadMachineIds.clear();
    runtime.sessionChangesByMachineId.clear();
    return;
  }
  const generation = runtime.generation;
  const targets = resolveReadTargets();
  const scope = runtime.scope;
  // Session changes: a few named sessions are read one by one; many, or a
  // machine already due a full read, take the list read below.
  for (const [machineId, changes] of [...runtime.sessionChangesByMachineId]) {
    if (runtime.eventReadMachineIds.has(machineId)) {
      runtime.sessionChangesByMachineId.delete(machineId);
      continue;
    }
    // A read of this machine is out: these wait for it (below).
    if (machineCallsInFlight.has(machineId)) continue;
    runtime.sessionChangesByMachineId.delete(machineId);
    const binding = bindingForUnionSlot(machineId, targets);
    if (!binding) continue;
    if (changes.size > MAX_SESSION_READS_PER_WINDOW) {
      runtime.eventReadMachineIds.add(machineId);
      continue;
    }
    void readChangedSessions(machineId, binding, changes, generation);
  }
  const machineIds = [...runtime.eventReadMachineIds];
  runtime.eventReadMachineIds.clear();
  for (const machineId of machineIds) {
    // A read of this machine is already out; it may have started before the
    // event, so the event waits for it and reads once more.
    if (machineCallsInFlight.has(machineId)) {
      requestMachineEventRead(machineId);
      continue;
    }
    const target = targets.find((candidate) => candidate.slotId === machineId);
    if (target) {
      void readUnionTarget(target, generation, "identity");
      continue;
    }
    if (machineId === THIS_MACHINE_ID && scope.boundTargetId && scope.thisMachineBinding) {
      void readThisMachine(scope.thisMachineBinding, generation, "identity");
      continue;
    }
    const local = thisMachineOtherCheckouts().find((checkout) => checkout.slotId === machineId);
    if (local) void readThisMachine(local.binding, generation, "identity", local.slotId);
  }
  // Session changes held back behind a read that was out: once more after it.
  if (runtime.sessionChangesByMachineId.size > 0) scheduleMachineEventReads();
}

/**
 * The sessions a machine named in `terminal_session_changed`, read one by one
 * (`session.get`, the same chat projection as `session.list`) and patched into
 * its slice, instead of its whole session page. A read that fails, or a
 * session on a lane the slice does not know, falls back to the machine's
 * normal read.
 */
async function readChangedSessions(
  machineId: string,
  binding: OpenProjectBinding,
  changes: ReadonlyMap<string, TerminalSessionChangedEvent["reason"]>,
  generation: number,
): Promise<void> {
  const getSession = window.ade?.sessions?.get;
  const entry = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId];
  if (!entry || !isAdeAvailable(getSession)) {
    requestMachineEventRead(machineId);
    return;
  }
  const readTimeoutMs = binding.kind === "remote" ? machineReadTimeoutMs(binding.targetId) : MACHINE_READ_TIMEOUT_MS;
  const reads = [...changes].map(async ([sessionId, reason]) => {
    if (reason === "deleted") return { sessionId, session: null as TerminalSessionSummary | null };
    const session = await withTimeout(
      trackMachineCall(machineId, getSession(sessionId, binding)),
      readTimeoutMs,
      `session.get on ${entry.machineName}`,
    );
    return { sessionId, session: (session ?? null) as TerminalSessionSummary | null };
  });
  let results: Array<{ sessionId: string; session: TerminalSessionSummary | null }>;
  try {
    results = await Promise.all(reads);
  } catch {
    if (generation === runtime.generation) requestMachineEventRead(machineId);
    return;
  }
  if (generation !== runtime.generation) return;
  const current = rootAppStoreApi.getState().crossMachineLanesByMachineId[machineId];
  if (!current) return;
  const knownLaneIds = new Set(current.lanes.map((lane) => lane.id));
  const byId = new Map(current.sessions.map((session) => [session.id, session] as const));
  const added: TerminalSessionSummary[] = [];
  let laneUnknown = false;
  for (const { sessionId, session } of results) {
    // Gone, or archived (the slice lists no archived rows, as its page does).
    if (!session || session.archivedAt) {
      byId.delete(sessionId);
      continue;
    }
    if (session.laneId && !knownLaneIds.has(session.laneId)) laneUnknown = true;
    if (byId.has(sessionId)) byId.set(sessionId, session);
    else added.push(session);
  }
  rootAppStoreApi.getState().mergeCrossMachineLanes({
    machineId,
    machineName: current.machineName,
    sessions: reconcileCrossMachineOptimisticSessions(binding, [...added, ...byId.values()]),
  });
  // A session on a lane this slice has never listed: its lane read names it.
  if (laneUnknown) requestMachineEventRead(machineId);
}

function disposeForeignChatFeeds(): void {
  sessionFeedHealthByMachineId.clear();
  for (const feed of runtime.foreignChatFeeds.values()) {
    try {
      feed.dispose();
    } catch {
      // A subscription that already tore itself down is not an error here.
    }
  }
  runtime.foreignChatFeeds.clear();
  if (runtime.eventReadTimer) {
    clearTimeout(runtime.eventReadTimer);
    runtime.eventReadTimer = null;
  }
  runtime.eventReadMachineIds.clear();
  runtime.sessionChangesByMachineId.clear();
}

/** One checkout to read for the union: a machine's first checkout, or another one under its own slot. */
type UnionReadTarget = {
  slotId: string;
  option: LaneMachineOption;
  checkout: { projectId: string; rootPath: string; displayName: string };
};

function resolveReadTargets(): UnionReadTarget[] {
  const targets: UnionReadTarget[] = resolveEligibleMachines().map((option) => ({
    slotId: option.id,
    option,
    checkout: {
      projectId: option.project?.projectId as string,
      rootPath: option.project?.rootPath as string,
      displayName: option.project?.displayName as string,
    },
  }));
  return [...targets, ...resolveOtherCheckoutTargets()];
}

/**
 * The other checkouts of this repository on each connected computer, the
 * tab's own computer included: every checkout of the project lists its rows.
 * ADE Cloud computers are left out; each holds one checkout of a project, and
 * their saved chats are keyed on the computer.
 */
function resolveOtherCheckoutTargets(): UnionReadTarget[] {
  const scope = runtime.scope;
  const repoIdentity = cachedGitRemoteIdentity(scope.repoOriginUrl ?? resolveBoundRepoOriginUrl(scope));
  const repoAccountProjectId = scope.repoAccountProjectId?.trim() || null;
  if (!repoIdentity && !repoAccountProjectId) return [];
  const targets: UnionReadTarget[] = [];
  for (const option of resolveMachineOptions()) {
    if (option.id === THIS_MACHINE_ID || !option.targetId) continue;
    if (!option.isBound && !isEligibleMachineOption(option)) continue;
    if (isCloudConnectionTarget(option.targetId) || asleepOnItsConnection(option.id)) continue;
    const connection = runtime.connections.find((candidate) => candidate.target.id === option.targetId);
    const keepProjectId = option.isBound ? scope.boundProjectId : option.project?.projectId ?? null;
    for (const checkout of otherMatchedCheckouts(connection?.projects ?? [], repoIdentity, repoAccountProjectId, keepProjectId)) {
      targets.push({ slotId: checkoutSlotId(option.id, checkout.projectId), option, checkout });
    }
  }
  return targets;
}

/** This computer's other checkouts of the repository, each under its own slot. */
function thisMachineOtherCheckouts(): Array<{ slotId: string; binding: Extract<OpenProjectBinding, { kind: "local" }> }> {
  return (runtime.scope.thisMachineOtherBindings ?? []).map((binding) => ({
    slotId: checkoutSlotId(THIS_MACHINE_ID, binding.rootPath),
    binding,
  }));
}

/**
 * The union slice id for a call-routing binding: the slice that reads that
 * checkout, or the machine id when no slice does. A second checkout on a
 * machine has a slice id of its own, so joins on the union (lane keys, a
 * chat's lane, a lane link) go through this, not `machineIdForBinding`.
 */
export function unionSlotIdForBinding(binding: OpenProjectBinding | null | undefined): string {
  const machineId = machineIdForBinding(binding);
  if (!binding) return machineId;
  const live = rootAppStoreApi.getState().crossMachineLanesByMachineId ?? {};
  for (const entry of Object.values(live)) {
    if (entry.binding?.key === binding.key) return entry.machineId;
  }
  return retainedEntryForPin(binding)?.machineId ?? machineId;
}

/**
 * @param depth `status` for the triggers that justify paying for git status —
 * the surface being mounted, retargeted, or looked at again, a machine
 * appearing, and the poll timer coming round. Change feeds leave it at
 * `identity`; see {@link LaneReadDepth}. Identity events coalesce onto the
 * existing foreign cadence instead of restarting it.
 */
function scheduleRefresh(depth: LaneReadDepth = "identity", options: { fromTimer?: boolean } = {}): void {
  const force = depth === "status";
  if (force) runtime.pendingLaneReadDepth = "status";
  // Every status trigger but the bare cadence tick (show, focus, mount, scope,
  // a connection change, a machine asked for) reads whole session pages.
  if (force && !options.fromTimer) runtime.fullSessionReadRequested = true;
  // Hidden windows read nothing at all. The visibility listener in `attach`
  // calls straight back here on the way in, so the list is refreshed once,
  // immediately, when it can actually be seen again.
  if (!isDocumentVisible()) {
    if (force && runtime.refreshTimer) {
      clearTimeout(runtime.refreshTimer);
      runtime.refreshTimer = null;
    }
    return;
  }
  // A change feed is not a reason to pull the foreign poll forward. The active
  // machine still updates through its own event path; the union's foreign reads
  // stay bounded even when shell output produces frequent session events.
  if (runtime.refreshTimer && !force) return;
  if (runtime.refreshTimer) {
    clearTimeout(runtime.refreshTimer);
    runtime.refreshTimer = null;
  }
  if (runtime.refreshInFlight) {
    runtime.refreshQueued = true;
    runtime.refreshQueuedStatus ||= force;
    return;
  }
  if (runtime.timer) return;
  const elapsedSinceLastRefresh = runtime.lastRefreshStartedAtMs == null
    ? null
    : Date.now() - runtime.lastRefreshStartedAtMs;
  const delay = force || elapsedSinceLastRefresh == null
    ? REFRESH_COALESCE_MS
    : Math.max(REFRESH_COALESCE_MS, FOREIGN_MACHINE_REFRESH_MS - elapsedSinceLastRefresh);
  runtime.timer = setTimeout(() => {
    runtime.timer = null;
    // A refresh outlives its own runtime: reads are bounded but slow, and
    // teardown does not cancel them. Bookkeeping from a run whose runtime has
    // since been torn down would re-arm a poll timer nobody is subscribed to,
    // and leave `refreshInFlight` set for whoever mounts next — which then never
    // schedules anything at all.
    const lifecycle = runtime.lifecycle;
    runtime.refreshInFlight = true;
    runtime.lastRefreshStartedAtMs = Date.now();
    void runRefresh()
      .catch(() => {})
      .finally(() => {
        if (lifecycle !== runtime.lifecycle) return;
        runtime.refreshInFlight = false;
        if (runtime.refCount === 0) return;
        if (runtime.refreshQueued) {
          const queuedDepth: LaneReadDepth = runtime.refreshQueuedStatus ? "status" : "identity";
          runtime.refreshQueued = false;
          runtime.refreshQueuedStatus = false;
          scheduleRefresh(queuedDepth);
          return;
        }
        if (!isDocumentVisible()) return;
        runtime.refreshTimer = setTimeout(() => {
          runtime.refreshTimer = null;
          // The timer is the one caller that is allowed to price lanes without
          // anyone asking. Its own period is the chat cadence; the lane status
          // cadence gates it down to `FOREIGN_LANE_REFRESH_MS` per machine.
          scheduleRefresh("status", { fromTimer: true });
        }, FOREIGN_MACHINE_REFRESH_MS);
      });
  }, delay);
}

/**
 * The machines that can contribute rows for the current scope: connected AND
 * still hosting this repository, excluding This computer and the tab's own binding
 * (both of which the primary list already owns).
 *
 * Reachability and the read list share this one definition on purpose. When they
 * were computed separately, a machine that reconnected after the repo had been
 * removed there stayed `online` — connected, so never hidden — while the read
 * list dropped it, so its rows were never refreshed either: permanently visible,
 * permanently stale.
 */
function resolveMachineOptions(): LaneMachineOption[] {
  const scope = runtime.scope;
  return deriveLaneMachineOptions({
    connections: runtime.connections,
    boundTargetId: scope.boundTargetId,
    repoOriginUrl: scope.repoOriginUrl ?? resolveBoundRepoOriginUrl(scope),
    repoAccountProjectId: scope.repoAccountProjectId ?? null,
    repoDisplayName: scope.repoDisplayName,
  });
}

function isEligibleMachineOption(option: LaneMachineOption): boolean {
  const scope = runtime.scope;
  return (
    option.id !== THIS_MACHINE_ID
    && option.id !== (scope.boundTargetId ?? THIS_MACHINE_ID)
    && Boolean(option.targetId)
    && Boolean(option.project?.projectId)
    && option.repoMatch === "matched"
  );
}

function resolveEligibleMachines(): LaneMachineOption[] {
  const eligible: LaneMachineOption[] = [];
  for (const [machineId, machine] of resolveMachineConnectivity()) {
    // Not read while asleep: a late read would mark its rows live again.
    if (machine.eligible && machine.option && !asleepOnItsConnection(machineId)) eligible.push(machine.option);
  }
  return eligible;
}

/**
 * Machine membership for one refill, independent of which slices have arrived.
 *
 * Existing intended ids include retained offline machines; `applyReachability`
 * removes them only when its normal forgotten verdict fires. Eligible targets
 * and the local counterpart are added before any read starts, so a slow slice
 * remains distinguishable from a removed machine throughout the refill.
 */
function resolveRefillIntendedMachineIds(
  targets: readonly UnionReadTarget[],
  preserveExisting: boolean,
): string[] {
  const store = rootAppStoreApi.getState();
  const intended = new Set<string>();
  if (preserveExisting) {
    for (const machineId of (
      store.crossMachineLaneIntendedMachineIds
      ?? Object.keys(store.crossMachineLanesByMachineId)
    )) {
      intended.add(machineId);
    }
  }
  for (const target of targets) intended.add(target.slotId);
  if (runtime.scope.boundTargetId && runtime.scope.thisMachineBinding) {
    intended.add(THIS_MACHINE_ID);
  }
  for (const { slotId } of thisMachineOtherCheckouts()) intended.add(slotId);
  return Array.from(intended).sort();
}

/**
 * What the newest snapshot says about one machine. A machine that is not in the
 * snapshot at all has no entry here — absence in the map IS that fact, which is
 * why there is no "gone" state to represent.
 */
type MachineConnectivity = {
  state: RemoteRuntimeConnectionState;
  /** Present only for connected machines: the match needs their project list. */
  option: LaneMachineOption | null;
  eligible: boolean;
  /** The person disconnected it: its rows leave at once, with no floor. */
  userDisconnected: boolean;
  /** Shown connected during a reconnect window: when it really dropped. */
  reconnectingSinceMs: number | null;
};

function resolveMachineConnectivity(): Map<string, MachineConnectivity> {
  const byMachineId = new Map<string, MachineConnectivity>();
  for (const connection of runtime.connections) {
    byMachineId.set(connection.target.id, {
      state: connection.state,
      option: null,
      eligible: false,
      userDisconnected: connection.reconnectBlocked === "disconnected",
      reconnectingSinceMs: typeof connection.reconnectingSinceMs === "number" ? connection.reconnectingSinceMs : null,
    });
  }
  // `deriveLaneMachineOptions` only returns connected machines, so anything it
  // names is connected and carries a usable repo verdict.
  for (const option of resolveMachineOptions()) {
    if (option.id === THIS_MACHINE_ID) continue;
    const known = byMachineId.get(option.id);
    if (known) {
      known.option = option;
      known.eligible = isEligibleMachineOption(option);
      continue;
    }
    byMachineId.set(option.id, {
      state: "connected",
      option,
      eligible: isEligibleMachineOption(option),
      userDisconnected: false,
      reconnectingSinceMs: null,
    });
  }
  return byMachineId;
}

/**
 * Decides, from the latest connection snapshot, which machines Work shows as
 * live, which it dims, and which it forgets.
 *
 * Three verdicts, and the difference between them is what this whole module is
 * about:
 *
 * - LIVE. Connected and still hosting this repository.
 * - DIMMED. Its lanes and chats stay on screen, collapsed and inert, because a
 *   machine being asleep does not make the work on it stop existing — and
 *   yanking a lane group out of the list on every wifi blip is what made
 *   machines look like they vanish. Believing a drop takes at least
 *   `UNREACHABLE_FLOOR_MS`, and at most `UNREACHABLE_CEILING_MS` when no attempt
 *   ever completes. A machine that is CONNECTED but whose repository we cannot
 *   re-prove dims on the same floor: it is not being read, so calling it live is
 *   a lie — but it is not removed, because absence of proof is not proof of
 *   absence and a project list that has not caught up after a reconnect must not
 *   read as "the repo is gone".
 * - FORGOTTEN. Three things earn removal: the machine is gone from the
 *   connection snapshot entirely (unpaired or deleted — nothing will ever
 *   refresh it again); it is connected and positively reports the repository
 *   missing, with an origin to prove it by (the case #941 was about); or it has
 *   been dimmed for `OFFLINE_RETENTION_MS`.
 *
 * The floor and the ceiling are one deadline, not two rules: `UNREACHABLE_FLOOR_MS`
 * is never above `UNREACHABLE_CEILING_MS`, so a machine is simply held until the
 * one that applies.
 */
function applyReachability(): void {
  const store = rootAppStoreApi.getState();
  const nowMs = Date.now();
  const connectivity = resolveMachineConnectivity();
  const reachable: string[] = [];
  const forgotten: string[] = [];
  let soonestDeadlineMs: number | null = null;
  const noteDeadline = (deadlineMs: number) => {
    // A deadline already passed has nothing left to wait for; scheduling it
    // would re-run this pass at once, every time.
    if (deadlineMs <= nowMs) return;
    if (soonestDeadlineMs == null || deadlineMs < soonestDeadlineMs) {
      soonestDeadlineMs = deadlineMs;
    }
  };

  for (const [machineId, machine] of connectivity) {
    if (!machine.eligible) continue;
    if (machine.reconnectingSinceMs != null) {
      // An ADE Cloud computer the account says went to sleep has no blip to
      // wait out: its rows dim now, and its saved chats show.
      if (restingCloud.machineIds.has(machineId)) continue;
      // Shown connected while it reconnects, but it dropped then: the floor
      // runs from the drop, so every client hides it at the same moment.
      // A record older than this reconnect is from an earlier drop: the floor
      // (and the asleep check, which reads it) runs from this one.
      const known = runtime.dropsByMachineId.get(machineId);
      const drop = known && known.droppedAtMs >= machine.reconnectingSinceMs
        ? known
        : { droppedAtMs: machine.reconnectingSinceMs, sawAttempt: true, attemptFailed: false };
      runtime.dropsByMachineId.set(machineId, drop);
      const dimAtMs = drop.droppedAtMs + UNREACHABLE_FLOOR_MS;
      if (nowMs < dimAtMs) {
        reachable.push(machineId);
        noteDeadline(dimAtMs);
      }
      continue;
    }
    // The account says it went to sleep while its connection still reads
    // connected (a relay can hold the connection open for a while): its rows
    // dim now. A new connection (it was woken) clears the mark.
    if (asleepOnItsConnection(machineId)) continue;
    runtime.dropsByMachineId.delete(machineId);
    restingCloud.machineIds.delete(machineId);
    reachable.push(machineId);
  }
  // A computer's other checkouts follow its verdict; this computer's are always live.
  const otherSlotIds = new Set<string>();
  const reachableMachineIds = new Set(reachable);
  for (const { slotId } of resolveOtherCheckoutTargets()) {
    otherSlotIds.add(slotId);
    // The tab's own computer is never one of the union's machines, so it is
    // not in `reachable`; its other checkouts are listed only while it is connected.
    const slotMachineId = machineIdOfSlot(slotId);
    if (reachableMachineIds.has(slotMachineId) || slotMachineId === runtime.scope.boundTargetId) {
      runtime.dropsByMachineId.delete(slotId);
      reachable.push(slotId);
    }
  }
  const localSlotIds = new Set(thisMachineOtherCheckouts().map(({ slotId }) => slotId));
  for (const slotId of localSlotIds) reachable.push(slotId);
  const scopedMachineIds = new Set([
    ...Object.keys(store.crossMachineLanesByMachineId),
    ...(store.crossMachineLaneIntendedMachineIds ?? []),
  ]);
  for (const machineId of scopedMachineIds) {
    const entry = store.crossMachineLanesByMachineId[machineId] ?? null;
    const slotMachineId = machineIdOfSlot(machineId);
    // This computer is not a connection target and is always reachable; holding a
    // drop record for it would leak a map entry nothing can ever clear. Another
    // checkout of it leaves when the tab's scope no longer names it.
    if (slotMachineId === THIS_MACHINE_ID) {
      if (machineId !== THIS_MACHINE_ID && !localSlotIds.has(machineId)) forgotten.push(machineId);
      continue;
    }
    // A deleted computer's saved chats belong to no connection; the list read owns it.
    if (isSavedChatsMachineId(machineId)) continue;
    // Another checkout on a computer: read while it is listed, verdict from its computer.
    if (otherSlotIds.has(machineId)) continue;
    const machine = connectivity.get(slotMachineId);
    if (slotMachineId === machineId && machine?.eligible) continue;

    if (!machine) {
      forgotten.push(machineId);
      continue;
    }
    if (slotMachineId !== machineId && machine.state === "connected") {
      // Connected, and its project list no longer names this checkout: it was
      // removed there. An empty list after a reconnect proves nothing yet.
      const projects = runtime.connections.find((candidate) => candidate.target.id === slotMachineId)?.projects ?? [];
      if (projects.length > 0 && !projects.some((project) => checkoutSlotId(slotMachineId, project.projectId) === machineId)) {
        forgotten.push(machineId);
        continue;
      }
    }
    // Only an origin can prove a repository absent. `repoMatchFor` will say
    // "missing" off a folder-name mismatch alone, and the scope's origin URL is
    // re-resolved from the bound machine — so it can be transiently null while
    // that machine blips. Deleting rows on that evidence is not recoverable.
    // Nor can an empty project list: a computer that just woke or reconnected
    // reads connected before its list arrives, and forgetting it then closed
    // its open chat.
    if (
      machine.state === "connected"
      && machine.option?.repoMatch === "missing"
      && (runtime.connections.find((candidate) => candidate.target.id === slotMachineId)?.projects?.length ?? 0) > 0
      && (runtime.scope.repoOriginUrl ?? resolveBoundRepoOriginUrl(runtime.scope))
    ) {
      forgotten.push(machineId);
      continue;
    }

    const drop = runtime.dropsByMachineId.get(machineId)
      ?? (entry?.online !== false
        ? { droppedAtMs: nowMs, sawAttempt: false, attemptFailed: false }
        // Already dimmed with no drop record: a remount cleared the records
        // while the store slice survived. A fresh record would restart the floor
        // and flash the machine back to live, so the standing verdict is kept
        // and only the retention deadline is re-anchored — to the last
        // successful read, the closest thing to when it stopped answering.
        : { droppedAtMs: entry.lastSyncedAtMs ?? nowMs, sawAttempt: true, attemptFailed: true });
    if (machine.state === "connecting") drop.sawAttempt = true;
    else if (drop.sawAttempt) drop.attemptFailed = true;
    runtime.dropsByMachineId.set(machineId, drop);

    // The person's own Disconnect is not a blip to wait out: its rows leave
    // now, with no floor, and only the retention below still applies. Nor is
    // an ADE Cloud computer the account says went to sleep.
    if (!machine.userDisconnected && !restingCloud.machineIds.has(machineId)) {
      // `idle` means the target is not dialing and will not start on its own,
      // and `connected` means it answers but cannot be read for this
      // repository — in both cases there is no attempt left to wait for.
      const answered = drop.attemptFailed
        || machine.state === "idle"
        || machine.state === "connected";
      const dimAtMs = drop.droppedAtMs
        + (answered ? UNREACHABLE_FLOOR_MS : UNREACHABLE_CEILING_MS);
      // A machine that is already dimmed stays dimmed until it is eligible
      // again, whatever the deadline says — the verdict is the store's, not
      // this tick's.
      if (entry?.online !== false && nowMs < dimAtMs) {
        if (entry) reachable.push(machineId);
        noteDeadline(dimAtMs);
        continue;
      }
    }
    // Saved chats stay readable however long the computer has been away.
    if (nowMs - drop.droppedAtMs >= OFFLINE_RETENTION_MS && !entry?.sessions.some((session) => session.cloudSavedCopy)) {
      forgotten.push(machineId);
      continue;
    }
    noteDeadline(drop.droppedAtMs + OFFLINE_RETENTION_MS);
  }

  if (forgotten.length > 0) {
    for (const machineId of forgotten) {
      runtime.dropsByMachineId.delete(machineId);
      forgetLaneReads(machineId);
      runtime.unresolvedLaneIdsByMachineId.delete(machineId);
      runtime.legacySessionPageMachineIds.delete(machineId);
    }
    store.dropCrossMachineLanes(forgotten);
  }
  const reachableIds = new Set(reachable);
  const dimmed = Object.entries(store.crossMachineLanesByMachineId).some(([machineId, entry]) =>
    entry.online && machineIdOfSlot(machineId) !== THIS_MACHINE_ID && !reachableIds.has(machineId) && !forgotten.includes(machineId));
  store.setCrossMachineMachinesOnline(reachable);
  // Reconnecting: held through a drop (inside its redial floor, still online),
  // or dimmed past the floor while this app still redials it fast. Both are
  // listed with what they last sent, marked as not current; a machine given
  // up on (no redial, or past the fast window) is offline.
  const reconnecting = reachable.filter((machineId) => runtime.dropsByMachineId.has(machineId));
  for (const machineId of scopedMachineIds) {
    if (reachableIds.has(machineId) || forgotten.includes(machineId)) continue;
    if (isSavedChatsMachineId(machineId) || restingCloud.machineIds.has(machineId)) continue;
    const slotMachineId = machineIdOfSlot(machineId);
    if (slotMachineId === THIS_MACHINE_ID) continue;
    const droppedAtMs = redialingSinceMs(slotMachineId, runtime.dropsByMachineId.get(machineId)?.droppedAtMs ?? null);
    if (droppedAtMs == null) continue;
    const untilMs = droppedAtMs + REDIAL_ROWS_WINDOW_MS;
    if (nowMs >= untilMs) continue;
    reconnecting.push(machineId);
    noteDeadline(untilMs);
  }
  setReconnectingMachineIds(reconnecting);
  // A machine whose rows just dimmed may be an ADE Cloud computer that fell
  // asleep: its saved chats take over its rows now, not at the next snapshot
  // (ADE Web's relay can keep the connection up, so none may come).
  if (dimmed && connectionSnapshotSeen) scheduleCloudSavedChatsRefresh(savedChatsContext, { force: true });

  if (runtime.graceTimer) {
    clearTimeout(runtime.graceTimer);
    runtime.graceTimer = null;
  }
  // Nothing else re-runs this on its own: a machine held through its floor
  // produces no further snapshot, so without this the row would stay bright
  // indefinitely after a real disconnect.
  if (soonestDeadlineMs != null) {
    runtime.graceTimer = setTimeout(() => {
      runtime.graceTimer = null;
      applyReachability();
    }, Math.max(0, soonestDeadlineMs - nowMs));
  }
}

/**
 * ADE Cloud computers whose connection dropped and that the account lists as
 * asleep or stopped. A turn that ran there stopped with the computer, so the
 * rows take the saved state at once instead of after `UNREACHABLE_FLOOR_MS`.
 */
const restingCloud: {
  /**
   * Machine id → null when it rests with its connection dropped, or the
   * connection's `connectedAt` when the account named it asleep while that
   * connection still read connected.
   */
  machineIds: Map<string, string | null>;
  probeTimer: ReturnType<typeof setTimeout> | null;
  probing: boolean;
  turnWatchTimer: ReturnType<typeof setTimeout> | null;
  turnWatchReading: boolean;
  /** The resting computers the watch reads for alone, and since when, for its back-off. */
  restWatch: { ids: string; sinceMs: number; gapMs: number } | null;
} = { machineIds: new Map(), probeTimer: null, probing: false, turnWatchTimer: null, turnWatchReading: false, restWatch: null };
/** How soon a dropped ADE Cloud computer is asked about again, while its floor runs. */
const RESTING_CLOUD_PROBE_GAP_MS = 8_000;
/** How often the account is asked about an ADE Cloud computer while a turn runs there, or while it rests. */
const CLOUD_TURN_WATCH_MS = 4_000;
/**
 * A computer that only rests is read every `CLOUD_TURN_WATCH_MS` for this long
 * (a wake from another device shows within seconds), then less often, the gap
 * doubling up to `CLOUD_REST_WATCH_MAX_MS`: a cloud chat left open on an asleep
 * computer must not read the account every 4 s for hours.
 */
const CLOUD_REST_WATCH_FAST_MS = 60_000;
const CLOUD_REST_WATCH_MAX_MS = 30_000;

/** The wait before the next read of the account's cloud computers. */
function nextCloudWatchGapMs(nowMs: number): number {
  if (cloudConnectionsWithLiveTurns().length > 0) {
    restingCloud.restWatch = null;
    return CLOUD_TURN_WATCH_MS;
  }
  const ids = restingDroppedCloudConnections().map((connection) => connection.target.id).sort().join("\n");
  const watch = restingCloud.restWatch;
  if (!watch || watch.ids !== ids) {
    restingCloud.restWatch = { ids, sinceMs: nowMs, gapMs: CLOUD_TURN_WATCH_MS };
    return CLOUD_TURN_WATCH_MS;
  }
  if (nowMs - watch.sinceMs < CLOUD_REST_WATCH_FAST_MS) return CLOUD_TURN_WATCH_MS;
  watch.gapMs = Math.min(watch.gapMs * 2, CLOUD_REST_WATCH_MAX_MS);
  return watch.gapMs;
}

/**
 * Views on screen that show an ADE Cloud computer's work: a Work list with a
 * cloud row, an open chat on a cloud computer. The account is asked about a
 * cloud computer every few seconds only while one shows.
 */
let cloudViewsOnScreen = 0;

/**
 * False under a page that stays mounted while another page is in front (the
 * Work and Lanes pages): its cloud rows and chats are not on screen then.
 */
export const CloudViewsShownContext = createContext(true);

/** While `active` and its page is in front, this view shows an ADE Cloud computer's work (see `cloudViewsOnScreen`). */
export function useCloudViewOnScreen(active: boolean): void {
  const shown = useContext(CloudViewsShownContext);
  const onScreen = active && shown;
  useEffect(() => {
    if (!onScreen) return undefined;
    cloudViewsOnScreen += 1;
    syncCloudTurnWatch();
    return () => {
      cloudViewsOnScreen -= 1;
      syncCloudTurnWatch();
    };
  }, [onScreen]);
}

/** Another machine of the project that is being redialled, for a list that says so. */
export type ReconnectingMachine = { machineId: string; machineName: string; updatedAtMs: number | null };

const NO_RECONNECTING_MACHINES: readonly ReconnectingMachine[] = [];

/**
 * The other machines of the union that are reconnecting (held through a drop,
 * or dimmed while this app still redials them fast; see `applyReachability`)
 * and still list work. `updatedAtMs` is when their list was last read. Only
 * the store's slices and the freshness marks are read: nothing ticks.
 */
export function useReconnectingForeignMachines(): readonly ReconnectingMachine[] {
  const { reconnectingMachineIds } = useCrossMachineFreshness();
  const machines = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  return useMemo(() => {
    if (reconnectingMachineIds.length === 0) return NO_RECONNECTING_MACHINES;
    const out: ReconnectingMachine[] = [];
    for (const machineId of reconnectingMachineIds) {
      const entry = machines?.[machineId];
      if (!entry || (entry.sessions.length === 0 && entry.lanes.length === 0)) continue;
      out.push({ machineId, machineName: entry.machineName, updatedAtMs: entry.lastSyncedAtMs ?? entry.lanesSyncedAtMs ?? null });
    }
    return out.length > 0 ? out : NO_RECONNECTING_MACHINES;
  }, [machines, reconnectingMachineIds]);
}

/** Connects asked for by the resting watch, by connection target: one at a time per computer. */
const backgroundWakeConnects = new Set<string>();

/** First wait after a failed connect to a computer woken elsewhere; it doubles up to the cap. */
const WOKEN_CONNECT_RETRY_MIN_MS = 8_000;
const WOKEN_CONNECT_RETRY_MAX_MS = 5 * 60_000;

/**
 * Failed connects to a computer the account says runs, by connection target.
 * Its brain may not answer yet (or at all): the next try waits longer each
 * time, instead of a dial at every 4 s read.
 */
const wokenConnectRetries = new Map<string, { failures: number; nextAtMs: number }>();

/** The connection's `connectedAt`, as the mark of one connection. */
function connectedAtOf(machineId: string): string {
  const connection = runtime.connections.find((candidate) => candidate.target.id === machineId);
  return String(connection?.connectedAt ?? "");
}

/**
 * Whether the account named this ADE Cloud computer asleep while its current
 * connection still reads connected. A new connection (it was woken) ends it.
 */
function asleepOnItsConnection(machineId: string): boolean {
  const mark = restingCloud.machineIds.get(machineId);
  return mark != null && mark === connectedAtOf(machineId);
}

/** The account key of the ADE Cloud computer behind a connection, or null. */
function cloudKeyOfConnection(connection: RemoteRuntimeConnectionStatus): string | null {
  return cloudConnectionMachineKey(connection.target.id)
    ?? connection.target.pairedMachine?.machineKey
    ?? readWebAccountMachineKeys().get(connection.target.id)
    ?? null;
}

/**
 * ADE Cloud connections that dropped inside their floor and are not known to
 * rest. Only a drop this page recorded counts: a computer it never read has no
 * rows to dim, and asking about it would repeat for as long as it stays down.
 * A connection that ADE Web still shows connected while it dials again
 * (`reconnectingSinceMs`) dropped too: the account is asked at once, not after
 * that half-minute hold, so its chat says "asleep" within seconds.
 */
function droppedCloudConnections(nowMs: number): RemoteRuntimeConnectionStatus[] {
  return runtime.connections.filter((connection) => {
    const machineId = connection.target.id;
    const held = connection.state === "connected" && typeof connection.reconnectingSinceMs === "number";
    if ((connection.state === "connected" && !held) || restingCloud.machineIds.has(machineId)) return false;
    if (!isCloudConnectionTarget(machineId)) return false;
    const drop = runtime.dropsByMachineId.get(machineId);
    return drop != null && nowMs - drop.droppedAtMs < UNREACHABLE_FLOOR_MS;
  });
}

/**
 * Connected ADE Cloud connections the account named asleep. A relay can keep
 * such a connection up through the sleep and the wake, so the account is asked
 * again until it says the computer woke.
 */
function asleepConnectedCloudConnections(): RemoteRuntimeConnectionStatus[] {
  return runtime.connections.filter((connection) =>
    connection.state === "connected" && asleepOnItsConnection(connection.target.id));
}

/** Whether a cloud read that began in `lifecycle` may still apply or try again. */
function cloudReadsWanted(lifecycle: number): boolean {
  return lifecycle === runtime.lifecycle && runtime.refCount > 0 && isDocumentVisible();
}

/**
 * Asks the account whether a dropped ADE Cloud computer went to sleep: one read
 * of the account's computers, again every few seconds while the floor runs (the
 * provider can name the box asleep a little after its brain stopped). The same
 * read tells when a computer named asleep on a live connection woke again.
 */
function probeRestingCloudComputers(): void {
  if (restingCloud.probing || restingCloud.probeTimer) return;
  const lifecycle = runtime.lifecycle;
  const listMachines = window.ade?.cloud?.listMachines;
  if (!cloudReadsWanted(lifecycle) || !isAdeAvailable(listMachines)) return;
  if (droppedCloudConnections(Date.now()).length === 0 && asleepConnectedCloudConnections().length === 0) return;
  restingCloud.probing = true;
  void listMachines().then(
    (result) => {
      if (result?.state !== "ok" || lifecycle !== runtime.lifecycle) return;
      let changed = false;
      for (const connection of droppedCloudConnections(Date.now())) {
        const box = cloudBoxForMachine(result.machines, {
          machineKey: cloudKeyOfConnection(connection),
          hostname: connection.target.hostname,
        });
        if (!box || !cloudMachineResting(box.state)) continue;
        restingCloud.machineIds.set(connection.target.id, null);
        changed = true;
      }
      for (const connection of asleepConnectedCloudConnections()) {
        const box = cloudBoxForMachine(result.machines, {
          machineKey: cloudKeyOfConnection(connection),
          hostname: connection.target.hostname,
        });
        if (!box || cloudMachineResting(box.state)) continue;
        restingCloud.machineIds.delete(connection.target.id);
        changed = true;
      }
      if (changed) {
        applyReachability();
        scheduleRefresh("status");
        // A computer that now rests is watched for a wake from another device.
        syncCloudTurnWatch();
      }
    },
    () => undefined,
  ).finally(() => {
    restingCloud.probing = false;
    // The last reader left or the window hid: the next attach or show asks again.
    if (!cloudReadsWanted(lifecycle)) return;
    if (droppedCloudConnections(Date.now()).length === 0 && asleepConnectedCloudConnections().length === 0) return;
    restingCloud.probeTimer = setTimeout(() => {
      restingCloud.probeTimer = null;
      probeRestingCloudComputers();
    }, RESTING_CLOUD_PROBE_GAP_MS);
  });
}

/**
 * Connected ADE Cloud computers with a turn running there. A relay can hold
 * the connection open for half a minute after the computer went to sleep, and
 * all that time the turn would read as running.
 */
function cloudConnectionsWithLiveTurns(): RemoteRuntimeConnectionStatus[] {
  const slices = rootAppStoreApi.getState().crossMachineLanesByMachineId;
  return runtime.connections.filter((connection) => {
    const machineId = connection.target.id;
    if (connection.state !== "connected" || restingCloud.machineIds.has(machineId)) return false;
    if (!isCloudConnectionTarget(machineId)) return false;
    return slices[machineId]?.sessions.some((session) => sessionTurnLive(session)) === true;
  });
}

/**
 * Dropped ADE Cloud computers known to rest. Another device (or the phone)
 * can wake one at any time, and this window learns of it only from the
 * account: the saved connection redials a resting computer every few minutes.
 */
function restingDroppedCloudConnections(): RemoteRuntimeConnectionStatus[] {
  return runtime.connections.filter((connection) =>
    connection.state !== "connected"
    && restingCloud.machineIds.get(connection.target.id) === null
    && isCloudConnectionTarget(connection.target.id));
}

/**
 * While a cloud row or chat shows, asks the account every few seconds about
 * the ADE Cloud computers that matter: one with a turn running (did it go to
 * sleep, so the turn stops reading as running within seconds), and one that
 * rests (did another device wake it, so this window connects within seconds).
 * Only while the window is visible; one read of the account's computers each time.
 */
function syncCloudTurnWatch(): void {
  const watching = runtime.refCount > 0
    && cloudViewsOnScreen > 0
    && isDocumentVisible()
    && (cloudConnectionsWithLiveTurns().length > 0 || restingDroppedCloudConnections().length > 0);
  if (!watching) {
    if (restingCloud.turnWatchTimer) {
      clearTimeout(restingCloud.turnWatchTimer);
      restingCloud.turnWatchTimer = null;
    }
    restingCloud.restWatch = null;
    return;
  }
  if (restingCloud.turnWatchTimer || restingCloud.turnWatchReading) return;
  restingCloud.turnWatchTimer = setTimeout(readCloudTurnComputers, nextCloudWatchGapMs(Date.now()));
}

function readCloudTurnComputers(): void {
  restingCloud.turnWatchTimer = null;
  const listMachines = window.ade?.cloud?.listMachines;
  const watched = cloudConnectionsWithLiveTurns();
  const resting = restingDroppedCloudConnections();
  if (!isAdeAvailable(listMachines) || (watched.length === 0 && resting.length === 0) || !isDocumentVisible() || cloudViewsOnScreen === 0) return;
  restingCloud.turnWatchReading = true;
  const lifecycle = runtime.lifecycle;
  // A read that began before a connection did may describe the computer
  // before it woke: each connection keeps the mark it had when the read began.
  const marks = new Map(watched.map((connection) => [connection.target.id, connectedAtOf(connection.target.id)]));
  void listMachines().then(
    (result) => {
      if (result?.state !== "ok" || lifecycle !== runtime.lifecycle) return;
      let changed = false;
      for (const connection of cloudConnectionsWithLiveTurns()) {
        const mark = marks.get(connection.target.id);
        if (mark == null || mark !== connectedAtOf(connection.target.id)) continue;
        const box = cloudBoxForMachine(result.machines, {
          machineKey: cloudKeyOfConnection(connection),
          hostname: connection.target.hostname,
        });
        if (!box || !cloudMachineResting(box.state)) continue;
        restingCloud.machineIds.set(connection.target.id, mark);
        changed = true;
      }
      if (changed) applyReachability();
      // Woken elsewhere: connect now, in the background (a background connect
      // never wakes a computer). The rows and the chat read the computer as
      // asleep until that connection lands; it ends the rest (`applySnapshot`).
      // The page may have hidden, or its cloud views left, while the read ran.
      if (!isDocumentVisible() || cloudViewsOnScreen === 0) return;
      for (const connection of restingDroppedCloudConnections()) {
        const machineKey = cloudKeyOfConnection(connection);
        const box = cloudBoxForMachine(result.machines, { machineKey, hostname: connection.target.hostname });
        if (!machineKey || !box || box.state !== "running") continue;
        connectWokenCloudComputer(connection.target.id, machineKey);
      }
    },
    () => undefined,
  ).finally(() => {
    restingCloud.turnWatchReading = false;
    syncCloudTurnWatch();
    // A computer just named asleep is asked about again until it wakes.
    probeRestingCloudComputers();
  });
}

function connectWokenCloudComputer(targetId: string, machineKey: string): void {
  const connect = window.ade?.machines?.connect;
  if (!isAdeAvailable(connect) || backgroundWakeConnects.has(targetId)) return;
  const retry = wokenConnectRetries.get(targetId);
  if (retry && Date.now() < retry.nextAtMs) return;
  backgroundWakeConnects.add(targetId);
  const failed = () => {
    const failures = (wokenConnectRetries.get(targetId)?.failures ?? 0) + 1;
    const waitMs = Math.min(WOKEN_CONNECT_RETRY_MIN_MS * 2 ** (failures - 1), WOKEN_CONNECT_RETRY_MAX_MS);
    wokenConnectRetries.set(targetId, { failures, nextAtMs: Date.now() + waitMs });
  };
  void connect(machineKey, { background: true })
    .then((result) => {
      if (result?.ok) wokenConnectRetries.delete(targetId);
      else failed();
    })
    .catch((error: unknown) => {
      failed();
      console.warn("[cloud] connecting a computer woken elsewhere failed", error);
    })
    .finally(() => backgroundWakeConnects.delete(targetId));
}

/** Forgets every per-machine record. Used by teardown and by scope changes. */
function resetMachineTracking(): void {
  if (runtime.graceTimer) {
    clearTimeout(runtime.graceTimer);
    runtime.graceTimer = null;
  }
  if (restingCloud.probeTimer) {
    clearTimeout(restingCloud.probeTimer);
    restingCloud.probeTimer = null;
  }
  if (restingCloud.turnWatchTimer) {
    clearTimeout(restingCloud.turnWatchTimer);
    restingCloud.turnWatchTimer = null;
  }
  restingCloud.restWatch = null;
  restingCloud.machineIds.clear();
  wokenConnectRetries.clear();
  runtime.dropsByMachineId.clear();
  runtime.laneReadAtMsByMachineId.clear();
  runtime.laneStatusReadAtMsByMachineId.clear();
  runtime.unresolvedLaneIdsByMachineId.clear();
  runtime.legacySessionPageMachineIds.clear();
  runtime.connectionsReadSignature = null;
}

/**
 * What in a connection snapshot can change which machines the union reads, or
 * what it finds there. Everything else (timestamps, errors on a machine that
 * stays down) is not a reason to read anyone.
 */
function connectionsReadSignature(connections: readonly RemoteRuntimeConnectionStatus[]): string {
  return connections
    .map((connection) => [
      connection.target.id,
      connection.state,
      connection.projects
        .map((project) => `${project.projectId}@${project.rootPath}@${project.gitOriginUrl ?? ""}`)
        .sort()
        .join(","),
    ].join("|"))
    .sort()
    .join("\n");
}

/** What the saved-chats read needs to know, at the moment it runs. */
function savedChatsContext(): SavedChatsContext {
  const projectKeyOf = () => normalizeGitRemoteIdentity(runtime.scope.repoOriginUrl ?? resolveBoundRepoOriginUrl(runtime.scope));
  const projectKey = projectKeyOf();
  return {
    connections: runtime.connections,
    projectKey,
    isActive: () => runtime.refCount > 0 && isDocumentVisible() && projectKeyOf() === projectKey,
  };
}

let connectionSnapshotSeen = false;

function applySnapshot(snapshot: RemoteRuntimeConnectionSnapshot): void {
  runtime.connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
  connectionSnapshotSeen = true;
  // A computer named asleep on a live connection that then dropped rests as a
  // dropped one: its next connection is a wake, whatever its `connectedAt`.
  for (const connection of runtime.connections) {
    if (connection.state === "connected") continue;
    if (restingCloud.machineIds.get(connection.target.id) != null) restingCloud.machineIds.set(connection.target.id, null);
  }
  // A machine that drops may come back on another build (an upgrade restarts
  // its brain), so its page is asked for in full again on the next read.
  for (const connection of runtime.connections) {
    if (connection.state !== "connected") runtime.legacySessionPageMachineIds.delete(connection.target.id);
  }
  applyReachability();
  // A dropped ADE Cloud computer may have gone to sleep: then nothing runs
  // there, and its rows should not wait out the floor.
  probeRestingCloudComputers();
  syncCloudTurnWatch();
  // A machine going to sleep is when its saved chats start to matter.
  scheduleCloudSavedChatsRefresh(savedChatsContext);
  // A machine that just appeared has no rows at all, so its first read has to be
  // the full one or it renders statusless until the cadence comes round. A
  // snapshot that changes nothing the union reads is not one: forcing a status
  // read of every machine on each of those made the reads produce the snapshots.
  const signature = connectionsReadSignature(runtime.connections);
  if (signature === runtime.connectionsReadSignature) return;
  runtime.connectionsReadSignature = signature;
  scheduleRefresh("status");
}

function attach(): void {
  const remoteRuntime = window.ade?.remoteRuntime;
  if (!remoteRuntime) return;
  const unsubscribeSnapshot = remoteRuntime.onConnectionSnapshotChanged?.(applySnapshot);
  if (unsubscribeSnapshot) runtime.disposers.push(unsubscribeSnapshot);
  // The first read is dropped when the access answer lands after its debounce.
  runtime.disposers.push(subscribeAdeCloudAccess(() => {
    if (connectionSnapshotSeen) scheduleCloudSavedChatsRefresh(savedChatsContext, { force: true });
  }));
  // A lane computer with no saved chat gets its row from the lane index. The
  // index can arrive after the first read, so its change reads again (forced:
  // that first read is usually inside the 30 s wait). It changes rarely.
  runtime.disposers.push(subscribeAdeCloudLaneComputers(() => {
    if (connectionSnapshotSeen) scheduleCloudSavedChatsRefresh(savedChatsContext, { force: true });
  }));
  retargetTabFeed();
  // The refresh loop stops itself while the window is hidden, so coming back is
  // the only thing that can restart it. Returning to the surface is also when a
  // stale status badge is about to be looked at, so this read pays for status.
  // A turn that starts or ends on an ADE Cloud computer starts or stops the
  // watch for its sleep. Only the slices' identity is compared on each change.
  let lastSlices = rootAppStoreApi.getState().crossMachineLanesByMachineId;
  runtime.disposers.push(rootAppStoreApi.subscribe((state) => {
    if (state.crossMachineLanesByMachineId === lastSlices) return;
    lastSlices = state.crossMachineLanesByMachineId;
    syncCloudTurnWatch();
    // What a project switch back, or the next launch, shows before these machines answer.
    rememberUnionSlices();
  }));
  if (typeof document !== "undefined") {
    const onVisibilityChange = () => {
      syncCloudTurnWatch();
      if (!isDocumentVisible()) return;
      probeRestingCloudComputers();
      scheduleRefresh("status");
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    runtime.disposers.push(() => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    });
  }
  if (typeof window !== "undefined") {
    const onFocus = () => {
      scheduleRefresh("status");
      scheduleCloudSavedChatsRefresh(savedChatsContext);
    };
    window.addEventListener("focus", onFocus);
    runtime.disposers.push(() => {
      window.removeEventListener("focus", onFocus);
    });
  }
  // Lifecycle-guarded, deliberately NOT generation-guarded: if every consumer
  // unmounts before this first read resolves, applying it would write
  // reachability and arm a grace timer for a runtime nobody is subscribed to.
  // `generation` would be the wrong token — the 400ms coalesced refresh bumps it
  // on its own, so a snapshot slower than that would be discarded, leaving
  // `runtime.connections` empty and no foreign machine ever discovered.
  const lifecycle = runtime.lifecycle;
  void remoteRuntime.getConnectionSnapshot?.()
    .then((snapshot) => {
      if (lifecycle !== runtime.lifecycle) return;
      applySnapshot(snapshot);
    })
    .catch(() => {});
  // The preload event pump follows the active binding only. A bounded refresh
  // is therefore required for every other connected machine; without it their
  // lane/session rows remain stale indefinitely.
}

/**
 * Follows the change feeds of the tab's copy (`scope.tabBinding`). Other
 * machines are covered by the shared bounded refresh, because each of them
 * would cost a relay pump of its own.
 *
 * Both are change feeds, so both request `identity` depth. On the web
 * transport a lifecycle event is synthesized from a coarse table invalidation,
 * and reading status here would write the rows that produce the next
 * invalidation — the loop this depth split exists to cut. The scheduler also
 * keeps these events from restarting the foreign poll on every shell tick.
 */
function retargetTabFeed(): void {
  const pin = runtime.refCount > 0 ? runtime.scope.tabBinding ?? null : null;
  if (runtime.tabFeed && runtime.tabFeed.key === pin?.key) return;
  runtime.tabFeed?.dispose();
  runtime.tabFeed = null;
  if (!pin) return;
  const disposers: Array<() => void> = [];
  const unsubscribeSessions = window.ade?.sessions?.onChanged?.(() => scheduleRefresh(), pin);
  if (unsubscribeSessions) disposers.push(unsubscribeSessions);
  const unsubscribeLanes = window.ade?.lanes?.onLifecycleEvent?.(() => scheduleRefresh(), pin);
  if (unsubscribeLanes) disposers.push(unsubscribeLanes);
  runtime.tabFeed = {
    key: pin.key,
    dispose: () => {
      for (const dispose of disposers) {
        try {
          dispose();
        } catch {
          // A subscription that already tore itself down is not an error here.
        }
      }
    },
  };
}

function detach(): void {
  connectionSnapshotSeen = false;
  runtime.tabFeed?.dispose();
  runtime.tabFeed = null;
  disposeForeignChatFeeds();
  // A re-attach of the same scope picks these up again (`keptReadClock`).
  keepReadClocks();
  runtime.generation += 1;
  runtime.lifecycle += 1;
  machineCallsInFlight = new Map();
  if (runtime.timer) {
    clearTimeout(runtime.timer);
    runtime.timer = null;
  }
  if (runtime.refreshTimer) {
    clearTimeout(runtime.refreshTimer);
    runtime.refreshTimer = null;
  }
  resetMachineTracking();
  runtime.refreshQueued = false;
  runtime.refreshQueuedStatus = false;
  runtime.refreshInFlight = false;
  runtime.lastRefreshStartedAtMs = null;
  runtime.pendingLaneReadDepth = "identity";
  for (const dispose of runtime.disposers.splice(0)) {
    try {
      dispose();
    } catch {
      // A subscription that already tore itself down is not an error here.
    }
  }
}

/**
 * Re-read one machine's lanes as soon as the union can, instead of waiting for
 * `FOREIGN_LANE_REFRESH_MS` to come round.
 *
 * The foreign cadence is deliberately slow because lane rows change on the
 * scale of minutes — but a surface that is ABOUT to route a launch at a machine
 * needs that machine's lane catalog now, not in thirty seconds. Clearing the
 * machine's lane-read timestamp makes the next tick pay for it; the tick itself
 * is still the shared, coalesced one, so this can be called from a render
 * effect without fanning out reads.
 *
 * No-op when nothing is subscribed: a refresh outside a live scope would read
 * against an empty scope and publish rows nobody asked for.
 */
/** Reads the account's saved chats again now, past the 30 s wait: a delete just changed them. */
export function requestCloudSavedChatsRead(): void {
  if (runtime.refCount === 0 || !connectionSnapshotSeen) return;
  scheduleCloudSavedChatsRefresh(savedChatsContext, { force: true });
}

export function requestCrossMachineLanesForMachine(machineId: string): void {
  const trimmed = machineId.trim();
  if (!trimmed || runtime.refCount === 0) return;
  forgetLaneReads(trimmed);
  scheduleRefresh("status");
}

/**
 * Resolves once `laneId` is no longer in `machineId`'s lane list in the union
 * (true), or once `timeoutMs` has passed (false), whichever comes first. Never
 * rejects.
 *
 * Pair it with {@link requestCrossMachineLanesForMachine}, which asks for a
 * re-read and returns nothing to await. A machine with no slice does not count
 * as "gone": it may not have been read yet, so the wait runs out instead of
 * resolving early.
 */
export function waitForForeignLaneToLeave(
  machineId: string,
  laneId: string,
  timeoutMs: number,
): Promise<boolean> {
  const hasLeft = (state: Pick<AppState, "crossMachineLanesByMachineId">): boolean => {
    const entry = state.crossMachineLanesByMachineId[machineId];
    return entry != null && !entry.lanes.some((lane) => lane.id === laneId);
  };
  return new Promise((resolve) => {
    if (hasLeft(rootAppStoreApi.getState())) {
      resolve(true);
      return;
    }
    let unsubscribe: (() => void) | null = null;
    const finish = (left: boolean) => {
      clearTimeout(timer);
      unsubscribe?.();
      resolve(left);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    unsubscribe = rootAppStoreApi.subscribe((state) => {
      if (hasLeft(state)) finish(true);
    });
  });
}

/** How long a delete whose answer was lost is checked for before it counts as failed. */
const FOREIGN_LANE_DELETE_OUTCOME_CHECK_MS = 60_000;
const FOREIGN_LANE_DELETE_OUTCOME_REREAD_MS = 5_000;

/**
 * A delete on another machine whose answer was lost (the connection dropped,
 * or the wait for it ran out) may still have gone through there. Re-reads that
 * machine every few seconds until the lane is gone (true) or the check runs
 * out (false).
 */
export async function confirmForeignLaneDeleted(machineId: string, laneId: string): Promise<boolean> {
  requestCrossMachineLanesForMachine(machineId);
  const reread = setInterval(
    () => requestCrossMachineLanesForMachine(machineId),
    FOREIGN_LANE_DELETE_OUTCOME_REREAD_MS,
  );
  try {
    return await waitForForeignLaneToLeave(machineId, laneId, FOREIGN_LANE_DELETE_OUTCOME_CHECK_MS);
  } finally {
    clearInterval(reread);
  }
}

/**
 * Starts (or joins) the union sync for a repo scope. Ref-counted: many mounted
 * consumers share ONE set of subscriptions and one fetch path.
 */
export function startCrossMachineLaneSync(scope: CrossMachineLaneScope): () => void {
  const scopeChanged = !sameScope(runtime.scope, scope);
  if (scopeChanged) {
    const preserveExistingIntent = runtime.scope.scopeKey === scope.scopeKey;
    // Project-tab transitions can briefly overlap React effect cleanup. Retarget
    // the shared runtime immediately; rejecting the new scope would leave it
    // permanently unsubscribed once the previous effect cleans up.
    runtime.generation += 1;
    // Deliberately NOT a `lifecycle` bump. Connections are machine-global, so a
    // scope change does not invalidate an in-flight first snapshot — and with
    // ref-counted consumers overlapping across a project-tab transition,
    // `refCount` never reaches zero, so no second snapshot read is coming.
    // Discarding it would leave `runtime.connections` empty for good.
    // The new scope does wipe every machine slice, though, so a deadline carried
    // over from the old one could hide a machine with no grace at all the moment
    // it reappears here.
    resetMachineTracking();
    keptReadClocks = null;
    resetSliceFreshness();
    runtime.scope = scope;
    // The new scope starts from what this window (or this account's saved
    // copy) last knew of its repository's other machines, not from nothing.
    // Every kept slice comes in offline; `applyReachability` decides from the
    // live snapshot which machines are reachable.
    seedKeptSlices(scope, resolveRefillIntendedMachineIds(resolveReadTargets(), preserveExistingIntent));
    savedSeedPending = false;
  }
  runtime.scope = scope;
  runtime.refCount += 1;
  if (runtime.refCount === 1) attach();
  // The saved copy came back while the union was detached on this same scope.
  if (savedSeedPending && !scopeChanged) {
    savedSeedPending = false;
    seedKeptSlices(scope, undefined, { savedOnly: true });
  }
  else if (scopeChanged) retargetTabFeed();
  if (scopeChanged || runtime.refCount === 1) {
    scheduleRefresh("status");
    // Before a first connection snapshot every saved computer would look deleted.
    if (connectionSnapshotSeen) scheduleCloudSavedChatsRefresh(savedChatsContext, { force: true });
  }
  return () => {
    runtime.refCount = Math.max(0, runtime.refCount - 1);
    if (runtime.refCount === 0) detach();
  };
}

/** Test seam — the sync engine is a module singleton. */
export function resetCrossMachineLaneSyncForTest(): void {
  detach();
  keptReadClocks = null;
  resetSliceFreshness();
  runtime.refCount = 0;
  forgetKeptSlices();
  runtime.connections = [];
  pendingForeignOptimisticSessionsByBinding.clear();
  pendingForeignPinsByBinding.clear();
  retainedSlots.clear();
  projectListReadAtMs.clear();
  runtime.scope = {
    scopeKey: null,
    repoDisplayName: null,
    repoOriginUrl: null,
    repoAccountProjectId: null,
    boundTargetId: null,
    boundProjectId: null,
    thisMachineBinding: null,
  };
  resetCrossMachineBranchStateCacheForTest();
}

// ── React entry point ───────────────────────────────────────────────────────

/**
 * Joins the shared, ref-counted union sync for the active project tab's repo,
 * without deriving any rows. Every surface that shows other machines' lanes
 * (Work, Lanes, Files) mounts this while visible; the runtime below keeps ONE
 * set of subscriptions and one bounded refresh across all of them, so a second
 * consumer adds no reads.
 */
export function useCrossMachineLaneSync(active = true): void {
  const projectBinding = useAppStore((state) => state.projectBinding);
  const tabBinding = useStableBinding(projectBinding);
  // Read by the identity effect below, which restarts only on the binding's ids.
  const tabBindingRef = useRef(tabBinding);
  tabBindingRef.current = tabBinding;
  const scopeKey = useAppStore((state) => selectActiveProjectStateKey(state));
  const projectRoot = useAppStore((state) => state.project?.rootPath ?? null);
  const projectDisplayName = useAppStore((state) => state.project?.displayName ?? null);
  const [localRepoIdentity, setLocalRepoIdentity] = useState<{
    scopeKey: string | null;
    originUrl: string | null;
    /** The bound remote checkout's account project id. Local recents do not carry one yet. */
    accountProjectId?: string | null;
    thisMachineBinding: Extract<OpenProjectBinding, { kind: "local" }> | null;
    thisMachineOtherBindings?: readonly Extract<OpenProjectBinding, { kind: "local" }>[];
  } | null>(null);

  const repoDisplayName = projectBinding?.displayName ?? projectDisplayName;
  const boundTargetId = projectBinding?.kind === "remote" ? projectBinding.targetId : null;
  const boundProjectId = projectBinding?.kind === "remote" ? projectBinding.projectId : null;
  const repoOriginUrl = localRepoIdentity?.scopeKey === scopeKey
    ? localRepoIdentity.originUrl
    : undefined;
  const thisMachineBinding = localRepoIdentity?.scopeKey === scopeKey
    ? localRepoIdentity.thisMachineBinding
    : null;
  const repoAccountProjectId = localRepoIdentity?.scopeKey === scopeKey
    ? localRepoIdentity.accountProjectId ?? null
    : null;
  const thisMachineOtherBindings = localRepoIdentity?.scopeKey === scopeKey
    ? localRepoIdentity.thisMachineOtherBindings
    : undefined;

  useEffect(() => {
    if (!projectRoot) return;
    let cancelled = false;
    const listRecent = window.ade?.project?.listRecent;
    if (typeof listRecent !== "function") {
      setLocalRepoIdentity({
        scopeKey,
        originUrl: null,
        thisMachineBinding: null,
      });
      return;
    }
    // The latest snapshot this effect has applied, so a slow initial
    // `getConnectionSnapshot` cannot resolve after a newer pushed snapshot and
    // overwrite it. `useDraftMachineRouting` orders the same feed the same way.
    let latestAppliedSnapshotUpdatedAt = Number.NEGATIVE_INFINITY;
    // Only write when something the sync scope keys on actually changed. The
    // scope effect depends on `thisMachineBinding`'s identity, so an unguarded
    // write would tear down and restart the whole union on every connection tick.
    const commitIdentity = (identity: {
      originUrl: string | null;
      accountProjectId?: string | null;
      thisMachineBinding: Extract<OpenProjectBinding, { kind: "local" }> | null;
      thisMachineOtherBindings?: readonly Extract<OpenProjectBinding, { kind: "local" }>[];
    }) => {
      setLocalRepoIdentity((current) =>
        current
        && current.scopeKey === scopeKey
        && current.originUrl === identity.originUrl
        && (current.accountProjectId ?? null) === (identity.accountProjectId ?? null)
        && current.thisMachineBinding?.key === identity.thisMachineBinding?.key
        && bindingKeysOf(current.thisMachineOtherBindings) === bindingKeysOf(identity.thisMachineOtherBindings)
          ? current
          : { scopeKey, ...identity });
    };
    // Every local checkout of the repository: the first is the one a remote
    // tab reads as this computer, the rest get slices of their own.
    const localCheckouts = (
      projects: readonly RecentProjectSummary[],
      originUrl: string | null | undefined,
      exceptRootPath: string | null,
    ) => {
      const checkouts = resolveThisMachineCheckoutsForOrigin(projects, originUrl, exceptRootPath);
      if (exceptRootPath) return { thisMachineBinding: null, thisMachineOtherBindings: checkouts };
      const first = resolveThisMachineBindingForOrigin(projects, originUrl);
      return {
        thisMachineBinding: first,
        thisMachineOtherBindings: checkouts.filter((checkout) => checkout.key !== first?.key),
      };
    };
    const applySnapshotIdentity = (
      snapshot: RemoteRuntimeConnectionSnapshot | null,
      projects: readonly RecentProjectSummary[],
    ) => {
      if (!boundTargetId || !boundProjectId) {
        const project = projects.find((candidate) => candidate.rootPath === projectRoot);
        commitIdentity({
          originUrl: project?.gitOriginUrl ?? null,
          ...localCheckouts(projects, project?.gitOriginUrl, projectRoot),
        });
        return;
      }
      if (snapshot == null || snapshot.updatedAt < latestAppliedSnapshotUpdatedAt) return;
      latestAppliedSnapshotUpdatedAt = snapshot.updatedAt;
      const connection = snapshot.connections.find(
        (candidate) => candidate.target.id === boundTargetId,
      );
      const boundProject = connection?.projects?.find(
        (candidate) => candidate.projectId === boundProjectId,
      );
      if (connection) {
        rememberProjectOriginSummaries(
          (connection.projects ?? []).map((project) => ({
            rootPath: project.rootPath,
            kind: "remote" as const,
            remote: {
              targetId: connection.target.id,
              projectId: project.projectId,
              runtimeName: connection.target.name,
              hostname: connection.target.hostname,
            },
            gitOriginUrl: project.gitOriginUrl,
          })),
        );
      }
      // Only a CONNECTED bound target is authoritative about its project list.
      // While it dials, is idle, or is unreachable, a missing project is
      // inconclusive, so keep the counterpart already resolved rather than
      // dropping This Mac's chats on every reconnect blip. A connected target
      // that no longer lists the project has genuinely dropped it, and the same
      // module treats that as removable in `applyReachability`; clear then.
      if (!boundProject && connection?.state !== "connected") {
        // The bound machine is offline or still dialing, so it names no
        // origin. The tab still knows its repository (the origin on the
        // binding, or the one the recents and account copies remembered):
        // seed the identity from it, so this computer's copy and other
        // machines' copies stay listed while the tab's own copy is offline.
        const knownOrigin = originUrlForBinding(tabBindingRef.current);
        if (!knownOrigin) return;
        setLocalRepoIdentity((current) =>
          current && current.scopeKey === scopeKey && current.originUrl
            ? current
            : {
              scopeKey,
              originUrl: knownOrigin,
              accountProjectId: null,
              ...localCheckouts(projects, knownOrigin, null),
            });
        return;
      }
      commitIdentity({
        originUrl: boundProject?.gitOriginUrl ?? null,
        accountProjectId: boundProject?.accountProjectId ?? null,
        ...localCheckouts(projects, boundProject?.gitOriginUrl, null),
      });
    };
    // Recents are stable for the life of this effect — opening a local project
    // changes `projectRoot`/`scopeKey` and re-runs it — so the snapshot
    // subscription reuses this promise instead of re-reading on every tick.
    const projectsPromise = listRecent().then((projects) => {
      if (cancelled) return projects;
      rememberProjectOriginSummaries(projects, { replace: true });
      return projects;
    });
    const resolveAndApply = (snapshotOverride?: RemoteRuntimeConnectionSnapshot) => {
      void (async () => {
        const projects = await projectsPromise;
        if (cancelled) return;
        let snapshot = snapshotOverride ?? null;
        if (snapshotOverride === undefined && boundTargetId && boundProjectId) {
          snapshot = await window.ade.remoteRuntime.getConnectionSnapshot();
          if (cancelled) return;
        }
        applySnapshotIdentity(snapshot, projects);
      })().catch(() => {
        if (cancelled) return;
        // A failed read must not clobber an identity already resolved for this
        // scope; only seed the empty one on a first-run failure.
        setLocalRepoIdentity((current) =>
          current && current.scopeKey === scopeKey
            ? current
            : { scopeKey, originUrl: null, thisMachineBinding: null });
      });
    };
    resolveAndApply();
    // The bound machine's project list — and with it the origin that locates the
    // local checkout of the same repo — only arrives once its connection
    // snapshot has loaded. When a tab restores straight to a remote binding that
    // snapshot is usually still dialing on the first pass, so `thisMachineBinding`
    // resolved to null and This Mac's chats never entered the union until the
    // user switched machines and back. Re-resolve on every snapshot change.
    const unsubscribe = boundTargetId && boundProjectId
      ? window.ade.remoteRuntime.onConnectionSnapshotChanged?.(
          (snapshot) => resolveAndApply(snapshot),
        )
      : undefined;
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [boundProjectId, boundTargetId, projectRoot, scopeKey]);

  useEffect(
    () => {
      if (!active) return undefined;
      if (repoOriginUrl === undefined) {
        rootAppStoreApi.getState().applyCrossMachineLaneScope(scopeKey);
        return undefined;
      }
      return startCrossMachineLaneSync({
        scopeKey,
        repoDisplayName,
        repoOriginUrl,
        repoAccountProjectId,
        boundTargetId,
        boundProjectId,
        thisMachineBinding,
        thisMachineOtherBindings,
        tabBinding,
      });
    },
    [active, boundProjectId, boundTargetId, repoAccountProjectId, repoDisplayName, repoOriginUrl, scopeKey, tabBinding, thisMachineBinding, thisMachineOtherBindings],
  );
}

/**
 * The one subscription for the union. Every other surface reads the union out of
 * the store as derived state; nothing else opens its own feed.
 *
 * The returned object is memoized on the store slices it derives from, so a tick
 * that changes nothing hands back identical references and re-renders nothing.
 */
export function useCrossMachineLaneUnion(
  active = true,
  localSessions?: readonly TerminalSessionSummary[],
  workLaneSortMode: WorkLaneSortMode = "created",
  workLaneOrder: readonly string[] = EMPTY_WORK_LANE_ORDER,
): CrossMachineUnion {
  // Stabilized by CONTENT, not by the array's identity. The caller's roster is
  // replaced wholesale by every session poll (~5s while anything is running),
  // so deriving a fresh Set per tick would hand `buildCrossMachineLaneRows` a
  // changed input and rebuild every foreign row, its marker map, and its
  // ordering on a timer — the memo below exists precisely to make an unchanged
  // tick free. Compared rather than serialized into a key because a session id
  // is not guaranteed UUID-shaped (imported and handoff sessions carry ids ADE
  // did not mint), so any separator a join picked would be an assumption about
  // their contents.
  const localSessionIdsRef = useRef<ReadonlySet<string>>(EMPTY_SESSION_IDS);
  const localSessionIds = useMemo(() => {
    if (!localSessions) return undefined;
    const previous = localSessionIdsRef.current;
    // Compared set-to-set rather than array-to-set: a roster that ever repeated
    // an id would never match its own cached set, and the only symptom would be
    // this cache silently never hitting again — the exact churn it exists to
    // prevent, invisible.
    const next: ReadonlySet<string> = new Set(localSessions.map((session) => session.id));
    if (next.size === previous.size && [...next].every((id) => previous.has(id))) {
      return previous;
    }
    localSessionIdsRef.current = next;
    return next;
  }, [localSessions]);
  const localLanes = useAppStore((state) => state.lanes);
  const projectBinding = useAppStore((state) => state.projectBinding);
  const rawMachines = useRootAppStore((state) => state.crossMachineLanesByMachineId);
  // A settle, snooze or wake pressed on another machine's row reads on its card
  // and menu at once, as it does in the filing (`sessionLifecycleOptimism`).
  const decorateLifecycle = useLifecycleRowDecorator();
  const machines = useMemo(() => {
    const slices = Object.values(rawMachines);
    const shown = decorateLifecycleSlices(slices, decorateLifecycle);
    if (shown === slices) return rawMachines;
    return Object.fromEntries(Object.keys(rawMachines).map((machineId, index) => [machineId, shown[index]!]));
  }, [decorateLifecycle, rawMachines]);
  // Marker names follow the lane index: a freed lane computer stops being named at once.
  const { computers: cloudLaneComputers } = useAdeCloudLaneComputers();
  useCrossMachineLaneSync(active);

  const rows = useMemo(
    () => buildCrossMachineLaneRows({
      localLanes,
      machines,
      activeBinding: projectBinding,
      localSessionIds,
      cloudLaneComputers,
    }),
    [cloudLaneComputers, localLanes, localSessionIds, machines, projectBinding],
  );
  return useMemo(() => {
    // Two different questions, and conflating them is what hid every badge when
    // the tab was bound to another Mac:
    //
    //   - `isActiveBinding` decides where a row RENDERS. The tab's machine owns
    //     the primary lane list; everything else renders as a union row.
    //   - `isThisMachine` decides whether a row is BADGED. That is about the
    //     physical Mac in front of you and nothing else.
    //
    // This used to bail on `foreignRows.length === 0` and drop the marker map
    // with it. Bind the tab to the Studio while sitting at the MacBook and every
    // lane is active-binding, so `foreignRows` is empty — yet every one of those
    // lanes is somewhere else and had just earned a marker. The markers were
    // computed correctly and then thrown away one line later.
    const foreignRows = orderCrossMachineRows(
      rows.filter((row) => !row.isActiveBinding),
      workLaneSortMode,
      workLaneOrder,
    );
    // Single-machine setups take this branch forever: no marker map is built and
    // the lane header renders exactly as it did before this feature existed.
    if (!rows.some((row) => !row.isThisMachine)) {
      return foreignRows.length === 0
        ? EMPTY_CROSS_MACHINE_UNION
        : { foreignRows, markersByLaneId: EMPTY_MARKERS };
    }
    return {
      foreignRows,
      markersByLaneId: resolveCrossMachineLaneMarkers(rows, cloudLaneComputers),
    };
  }, [cloudLaneComputers, rows, workLaneOrder, workLaneSortMode]);
}

/**
 * Every lane this window lists for the tab's project, on every machine (ADE
 * Cloud's resting lanes too), read now. A new ADE Cloud lane picks a color
 * none of them uses (`withCloudLaneColor`): its computer holds only that lane.
 * `tabLanes` are the tab's own (the project store's `lanes`: the root store
 * does not hold them); the other machines' come from the root union.
 */
export function listedProjectLanesNow(tabLanes: readonly { id: string; color?: string | null }[]): Array<{ id: string; color?: string | null }> {
  return [
    ...tabLanes,
    ...Object.values(rootAppStoreApi.getState().crossMachineLanesByMachineId).flatMap((machine) => machine.lanes),
  ];
}
