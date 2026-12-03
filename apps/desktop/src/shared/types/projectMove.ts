import { BRAND } from "../brand";
/**
 * Moving a project to a new folder, usually on another drive. The main
 * process copies the project, rewrites every path inside the copy, verifies
 * it, then switches over. The original is kept, renamed, until the person
 * deletes it. See docs/features/onboarding-and-settings/project-move.md.
 */

export type ProjectMoveVolume = {
  /** Where the volume is mounted, e.g. `/` or `/Volumes/Dev`. */
  mountPath: string;
  /** The name Finder shows, e.g. "Macintosh HD" or "Dev". */
  name: string;
  /** APFS/HFS volume UUID. A different drive mounted under the same name has a different one. */
  uuid: string | null;
  freeBytes: number;
  totalBytes: number;
  internal: boolean;
  /** e.g. "apfs", "hfs", "smbfs". */
  fileSystem: string;
  caseSensitive: boolean;
  /** Where a project would usually go on this drive: `~/Projects` here, `<drive>/Projects` elsewhere. */
  suggestedFolder: string;
};

export type ProjectMoveCheckStatus = "ok" | "warning" | "blocked";

export type ProjectMoveCheck = {
  id:
    | "destination"
    | "space"
    | "drive"
    | "access"
    | "quiet"
    | "holders"
    | "git"
    | "lanes";
  status: ProjectMoveCheckStatus;
  /** One short line, e.g. "Enough space on Dev". */
  title: string;
  /** What it means or what to do, in plain words. */
  detail?: string;
  /** Named items behind the line (lanes with a rebase in progress, running chats). */
  items?: string[];
};

/** Something ADE leaves for the person, shown before and after the move. */
export type ProjectMoveNote = {
  id: string;
  title: string;
  detail: string;
};

export type ProjectMoveAgentHistory = {
  /** Provider id, e.g. "claude", "cursor". */
  provider: string;
  label: string;
  /** How many folders or sessions of this project the tool keeps. */
  count: number;
  /** "move": ADE can point it at the new location. "nothing": it keeps working. "report": ADE can't fix it. */
  handling: "move" | "nothing" | "report";
  /** ADE's own chats: always moved, never offered as a choice. */
  adeOwned?: boolean;
  detail: string;
};

export type ProjectMovePreflight = {
  projectName: string;
  sourceRoot: string;
  destinationRoot: string;
  sourceVolume: ProjectMoveVolume | null;
  destinationVolume: ProjectMoveVolume | null;
  /** Bytes copied (everything except dependency folders). */
  copyBytes: number;
  /** Bytes of `node_modules`: copied when `copyDependencies` is on, otherwise reinstalled. */
  dependencyBytes: number;
  /** The destination is on the same drive: the copy is made of APFS clones and takes almost no space. */
  sameDrive: boolean;
  /** There is room to copy `node_modules` too (always true on the same drive). */
  canCopyDependencies: boolean;
  laneCount: number;
  checks: ProjectMoveCheck[];
  canMove: boolean;
  notes: ProjectMoveNote[];
  agentHistory: ProjectMoveAgentHistory[];
};

export type ProjectMoveStepId = "prepare" | "copy" | "git" | "data" | "verify" | "switch";

export const PROJECT_MOVE_STEPS: ReadonlyArray<{ id: ProjectMoveStepId; label: string }> = [
  { id: "prepare", label: "Close the project" },
  { id: "copy", label: "Copy files" },
  { id: "git", label: "Update git links" },
  { id: "data", label: `Update ${BRAND.NAME} data` },
  { id: "verify", label: "Check the copy" },
  { id: "switch", label: "Switch over" },
];

export type ProjectMoveProgress = {
  moveId: string;
  step: ProjectMoveStepId;
  /** One line about what is happening right now. */
  message: string;
  /** 0..1 for the current step, when it can be measured. */
  fraction?: number;
};

export type ProjectMoveCleanupChoice = "pending" | "remind" | "keep" | "deleted";

