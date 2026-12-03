import path from "node:path";
import type {
  ProjectMoveAttention,
  ProjectMoveCleanupArgs,
  ProjectMoveOldCopyChanges,
  ProjectMovePreflight,
  ProjectMoveProgress,
  ProjectMoveRecord,
  ProjectMoveResult,
  ProjectMoveStartArgs,
  ProjectMoveVolume,
} from "../../../shared/types/projectMove";
import type { Logger } from "../logging/logger";
import { pathsEqual } from "../shared/pathCompare";
import type { GlobalState } from "../state/globalState";
import {
  changesInParkedOriginal,
  deleteParkedOriginal,
  recoverInterruptedMoves,
  runProjectMove,
} from "../../../../../ade-cli/src/services/projects/projectMove/projectMoveEngine";
import {
  findMoveInto,
  listMoveRecords,
  readMoveRecord,
  resolveMovedProjectRoot,
  writeMoveRecord,
} from "../../../../../ade-cli/src/services/projects/projectMove/moveJournal";
import {
  preflightProjectMove,
  type ProjectActivity,
} from "../../../../../ade-cli/src/services/projects/projectMove/projectMovePreflight";
import { listMoveVolumes } from "../../../../../ade-cli/src/services/projects/projectMove/moveVolumes";
import { BRAND } from "../../../shared/brand";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Sorts a project's live sessions into what blocks a move (an agent at work,
 * whether a chat turn or an agent CLI in a terminal) and what the move closes
 * (a shell or a run).
 */
export function classifyProjectActivity(chatTitles: string[], sessions: unknown): ProjectActivity {
  const runningChats = chatTitles.map((title) => title || "Untitled chat");
  const openTerminals: string[] = [];
  for (const session of Array.isArray(sessions) ? (sessions as Array<Record<string, unknown>>) : []) {
    if (session.status !== "running" || typeof session.ptyId !== "string" || !session.ptyId) continue;
    const toolType = typeof session.toolType === "string" ? session.toolType : "shell";
    if (toolType.endsWith("-chat")) continue; // counted as a chat above
    const label = [session.title, session.laneName].filter((part) => typeof part === "string" && part).join(" — ") || toolType;
    if (toolType === "shell" || toolType === "run") openTerminals.push(label);
    else runningChats.push(label);
  }
  return { runningChats, openTerminals };
}

/** `root` mapped to where a finished move put it; any other root unchanged. */
function movedRoot(root: string, record: ProjectMoveRecord, normalize: (root: string) => string): string {
  const spellings = record.resume?.sourceSpellings ?? [record.sourceRoot];
  return spellings.some((spelling) => pathsEqual(spelling, root) || pathsEqual(spelling, normalize(root))) ? record.destinationRoot : root;
}

/** Recent projects, the last project and the update workspace, pointed at the moved project's new folder. */
export function remapGlobalStateForMove(state: GlobalState, record: ProjectMoveRecord, normalize: (root: string) => string): GlobalState {
  const move = (root: string) => movedRoot(root, record, normalize);
  const moveEntry = (entry: NonNullable<GlobalState["recentProjects"]>[number]) => {
    if (entry.remote) return entry;
    const rootPath = move(entry.rootPath);
    if (rootPath === entry.rootPath) return entry;
    // The folder's name follows a rename; a name of its own stays.
    const displayName = pathsEqual(entry.displayName, path.basename(entry.rootPath)) ? path.basename(rootPath) : entry.displayName;
    return { ...entry, rootPath, displayName };
  };
  // The new folder can be listed already (the person opened it first): the project's own entry, with its name and pin, stays.
  const recents = state.recentProjects ?? [];
  const kept = recents.find((entry) => !entry.remote && entry.rootPath !== record.destinationRoot && move(entry.rootPath) === record.destinationRoot);
  return {
    ...state,
    recentProjects: recents.filter((entry) => !kept || entry === kept || entry.remote || move(entry.rootPath) !== record.destinationRoot).map(moveEntry),
    lastProjectRoot: state.lastProjectRoot ? move(state.lastProjectRoot) : state.lastProjectRoot,
    ...(state.lastRepositoryTabs
      ? {
          lastRepositoryTabs: {
            ...state.lastRepositoryTabs,
            activeId: state.lastRepositoryTabs.activeId ? move(state.lastRepositoryTabs.activeId) : state.lastRepositoryTabs.activeId,
            tabs: state.lastRepositoryTabs.tabs
              .map((tab) => tab.copy?.kind === "local" ? { ...tab, id: move(tab.id), copy: { ...tab.copy, rootPath: move(tab.copy.rootPath) } } : tab)
              .filter((tab, index, all) => all.findIndex((other) => other.id === tab.id) === index),
          },
        }
      : {}),
    ...(state.updateWorkspace
      ? {
          updateWorkspace: {
            localRoots: state.updateWorkspace.localRoots.map(move),
            activeLocalRoot: state.updateWorkspace.activeLocalRoot ? move(state.updateWorkspace.activeLocalRoot) : null,
          },
        }
      : {}),
  };
}

