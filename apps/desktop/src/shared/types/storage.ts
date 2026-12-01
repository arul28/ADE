import type { LaneFreeUpSpaceMode } from "./config";
import { BRAND } from "../brand";

export type DiskPressureState = "normal" | "warning" | "critical" | "exhausted";

export type DiskPressureSnapshot = {
  state: DiskPressureState;
  freeBytes: number;
  totalBytes: number;
  freeFraction: number;
  perRoot: Array<{ root: string; freeBytes: number; totalBytes: number }>;
  sampledAt: string;
};

export type DiskPressureThresholds = {
  exhaustedBytes: number;
  criticalBytes: number;
  criticalFraction: number;
  warningBytes: number;
  warningFraction: number;
};

export function isUrgentDiskPressure(state: DiskPressureState): boolean {
  return state === "critical" || state === "exhausted";
}

/**
 * A lane's setup ran out of disk: the sentence its step shows instead of the
 * tool's own output (npm's is pages of warnings before the one line that
 * matters). Every ADE Cloud size starts with the same disk, so it never says
 * to pick a bigger size; a cloud computer grows its disk and runs setup again
 * (`makeRoomForEnvironment` in chatLaunchService.ts).
 */
export const LANE_SETUP_DISK_FULL_ERROR = "Setup ran out of disk space (no space left on device). Free up space on the computer the lane is on, then retry.";

/**
 * Linux reports a full file-watcher table with the same code as a full disk
 * ("ENOSPC: System limit for number of file watchers reached"): webpack, vite,
 * jest and next all hit it. More disk never helps it.
 */
const WATCHER_LIMIT = /file watchers|inotify|max_user_watches|watch(?:er)? limit/i;
const DISK_FULL_LINE = /\bENOSPC\b|no space left on device/i;

/** The first line of `text` that says the disk is full, never a file-watcher limit; null when none does. */
export function diskFullLine(text: string | null | undefined): string | null {
  if (!text || !DISK_FULL_LINE.test(text)) return null;
  for (const line of text.split(/\r?\n/)) {
    if (DISK_FULL_LINE.test(line) && !WATCHER_LIMIT.test(line)) return line.trim().slice(0, 200);
  }
  return null;
}

const LANE_SETUP_OUT_OF_MEMORY_LEAD = "Setup used nearly all of this computer's memory";

/**
 * A lane's setup took nearly all of an ADE Cloud computer's memory and ADE
 * stopped it (`laneSetupMemoryGuard.ts`): with no swap, the provider would
 * otherwise restart the whole computer and the setup would run, and fill it,
 * again. Unlike the disk, memory comes only with a bigger size.
 */
export function laneSetupOutOfMemoryError(totalMb: number): string {
  const gb = Math.max(1, Math.round(totalMb / 1024));
  return `${LANE_SETUP_OUT_OF_MEMORY_LEAD} (${gb} GB), so ${BRAND.NAME} stopped it before the computer had to restart. Use a bigger size, or make setup use less memory, then retry.`;
}

/**
 * Whether a setup step's error is the memory guard's sentence
 * (`laneSetupOutOfMemoryError`), alone or among an install's other failures.
 * An ADE Cloud launch whose size was ADE's default moves its computer up a
 * size on it (`cloudSetupUpsize.ts`).
 */
export function isLaneSetupOutOfMemoryText(text: string | null | undefined): boolean {
  return Boolean(text?.includes(LANE_SETUP_OUT_OF_MEMORY_LEAD));
}

/** A setup filled the disk, and the note that a grow is under way couldn't be saved: no grow without it. */
export const LANE_SETUP_NO_ROOM_TO_SAVE_ERROR = `Setup filled this computer's disk, and ${BRAND.NAME} couldn't save its place to grow it. Free some space (or use Clear caches in Settings > ${BRAND.CLOUD_NAME}), then retry.`;

/** The setup's disk-full sentence with the line that said so (`diskFullLine`), for the person and for the host's own check. */
export function laneSetupDiskFullError(line: string | null): string {
  return line ? `${LANE_SETUP_DISK_FULL_ERROR} Last error: ${line}` : LANE_SETUP_DISK_FULL_ERROR;
}

/** Whether a command's output or an error says the disk is full (`ENOSPC`, not a watcher limit). The sentence above says so too. */
export function isDiskFullText(text: string | null | undefined): boolean {
  return diskFullLine(text) !== null;
}

export type StorageCategoryId =
  | "chats_history"
  | "lanes_worktrees"
  | "build_release"
  | "caches"
  | "proof_attachments"
  | "recovery_backups"
  | "database";

export type StorageSafety = "safe_to_remove" | "compressible" | "review_first" | "protected";

