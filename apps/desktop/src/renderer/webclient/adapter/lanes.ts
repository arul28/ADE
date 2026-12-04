import {
  LANES_INVALIDATED_LANE_ID,
  type ArchiveAndReclaimLaneResult,
  type LaneBranchNameCheck,
  type LaneLifecycleEvent,
  type LaneListSnapshot,
  type NewLaneDefaultsSnapshot,
  type SetComputerBranchNamesArgs,
  type RenameLaneBranchResult,
  type ResolveLaneBranchDriftResult,
  type RestoreLaneResult,
} from "../../../shared/types";
import type { NewLaneDefaults } from "../../../shared/laneStart";
import type { AdapterInfra, AdeNamespace } from "./types";
import { assertWebRuntimePinRoutable, type RuntimePinArg } from "./runtimePinGuard";
import { BRAND } from "../../../shared/brand";

export function createLanesNamespace(infra: AdapterInfra): AdeNamespace<"lanes"> {
  const { commands, events } = infra;

  // A read carries a fallback; a mutation has none — its fallback could never
  // be resolved — so the two shapes stay disjoint at the wrapper too.
  const mutation = { idempotent: false } as const;
  function call<T>(action: string, args: unknown, fallback: T, idempotent = true): Promise<T> {
    return idempotent
      ? commands.call<T>(action, asRecord(args), { fallback })
      : commands.call<T>(action, asRecord(args), mutation);
  }

  /**
   * Every lane member that takes a trailing pin in the Electron contract must
   * declare it here, or JS drops the argument and the lane mutation lands on
   * whichever machine this adapter is bound to. `guardPin` is the refusal; the
   * members below stay `async` so an unroutable pin rejects the returned
   * promise instead of throwing synchronously out of the caller's expression.
   */
  function guardPin(operation: string, pin: RuntimePinArg): void {
    assertWebRuntimePinRoutable(`lanes.${operation}`, pin, infra);
  }

  function emitLifecycle(event: LaneLifecycleEvent): void {
    events.emit("lanesLifecycle", event);
  }

  infra.addDispose(
    events.on("lanesInvalidated", (event) => {
      commands.invalidateCache(["lanes.list", "lanes.refreshSnapshots"]);
      // A table invalidation says the lane set changed, not what happened to
      // which lane. Borrowing a real transition type here made every refresh
      // nudge read as a user-visible archive.
      events.emit("lanesLifecycle", {
        type: "lanes-invalidated",
        laneId: LANES_INVALIDATED_LANE_ID,
        laneName: "",
      });
      events.emit("rebaseInvalidated", event);
    })
  );

  // A project always has its primary lane, so an empty list is never the
  // host's answer: a host that cannot serve the read (not advertised, project
  // not open there) is said as an error, not shown as "No lanes yet". A
  // dropped connection still answers the last list read.
  const lanesUnavailable = (): never => {
    throw new Error("This machine didn't send this project's lanes. Reconnect, or open the project again.");
  };

  const lanes: Record<string, unknown> = {
    list: async (args?: unknown, pin?: RuntimePinArg) => {
      guardPin("list", pin);
      return await commands.call("lanes.list", asRecord(args), {
        fallback: lanesUnavailable,
        idempotent: true,
        cacheTtlMs: 3_000,
      });
    },
    listSnapshots: async (args?: unknown) => {
      const result = await commands.call<unknown>("lanes.refreshSnapshots", asRecord(args), {
        fallback: lanesUnavailable,
        idempotent: true,
      });
      return arrayField<LaneListSnapshot>(result, "snapshots");
    },
    create: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("create", pin);
      const result = await call("lanes.create", args, null, false);
      if (result && typeof result === "object") emitLifecycle(lifecycleFromLane("lane-created", result));
      return result;
    },
    importBranch: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("importBranch", pin);
      const result = await call("lanes.importBranch", args, null, false);
      if (result && typeof result === "object") emitLifecycle(lifecycleFromLane("lane-created", result));
      return result;
    },
    previewBranchSwitch: (args: unknown) => call("lanes.previewBranchSwitch", args, null),
    // No remote command switches a lane's branch. Without this the proxy's
    // null fallback reads as success, and the "Switch back" chip would claim a
    // switch that never happened.
    switchBranch: async () => {
      throw new Error("Switching a lane's branch is not available from the web client yet. Use the desktop app on that machine.");
    },
    getBranchDrift: (args: unknown) => call("lanes.getBranchDrift", args, null),
    // The drift strip treats a resolved promise as "drift handled": it disarms
    // the warning and refreshes. A host that cannot run this must therefore
    // reject, not hand back a status object nobody reads.
    resolveBranchDrift: (args: unknown) =>
      commands.call<ResolveLaneBranchDriftResult>("lanes.resolveBranchDrift", asRecord(args), mutation),
    rename: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("rename", pin);
      await call("lanes.rename", args, undefined, false);
    },
    // Neither answer may come from a cache: a branch can be pushed, or a
    // name taken, a moment later.
    renameBranch: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("renameBranch", pin);
      return commands.call<RenameLaneBranchResult>("lanes.renameBranch", asRecord(args), mutation);
    },
    checkBranchName: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("checkBranchName", pin);
      return commands.call<LaneBranchNameCheck>("lanes.checkBranchName", asRecord(args), mutation);
    },
    updateAppearance: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("updateAppearance", pin);
      await call("lanes.updateAppearance", args, undefined, false);
    },
    archive: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("archive", pin);
      await call("lanes.archive", args, undefined, false);
      const record = asRecord(args);
      emitLifecycle({
        type: "lane-archived",
        laneId: stringField(record, "laneId"),
        laneName: stringField(record, "laneName") || stringField(record, "name") || "Lane",
      });
    },
    archiveAndReclaim: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("archiveAndReclaim", pin);
      return await commands.call<ArchiveAndReclaimLaneResult>("lanes.archiveAndReclaim", asRecord(args), mutation);
    },
    unarchive: async (args: unknown) => {
      const result = await commands.call<RestoreLaneResult>("lanes.unarchive", asRecord(args), mutation);
      emitLifecycle(lifecycleFromLane(
        result.worktreeRecreated ? "lane-restored" : "lane-unarchived",
        result.lane,
      ));
      return result;
    },
    delete: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("delete", pin);
      await call("lanes.delete", args, undefined, false);
      const record = asRecord(args);
      emitLifecycle({
        type: "lane-deleted",
        laneId: stringField(record, "laneId"),
        laneName: stringField(record, "laneName") || stringField(record, "name") || "Lane",
      });
    },
    listDeleteProgress: () => call("lanes.listDeleteProgress", {}, []),
    // An older host has no saved lanes to list.
    listDeleted: async (pin?: RuntimePinArg) => {
      guardPin("listDeleted", pin);
      return await call("lanes.listDeleted", {}, []);
    },
    restoreDeleted: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("restoreDeleted", pin);
      return await call("lanes.restoreDeleted", args, null as never, false);
    },
    removeDeleted: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("removeDeleted", pin);
      return await call("lanes.removeDeleted", args, { removed: false }, false);
    },
    // An older host without these answers "not stopped", which the UI shows.
    cancelDelete: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("cancelDelete", pin);
      return await call("lanes.cancelDelete", args, { cancelled: false, reason: `This ${BRAND.NAME} host cannot stop a delete.` }, false);
    },
    cancelGitWrite: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("cancelGitWrite", pin);
      return await call("lanes.cancelGitWrite", args, { cancelled: false }, false);
    },
    getDeleteRisk: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("getDeleteRisk", pin);
      return await call("lanes.getDeleteRisk", args, {
        laneId: stringField(asRecord(args), "laneId"),
        branchRef: null,
        dirty: false,
        hasUnpushedCommits: false,
        unpushedCommitCount: 0,
        remoteBranchExists: false,
        activeChatCount: 0,
        activePtyCount: 0,
        activeWatcherCount: 0,
        envInitialized: false,
      });
    },
    getReclaimRisk: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("getReclaimRisk", pin);
      return await call("lanes.getReclaimRisk", args, {
        laneId: stringField(asRecord(args), "laneId"),
        laneName: "Lane",
        branchRef: null,
        worktreePath: "",
        dirty: false,
        hasUnpushedCommits: false,
        unpushedCommitCount: 0,
        remoteBranchExists: false,
        activeChatCount: 0,
        activePtyCount: 0,
        activeWatcherCount: 0,
        envInitialized: false,
        worktreeBytes: 0,
        generatedBytes: 0,
        reclaimableBytes: 0,
        worktreeAvailable: false,
        blockedReasons: [],
        lastFailure: null,
        retryCount: 0,
      });
    },
    attachGitHubIssueToSession: (args: unknown) => call("lanes.attachGitHubIssueToSession", args, [], false),
    detachGitHubIssueFromSession: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("detachGitHubIssueFromSession", pin);
      return call("lanes.detachGitHubIssueFromSession", args, false, false);
    },
    listGitHubIssuesForSession: (args: unknown) => call("lanes.listGitHubIssuesForSession", args, []),
    listGitHubIssuesForLaneSessions: (args: unknown) => call("lanes.listGitHubIssuesForLaneSessions", args, []),
    attachJiraIssueToSession: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("attachJiraIssueToSession", pin);
      return call("lanes.attachJiraIssueToSession", args, [], false);
    },
    detachJiraIssueFromSession: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("detachJiraIssueFromSession", pin);
      return call("lanes.detachJiraIssueFromSession", args, false, false);
    },
    listJiraIssuesForSession: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("listJiraIssuesForSession", pin);
      return call("lanes.listJiraIssuesForSession", args, []);
    },
    listJiraIssuesForLaneSessions: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("listJiraIssuesForLaneSessions", pin);
      return call("lanes.listJiraIssuesForLaneSessions", args, []);
    },
    rebaseStart: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("rebaseStart", pin);
      return call("lanes.rebaseStart", args, { ok: false, error: "unsupported" }, false);
    },
    rebasePush: (args: unknown) => call("lanes.rebasePush", args, null, false),
    rebaseRollback: (args: unknown) => call("lanes.rebaseRollback", args, null, false),
    rebaseAbort: (args: unknown) => call("lanes.rebaseAbort", args, null, false),
    openFolder: async () => undefined,
    revealWorktree: async () => {
      throw new Error("Reveal in Finder is available in the desktop app.");
    },
    revealLeftoverWorktree: async () => {
      throw new Error("Reveal in Finder is available in the desktop app.");
    },
    // The folder belongs to the pinned lane's machine and project; a pin this
    // adapter cannot reach is refused rather than deleting on the bound one.
    deleteLeftoverWorktree: async (args: unknown, pin?: RuntimePinArg) => {
      guardPin("deleteLeftoverWorktree", pin);
      return call("lanes.deleteLeftoverWorktree", args, { removed: false }, false);
    },
    initEnv: (args: unknown) => call("lanes.initEnv", args, null, false),
    getEnvStatus: (args: unknown) => call("lanes.getEnvStatus", args, null),
    listTemplates: () => call("lanes.listTemplates", {}, []),
    // The hosted client has no sync command for it; the banners stay off there.
    getDependencyStatus: async () => {
      throw new Error("Package status is available in the desktop app.");
    },
    acknowledgeDependencyStatus: async () => {
      throw new Error("Package status is available in the desktop app.");
    },
    getDefaultTemplate: () => call("lanes.getDefaultTemplate", {}, null),
    // The host's own answer or a rejection: a made-up default would open the
    // New lane dialog on a start the project never chose.
    getNewLaneDefaults: async (pin?: RuntimePinArg) => {
      guardPin("getNewLaneDefaults", pin);
      return await commands.call<NewLaneDefaultsSnapshot>("lanes.getNewLaneDefaults", {}, {
        authoritative: true,
        fallback: () => {
          throw new Error(`New-lane defaults are unavailable on the connected ${BRAND.NAME} host.`);
        },
      });
    },
    // Only the fields that change; the brain merges them into the saved defaults.
    setNewLaneDefaults: async (args: { defaults: Partial<NewLaneDefaults> }, pin?: RuntimePinArg) => {
      guardPin("setNewLaneDefaults", pin);
      return await commands.call<NewLaneDefaultsSnapshot>("lanes.setNewLaneDefaults", asRecord(args), mutation);
    },
    setComputerBranchNames: async (args: SetComputerBranchNamesArgs, pin?: RuntimePinArg) => {
      guardPin("setComputerBranchNames", pin);
      return await commands.call<NewLaneDefaultsSnapshot>("lanes.setComputerBranchNames", asRecord(args), mutation);
    },
    setDefaultTemplate: async (args: unknown) => {
      await call("lanes.setDefaultTemplate", args, undefined, false);
    },
    applyTemplate: (args: unknown) => call("lanes.applyTemplate", args, null, false),
    saveTemplate: async (args: unknown) => {
      await call("lanes.saveTemplate", args, undefined, false);
    },
    deleteTemplate: async (args: unknown) => {
      await call("lanes.deleteTemplate", args, undefined, false);
    },
    // A listener registration cannot reject, so this one refusal is synchronous
    // by necessity: a caller subscribing with a foreign pin is asking for
    // another machine's delete stream, and answering with this machine's stream
    // would be worse than the throw.
    onDeleteEvent: (listener: (event: unknown) => void, pin?: RuntimePinArg) => {
      guardPin("onDeleteEvent", pin);
      return events.on("lanesDelete", listener as never);
    },
    onLifecycleEvent: (listener: (event: unknown) => void) => events.on("lanesLifecycle", listener as never),
    rebaseSubscribe: (listener: (event: unknown) => void) => events.on("rebaseEvent", listener as never),
    onEnvEvent: () => () => {},
    onPortEvent: () => () => {},
    onProxyEvent: () => () => {},
    onOAuthEvent: () => () => {},
    onDiagnosticsEvent: () => () => {},
  };

  return lanes as AdeNamespace<"lanes">;
}

function asRecord(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" ? (args as Record<string, unknown>) : {};
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

function arrayField<T>(result: unknown, key: string): T[] {
  if (Array.isArray(result)) return result as T[];
  if (!result || typeof result !== "object") return [];
  const value = (result as Record<string, unknown>)[key];
  return Array.isArray(value) ? (value as T[]) : [];
}

function lifecycleFromLane(type: LaneLifecycleEvent["type"], lane: object): LaneLifecycleEvent {
  const record = lane as Record<string, unknown>;
  return {
    type,
    laneId: stringField(record, "id") || stringField(record, "laneId"),
    laneName: stringField(record, "name") || stringField(record, "laneName") || stringField(record, "branchRef") || "Lane",
    color: (record.color as string | null | undefined) ?? null,
    lane: lane as LaneLifecycleEvent["lane"],
  };
}