/** Replaces, in place, every root in `roots` that the move took elsewhere with its new folder. */
export function replaceMovedRoots(roots: Set<string>, record: ProjectMoveRecord, normalize: (root: string) => string): void {
  let moved = false;
  for (const root of [...roots]) {
    if (root !== record.destinationRoot && movedRoot(root, record, normalize) === record.destinationRoot) {
      roots.delete(root);
      moved = true;
    }
  }
  if (moved) roots.add(record.destinationRoot);
}

export type ProjectMoveControllerDeps = {
  logger: Logger;
  /** Running agent turns and open terminals in a project, from whichever runtime hosts it. */
  getActivity: (projectRoot: string) => Promise<ProjectActivity>;
  /** Close the project in every window and in the background service. */
  releaseProject: (projectRoot: string) => Promise<void>;
  /** After a successful move: update recent projects and open the new location. */
  afterMove: (record: ProjectMoveRecord, windowId: number | null) => Promise<void>;
  /** After a failed move: reopen the untouched original. */
  afterFailedMove: (sourceRoot: string, windowId: number | null) => Promise<void>;
  emitProgress: (progress: ProjectMoveProgress) => void;
};

/**
 * Moves one project at a time on this machine. macOS only: the engine refuses
 * elsewhere, and the Settings row is disabled off macOS.
 */