export type StorageItem = {
  id: string;
  label: string;
  path: string;
  bytes: number;
  fileCount: number;
  lastModifiedAt: string | null;
  safety: StorageSafety;
  detail?: string;
  laneStatus?: "active" | "archived" | "orphaned";
  ownership?: "ADE-managed" | "Project-owned" | "System temporary";
  blockedReasons?: string[];
  reclaimableBytes?: number;
  ageHours?: number | null;
  laneId?: string;
  /**
   * An archived lane's folder removal: `kept` (a removal found files in use
   * and tries again), `reclaimed` (removed), `failed`. Whether a folder is
   * due to be freed up is not stored; it follows from `archived_at` and the
   * setting (`laneFreeUpStatus`).
   */
  reclaimState?: "kept" | "reclaimed" | "failed";
  /**
   * The scan ran out of its budget inside this item, so `bytes` is a lower
   * bound ("at least"), not the size. Absent on a fully measured item.
   */
  partial?: boolean;
  /**
   * A lane folder whose build output ADE removed while the lane sat idle and
   * that has not all come back yet. Absent on older builds and on lanes with
   * nothing removed.
   */
  buildOutputRemoved?: { at: string; bytes: number; partial?: boolean; folders: string[] };
  /**
   * A lane folder's size from the background lane measurement, not from this
   * snapshot's walk: when that full measurement ran. Absent when the size was
   * walked now (and on older builds).
   */
  measuredAt?: string;
};

export type StorageCategorySnapshot = {
  id: StorageCategoryId;
  bytes: number;
  fileCount: number;
  safety: StorageSafety;
  items: StorageItem[];
  compressibleBytes?: number;
  compressedBytes?: number;
  /** Some item in this category was not fully measured: `bytes` is a lower bound. */
  partial?: boolean;
  /**
   * How many items the category holds. `items` is capped for display; the
   * totals above always cover every item, so a cap never under-counts.
   */
  itemCount?: number;
};

export type StorageCompressionResult = {
  filesCompressed: number;
  savedBytes: number;
};

/** What ADE keeps on one drive: the project, ADE's own folder, the temp folder. */
export type StorageVolumeRootKind = "project" | "ade_home" | "temp";

export type StorageVolumeSpace = {
  /**
   * Space free for new files, as the machine's own file manager counts it. On
   * macOS that includes `purgeableBytes` (Finder's "available").
   */
  freeBytes: number;
  totalBytes: number;
  /** macOS only: the part of `freeBytes` the system frees on its own when needed. */
  purgeableBytes?: number;
};

export type StorageVolumeSnapshot = StorageVolumeSpace & {
  /** The ADE folders on this drive, project first. */
  roots: Array<{ kind: StorageVolumeRootKind; path: string }>;
};

/** The background pass that measures each lane folder in full. */
export type StorageLaneSizingState = {
  /** A pass is running now. */
  running: boolean;
  /** Lanes the running pass has measured so far, and how many it will. */
  done: number;
  total: number;
  /** When the last pass finished, or null. */
  lastFinishedAt: string | null;
};

export type StorageSnapshot = {
  generatedAt: string;
  projectRoot: string;
  /** `process.platform` of the machine measured, so sizes print in its own units. Absent on older builds. */
  platform?: string;
  /** The project's drive. */
  volume: StorageVolumeSpace;
  /** Every drive ADE keeps data on, project's first. Absent on older builds. */
  volumes?: StorageVolumeSnapshot[];
  /** Absent on older builds and on an instance that cannot measure lanes. */
  laneSizing?: StorageLaneSizingState;
  totalAdeBytes: number;
  categories: StorageCategorySnapshot[];
  scanDurationMs: number;
  /**
   * Some sizes are lower bounds because the scan ran out of budget (see each
   * category's and item's `partial`). Never set just because a list was capped.
   */
  truncated: boolean;
  // Optional so pre-overhaul snapshots (and the daemon-backed fallback
  // instance) remain valid; renderer must treat absence as "not available".
  extras?: StorageSnapshotExtras;
  lifecycle?: StorageLifecycleSnapshot;
};

/**
 * One copy's size on its machine (Settings › Projects): the checkout folder
 * itself, its DAEX folder left out, and the project's DAEX folder (lanes,
 * chats, caches). Measured by the machine with no project open
 * (`projectCopySize.ts`); kept there a few minutes.
 */
export type StorageCopySize = {
  /** The checkout folder's own files (node_modules included, the DAEX folder not). */
  repoBytes: number;
  /** The walk stopped at its budget: `repoBytes` is a lower bound. */
  repoPartial: boolean;
  /** The project's DAEX folder (`.daex`, or `.ade` until it moves). */
  adeBytes: number;
  adePartial: boolean;
  /** `process.platform` of the machine measured. */
  platform: string;
  /** When the copy was measured (ISO). */
  measuredAt: string;
};

/** Another machine's answer: `supported: false` from a host too old to measure a copy. */
export type RemoteProjectCopySize = { supported: false } | { supported: true; size: StorageCopySize };