export type ProjectMoveRecord = {
  moveId: string;
  projectName: string;
  sourceRoot: string;
  destinationRoot: string;
  /** Where the original was parked after the switch-over. */
  originalParkedAt: string | null;
  /** Where the original is about to be parked: journaled before the rename, so a crash in between can put it back. */
  parkingAt?: string | null;
  /**
   * When the original stopped being the project (journaled with `parkingAt`,
   * just before it was parked). A file in the old copy written after this
   * isn't in the moved project. Absent on older records: `finishedAt` then.
   */
  switchedAt?: number;
  /** The move created `<destination>.ade-moving`; only then may a failure or a restart remove it. */
  copyCreated?: boolean;
  /** The copy is in place at the destination: from here the move only ever finishes, never rolls back. */
  switched?: boolean;
  originalBytes: number;
  destinationVolumeUuid: string | null;
  destinationVolumeName: string | null;
  /** The destination is this Mac's internal disk. */
  destinationInternal: boolean;
  startedAt: number;
  finishedAt: number | null;
  state: "running" | "failed" | "done";
  failedStep?: ProjectMoveStepId;
  /** Plain-words reason when the move failed. The original is untouched then. */
  error?: string;
  cleanup: {
    choice: ProjectMoveCleanupChoice;
    remindAt?: number;
    deletedAt?: number;
  };
  /** `node_modules` were copied with the project; otherwise they need reinstalling. */
  copiedDependencies?: boolean;
  /** The preflight's notes (files naming the old path, virtualenvs, the drive), kept for the check agent and Health. */
  notes?: ProjectMoveNote[];
  /** What ADE did after the switch-over. */
  followUps: string[];
  /** What ADE could not do after the switch-over; the move itself succeeded. */
  problems: string[];
  /** The process running the move, so a restart can tell an interrupted move from a live one. */
  pid?: number;
  /** When this Mac last booted (minutes since the epoch): a pid from before a reboot is someone else's. */
  bootMinute?: number;
  /** What a restart needs to finish an interrupted switch-over. */
  resume?: {
    sourceSpellings: string[];
    knownPaths: string[];
    moveAgentHistory: boolean;
    outsideLanes: Array<{ name: string; lanePath: string }>;
  };
  /**
   * A folder renamed by hand whose repair has not finished: the next open of
   * the project does it again, with the old paths its database no longer names.
   * `databaseFile` is that database's file number: another project that is
   * later in the same folder is never repaired in its place.
   */
  repair?: { databaseFile: string; movedPaths: string[]; lastTry?: boolean };
  /**
   * In `attention` answers only: where the moved project is now, following
   * the moves after this one (A → B → A puts it back at A). Never journaled.
   */
  projectRootNow?: string;
};

/** Files in a kept original written after the move (by programs that still had the old folder open). */
export type ProjectMoveOldCopyChanges = {
  count: number;
  /** The most recently written one, relative to the old copy. */
  newest: { path: string; modifiedAt: number } | null;
  /** False when the old copy was too large to look at every file. */
  complete: boolean;
};

/**
 * What the person saw before agreeing to delete an old copy with changes.
 * The delete goes ahead only while the old copy still matches it: no more
 * changed files, none newer than `newestAt`, and an incomplete look only when
 * they agreed to that too.
 */
export type ProjectMoveOldCopyConfirmation = {
  count: number;
  newestAt: number | null;
  incomplete: boolean;
};

export type ProjectMoveStartArgs = {
  projectRoot: string;
  destinationRoot: string;
  /** Also point Claude Code, Cursor and other tools' history for this project at the new location. */
  moveAgentHistory: boolean;
  /** Copy `node_modules` with the project, so nothing needs reinstalling. */
  copyDependencies?: boolean;
};

export type ProjectMoveResult =
  | { ok: true; record: ProjectMoveRecord }
  | { ok: false; record: ProjectMoveRecord | null; error: string };

export type ProjectMoveCleanupArgs =
  /** `confirmedChanges`: what the person saw of the old copy's changed files and agreed to lose. */
  | { moveId: string; choice: "delete"; confirmedChanges?: ProjectMoveOldCopyConfirmation }
  | { moveId: string; choice: "remind"; remindInMs: number }
  | { moveId: string; choice: "keep" };

/** Kept originals that want a decision now, and when the next reminder falls due. */
export type ProjectMoveAttention = {
  records: ProjectMoveRecord[];
  nextReminderAt: number | null;
};