export function createProjectMoveController(deps: ProjectMoveControllerDeps) {
  let running: string | null = null;
  // Deletes in flight, by move: a second press joins the first instead of
  // racing it (the first removes the marker the second checks for).
  const deleting = new Map<string, Promise<ProjectMoveRecord>>();

  async function applyCleanup(args: ProjectMoveCleanupArgs): Promise<ProjectMoveRecord> {
    const record = readMoveRecord(args.moveId);
    if (!record || record.state !== "done") throw new Error(`${BRAND.NAME} has no finished move with that id.`);
    if (args.choice === "delete") {
      if (record.cleanup.choice === "deleted") return record;
      await deleteParkedOriginal(record, { confirmedChanges: args.confirmedChanges });
      record.cleanup = { choice: "deleted", deletedAt: Date.now() };
      record.originalParkedAt = null;
      deps.logger.info("project_move.original_deleted", { moveId: record.moveId, bytes: record.originalBytes });
    } else if (args.choice === "remind") {
      const remindInMs = Math.max(60_000, Math.min(args.remindInMs, 90 * 24 * 60 * 60_000));
      record.cleanup = { choice: "remind", remindAt: Date.now() + remindInMs };
    } else {
      record.cleanup = { choice: "keep" };
    }
    writeMoveRecord(record);
    return record;
  }

  return {
    listVolumes(): Promise<ProjectMoveVolume[]> {
      return listMoveVolumes();
    },

    async preflight(args: { projectRoot: string; destinationRoot: string }): Promise<ProjectMovePreflight> {
      const activity = await deps.getActivity(args.projectRoot).catch((error): ProjectActivity => {
        deps.logger.warn("project_move.activity_failed", { error: errorText(error) });
        return { runningChats: [], openTerminals: [], unknownReason: `${BRAND.NAME}'s background service didn't answer.` };
      });
      return preflightProjectMove({
        sourceRoot: args.projectRoot,
        destinationRoot: args.destinationRoot,
        activity,
      });
    },

    async start(args: ProjectMoveStartArgs, windowId: number | null): Promise<ProjectMoveResult> {
      if (running) return { ok: false, record: null, error: "Another project is being moved. Wait for it to finish." };
      running = args.projectRoot;
      try {
        // Checked again right before starting: the person may have started an
        // agent or filled the drive since the checks were shown.
        const preflight = await this.preflight({ projectRoot: args.projectRoot, destinationRoot: args.destinationRoot });
        const blocked = preflight.checks.find((check) => check.status === "blocked");
        if (blocked) return { ok: false, record: null, error: `${blocked.title}. ${blocked.detail ?? ""}`.trim() };
        deps.logger.info("project_move.started", { projectRoot: args.projectRoot, destinationRoot: args.destinationRoot });
        const reopenOriginal = () => deps.afterFailedMove(args.projectRoot, windowId).catch((error) => {
          deps.logger.warn("project_move.reopen_original_failed", { error: errorText(error) });
        });
        let record: ProjectMoveRecord;
        try {
          record = await runProjectMove({
            sourceRoot: args.projectRoot,
            destinationRoot: args.destinationRoot,
            moveAgentHistory: args.moveAgentHistory,
            // Room is checked again here: the drive may have filled since.
            copyDependencies: args.copyDependencies === true && preflight.canCopyDependencies,
            notes: preflight.notes,
            hooks: {
              closeProject: deps.releaseProject,
              onProgress: deps.emitProgress,
            },
          });
        } catch (error) {
          // Only the journal itself failing reaches here; the project was
          // closed, so open it again wherever it is.
          deps.logger.warn("project_move.crashed", { error: errorText(error) });
          await reopenOriginal();
          return { ok: false, record: null, error: `The move stopped: ${errorText(error)}` };
        }
        if (record.state !== "done") {
          deps.logger.warn("project_move.failed", { step: record.failedStep, error: record.error });
          await reopenOriginal();
          return { ok: false, record, error: record.error ?? "The move failed. Your project wasn't changed." };
        }
        deps.logger.info("project_move.done", { moveId: record.moveId, problems: record.problems.length });
        // The move is done whatever happens now: a failed reopen is reported,
        // never turned into "the move failed".
        try {
          await deps.afterMove(record, windowId);
        } catch (error) {
          deps.logger.warn("project_move.reopen_failed", { error: errorText(error) });
          record.problems.push(`${BRAND.NAME} couldn't open the project at its new folder: ${errorText(error)}. Open it from the project list.`);
          writeMoveRecord(record);
        }
        return { ok: true, record };
      } finally {
        running = null;
      }
    },

    /** The latest finished move into this project, for the Location row and the cleanup choice. */
    status(projectRoot: string): ProjectMoveRecord | null {
      return findMoveInto(path.resolve(projectRoot));
    },

    /** Where a move's kept original, or the moved project, is now. */
    revealTarget(moveId: string, which: "original" | "moved"): string | null {
      const record = readMoveRecord(moveId);
      return (which === "original" ? record?.originalParkedAt : record?.destinationRoot) ?? null;
    },

    /**
     * Kept originals that want a decision now (none made yet, or a reminder
     * that is due), newest first, and when the next reminder falls due so the
     * window can wake for it instead of polling.
     */
    attention(now = Date.now()): ProjectMoveAttention {
      const kept = listMoveRecords().filter((record) => record.state === "done" && Boolean(record.originalParkedAt));
      const records = kept
        .filter((record) =>
          record.cleanup.choice === "pending"
          || (record.cleanup.choice === "remind" && (record.cleanup.remindAt ?? 0) <= now))
        // A project that moved on since (A → B → A) still shows the copy this move kept.
        .map((record) => ({ ...record, projectRootNow: resolveMovedProjectRoot(record.destinationRoot) }));
      const upcoming = kept
        .filter((record) => record.cleanup.choice === "remind" && (record.cleanup.remindAt ?? 0) > now)
        .map((record) => record.cleanup.remindAt ?? 0);
      return { records, nextReminderAt: upcoming.length ? Math.min(...upcoming) : null };
    },

    /** Files in a move's kept original written after the move, for the delete confirmation. */
    async oldCopyChanges(moveId: string): Promise<ProjectMoveOldCopyChanges> {
      const record = readMoveRecord(moveId);
      if (!record || record.state !== "done") throw new Error(`${BRAND.NAME} has no finished move with that id.`);
      return changesInParkedOriginal(record);
    },

    async cleanup(args: ProjectMoveCleanupArgs): Promise<ProjectMoveRecord> {
      const inFlight = deleting.get(args.moveId);
      if (inFlight) {
        if (args.choice !== "delete") throw new Error(`${BRAND.NAME} is deleting the original right now.`);
        return inFlight;
      }
      if (args.choice !== "delete") return applyCleanup(args);
      const work = applyCleanup(args).finally(() => deleting.delete(args.moveId));
      deleting.set(args.moveId, work);
      return work;
    },

    /** Settles moves a crash or quit interrupted. Called once at startup, before the last project reopens. */
    async recover(): Promise<ProjectMoveRecord[]> {
      try {
        const { settled, tidyUp } = await recoverInterruptedMoves();
        for (const record of settled) deps.logger.info("project_move.recovered", { moveId: record.moveId, state: record.state });
        void tidyUp.catch((error) => deps.logger.warn("project_move.recover_tidy_up_failed", { error: errorText(error) }));
        return settled;
      } catch (error) {
        deps.logger.warn("project_move.recover_failed", { error: errorText(error) });
        return [];
      }
    },
  };
}

export type ProjectMoveController = ReturnType<typeof createProjectMoveController>;