export type StorageLifecycleSnapshot = {
  lastScanAt: string | null;
  nextScanAt: string | null;
  scanInProgress: boolean;
  policy: StorageLifecyclePolicy;
  archivedAutomatically: number;
  /** What the archive rules' last check did, lane by lane. Absent on older builds. */
  lastRun?: StorageLifecycleRunReport | null;
  /**
   * Archived lanes whose folder is still on disk and due to be freed up, plus
   * those whose removal failed. Absent on older builds.
   */
  freeUpDueCount?: number;
  /** What the idle-lane build output cleanup removed. Absent on older builds. */
  buildOutput?: LaneBuildOutputSummary;
};

/** The lane cleanup rules in force (`resolveLaneCleanupPolicy`). Days; 0 = off. */
export type StorageLifecyclePolicy = {
  archiveIdleAfterDays: number;
  freeUpSpaceAfterDays: number;
  freeUpSpaceMode: LaneFreeUpSpaceMode;
  deleteArchivedAfterDays: number;
  deleteLocalBranchOnAutoDelete: boolean;
  /** Days a lane sits idle before its build output is removed; 0 = off. */
  cleanBuildOutputAfterDays: number;
};

/** One lane in the archive rules' last check. */
export type StorageLifecycleLaneOutcome = {
  laneId: string;
  laneName: string;
  /**
   * `kept`: a reclaim found the folder in use and will try again. `freed`:
   * an archived lane's folder was removed. `deleted`: an archived lane was
   * deleted.
   */
  outcome: "archived" | "freed" | "deleted" | "skipped" | "failed" | "kept";
  /** One plain sentence: what happened and why ("Kept: no commits yet."). */
  detail: string;
};

export type StorageLifecycleRunReport = {
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  /** Set when the whole check stopped early; the lanes it reached are still listed. */
  error?: string;
  /** Lanes used recently enough that no rule applied, so they were not checked further. */
  recentlyUsedCount: number;
  lanes: StorageLifecycleLaneOutcome[];
};

/** `laneCleanup.cleanBuildOutputAfterDays` when local.yaml does not set it: on, at a week. */
export const DEFAULT_CLEAN_BUILD_OUTPUT_AFTER_DAYS = 7;

/** One lane's most recent build output cleanup. */
export type LaneBuildOutputLaneEntry = {
  laneId: string;
  laneName: string;
  /** When that cleanup ran. */
  removedAt: string;
  /** Bytes it freed in this lane. A lower bound when `partial`. */
  bytes: number;
  partial?: boolean;
  /** Folders removed, relative to the lane folder, with `/` separators. */
  folders: string[];
  /** Folders it tried to remove and could not, with a plain reason. */
  failures: Array<{ folder: string; reason: string }>;
};

export type LaneBuildOutputSummary = {
  /** The last time ADE checked idle lanes for build output, or null when it never has. */
  lastCheckAt: string | null;
  /** Everything removed since `since`, across every lane. */
  totalFreedBytes: number;
  totalPartial?: boolean;
  /** The oldest cleanup still on record, or null when there are none. */
  since: string | null;
  /** Newest first. */
  lanes: LaneBuildOutputLaneEntry[];
};

export type StorageCleanupTarget =
  | { kind: "orphaned_worktree"; path: string }
  | { kind: "archived_lane_worktree"; laneId: string; path: string }
  | { kind: "stale_tmp_staging"; path: string }
  | { kind: "rebuildable_cache"; path: string }
  | { kind: "recovery_backup"; path: string }
  // Screenshots, recordings, and attachments under `.ade/artifacts` or
  // `.ade/attachments`. Removing these also drops the matching proof records,
  // so the drawer never lists an item whose bytes are gone.
  | { kind: "proof_attachments"; path: string }
  // Transcripts and records of chats whose lane was deleted (the session rows
  // went with the lane; nothing in ADE opens them again). `path` is the
  // project's chat transcript directory; only qualifying files inside it are
  // removed, never the directory.
  | { kind: "deleted_lane_chats"; path: string }
  // The Claude and Codex session files ADE started for those chats, in the
  // providers' own folders. `path` is the project's chat-session record
  // directory (where the provider session ids are read from); only the
  // providers' files are removed, never that directory.
  | { kind: "deleted_lane_provider_sessions"; path: string };

/** `StorageItem.id` of the "Chats from deleted lanes" row in the chats & history category. */
export const DELETED_LANE_CHATS_ITEM_ID = "chats_history:deleted_lane_chats";

export type StorageCleanupPreview = {
  // `identity` binds a confirmation to the exact file generation the user
  // previewed (dev/ino/size/mtime fingerprint). Cleanup validates against the
  // submitted preview's identities, never against later previews of the same
  // path, so a stale confirm can never remove an unseen generation.
  items: Array<{ path: string; bytes: number; label: string; identity?: string }>;
  totalBytes: number;
  blocked: Array<{ path: string; reason: string }>;
};

export type StorageCleanupResult = {
  removed: Array<{ path: string; bytes: number }>;
  failed: Array<{ path: string; reason: string }>;
  freedBytes: number;
};

export type StoragePolicyClass = "user_data" | "derived" | "operational";

export type StorageLedgerPolicy = {
  maxAgeDays?: number;
  maxRows?: number;
  maxBytes?: number;
  compressAfterDays?: number;
  keepLatest?: number;
};

export type StorageLedgerEntry = {
  id: string;
  kind: "table" | "directory" | "file_family";
  description: string;
  policyClass: StoragePolicyClass;
  policy: StorageLedgerPolicy;
  enforcement: "write_time" | "doctor" | "both" | "manual";
};

/** What one storage-doctor step did. */
export type MaintenanceStepResult = {
  itemsAffected: number;
  bytesReclaimed: number;
  skippedReason?: string | null;
};

export type MaintenanceActionKind =
  | "prune"
  | "compress"
  | "delete"
  | "vacuum"
  | "compact"
  | "checkpoint";

export type MaintenanceAction = {
  ledgerId: string;
  kind: MaintenanceActionKind;
  itemsAffected: number;
  bytesReclaimed: number;
  durationMs: number;
  skippedReason?: string | null;
  error?: string | null;
};

export type MaintenanceTrigger = "daily" | "post_boot" | "manual" | "post_migration";

export type MaintenanceRunReport = {
  startedAt: string;
  finishedAt: string;
  trigger: MaintenanceTrigger;
  actions: MaintenanceAction[];
  /**
   * Everything the run freed: files removed, database space returned and
   * history compression savings. Each action carries its own share.
   */
  reclaimedBytes: number;
  /** Database size after the run. See `dbSizeDefinition`. */
  dbSizeBytes: number | null;
  /**
   * "files": the main database file plus its `-wal` and `-shm` files, the
   * same definition the storage snapshot uses. Absent on older runs, which
   * measured the main file only; those samples are not comparable.
   */
  dbSizeDefinition?: "files";
  /**
   * A run that only removed files the person confirmed in Settings (no
   * database or history work). A manual maintenance run that follows within
   * minutes folds into it, so one "Clean up" reads as one run.
   */
  filesOnly?: boolean;
};

export type DbBreakdownCategory =
  | "webhooks"
  | "sync_bookkeeping"
  | "pr_cache"
  | "core";

export type DbBreakdownEntry = {
  table: string;
  label: string;
  bytes: number;
  category: DbBreakdownCategory;
  action: "prunable" | "compactable" | "compaction_pending" | null;
};

export type StorageMaintenanceInfo = {
  lastRun: MaintenanceRunReport | null;
  journal: MaintenanceRunReport[];
};

export type StorageSnapshotExtras = {
  dbBreakdown: DbBreakdownEntry[];
  maintenance: StorageMaintenanceInfo;
  safeReclaimableBytes: number;
  policyChips: Partial<Record<StorageCategoryId, string>>;
  /** Each agent provider's own session history on this machine (all projects). Absent on older builds. */
  providerHistory?: ProviderHistoryEntry[];
  /** Provider session files ADE started for this project's chats from deleted lanes. Absent when there are none. */
  deletedLaneProviderCopies?: { chatCount: number; bytes: number; chatSessionsDir: string };
};

export type ProviderHistoryEntry = {
  provider: string;
  label: string;
  /** The provider's own folders that were measured. */
  paths: string[];
  bytes: number;
  fileCount: number;
  /** The scan stopped early; `bytes` is a lower bound. */
  partial?: boolean;
  /** Who manages these files and how long they are kept. */
  note: string;
};

/** What the deleted-chats reminder needs: cheap to compute, no full storage scan. */
export type DeletedLaneChatsSummary = {
  chatCount: number;
  bytes: number;
  /** Where the transcripts are on the machine that owns the project. */
  directory: string;
};

export type RuntimeHealthSnapshot = {
  /**
   * Background service calls that succeeded but took over 500 ms in the last
   * 24 h. Storage and project-health scans are excluded: they are slow by
   * design, and opening Settings → Overview would otherwise count itself.
   */
  slowActions24h: number;
  /** 95th percentile duration of those slow calls, in ms. */
  slowActionP95Ms: number | null;
  /**
   * Calls that failed in the last 24 h (same exclusions), counted once after
   * their last retry. Refusals the brain marks expected are not failures.
   * Absent on older builds.
   */
  failedActions24h?: number;
  /** The actions behind `failedActions24h`, most frequent first. Absent on older builds. */
  failedActionsTop?: Array<{ action: string; count: number; lastError: string | null }>;
  sampledAt: string;
};
