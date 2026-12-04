import fs from "node:fs";
import path from "node:path";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType, StatementSync } from "node:sqlite";
import { codedError, isCodedError, isErrnoLikeCode } from "../../../shared/codedError";
import { carryExpected, expectedErrorKind, markExpected } from "../../../shared/expectedError";
import { StorageNotAnsweringError } from "./unansweringRoots";
import type { Logger } from "../logging/logger";
import { captureError, captureProblem } from "../../../shared/sentry/capture";
import { isSqliteBusyOrLockedError, isSqliteIoError, sqliteErrorClass } from "./sqliteErrors";
import { safeJsonParse } from "../shared/utils";
import { isNoSpaceError, readVolumeSpace } from "../storage/volume";
import { clearProvenDatabaseCopies, snapshotDatabaseBeforeVersionChange, writeDbCompatRecord } from "./dbCompatRecord";
import { classifyStorageFault } from "../storage/storageErrnoClassifier";
import { resolveCrsqliteExtensionPath } from "./crsqliteExtension";
import {
  createExportHelper,
  EXPORT_PLAN_BEGIN_SNAPSHOT,
  exportChangesPlan,
  LOCAL_CRR_CHANGE_SUPPRESSIONS_TABLE,
  type ExportChangesOptions,
  type ExportedChangeRow,
  type ExportHelper,
} from "./crsqlExport";
import { stripCrrUnsupportedTableConstraints } from "./sqliteDdl";
import { noteDbClosed, noteDbOpened, noteDbWrite } from "./dbActivity";
import { ensureLaneShareRightsSchema, LANE_SHARE_GUEST_ITEMS_TABLE, LANE_SHARE_RIGHTS_TABLE } from "../lanes/laneShareRightsStore";
import {
  EVENT_LOG_RETENTION_DAYS,
  INGRESS_EVENT_RETENTION_MS,
  PR_SNAPSHOT_RETENTION_DAYS,
  pruneRowsInBatches,
  pruneIngressEventRowsForProject,
  type DbMaintenanceApi,
  type DbMaintenanceResult,
} from "./dbMaintenanceApi";
import {
  CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE,
  type ApplyRemoteChangesResult,
  type CrsqlChangeRow,
  type SyncScalar,
} from "../../../shared/types/sync";
import { BRAND } from "../../../shared/brand";

type DatabaseSyncConstructor = new (dbPath: string, options?: { allowExtension?: boolean; readOnly?: boolean }) => DatabaseSyncType;

const RETIRED_EXECUTION_TABLES = [
  "process_definitions",
  "process_runtime",
  "process_runs",
  "stack_buttons",
] as const;

/**
 * The retired AI review schema. These tables were CRR-synced before the
 * feature was removed, so upgraded databases must drop them (locally, without
 * replicating tombstones) and inbound changesets naming them from an older
 * peer must be ignored rather than rejected as unknown.
 *
 * Listed child-first: cr-sqlite strips foreign keys when it converts a table,
 * but a database that never completed CRR conversion still has them, and
 * SQLite refuses to drop a parent row-referenced by a surviving child.
 */
const RETIRED_REVIEW_TABLES = [
  "review_finding_feedback",
  "review_candidate_findings",
  "review_reviewer_runs",
  "review_run_artifacts",
  "review_run_publications",
  "review_findings",
  "review_runs",
  "review_suppressions",
] as const;

/**
 * The retired AI PR summary cache. It was a machine-local table, but older
 * builds registered it as a CRR, so its shadow tables can still exist.
 */
const RETIRED_PR_AI_SUMMARY_TABLES = ["pull_request_ai_summaries"] as const;

/**
 * The retired PRs "Workflows" area: integration groups and proposals, and the
 * rebase suggestion dismiss/defer state. All were CRRs. Members go before
 * their groups (foreign key).
 */
const RETIRED_PR_WORKFLOW_TABLES = [
  "pr_group_members",
  "pr_groups",
  "integration_proposals",
  "rebase_dismissed",
  "rebase_deferred",
] as const;

/**
 * The retired project notes table. It was a CRR, so an older peer can still
 * send changes for it; those are ignored like the other retired tables.
 */
const RETIRED_PROJECT_NOTES_TABLES = ["project_agent_notes"] as const;

/** CRDT tables removed from the schema; inbound tombstones are ignored. */
const SYNC_RETIRED_TABLES = new Set([
  "unified_memories",
  "unified_memories_fts",
  "queue_landing_state",
  ...RETIRED_EXECUTION_TABLES,
  ...RETIRED_REVIEW_TABLES,
  ...RETIRED_PR_AI_SUMMARY_TABLES,
  ...RETIRED_PR_WORKFLOW_TABLES,
  ...RETIRED_PROJECT_NOTES_TABLES,
]);

function isRetiredIncomingSyncTable(tableName: string): boolean {
  return SYNC_RETIRED_TABLES.has(tableName) || tableName.startsWith("unified_memories_");
}

// Anchor createRequire to a synthetic CJS file so builtin resolution follows the active runtime.
const require = createRequire(path.join(process.cwd(), "ade-runtime.cjs"));
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: DatabaseSyncConstructor };

export type SqlValue = string | number | boolean | null | Uint8Array;

export type KvDbOpenErrorCode =
  | "disk_full"
  | "insufficient_headroom"
  | "db_integrity"
  | "migration_incomplete"
  | "migration_unknown_state"
  | "storage_read_failed"
  | "storage_io_failed"
  | "db_busy"
  | "unknown";

const KV_DB_OPEN_ERROR_CODES = new Set<KvDbOpenErrorCode>([
  "disk_full",
  "insufficient_headroom",
  "db_integrity",
  "migration_incomplete",
  "migration_unknown_state",
  "storage_read_failed",
  "storage_io_failed",
  "db_busy",
  "unknown",
]);

/**
 * Buckets an open failure into the code the recovery UI keys on.
 *
 * `options.path` is the database file being opened, and is required so that no
 * caller forgets it by omission: SQLite errors rarely carry a path of their
 * own, and the storage classifier needs one both to corroborate a bare errno
 * and to name the cloud provider behind a Windows on-demand placeholder. Pass
 * `null` only when the path is genuinely unknown.
 */
export function classifySqliteOpenError(
  error: unknown,
  options: { path: string | null },
): KvDbOpenErrorCode {
  const explicitCode = error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
  if (KV_DB_OPEN_ERROR_CODES.has(explicitCode as KvDbOpenErrorCode)) {
    return explicitCode as KvDbOpenErrorCode;
  }

  const message = error instanceof Error ? error.message : String(error);
  if (isNoSpaceError(error) || /SQLITE_FULL/i.test(message)) return "disk_full";
  // Ahead of the integrity bucket: an unreadable file is not a corrupt one, and
  // offering to "repair" a placeholder would rewrite data ADE cannot even read.
  // One classifier decides this for the whole app — the brain's sync-host loop
  // reaches the same verdict through the same function.
  if (classifyStorageFault(error, { path: options.path })) return "storage_read_failed";
  // The drive under the project stopped answering mid-open (a removed or
  // failing external disk): not corruption, and nothing a repair can rewrite.
  if (isSqliteIoError(error)) return "storage_io_failed";
  // Another ADE process held the project's database past every retry.
  if (isSqliteBusyOrLockedError(error)) return "db_busy";
  if (/malformed|not a database|integrity/i.test(message)) return "db_integrity";
  return "unknown";
}

export type AdeDbSyncApi = {
  isAvailable?: () => boolean;
  getSiteId: () => string;
  getDbVersion: () => number;
  /**
   * Export CRR changes after `version`. Pass `throughDbVersion` to bound the
   * scan to a version window — the crsql_changes virtual table pushes
   * db_version range constraints down to its indexed clock tables, while a
   * bare LIMIT still materializes the full ordered scan first. An unbounded
   * scan of a deep backlog runs long enough that any concurrent write aborts
   * it (SQLITE_ABORT), permanently starving behind/fresh peers. `maxRows`
   * additionally truncates the result at a complete db_version boundary so a
   * consumer's cursor watermark never lands inside a version group. Callers
   * building a bounded snapshot can exclude irrelevant tables in SQL and ask
   * the export to reject a single version group that exceeds `maxRows`.
   */
  exportChangesSince: (version: number, options?: {
    maxRows?: number;
    throughDbVersion?: number;
    excludeTables?: readonly string[];
    rejectOversizedVersionGroup?: boolean;
  }) => CrsqlChangeRow[];
  /**
   * `exportChangesSince`, read on a second connection in a worker thread so a
   * large batch does not hold the event loop (a 10,000-row batch was ~130 ms on
   * it). Same plan, same rows: the helper opens its own read snapshot, so it
   * sees committed changes only, which is what every caller outside a write
   * transaction gets anyway. Falls back to the synchronous export when the
   * helper cannot run.
   */
  exportChangesSinceOffThread?: (version: number, options?: {
    maxRows?: number;
    throughDbVersion?: number;
    excludeTables?: readonly string[];
    rejectOversizedVersionGroup?: boolean;
  }) => Promise<CrsqlChangeRow[]>;
  applyChanges: (changes: CrsqlChangeRow[]) => ApplyRemoteChangesResult;
  /**
   * Claim inbound settle-tuple writes so they are reconciled through the settle
   * chokepoint instead of landing raw. Registered by the session layer; `null`
   * restores the plain apply.
   */
  setRemoteSettleTupleHandler: (handler: ((changes: RemoteSettleTupleChange[]) => void) | null) => void;
  /**
   * Suppress unpublished local-site CRR rows for specific tables. Used when
   * local viewer state must be cleared without relaying those clears to sync
   * peers.
   */
  discardUnpublishedChangesForTables: (tableNames: string[]) => void;
};

/**
 * Well-known KV key registry. Services store typed JSON under these key
 * patterns. The registry is advisory -- callers use `getJson<T>` to specify
 * the expected shape -- but having the keys in one place aids discoverability
 * and prevents key collisions.
 *
 * Known key patterns:
 *   "onboarding:status"           -> OnboardingStatus
 *   "keybinding:overrides"        -> KeybindingOverride[]
 *   "trusted_shared_hash"         -> string
 *   "context_doc_last_run"        -> { provider; generatedAt; prdPath; archPath }
 *   "dock:<projectId>"            -> DockLayout
 *   "file-tree:<projectId>"       -> unknown (file tree state)
 *   "agent-chat-parallel-launch:<projectRoot>:<laneId>" -> AgentChatParallelLaunchState
 *   "agent-chat:scheduled-work:v1" -> durable Claude wakeup/cron/loop scheduler state
 *   "macDesktop.resolution"       -> MacDesktopResolutionPreset
 */

export type AdeDb = {
  /**
   * Retrieve a JSON value from the KV store. Callers should always supply the
   * expected type parameter `T` to get type-safe access, e.g.
   * `db.getJson<MyType>("my:key")`.
   */
  getJson: <T = unknown>(key: string) => T | null;

  /**
   * Persist a JSON-serializable value under `key`. Passing `null` or
   * `undefined` will store the literal JSON `null`.
   */
  setJson: (key: string, value: unknown) => void;

  run: (sql: string, params?: SqlValue[]) => void;
  /**
   * `run` with the row count. Additive — `run` still returns void, so no
   * existing caller changes. For code where "did this actually change state?"
   * is the question rather than "did the statement execute": the settle
   * lifecycle bumps its revision only for a write that matched a row.
   */
  runChanged: (sql: string, params?: SqlValue[]) => number;
  get: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T | null;
  all: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T[];

  sync: AdeDbSyncApi;

  /** Retention and compaction hooks consumed by the storage doctor. */
  maintenance?: DbMaintenanceApi;

  /**
   * Force pending WAL frames onto the main database before shutdown. This uses a
   * TRUNCATE checkpoint and can wait for active readers, so keep calls on
   * final-persistence paths instead of latency-sensitive request handling.
   */
  flushNow: () => void;
  /**
   * Gives back memory this connection can rebuild on its next use: the cached
   * prepared statements, SQLite's page cache (`PRAGMA shrink_memory`) and the
   * export helper's thread. For a brain nobody is using; nothing it drops is
   * data.
   */
  releaseMemory?: () => void;
  close: () => void;
};

export function ensureAutomationScheduleOccurrenceSchema(
  db: Pick<AdeDb, "run">,
): void {
  db.run(`
    create table if not exists automation_schedule_occurrences (
      occurrence_key text primary key,
      project_id text not null,
      automation_id text not null,
      trigger_index integer not null,
      cron_expression text not null,
      scheduled_slot text not null,
      claimed_at text not null,
      run_id text
    )
  `);
  db.run(
    "create index if not exists idx_automation_schedule_occurrences_claimed on automation_schedule_occurrences(claimed_at)",
  );
}

export function runQuickCheck(db: Pick<AdeDb, "all"> | DatabaseSyncType): { healthy: boolean; detail: string } {
  const rows = "all" in db
    ? db.all<Record<string, unknown>>("pragma quick_check")
    : db.prepare("PRAGMA quick_check").all() as Array<Record<string, unknown>>;
  const messages = rows.map((row) => String(Object.values(row)[0] ?? "")).filter(Boolean);
  return {
    healthy: messages.length === 1 && messages[0]?.toLowerCase() === "ok",
    detail: messages.join("\n") || "The project data check returned no result.",
  };
}

function ensureParentDir(filePath: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

// SQLite's final close (including GC) can checkpoint a relocated WAL. Keep
// such connections reachable until the original file returns or the process
// exits, when the OS releases their handles without a SQLite checkpoint.
const deferredDatabaseClosures = new Set<DatabaseSyncType>();
const databasePathGuards = new WeakMap<DatabaseSyncType, () => void>();

function reapRestoredDatabaseClosures(): void {
  for (const db of deferredDatabaseClosures) {
    try {
      databasePathGuards.get(db)?.();
    } catch {
      continue;
    }
    closeDatabase(db);
  }
}

// Guard the native boundary, including migrations, sync, maintenance and
// direct prepared statements. Checking each operation avoids a polling
// window in which SQLite could keep writing through a relocated handle.
// Retaining the connection lets restoring the same file resume safely.
function guardDatabasePath(db: DatabaseSyncType, dbPath: string): void {
  const identity = fs.statSync(dbPath, { bigint: true });
  // A folder the user moved or replaced is theirs to restore; the message says
  // so. Marked expected, so only a caller that lets it escape is an issue.
  const assertDatabasePath = () => {
    let current: fs.BigIntStats;
    try {
      current = fs.statSync(dbPath, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      throw markExpected(codedError(
        `The project database is no longer available at its original location. Restore the project's ${path.basename(path.dirname(dbPath))} folder to resume; ${BRAND.NAME} has paused database operations to protect your data.`,
        "db_path_changed",
      ), "user");
    }
    if (current.dev !== identity.dev || current.ino !== identity.ino) {
      throw markExpected(codedError(
        `The project database was moved or replaced. Restore the original ${path.basename(path.dirname(dbPath))} folder to resume; ${BRAND.NAME} will not write to the moved database or use its replacement.`,
        "db_path_changed",
      ), "user");
    }
  };
  databasePathGuards.set(db, assertDatabasePath);
  const prepare = db.prepare.bind(db);
  const exec = db.exec.bind(db);
  db.prepare = (...args) => {
    assertDatabasePath();
    return prepare(...args);
  };
  db.exec = (...args) => {
    assertDatabasePath();
    return exec(...args);
  };
}

/** The write-lock wait a connection keeps for the rest of its life. */
const DEFAULT_BUSY_TIMEOUT_MS = 5000;

/**
 * The journal-mode conversion's wait, per attempt, and the wall-clock budget it
 * may spread those attempts over.
 *
 * `PRAGMA journal_mode = WAL` is the ONE statement in the open path that needs
 * an EXCLUSIVE lock; an ordinary write only needs the write lock. A sibling ADE
 * process holding the same project database — the brain and the desktop main
 * process both open `<project>/.ade/ade.db` (`initRuntimeBackedProjectContext`
 * runs `ensureProject`, then `openKvDb`), and `apps/ade-cli` imports this very
 * module — can refuse that lock for longer than the 5,000 ms write timeout.
 * The conversion then threw `database is locked` and failed the project open
 * (ADE-DESKTOP-2D/2B: `at db.exec` → `openRawDatabase` → `openKvDb` →
 * `initRuntimeBackedProjectContext`).
 *
 * The wait cannot simply be lengthened: `node:sqlite` is synchronous, so one
 * long wait stops this process's event loop for all of it — which is also what
 * sustains the stall, because the peer needs its own turns to finish and release.
 * So the wait is cut into short attempts with a macrotask between them: this
 * process never blocks for more than `WAL_CONVERSION_ATTEMPT_BUSY_TIMEOUT_MS`,
 * the peer gets the room to finish, and the conversion still wins.
 *
 * Measured (two `DatabaseSync` connections, the peer holding one open read
 * transaction on a database not yet in WAL): the conversion waited 3,125 ms of a
 * 3,000 ms timeout and threw `ERR_SQLITE_ERROR: database is locked`, while the
 * same conversion with no peer transaction returned in 0 ms.
 */
const WAL_CONVERSION_ATTEMPT_BUSY_TIMEOUT_MS = 150;
const WAL_CONVERSION_RETRY_DELAY_MS = 150;
const WAL_CONVERSION_BUDGET_MS = 8000;

function currentJournalMode(db: DatabaseSyncType): string {
  const row = getRow<{ journal_mode?: unknown }>(db, "pragma journal_mode");
  return String(row?.journal_mode ?? "").trim().toLowerCase();
}

/**
 * `PRAGMA synchronous` is per connection and reads the schema, so a peer's
 * exclusive lock refuses it like any read. A refused set leaves this connection
 * at FULL, which is slower but never less safe, so it must not fail the open.
 */
function trySetSynchronousNormal(db: DatabaseSyncType): void {
  try {
    withAttemptBusyTimeout(db, () => runStatement(db, "PRAGMA synchronous = NORMAL"));
  } catch (error) {
    if (!isSqliteBusyOrLockedError(error)) throw error;
  }
}

/**
 * Whether the database predates cr-sqlite, read on the attempt timeout. A read a
 * peer's lock refuses is treated as "no metadata", so the migration backup is
 * still taken: that backup is idempotent and is the safety net for the migration.
 */
function hasCrsqlMetadataBeforeOpen(db: DatabaseSyncType): boolean {
  try {
    return withAttemptBusyTimeout(db, () => hasCrsqlMetadata(db));
  } catch (error) {
    if (!isSqliteBusyOrLockedError(error)) throw error;
    return false;
  }
}

/**
 * The journal mode for a log line only. The deferral is logged on the attempt
 * timeout, so this read can be refused by the same peer that caused it; the
 * deferral must not turn into a failed open because of its own log field.
 */
function currentJournalModeForLog(db: DatabaseSyncType): string {
  try {
    return withAttemptBusyTimeout(db, () => currentJournalMode(db));
  } catch {
    return "unknown";
  }
}

/**
 * Runs one read on the short attempt timeout, so a peer's commit can hold this
 * thread for at most one attempt before the read gives up. The connection keeps
 * its 5,000 ms default timeout for everything after the open.
 */
function withAttemptBusyTimeout<T>(db: DatabaseSyncType, read: () => T): T {
  runStatement(db, `pragma busy_timeout = ${WAL_CONVERSION_ATTEMPT_BUSY_TIMEOUT_MS}`);
  try {
    return read();
  } finally {
    runStatement(db, `pragma busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`);
  }
}

/** A macrotask turn, so the peer can make progress while this process waits. */
const waitForPeerLockRetry = (): Promise<void> =>
  new Promise((resolve) => { setTimeout(resolve, WAL_CONVERSION_RETRY_DELAY_MS); });

/**
 * Put the database in WAL mode without ever holding the event loop for long.
 *
 * A database already in WAL — every project after its first successful open,
 * since the mode is a property of the file — is left alone, so the steady-state
 * open never asks for the exclusive lock at all. Only a conversion into WAL
 * takes it, and only a lock failure is retried; any other error is the platform
 * refusing the write outright and still fails the open.
 *
 * Giving up after the budget leaves the database in its current journal mode
 * rather than failing the open. That is a deliberate last resort, not a
 * preference: without WAL a peer's read transaction blocks this process's
 * writes, so the conversion is worth waiting for.
 */
async function ensureWalJournalMode(db: DatabaseSyncType, logger?: Logger): Promise<void> {
  // A peer holding its lock can refuse even this read. That is not a reason to
  // fail the open: an unknown mode goes through the same retry loop below.
  let journalMode: string | null = null;
  try {
    journalMode = withAttemptBusyTimeout(db, () => currentJournalMode(db));
  } catch (error) {
    if (!isSqliteBusyOrLockedError(error)) throw error;
  }
  if (journalMode === "wal") return;

  const deadline = Date.now() + WAL_CONVERSION_BUDGET_MS;
  runStatement(db, `pragma busy_timeout = ${WAL_CONVERSION_ATTEMPT_BUSY_TIMEOUT_MS}`);
  try {
    for (let attempt = 1; ; attempt += 1) {
      try {
        db.exec("PRAGMA journal_mode = WAL");
        if (attempt > 1) {
          logger?.info("db.wal_conversion_settled", { attempt });
        }
        return;
      } catch (error) {
        if (!isSqliteBusyOrLockedError(error)) throw error;
        if (Date.now() >= deadline) {
          logger?.warn("db.wal_conversion_deferred", {
            attempts: attempt,
            journalMode: currentJournalModeForLog(db),
            error: error instanceof Error ? error.message : String(error),
          });
          return;
        }
      }
      await waitForPeerLockRetry();
    }
  } finally {
    runStatement(db, `pragma busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`);
  }
}

/**
 * The CRR conversion's wall-clock budget when a sibling process holds the
 * write lock. The brain and the desktop main process open the same project
 * database at the same time, and on a project's first open both convert every
 * table: one conversion holds the write lock for longer than the 5,000 ms
 * default wait, and `crsql_as_crr` threw `database is locked` and failed the
 * project open (ADE-DESKTOP-6V).
 */
const CRR_CONVERSION_BUDGET_MS = 30_000;

/**
 * `ensureCrrTables` with the same short-attempt pattern as the WAL conversion:
 * each attempt waits at most `WAL_CONVERSION_ATTEMPT_BUSY_TIMEOUT_MS` for a lock,
 * and a macrotask runs between attempts, so this thread never blocks for long.
 * The conversion is idempotent: a table the last attempt converted is skipped.
 * The attempt after the budget uses the default wait and throws as before.
 */
async function ensureCrrTablesYielding(db: DatabaseSyncType, logger?: Logger): Promise<void> {
  const deadline = Date.now() + CRR_CONVERSION_BUDGET_MS;
  for (let attempt = 1; Date.now() < deadline; attempt += 1) {
    try {
      withAttemptBusyTimeout(db, () => ensureCrrTables(db, logger));
      if (attempt > 1) logger?.info("db.crr_conversion_settled", { attempt });
      return;
    } catch (error) {
      if (!isSqliteBusyOrLockedError(error)) throw error;
    }
    await waitForPeerLockRetry();
  }
  ensureCrrTables(db, logger);
}

function openRawDatabase(dbPath: string): DatabaseSyncType {
  reapRestoredDatabaseClosures();
  ensureParentDir(dbPath);
  const db = new DatabaseSync(dbPath, { allowExtension: true });
  try {
    guardDatabasePath(db, dbPath);
  } catch (error) {
    closeDatabase(db);
    throw error;
  }
  // Allow concurrent access from multiple ADE processes (e.g. dogfooding).
  // Without this, a second instance gets SQLITE_BUSY immediately on writes.
  // The journal mode is settled separately, after the open, so its exclusive
  // lock is never waited for on this thread.
  try {
    db.exec(`PRAGMA busy_timeout = ${DEFAULT_BUSY_TIMEOUT_MS}`);
    trySetSynchronousNormal(db);
  } catch (error) {
    closeDatabase(db);
    throw error;
  }
  return db;
}

/**
 * Close a connection that may have the cr-sqlite extension loaded.
 *
 * cr-sqlite requires `SELECT crsql_finalize()` before the connection is closed
 * so the extension can tear down its virtual tables and per-connection state.
 * Skipping it leaves extension-owned resources attached to the connection: on
 * POSIX that is an invisible no-op, but on Windows the OS keeps the underlying
 * `ade.db` file handle open, so the file can no longer be unlinked, renamed or
 * moved even though every caller believes the database is closed.
 *
 * Always route connection teardown through here instead of calling
 * `db.close()` directly.
 */
function closeDatabase(db: DatabaseSyncType): void {
  try {
    databasePathGuards.get(db)?.();
  } catch {
    // Finalization and native close are unsafe when identity cannot be
    // verified. Retain the handle so GC cannot close it behind this guard.
    deferredDatabaseClosures.add(db);
    return;
  }
  statementCaches.delete(db);
  try {
    db.exec("select crsql_finalize()");
  } catch {
    // Extension not loaded (or already finalized) — nothing to tear down.
  }
  db.close();
  deferredDatabaseClosures.delete(db);
}

export function openReadonlyDatabase(dbPath: string): DatabaseSyncType {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

function describeUnsupportedDbValue(value: unknown): string {
  const kind = value === undefined
    ? "undefined"
    : value === null
      ? "null"
      : Array.isArray(value)
        ? "array"
        : typeof value;
  const ctor =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as { constructor?: { name?: string } }).constructor?.name
      : null;
  return ctor && ctor !== "Object" ? `${kind} (${ctor})` : kind;
}

function toDbValue(value: SqlValue | SyncScalar, index?: number): string | number | null | Uint8Array {
  if (value == null || typeof value === "string" || typeof value === "number") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (typeof value === "object" && "type" in value && value.type === "bytes") {
    return Buffer.from(value.base64, "base64");
  }
  const suffix = typeof index === "number" ? ` at parameter ${index + 1}` : "";
  throw new Error(`Unsupported database value${suffix}: ${describeUnsupportedDbValue(value)}`);
}

/**
 * Compiled statements, kept per connection and reused. Every query used to
 * compile its SQL again; on a phone reconnect's lane refresh that was 14 ms of
 * the brain's main thread per call (most of it the chat list's per-row
 * lookups). A reused statement still passes the database identity guard first,
 * as `prepare` does, and SQLite recompiles one itself after a schema change.
 * Bounded, least recently used out, so SQL built with a varying `in (…)` list
 * cannot grow it without limit; the cache goes with the connection.
 */
const STATEMENT_CACHE_MAX = 256;
const statementCaches = new WeakMap<DatabaseSyncType, Map<string, StatementSync>>();

function preparedStatement(db: DatabaseSyncType, sql: string): StatementSync {
  let cache = statementCaches.get(db);
  if (!cache) {
    cache = new Map();
    statementCaches.set(db, cache);
  }
  const cached = cache.get(sql);
  if (cached) {
    databasePathGuards.get(db)?.();
    cache.delete(sql);
    cache.set(sql, cached);
    return cached;
  }
  const statement = db.prepare(sql);
  cache.set(sql, statement);
  if (cache.size > STATEMENT_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return statement;
}

/**
 * A failed statement, rethrown with its SQL. ADE's own code and expected mark
 * travel with it (a drive that is not answering stays `storage_read_failed`
 * and an answer, not an issue); a platform code is left behind with the
 * original error.
 *
 * A drive that is not answering keeps its own error, unwrapped. A timer that
 * reads the database has no catch, and the brain's uncaught handler lets only
 * that class pass; a plain wrapper made the brain exit and take every chat
 * and terminal with it (Mac Studio, 2026-11-12, twice in one day).
 */
function statementError(error: unknown, sql: string): Error {
  if (error instanceof StorageNotAnsweringError) return error;
  const statement = sql.replace(/\s+/g, " ").trim();
  const message = error instanceof Error ? error.message : String(error);
  const wrapped = new Error(`${message} [sql=${statement}]`);
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.trim() && !isErrnoLikeCode(code)) Object.assign(wrapped, { code });
  // SQLite's own result code, so busy and I/O failures are classified by it
  // and not by the wrapped message (which now carries the SQL).
  const errcode = (error as { errcode?: unknown } | null)?.errcode;
  if (typeof errcode === "number") Object.assign(wrapped, { errcode });
  return carryExpected(error, wrapped);
}

function runStatement(db: DatabaseSyncType, sql: string, params: Array<SqlValue | SyncScalar> = []): { changes: number } {
  noteDbWrite(sql);
  try {
    return preparedStatement(db, sql).run(...params.map((param, index) => toDbValue(param, index))) as { changes: number };
  } catch (error) {
    if (isCodedError(error, "db_path_changed")) throw error;
    throw statementError(error, sql);
  }
}

function getRow<T>(db: DatabaseSyncType, sql: string, params: Array<SqlValue | SyncScalar> = []): T | null {
  try {
    return (preparedStatement(db, sql).get(...params.map((param, index) => toDbValue(param, index))) as T | undefined) ?? null;
  } catch (error) {
    if (isCodedError(error, "db_path_changed")) throw error;
    throw statementError(error, sql);
  }
}

function allRows<T>(db: DatabaseSyncType, sql: string, params: Array<SqlValue | SyncScalar> = []): T[] {
  try {
    return preparedStatement(db, sql).all(...params.map((param, index) => toDbValue(param, index))) as T[];
  } catch (error) {
    if (isCodedError(error, "db_path_changed")) throw error;
    throw statementError(error, sql);
  }
}

function rawHasTable(db: DatabaseSyncType, tableName: string): boolean {
  return Boolean(getRow(db, "select 1 as present from sqlite_master where type = 'table' and name = ? limit 1", [tableName]));
}

// One cached statement for every table, instead of a `pragma table_info('<table>')`
// prepared per table and read in full.
const HAS_COLUMN_SQL = "select 1 as present from pragma_table_info(?) where name = ? limit 1";

function rawHasColumn(db: DatabaseSyncType, tableName: string, columnName: string): boolean {
  return Boolean(getRow(db, HAS_COLUMN_SQL, [tableName, columnName]));
}

function isReadonlyDatabaseError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /readonly database|SQLITE_READONLY/i.test(message);
}

function isCrsqlChangesReadOnlyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /only insert and select statements are allowed against the crsql changes table/i.test(message);
}

function deleteCrsqlChangesRowsIfAllowed(
  db: DatabaseSyncType,
  tableName: string,
  logger: Logger | undefined,
  cleanupKind: string,
): number {
  try {
    return runStatement(db, "delete from crsql_changes where [table] = ?", [tableName]).changes;
  } catch (error) {
    if (!isCrsqlChangesReadOnlyError(error)) throw error;
    logger?.warn("db.crr_changes_cleanup_skipped", {
      tableName,
      cleanupKind,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

function defaultLiteralForType(typeName: string): string {
  const normalized = typeName.trim().toLowerCase();
  if (normalized.includes("int") || normalized.includes("real") || normalized.includes("floa") || normalized.includes("doub") || normalized.includes("num")) {
    return "0";
  }
  if (normalized.includes("blob")) {
    return "X''";
  }
  return "''";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, "\"\"")}"`;
}

function unquoteSqlIdentifier(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\""))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
    || (trimmed.startsWith("`") && trimmed.endsWith("`"))
    || (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function rewriteCreateTableName(sql: string, fromName: string, toName: string): string {
  const pattern = new RegExp(
    `^(\\s*create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?)((?:["'\`\\[])?${escapeRegExp(fromName)}(?:["'\`\\]])?)`,
    "i",
  );
  return sql.replace(pattern, `$1${quoteIdentifier(toName)}`);
}

/**
 * Drop a leftover rebuild staging table (and its potential cr-sqlite sibling
 * tables) so a fresh `CREATE TABLE __ade_crr_repair_<name>` cannot collide.
 *
 * A staging table is created as a plain (rewritten) table, so a plain DROP is
 * correct; the `__crsql_clock` / `__crsql_pks` siblings are dropped defensively
 * to cover any prior crsql-activated orphan. Every statement uses `if exists`,
 * so this is a safe no-op when nothing stale is present.
 */
function dropRepairStagingTable(
  db: DatabaseSyncType,
  stagingName: string,
  runStmt: typeof runStatement = runStatement,
): void {
  runStmt(db, `drop table if exists ${quoteIdentifier(stagingName)}`);
  runStmt(db, `drop table if exists ${quoteIdentifier(`${stagingName}__crsql_clock`)}`);
  runStmt(db, `drop table if exists ${quoteIdentifier(`${stagingName}__crsql_pks`)}`);
}

export type TableRebuildPlan = {
  tableName: string;
  stagingName: string;
  createStagingSql: string;
  columnsSql: string;
  indexSqlsToRecreate: string[];
};

/**
 * Thrown when a table rebuild could not roll its own transaction back.
 *
 * The failed transaction may still be open on the connection, so every later
 * statement would run inside it. That is not a per-table problem, and the repair
 * loop must not swallow it and carry on.
 */
class RebuildRollbackFailedError extends Error {
  /**
   * The failure that stopped the rollback. Deliberately NOT part of `message`:
   * `isReadonlyDatabaseError` matches on message text, so an "attempt to write a
   * readonly database" from the rollback would make this error read as the
   * benign skip the open path makes of readonly failures.
   */
  readonly rollbackError: unknown;

  constructor(tableName: string, rollbackError: unknown) {
    super(`Rollback failed while rebuilding ${tableName}.`);
    this.name = "RebuildRollbackFailedError";
    this.rollbackError = rollbackError;
  }
}

/**
 * Rebuild one table through a staging copy, in one write transaction.
 *
 * `resolvePlan` runs once the write lock is held and returns null when there
 * is nothing to rebuild. A sibling process (the desktop
 * and the brain open the same file) can rewrite the table between the caller
 * reading the schema and taking the lock, so a plan built from that earlier
 * read can be stale; one built under the lock cannot. Returns whether the
 * table was rebuilt.
 */
export function rebuildTableInTransaction(
  db: DatabaseSyncType,
  resolvePlan: () => TableRebuildPlan | null,
  runStmt: typeof runStatement = runStatement,
): boolean {
  let transactionMayBeOpen = false;
  let plan: TableRebuildPlan | null = null;
  try {
    runStmt(db, "BEGIN IMMEDIATE");
    transactionMayBeOpen = true;
  } catch (error) {
    try {
      runStatement(db, "rollback");
    } catch {
      // BEGIN may have failed before opening a transaction.
    }
    throw error;
  }

  try {
    plan = resolvePlan();
    if (!plan) {
      runStmt(db, "commit");
      transactionMayBeOpen = false;
      return false;
    }
    const originalCount = getRow<{ count: number }>(
      db,
      `select count(*) as count from ${quoteIdentifier(plan.tableName)}`,
    )?.count;
    if (originalCount == null) {
      throw codedError(`Unable to rebuild ${plan.tableName}: original row count is unavailable.`, "migration_incomplete");
    }

    // An aborted/killed rebuild (or one whose row-copy failed on a bloated
    // source table) can leave the staging table behind. The bare CREATE below
    // has no drop-guard, so a surviving orphan makes this — and every future
    // repair — throw "table already exists", wedging the sync host in an
    // infinite repair loop. Drop any leftover staging table first, inside this
    // same transaction, so the CREATE can never collide.
    dropRepairStagingTable(db, plan.stagingName, runStmt);
    runStmt(db, plan.createStagingSql);
    runStmt(
      db,
      `insert into ${quoteIdentifier(plan.stagingName)} (${plan.columnsSql}) select ${plan.columnsSql} from ${quoteIdentifier(plan.tableName)}`,
    );
    const stagingCount = getRow<{ count: number }>(
      db,
      `select count(*) as count from ${quoteIdentifier(plan.stagingName)}`,
    )?.count;
    if (stagingCount !== originalCount) {
      throw codedError(
        `Unable to rebuild ${plan.tableName}: copied ${String(stagingCount)} of ${String(originalCount)} rows.`,
        "migration_incomplete",
      );
    }

    runStmt(db, `drop table ${quoteIdentifier(plan.tableName)}`);
    runStmt(db, `alter table ${quoteIdentifier(plan.stagingName)} rename to ${quoteIdentifier(plan.tableName)}`);
    for (const indexSql of plan.indexSqlsToRecreate) {
      runStmt(db, indexSql);
    }
    runStmt(db, "commit");
    transactionMayBeOpen = false;
    return true;
  } catch (error) {
    if (transactionMayBeOpen) {
      try {
        runStatement(db, "rollback");
      } catch (rollbackError) {
        // "no transaction is active" means the COMMIT had in fact already
        // succeeded before the failure was raised, which is benign. Anything
        // else leaves the failed transaction open, so the caller must stop
        // instead of running more statements inside it.
        const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        if (!/no transaction is active/i.test(rollbackMessage)) {
          throw new RebuildRollbackFailedError(plan?.tableName ?? "a table", rollbackError);
        }
      }
    }
    throw error;
  }
}

/**
 * The app's own tables: not SQLite's or cr-sqlite's, not a virtual table, and
 * not a virtual table's shadow table. The virtual tables are read once
 * (materialized); as a correlated subquery the shadow check rescanned
 * sqlite_master for every table, about 22 ms per call on a 440-table schema.
 */
const USER_TABLES_SQL = `with virtual_tables as materialized (
    select name from sqlite_master
     where type = 'table'
       and sql is not null
       and lower(sql) like 'create virtual%'
  )
  select m.name, m.sql
    from sqlite_master m
   where m.type = 'table'
     and m.sql is not null
     and m.name not like 'sqlite_%'
     and m.name not like 'crsql_%'
     and m.name not like '%__crsql_clock'
     and m.name not like '%__crsql_pks'
     and lower(m.sql) not like 'create virtual%'
     and not exists (select 1 from virtual_tables v where m.name like v.name || '\\_%' escape '\\')`;

function retrofitLegacyPrimaryKeyNotNullSchema(
  db: DatabaseSyncType,
  ambiguousTables: ReadonlySet<string> = new Set(),
  logger?: Logger,
): boolean {
  const tables = allRows<{ name: string; sql: string }>(
    db,
    USER_TABLES_SQL
  );

  // Read once: rebuilding a table that is not a live CRR never creates or
  // drops a clock table, and drops only its own triggers.
  const crrSchema = readCrrSchemaSnapshot(db);
  let changed = false;
  runStatement(db, "pragma foreign_keys = off");
  try {
    for (const table of tables) {
      if (
        ambiguousTables.has(table.name)
        || table.name.startsWith("__ade_crr_repair_")
        || table.name.startsWith("__ade_fk_repair_")
      ) continue;
      // Local-only tables never become CRRs, so their FK and unique-index
      // schema must remain intact.
      if (LOCAL_ONLY_CRR_EXCLUDED_TABLES.has(table.name)) continue;
      // A live CRR (clock and all three triggers) must be altered via
      // crsql_begin_alter/commit_alter or rebuilt with rebuildCrrTableWithBackfill,
      // never DROP/rename wholesale. A half-converted one (no clock, or missing
      // triggers) is not replicating yet, so it is rebuilt here like any table.
      if (isLiveCrr(crrTableState(crrSchema, table.name))) continue;

      try {
        if (retrofitTableLegacyPrimaryKey(db, table.name, table.sql)) changed = true;
      } catch (error) {
        // A connection left inside a failed transaction is not a per-table
        // problem: every later statement would run inside it.
        if (error instanceof RebuildRollbackFailedError) {
          logger?.warn("db.crr_repair_rollback_failed", {
            table: table.name,
            error: error.rollbackError instanceof Error
              ? error.rollbackError.message
              : String(error.rollbackError),
          });
          throw error;
        }
        // A rewrite SQLite rejects for ONE table must not wedge the database
        // open for every other table, and with it the whole runtime. The
        // rebuild rolls its own transaction back, so the table keeps the shape
        // it had and the next open tries again.
        logger?.warn("db.crr_repair_table_failed", {
          table: table.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    runStatement(db, "pragma foreign_keys = on");
  }

  return changed;
}

/**
 * A table cr-sqlite is tracking: its clock table and all three change triggers.
 *
 * A clock with fewer triggers is not one. Nothing records the table's writes,
 * and `ensureCrrTables` runs `crsql_as_crr` on it again, which refuses the same
 * schemas a table that never was a CRR is refused for. The retrofit may rebuild
 * it like any other table: the clock and pks tables are separate tables, so
 * they and their history survive the base table being replaced.
 */
function isLiveCrr(state: { hasClock: boolean; triggerCount: number }): boolean {
  return state.hasClock && state.triggerCount >= 3;
}

/**
 * Rebuild one table that the legacy primary-key retrofit has to change.
 *
 * Returns true when the table was rebuilt and false when its stored schema is
 * already correct. Throws when SQLite rejects the rewritten DDL; the caller
 * isolates that per table so one schema it cannot express does not wedge the
 * database open.
 *
 * `tableSql` comes from the caller's one read of the schema, which is enough to
 * tell that a table needs nothing, the answer for almost every table on almost
 * every open. A table that does need a rebuild is planned again under the write
 * lock from what is on disk then. The desktop and the brain open the same file,
 * often at the same moment on a new project, and the sibling may have rebuilt
 * this table (or made it a CRR) since that read. A plan joining the old SQL to
 * the new columns' defaults wrote back a table with NOT NULL columns and no
 * defaults, which `crsql_as_crr` refuses, and the open failed in both
 * processes (Sentry ADE-DESKTOP-8A, ADE-BRAIN-5Z).
 */
function retrofitTableLegacyPrimaryKey(
  db: DatabaseSyncType,
  tableName: string,
  tableSql: string,
): boolean {
  if (!planLegacyPrimaryKeyRetrofit(db, tableName, tableSql)) return false;
  return rebuildTableInTransaction(db, () => {
    const liveSql = getRow<{ sql: string | null }>(
      db,
      "select sql from sqlite_master where type = 'table' and name = ? limit 1",
      [tableName],
    )?.sql;
    if (!liveSql) return null;
    const liveCrr = isLiveCrr({
      hasClock: rawHasTable(db, `${tableName}__crsql_clock`),
      triggerCount: listCrrTriggers(db, tableName).length,
    });
    return liveCrr ? null : planLegacyPrimaryKeyRetrofit(db, tableName, liveSql);
  });
}

/** The rebuild that gives `tableName` a schema `crsql_as_crr` accepts, or null when it already has one. */
function planLegacyPrimaryKeyRetrofit(
  db: DatabaseSyncType,
  tableName: string,
  tableSql: string,
): TableRebuildPlan | null {
  const tableInfo = allRows<{
    name: string;
    type: string;
    notnull: number;
    dflt_value: string | null;
    pk: number;
  }>(db, `pragma table_info('${tableName.replace(/'/g, "''")}')`);

  let nextSql = tableSql;
  for (const column of tableInfo) {
    const columnPattern = new RegExp(`(^|[,(])\\s*${escapeRegExp(column.name)}\\s+([^,\\n\\r)]+)`, "im");
    const match = nextSql.match(columnPattern);
    if (!match) continue;
    let columnDefinition = match[0];
    if (column.pk > 0 && !/\bnot\s+null\b/i.test(columnDefinition)) {
      columnDefinition = columnDefinition.replace(/\bprimary\s+key\b/i, "not null primary key");
    }
    if (column.notnull === 1 && column.dflt_value == null && !/\bdefault\b/i.test(columnDefinition)) {
      columnDefinition = `${columnDefinition} default ${defaultLiteralForType(column.type)}`;
    }
    nextSql = nextSql.replace(match[0], columnDefinition);
  }

  nextSql = stripCrrUnsupportedTableConstraints(nextSql);

  const indexes = allRows<{ name: string; unique: number; origin: string }>(
    db,
    `pragma index_list('${tableName.replace(/'/g, "''")}')`,
  );
  const hasDisallowedUniqueIndices = indexes.some((index) => index.unique && index.origin !== "pk");
  if (nextSql === tableSql && !hasDisallowedUniqueIndices) return null;

  const repairName = `__ade_crr_repair_${tableName}`;
  const nonUniqueIndexNames = new Set(indexes.filter((index) => !index.unique).map((index) => index.name));
  const indexSqls = allRows<{ name: string; sql: string | null }>(
    db,
    "select name, sql from sqlite_master where type = 'index' and tbl_name = ? and sql is not null order by name asc",
    [tableName],
  )
    .filter((index) => nonUniqueIndexNames.has(index.name))
    .map((index) => index.sql?.trim() ?? "")
    .filter(Boolean);

  return {
    tableName,
    stagingName: repairName,
    createStagingSql: rewriteCreateTableName(nextSql, tableName, repairName),
    columnsSql: tableInfo.map((column) => quoteIdentifier(column.name)).join(", "),
    indexSqlsToRecreate: indexSqls,
  };
}

/**
 * Desired foreign key constraints with ON DELETE actions.
 *
 * Keyed by `"table:column"`.  `references` is the target (e.g. `"pull_requests(id)"`),
 * `action` is the ON DELETE clause (e.g. `"on delete cascade"`).
 *
 * When a database was created before these clauses were added to the CREATE
 * TABLE statements the stored schema in `sqlite_master` will be missing them;
 * this map drives a one-time table-rebuild migration that adds the correct
 * referential actions.
 */
const FK_CONSTRAINTS: Record<string, { references: string; action: string }> = {
};

/**
 * Retrofit existing tables whose stored CREATE TABLE SQL is missing the
 * desired ON DELETE CASCADE / SET NULL clauses.
 *
 * This mirrors the approach of `retrofitLegacyPrimaryKeyNotNullSchema`:
 * disable FK enforcement, recreate affected tables with the corrected
 * schema via a temp-table swap, then re-enable FK enforcement.
 *
 * Returns `true` if any table was rebuilt.
 */
function retrofitForeignKeyCascadeActions(
  db: DatabaseSyncType,
  crsqliteEnabled: boolean,
  ambiguousTables: ReadonlySet<string> = new Set(),
): boolean {
  const tables = allRows<{ name: string; sql: string }>(
    db,
    USER_TABLES_SQL
  );

  // Build a lookup: tableName -> list of { column, references, action }
  const desiredByTable = new Map<string, Array<{ column: string; references: string; action: string }>>();
  for (const [key, constraint] of Object.entries(FK_CONSTRAINTS)) {
    const [tableName, column] = key.split(":");
    if (!desiredByTable.has(tableName)) {
      desiredByTable.set(tableName, []);
    }
    desiredByTable.get(tableName)!.push({ column, ...constraint });
  }

  let changed = false;
  runStatement(db, "pragma foreign_keys = off");
  try {
    for (const table of tables) {
      if (
        ambiguousTables.has(table.name)
        || table.name.startsWith("__ade_crr_repair_")
        || table.name.startsWith("__ade_fk_repair_")
      ) continue;
      const desired = desiredByTable.get(table.name);
      if (!desired) continue;

      // CRR tables must not carry checked FK constraints — cr-sqlite strips
      // them during crsql_as_crr() and they must stay stripped.  Skip tables
      // that already are CRR-managed or will become CRR-eligible when the
      // extension is loaded.
      if (rawHasTable(db, `${table.name}__crsql_clock`)) continue;
      if (crsqliteEnabled) continue;

      let nextSql = table.sql;
      let needsRebuild = false;

      for (const { column, references, action } of desired) {
        // Match a foreign key constraint line for this column, e.g.:
        //   foreign key(pr_id) references pull_requests(id)
        // Optionally already carrying an ON DELETE clause.
        const fkPattern = new RegExp(
          `(foreign\\s+key\\s*\\(\\s*${escapeRegExp(column)}\\s*\\)\\s+references\\s+\\w+\\s*\\([^)]+\\))` +
          `(\\s+on\\s+delete\\s+\\w+(?:\\s+\\w+)?)?`,
          "i",
        );
        const match = nextSql.match(fkPattern);
        if (!match) {
          // FK line not present at all (e.g. stripped by previous migration or
          // table was created before the FK was added).  We need to add it.
          // Find the closing paren of the CREATE TABLE body and insert before it.
          const colPattern = new RegExp(`\\b${escapeRegExp(column)}\\b\\s+\\w+`, "i");
          if (colPattern.test(nextSql)) {
            const closingParenIdx = nextSql.lastIndexOf(")");
            if (closingParenIdx > 0) {
              const fkLine = `foreign key(${column}) references ${references} ${action}`;
              nextSql = nextSql.slice(0, closingParenIdx).trimEnd() +
                `,\n      ${fkLine}\n    ` +
                nextSql.slice(closingParenIdx);
              needsRebuild = true;
            }
          }
          continue;
        }

        const existingAction = (match[2] ?? "").trim().toLowerCase();
        if (existingAction === action) continue;

        // Replace the FK constraint with the corrected version
        const corrected = `${match[1]} ${action}`;
        nextSql = nextSql.replace(match[0], corrected);
        needsRebuild = true;
      }

      if (!needsRebuild) continue;

      const tableInfo = allRows<{ name: string }>(
        db,
        `pragma table_info('${table.name.replace(/'/g, "''")}')`
      );

      const repairName = `__ade_fk_repair_${table.name}`;
      const rewrittenSql = rewriteCreateTableName(nextSql, table.name, repairName);
      const columnsSql = tableInfo.map((col) => quoteIdentifier(col.name)).join(", ");
      const indexSqls = allRows<{ sql: string | null }>(
        db,
        "select sql from sqlite_master where type = 'index' and tbl_name = ? and sql is not null order by name asc",
        [table.name],
      )
        .map((index) => index.sql?.trim() ?? "")
        .filter(Boolean);

      rebuildTableInTransaction(db, () => ({
        tableName: table.name,
        stagingName: repairName,
        createStagingSql: rewrittenSql,
        columnsSql,
        indexSqlsToRecreate: indexSqls,
      }));
      changed = true;
    }
  } finally {
    runStatement(db, "pragma foreign_keys = on");
  }

  return changed;
}

function writeMigrationBackupIfNeeded(dbPath: string): void {
  if (!fs.existsSync(dbPath)) return;
  const backupPath = `${dbPath}.pre-crsqlite-w1.bak`;
  if (fs.existsSync(backupPath)) return;

  const dbSize = fs.statSync(dbPath, { bigint: true }).size;
  const freeBytes = BigInt(Math.trunc(readVolumeSpace(path.dirname(dbPath))?.freeBytes ?? 0));
  const requiredBytes = dbSize + 256n * 1024n * 1024n;
  if (freeBytes < requiredBytes) {
    throw codedError(
      `Insufficient free disk space for database migration backup: ${freeBytes} bytes available, ${requiredBytes} required.`,
      "insufficient_headroom",
    );
  }

  const tempPath = `${backupPath}.tmp-${process.pid}`;
  try {
    fs.rmSync(tempPath, { force: true });
    fs.copyFileSync(dbPath, tempPath);
    const copiedSize = fs.statSync(tempPath, { bigint: true }).size;
    if (copiedSize !== dbSize) {
      throw codedError(
        `Database migration backup is incomplete: copied ${copiedSize} of ${dbSize} bytes.`,
        "migration_incomplete",
      );
    }
    fs.renameSync(tempPath, backupPath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // best effort cleanup
    }
    throw error;
  }
}

/** Incoming changes for a column this build lacks, kept until it has it. */
const SYNC_DEFERRED_COLUMN_CHANGES_TABLE = "sync_deferred_column_changes";

/**
 * Append-only event logs that had no retention at all, with the column each one
 * actually timestamps on.
 *
 * All seven are CRR tables, so every row replicated to every paired device
 * forever — including phones. They are near-empty on a typical project today,
 * which is precisely why this is worth fixing now: the cost of an unbounded
 * append-only log is paid by whichever user first drives it hard, and it is
 * paid on their phone as well as their desktop.
 */
const RETAINED_EVENT_LOG_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["linear_sync_events", "created_at"],
  ["linear_workflow_run_events", "created_at"],
  // `created_at` (insert time), not `occurred_at`: the latter is event time and
  // can be backdated, which would age a row out the moment it is written.
  ["worker_agent_cost_events", "created_at"],
  ["pack_events", "created_at"],
];

/**
 * Deliberately NOT retained, each for a reason that would make pruning a bug:
 *
 * - `linear_ingress_events` is the webhook replay guard, not a log.
 *   `linearIngressService.persistRecord` refuses to dispatch a delivery whose
 *   `delivery_id` it has already stored, and the cursor is explicitly reset on
 *   `cursorExpired`. Pruning it lets a backlog drain re-dispatch automations —
 *   re-running agent work and re-posting Linear comments.
 * - `cursor_cloud_ingress_events` is the same replay guard for Cursor Cloud
 *   statusChange deliveries.
 * - `cto_session_logs` is two-way reconciled against an append-only
 *   `.ade/cto/sessions.jsonl` that has no retention of its own, so every prune
 *   is undone by the next CTO read — and on a CRR table each cycle writes a
 *   tombstone plus a fresh set of clock rows. It would make this lane's own
 *   metric worse, permanently.
 * - `worker_agent_runs` is a lifecycle table, not an event log. Keying it on
 *   `created_at` would delete a still-pending run and orphan the
 *   `worker_agent_cost_events.run_id` and `automation_runs.worker_run_id`
 *   references. It needs a terminal-status + `finished_at` policy instead.
 */
const LOCAL_ONLY_CRR_EXCLUDED_TABLES = new Set([
  // A machine's own worktree locks (no primary key, never synced). Its unique
  // key is what makes it a lock; the CRR primary-key retrofit stripped that
  // index, the schema created it again, and every open rebuilt the table.
  "lane_worktree_locks",
  // Which dead agent shells this machine may archive. It describes this
  // machine's own launches and typing, so a peer must never receive it.
  "agent_shell_cleanup",
  // Per-device ingress dedup log. It carries a non-PK UNIQUE index
  // (project_id, source, event_key) for dedup, which cr-sqlite forbids on CRR
  // tables ("has unique indices besides the primary key. This is not allowed
  // for CRRs"). Ingress is processed per-machine, so this is local-only —
  // excluding it keeps the unique index and lets removeExcludedCrrMetadata
  // un-CRR any DB where it was already (incorrectly) converted.
  "automation_ingress_events",
  // Webhook URL tokens and the raw requests that rang them are this machine's:
  // a token is a capability, and a delivery body can hold anything.
  "automation_webhook_hooks",
  "automation_webhook_deliveries",
  // Cross-process cron idempotency claims are machine-local. The primary key
  // must stay unique so sibling runtimes can atomically elect one executor.
  "automation_schedule_occurrences",
  // Deferred lane deletion is machine-local. Replicating a due cleanup could
  // delete a same-id lane on another machine that did not schedule it.
  "automation_scheduled_cleanups",
  // Per-device bookkeeping of which remote changes to suppress locally.
  // Syncing it is circular (it describes the sync process itself) and ships
  // rows to phones whose schema may not have the table — a changeset that an
  // older client hard-rejects, freezing its sync cursor entirely.
  LOCAL_CRR_CHANGE_SUPPRESSIONS_TABLE,
  // A newer peer's changes for columns this build does not have yet, kept for
  // replay. It describes this device's own schema gap, so a peer must never
  // receive it.
  SYNC_DEFERRED_COLUMN_CHANGES_TABLE,
  "github_pr_projections",
  "github_pr_stacks",
  "github_pr_stack_entries",
  "github_webhook_deliveries",
  // A lane's simulator lives in ONE Mac's CoreSimulator device set, so
  // its udid means nothing on another machine. Replicating it would make a
  // second machine (or a phone) believe the lane owns a device it cannot see.
  "lane_apple_devices",
  "lane_apple_extra_devices",
  // A deleted chat can only be reopened on the machine that holds its agent's
  // own copy of the conversation, so the list of them stays on that machine.
  "deleted_chats",
  // The same for a lane's Android emulator: an AVD is a folder in ONE
  // machine's AVD home.
  "lane_android_devices",
  "lane_android_extra_devices",
  "lane_detail_snapshots",
  "lane_list_snapshots",
  "pr_auto_link_ignores",
  // A PR-origin chat handoff is consumed by one machine's first new chat on
  // the imported lane; replicating the pending claim could attach twice.
  "pull_request_lane_chat_origins",
  // A PR watch wakes a chat on THIS machine. A replicated row would let a
  // second machine's brain wake its own copy of the chat too, so the watch and
  // the ids of comments ADE posted (which never wake it) stay local.
  "pull_request_ade_comments",
  "pull_request_chat_watches",
  // Config snapshots rebuilt from ade.yaml are local-derived state. Remote
  // clients read effective config through RPC, never from a synced replica,
  // so these tables must not be CRRs.
  "runtime_processes",
  // The sync host's per-peer delivered-changeset watermark. It is keyed by the
  // host's own site id and describes this machine's send progress, so it must
  // never replicate — a peer that received it back would be told about
  // deliveries a different host made, and the host would then trust a value it
  // did not author. It exists precisely to distrust peer-authored cursors.
  "sync_peer_changeset_watermarks",
  // Lane sharing: the rights and message counters of each share this machine
  // serves. The host is the only authority over a guest; a replicated row
  // would let another replica widen what a guest may do.
  LANE_SHARE_RIGHTS_TABLE,
  LANE_SHARE_GUEST_ITEMS_TABLE,
  // Compact local interaction ledger used by Stats. Phones and browsers read
  // its aggregation over the runtime command surface; shipping every raw click
  // as a CRR row would add sync churn without giving controllers useful data.
  "usage_events",
  // NOT here on purpose: `ai_usage_log`, whose CRR metadata is the largest
  // single block in a measured project database (0.93 MB of clock/pks for
  // 0.27 MB of data — 2.8 MB off the file after vacuum). It looks like an
  // obvious sibling of `usage_events` above, and it is not.
  //
  // `ai.budgets.<feature>.dailyLimit` is enforced by counting rows:
  // `select count(*) from ai_usage_log where feature = ? and success = 1`
  // over today. Because the table replicates, that count is account-wide
  // across a user's machines. Un-CRR it and the limit silently becomes
  // per-machine — an N-times looser cost control, which is the opposite of a
  // saving.
  //
  // Serving the limit from a slim synced aggregate instead was scoped and
  // rejected as too large for one change, not as a bad idea:
  //   - The aggregate has to be keyed (day, feature, site) and SUMMED at read.
  //     A shared (day, feature) counter cannot work: cr-sqlite is
  //     last-writer-wins per column, so one machine's upsert would discard the
  //     other's count — silently under-counting, i.e. the same loosening by a
  //     different route.
  //   - It cannot be rolled out in one release. The moment raw rows stop
  //     replicating, a machine on the new build sees nothing at all from a peer
  //     still on the old build (inbound local-only changes are dropped just
  //     above in applyChanges), so it under-counts and overruns the account cap
  //     during exactly the window a rollout guarantees. Safe sequencing is two
  //     releases: ship the aggregate while `ai_usage_log` still syncs, then flip
  //     to local-only once aggregates are everywhere.
  //   - A new CRR table also has to exist in every peer's schema or
  //     `unknown_sync_table` wedges apply — the hazard fixed just above.
  // Retention is not the consolation prize either: `ActivityModule` defaults to
  // the "All" range and renders a "lifetime tokens" total from these rows, so
  // ageing them out would quietly turn a lifetime figure into a trailing-window
  // one. The phone already never receives this table
  // (MOBILE_CHANGESET_EXCLUDED_TABLES); everything else here waits on the
  // aggregate.
  "test_suites",
  "local_worktree_residual_cleanups",
  "local_lane_storage_state",
  "local_storage_lifecycle_runs",
  "local_lane_build_output_cleanups",
  "local_lane_size_measurements",
  // Host-local settle concurrency token. Never replicated: it is meaningless
  // off the host that issued it, and putting it on the CRR `terminal_sessions`
  // row would add a per-column clock entry to the per-output-chunk write path.
  "session_lifecycle_revisions",
]);

/**
 * The settle tuple, as it appears in an inbound changeset.
 *
 * This is the SECOND copy of this column set: `syncHostService`'s
 * `HOST_AUTHORITATIVE_COLUMNS_BY_TABLE` has the same three for a different
 * purpose (dropping phone writes outright, rather than re-asserting a peer's).
 * They are deliberately separate — one is a policy about who may write, the
 * other is a trigger for re-asserting the revision — but a column added to the
 * settle tuple has to be added to both, and to `settleLifecycleWriter`'s
 * assignment. Grep `settle_source` before changing any of them.
 */
const SETTLE_TUPLE_COLUMNS: ReadonlySet<RemoteSettleTupleChange["column"]> = new Set([
  "settled_at",
  "settle_override",
  "settle_source",
] as const);

const settleTupleKey = (change: RemoteSettleTupleChange): string =>
  `${change.sessionId}\u0000${change.column}`;

function readSettleTupleColumn(
  db: DatabaseSyncType,
  sessionId: string,
  column: RemoteSettleTupleChange["column"],
): string | null {
  const row = getRow<Record<string, unknown>>(
    db,
    `select ${column} as value from terminal_sessions where id = ?`,
    [sessionId],
  );
  const value = row?.value;
  if (value == null) return null;
  // Stringified rather than narrowed to `string`: TEXT affinity converts a
  // numeric `val`, but not a blob, and a blob that CHANGED must not read as
  // unchanged just because it is not a string.
  return value instanceof Uint8Array ? Buffer.from(value).toString("base64") : String(value);
}

function isSettleTupleChange(
  change: CrsqlChangeRow,
): change is CrsqlChangeRow & { cid: RemoteSettleTupleChange["column"] } {
  return change.table === "terminal_sessions"
    && SETTLE_TUPLE_COLUMNS.has(change.cid as RemoteSettleTupleChange["column"]);
}

/**
 * The inverse of `packedCrsqlPrimaryKey` for the one shape that matters here:
 * a single TEXT primary key, which is what `terminal_sessions.id` is.
 *
 * Returns null for anything else — a composite key, a non-text key, an
 * unfamiliar packing. The caller then does NOT claim the row, so an
 * unrecognised encoding degrades to the plain apply rather than to a silently
 * dropped change.
 */
function decodeSingleTextCrsqlPrimaryKey(value: SyncScalar): string | null {
  if (typeof value === "string") return value || null;
  if (!isSyncScalarBytes(value)) return null;
  const bytes = Buffer.from(value.base64, "base64");
  // [column count][type tag 0x0b = text][byte length][utf8 …]
  if (bytes.length < 3 || bytes[0] !== 0x01 || bytes[1] !== 0x0b) return null;
  const length = bytes[2] ?? 0;
  if (bytes.length !== 3 + length) return null;
  return bytes.subarray(3, 3 + length).toString("utf8") || null;
}

/**
 * One inbound settle-tuple column write, decoded for the session layer.
 *
 * Deliberately carries no value: the change has ALREADY been applied by CRR
 * merge, which is the only thing that keeps the per-column clocks convergent.
 * The session layer reads the resulting row, so it can never disagree with what
 * actually landed.
 */
export type RemoteSettleTupleChange = {
  sessionId: string;
  column: "settled_at" | "settle_override" | "settle_source";
};

function listEligibleCrrTables(db: DatabaseSyncType): string[] {
  const tables = allRows<{ name: string; sql: string | null }>(
    db,
    USER_TABLES_SQL
  );
  return tables
    .filter((table) => !LOCAL_ONLY_CRR_EXCLUDED_TABLES.has(table.name))
    .filter((table) => Boolean(getRow(db, "select 1 as present from pragma_table_info(?) where pk > 0 limit 1", [table.name])))
    .map((table) => table.name);
}

function hasCrsqlMetadata(db: DatabaseSyncType): boolean {
  return Boolean(
    getRow(
      db,
      "select 1 as present from sqlite_master where type = 'table' and (name = 'crsql_master' or name = 'crsql_site_id' or name like '%__crsql_clock') limit 1"
    )
  );
}

function isCrsqliteRuntimeUsable(db: DatabaseSyncType): boolean {
  try {
    getRow(db, "select crsql_db_version() as db_version");
    getRow(db, "select crsql_internal_sync_bit() as sync_bit");
    return true;
  } catch {
    return false;
  }
}

const PHONE_CRITICAL_CRR_TABLES = [
  "lanes",
  "lane_state_snapshots",
  "terminal_sessions",
  "pull_requests",
  "pull_request_snapshots",
  "model_picker_favorites",
  "model_picker_recents",
] as const;

function countTableRows(db: DatabaseSyncType, tableName: string): number {
  const row = getRow<{ count: number }>(db, `select count(1) as count from ${quoteIdentifier(tableName)}`);
  return Number(row?.count ?? 0);
}

function tableNeedsCrrRepair(db: DatabaseSyncType, tableName: string): { baseRowCount: number; pkRowCount: number } | null {
  const baseRowCount = countTableRows(db, tableName);
  if (baseRowCount <= 0) {
    return null;
  }

  const pksTable = `${tableName}__crsql_pks`;
  if (!rawHasTable(db, pksTable)) {
    return { baseRowCount, pkRowCount: 0 };
  }

  const pkRowCount = countTableRows(db, pksTable);
  return pkRowCount === baseRowCount ? null : { baseRowCount, pkRowCount };
}

function listCrrTriggers(db: DatabaseSyncType, tableName: string): string[] {
  return allRows<{ name: string }>(
    db,
    `select name
       from sqlite_master
      where type = 'trigger'
        and tbl_name = ?
        and name like ?`,
    [tableName, `${tableName}__crsql_%trig`],
  ).map((row) => row.name);
}

function dropCrrTriggers(db: DatabaseSyncType, tableName: string, logger?: Logger): number {
  const triggers = listCrrTriggers(db, tableName);
  for (const triggerName of triggers) {
    try {
      runStatement(db, `drop trigger if exists ${quoteIdentifier(triggerName)}`);
    } catch (error) {
      logger?.warn("db.crr_trigger_drop_failed", {
        tableName,
        triggerName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return triggers.length;
}

/**
 * Turn a CRR back into a plain table: its triggers, clock and pks tables and
 * its `crsql_master` rows go; its rows stay. With a `changeTag`, its
 * `crsql_changes` rows go too (see `deleteCrsqlChangesRowsIfAllowed`). Safe on
 * partial metadata and on a table that is gone, where `crsql_as_table` refuses.
 *
 * cr-sqlite derives db_version from the clock tables that remain, so dropping
 * the clock that held the newest change rewinds it, and peers whose watermark
 * is past the rewound value would never be sent the next local writes. The
 * old version is kept as a floor, which the bundled cr-sqlite (0.16.3) reads
 * from `pre_compact_dbversion`, as it does after its own compaction.
 */
function stripCrrMetadata(
  db: DatabaseSyncType,
  tableName: string,
  logger?: Logger,
  changeTag: string | null = null,
): { droppedTriggerCount: number; deletedMetadataCount: number } {
  // One step: a stop between the clock's drop and the floor's write would
  // leave db_version rewound. A savepoint nests inside a caller's transaction,
  // and the version is read inside it, so no other process's commit falls
  // between the read and the drop. A lock while reading stops the strip
  // (dropping the clock with no floor would rewind db_version); no cr-sqlite
  // here means no version. cr-sqlite only rewinds db_version when the drop
  // commits, so the floor is written whatever the version reads after it; it
  // is never above the current one.
  runStatement(db, "savepoint crr_strip_metadata");
  try {
    const dbVersionFloor = readCrsqlDbVersion(db, { throwOnLock: true });
    const stripped = stripCrrMetadataSteps(db, tableName, logger, changeTag);
    if (dbVersionFloor != null && rawHasTable(db, "crsql_master")) {
      runStatement(db, "insert or replace into crsql_master (key, value) values ('pre_compact_dbversion', ?)", [dbVersionFloor]);
    }
    runStatement(db, "release crr_strip_metadata");
    return stripped;
  } catch (error) {
    // A full disk or an I/O error can roll the whole transaction back already;
    // the savepoint is then gone, and the caller needs the original error.
    if (db.isTransaction) {
      try {
        runStatement(db, "rollback to crr_strip_metadata");
        runStatement(db, "release crr_strip_metadata");
      } catch {
        // The original error below is the one to report.
      }
    }
    throw error;
  }
}

function stripCrrMetadataSteps(
  db: DatabaseSyncType,
  tableName: string,
  logger: Logger | undefined,
  changeTag: string | null,
): { droppedTriggerCount: number; deletedMetadataCount: number } {
  let deletedMetadataCount = 0;
  if (rawHasTable(db, "crsql_master") && rawHasColumn(db, "crsql_master", "tbl_name")) {
    deletedMetadataCount += runStatement(db, "delete from crsql_master where tbl_name = ?", [tableName]).changes;
  }
  if (changeTag && rawHasTable(db, "crsql_changes") && rawHasColumn(db, "crsql_changes", "table")) {
    deletedMetadataCount += deleteCrsqlChangesRowsIfAllowed(db, tableName, logger, changeTag);
  }
  try {
    getRow(db, "select crsql_as_table(?) as ok", [tableName]);
  } catch {
    // Table may not be registered enough for crsql_as_table; shadow cleanup below still applies.
  }
  const droppedTriggerCount = dropCrrTriggers(db, tableName, logger);
  runStatement(db, `drop table if exists ${quoteIdentifier(`${tableName}__crsql_clock`)}`);
  runStatement(db, `drop table if exists ${quoteIdentifier(`${tableName}__crsql_pks`)}`);
  return { droppedTriggerCount, deletedMetadataCount };
}

/** Strip CRR triggers/metadata so row deletes stay local (no replicated tombstones). */
function deleteAllRowsWithoutCrrReplication(
  db: DatabaseSyncType,
  tableName: string,
  logger?: Logger,
): void {
  if (!rawHasTable(db, tableName)) return;

  if (rawHasTable(db, `${tableName}__crsql_clock`) || rawHasTable(db, `${tableName}__crsql_pks`) || listCrrTriggers(db, tableName).length > 0) {
    stripCrrMetadata(db, tableName, logger, "local-only-table-wipe");
  }

  runStatement(db, `delete from ${quoteIdentifier(tableName)}`);
}

/**
 * Lanes no longer stack on other lanes. `parent_lane_id` stays on `lanes` and
 * `lane_branch_profiles` (`lanes` is a phone-critical CRR, which cr-sqlite
 * cannot rebuild), but nothing reads or writes it. This clears it once: a lane
 * that tracked another lane's branch goes back to the project's default branch
 * (the primary lane's base), and the old auto-rebase and rebase-suggestion KV
 * rows are dropped. Runs on every open; a cleared database matches nothing.
 */
function retireLaneStacking(db: DatabaseSyncType): void {
  if (rawHasTable(db, "lanes") && rawHasColumn(db, "lanes", "parent_lane_id")) {
    runStatement(
      db,
      `
        update lanes
           set base_ref = (
             select p.base_ref from lanes p
              where p.project_id = lanes.project_id
                and p.lane_type = 'primary'
                and p.status != 'archived'
              limit 1
           )
         where parent_lane_id is not null
           and lane_type != 'primary'
           and exists (
             select 1 from lanes parent
              where parent.id = lanes.parent_lane_id
                and parent.lane_type != 'primary'
           )
           and exists (
             select 1 from lanes p
              where p.project_id = lanes.project_id
                and p.lane_type = 'primary'
                and p.status != 'archived'
           )
      `,
    );
    runStatement(db, "update lanes set parent_lane_id = null where parent_lane_id is not null");
  }
  if (rawHasTable(db, "lane_branch_profiles") && rawHasColumn(db, "lane_branch_profiles", "parent_lane_id")) {
    runStatement(db, "update lane_branch_profiles set parent_lane_id = null where parent_lane_id is not null");
  }
  if (rawHasTable(db, "kv")) {
    runStatement(db, "delete from kv where key like 'auto_rebase:%' or key like 'rebase:suggestion:%'");
  }
}

function removeLegacyQueueStorage(db: DatabaseSyncType, logger?: Logger): void {
  if (rawHasTable(db, "queue_landing_state")) {
    deleteAllRowsWithoutCrrReplication(db, "queue_landing_state", logger);
    runStatement(db, "drop table if exists queue_landing_state");
  }
  if (rawHasTable(db, "kv")) {
    runStatement(db, "delete from kv where key = 'queue_landing_state.wiped_for_stacked_overhaul.v1'");
  }
}

/**
 * Drop CRR shadow tables whose base table no longer exists. The
 * crsql_changes virtual table unions every `__crsql_clock` table it finds;
 * a single orphan (base table dropped, clock table left behind) makes EVERY
 * scan of crsql_changes fail instantly with SQLITE_ABORT ("query aborted") —
 * which silently kills all changeset export (mobile sync, peer relay) while
 * writes keep working. Observed live with a dropped `github_pr_cache`.
 */
function removeOrphanedCrrMetadata(db: DatabaseSyncType, logger?: Logger): void {
  // Read once: dropping one orphan's shadow tables never adds or removes a base table.
  const tableNames = readTableNames(db);
  const clockTables = [...tableNames].filter((name) => name.endsWith("__crsql_clock"));
  for (const clockTableName of clockTables) {
    const tableName = clockTableName.slice(0, -"__crsql_clock".length);
    if (!tableName || tableNames.has(tableName)) continue;
    runStatement(db, `drop table if exists ${quoteIdentifier(clockTableName)}`);
    runStatement(db, `drop table if exists ${quoteIdentifier(`${tableName}__crsql_pks`)}`);
    if (rawHasTable(db, "crsql_master") && rawHasColumn(db, "crsql_master", "tbl_name")) {
      runStatement(db, "delete from crsql_master where tbl_name = ?", [tableName]);
    }
    logger?.warn("db.crr_orphan_removed", { tableName });
  }
}

function removeExcludedCrrMetadata(db: DatabaseSyncType, logger?: Logger): void {
  // Read once per pass: cleaning one excluded table touches only that table's
  // own shadow tables, triggers and metadata rows, never another's.
  const crrSchema = readCrrSchemaSnapshot(db);
  const masterHasTableNames = rawHasTable(db, "crsql_master") && rawHasColumn(db, "crsql_master", "tbl_name");
  const changesHasTableNames = rawHasTable(db, "crsql_changes") && rawHasColumn(db, "crsql_changes", "table");
  for (const tableName of LOCAL_ONLY_CRR_EXCLUDED_TABLES) {
    const { hasClock: hasClockTable, hasPks: hasPksTable, triggerCount } = crrTableState(crrSchema, tableName);
    const hasMasterRows = masterHasTableNames
      && Boolean(getRow(db, "select 1 as present from crsql_master where tbl_name = ? limit 1", [tableName]));
    const hasChangesRows = changesHasTableNames
      && Boolean(getRow(db, "select 1 as present from crsql_changes where [table] = ? limit 1", [tableName]));

    if (!hasClockTable && !hasPksTable && triggerCount === 0 && !hasMasterRows && !hasChangesRows) {
      continue;
    }

    const { droppedTriggerCount, deletedMetadataCount } = stripCrrMetadata(
      db,
      tableName,
      logger,
      hasChangesRows ? "excluded-table-metadata" : null,
    );

    logger?.info("db.crr_excluded_metadata_removed", {
      tableName,
      hadClockTable: hasClockTable,
      hadPksTable: hasPksTable,
      droppedTriggerCount,
      deletedMetadataCount,
    });
  }
}

/**
 * Drop the legacy `unified_memories` + `unified_memories_fts` schema that
 * existed before #329 (Memory Wipe).
 *
 * Old DBs carry an FTS4 virtual table whose shadow tables (`*_segdir`,
 * `*_segments`, `*_docsize`, `*_stat`) cannot be dropped individually — the
 * retrofit pass that follows iterates `sqlite_master` and previously crashed
 * with `table <shadow> may not be dropped`. Without this cleanup, every user
 * upgrading from a pre-#329 build would brick on first launch.
 *
 * The function is idempotent: every statement uses `if exists`, so it is safe
 * to run on every open. Once a DB has been cleaned, subsequent calls are
 * cheap no-ops.
 */
function dropLegacyUnifiedMemoriesSchema(db: DatabaseSyncType, logger?: Logger): void {
  const ftsParent = "unified_memories_fts";
  const baseTable = "unified_memories";
  const hasFtsParent = rawHasTable(db, ftsParent);
  const hasBaseTable = rawHasTable(db, baseTable);
  if (!hasFtsParent && !hasBaseTable) return;

  for (const trigger of [
    "unified_memories_fts_ai",
    "unified_memories_fts_au",
    "unified_memories_fts_bd",
    "unified_memories_fts_bu",
  ]) {
    try {
      runStatement(db, `drop trigger if exists ${quoteIdentifier(trigger)}`);
    } catch (error) {
      logger?.warn("db.legacy_memory_trigger_drop_failed", {
        trigger,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (hasFtsParent) {
    try {
      runStatement(db, `drop table if exists ${quoteIdentifier(ftsParent)}`);
    } catch (error) {
      logger?.warn("db.legacy_memory_fts_drop_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const orphanRepairs = allRows<{ name: string }>(
    db,
    "select name from sqlite_master where type = 'table' and name like '__ade_crr_repair_unified_memories%'",
  );
  for (const orphan of orphanRepairs) {
    try {
      runStatement(db, `drop table if exists ${quoteIdentifier(orphan.name)}`);
    } catch (error) {
      logger?.warn("db.legacy_memory_orphan_drop_failed", {
        table: orphan.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (hasBaseTable) {
    stripCrrMetadata(db, baseTable, logger, "legacy-unified-memories");
    try {
      runStatement(db, `drop table if exists ${quoteIdentifier(baseTable)}`);
    } catch (error) {
      logger?.warn("db.legacy_memory_base_drop_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  logger?.info("db.legacy_unified_memories_cleaned", {
    hadFts: hasFtsParent,
    hadBase: hasBaseTable,
    orphanRepairsDropped: orphanRepairs.length,
  });
}

/**
 * Remove the retired command-execution schema and sessions it owned from
 * upgraded databases. The sync apply path also purges the retired session
 * tool type so an older peer cannot reintroduce those rows later.
 */
function dropRetiredExecutionSchema(db: DatabaseSyncType, logger?: Logger): void {
  const presentTables = existingRetiredTables(db, RETIRED_EXECUTION_TABLES);
  if (presentTables.length === 0) return;

  const retiredSessionCount = purgeRetiredTerminalSessions(db);
  dropRetiredTables(db, RETIRED_EXECUTION_TABLES, "retired-execution-schema", logger);

  logger?.info("db.retired_execution_schema_cleaned", {
    tables: presentTables,
    sessionsRemoved: retiredSessionCount,
  });
}

/**
 * Retired CRR schemas with no data of their own to clean up first: each is
 * dropped whole from upgraded databases. The release that created them left
 * the tables (and their changesets) behind until this pass runs.
 */
const RETIRED_TABLE_DROPS = [
  { tables: RETIRED_REVIEW_TABLES, tag: "retired-review-schema", event: "db.retired_review_schema_cleaned" },
  { tables: RETIRED_PR_AI_SUMMARY_TABLES, tag: "retired-pr-ai-summary-schema", event: "db.retired_pr_ai_summary_schema_cleaned" },
  { tables: RETIRED_PR_WORKFLOW_TABLES, tag: "retired-pr-workflow-schema", event: "db.retired_pr_workflow_schema_cleaned" },
  { tables: RETIRED_PROJECT_NOTES_TABLES, tag: "retired-project-notes-schema", event: "db.retired_project_notes_schema_cleaned" },
  // Settle used to stop a chat's work and record here what it could not stop.
  // Settle no longer stops anything; the table was always local-only.
  { tables: ["session_settle_residue"], tag: "retired-settle-residue-schema", event: "db.retired_settle_residue_schema_cleaned" },
] as const;

function dropRetiredSchema(db: DatabaseSyncType, drop: (typeof RETIRED_TABLE_DROPS)[number], logger?: Logger): void {
  const presentTables = dropRetiredTables(db, drop.tables, drop.tag, logger);
  if (presentTables.length === 0) return;
  logger?.info(drop.event, { tables: presentTables });
}

function existingRetiredTables(db: DatabaseSyncType, tableNames: readonly string[]): string[] {
  const present = readTableNames(db);
  return tableNames.filter((tableName) =>
    present.has(tableName)
    || present.has(`${tableName}__crsql_clock`)
    || present.has(`${tableName}__crsql_pks`),
  );
}

/** Strip CRR metadata, then drop each retired table and its shadow tables. */
function dropRetiredTables(
  db: DatabaseSyncType,
  tableNames: readonly string[],
  changeTag: string,
  logger?: Logger,
): string[] {
  const presentTables = existingRetiredTables(db, tableNames);
  if (presentTables.length === 0) return presentTables;

  // `stripCrrMetadata` keeps db_version from rewinding.
  for (const tableName of tableNames) {
    stripCrrMetadata(db, tableName, logger, changeTag);
    runStatement(db, `drop table if exists ${quoteIdentifier(tableName)}`);
  }

  return presentTables;
}

function readCrsqlDbVersion(db: DatabaseSyncType, options: { throwOnLock?: boolean } = {}): number | null {
  try {
    const value = Number(getRow<{ db_version: unknown }>(db, "select crsql_db_version() as db_version")?.db_version);
    return Number.isFinite(value) ? value : null;
  } catch (error) {
    if (options.throwOnLock && isSqliteBusyOrLockedError(error)) throw error;
    return null;
  }
}

function purgeRetiredTerminalSessions(db: DatabaseSyncType): number {
  if (!rawHasTable(db, "terminal_sessions")) return 0;
  const retiredSessionIds = allRows<{ id: string }>(
    db,
    "select id from terminal_sessions where tool_type = ?",
    ["run-shell"],
  ).map((row) => row.id);
  if (retiredSessionIds.length === 0) return 0;

  const placeholders = retiredSessionIds.map(() => "?").join(", ");
  if (rawHasTable(db, "session_linear_issues")) {
    runStatement(db, `delete from session_linear_issues where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "session_github_issues")) {
    runStatement(db, `delete from session_github_issues where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "session_jira_issues")) {
    runStatement(db, `delete from session_jira_issues where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "pull_request_chat_sessions")) {
    runStatement(db, `delete from pull_request_chat_sessions where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "pull_request_chat_session_dismissals")) {
    runStatement(db, `delete from pull_request_chat_session_dismissals where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "session_deltas")) {
    runStatement(db, `delete from session_deltas where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "checkpoints")) {
    runStatement(db, `update checkpoints set session_id = null where session_id in (${placeholders})`, retiredSessionIds);
  }
  if (rawHasTable(db, "claude_sessions")) {
    runStatement(db, `update claude_sessions set chat_session_id = null where chat_session_id in (${placeholders})`, retiredSessionIds);
  }
  runStatement(db, `delete from terminal_sessions where id in (${placeholders})`, retiredSessionIds);
  return retiredSessionIds.length;
}

export type TableRebuildRecoveryReport = {
  recovered: Array<{ table: string; action: string }>;
  ambiguous: string[];
};

function tableColumnNames(db: DatabaseSyncType, tableName: string): string[] {
  return allRows<{ name: string }>(db, `pragma table_info('${tableName.replace(/'/g, "''")}')`)
    .map((column) => column.name);
}

export function recoverInterruptedTableRebuilds(
  db: DatabaseSyncType,
  logger?: Logger,
): TableRebuildRecoveryReport {
  const report: TableRebuildRecoveryReport = { recovered: [], ambiguous: [] };
  try {
    const candidates = allRows<{ name: string }>(
      db,
      "select name from sqlite_master where type = 'table' order by name asc",
    ).filter(({ name }) =>
      (name.startsWith("__ade_crr_repair_") && !name.startsWith("__ade_crr_repair_unified_memories"))
      || name.startsWith("__ade_fk_repair_"),
    );

    for (const { name: stagingTable } of candidates) {
      const prefix = stagingTable.startsWith("__ade_crr_repair_")
        ? "__ade_crr_repair_"
        : "__ade_fk_repair_";
      const originalTable = stagingTable.slice(prefix.length);
      const originalExists = rawHasTable(db, originalTable);
      const stagingExists = rawHasTable(db, stagingTable);

      if (!originalExists && !stagingExists) {
        const action = "noop_both_missing";
        report.recovered.push({ table: originalTable, action });
        logger?.info("db.rebuild_recovery", { table: originalTable, stagingTable, action });
        continue;
      }
      if (!stagingExists) continue;

      const stagingColumns = tableColumnNames(db, stagingTable);
      const stagingCount = getRow<{ count: number }>(
        db,
        `select count(*) as count from ${quoteIdentifier(stagingTable)}`,
      )?.count ?? 0;

      if (!originalExists && stagingColumns.length > 0) {
        runStatement(db, `alter table ${quoteIdentifier(stagingTable)} rename to ${quoteIdentifier(originalTable)}`);
        const action = "completed_interrupted_rename";
        report.recovered.push({ table: originalTable, action });
        logger?.info("db.rebuild_recovery", { table: originalTable, stagingTable, action });
        continue;
      }

      const originalColumns = originalExists ? tableColumnNames(db, originalTable) : [];
      const originalCount = originalExists
        ? getRow<{ count: number }>(db, `select count(*) as count from ${quoteIdentifier(originalTable)}`)?.count ?? 0
        : 0;

      if (originalExists && stagingCount === 0) {
        runStatement(db, `drop table ${quoteIdentifier(stagingTable)}`);
        const action = "dropped_empty_staging";
        report.recovered.push({ table: originalTable, action });
        logger?.info("db.rebuild_recovery", { table: originalTable, stagingTable, action });
        continue;
      }

      const columnsMatch = stagingColumns.length === originalColumns.length
        && stagingColumns.every((column, index) => column === originalColumns[index]);
      if (originalExists && stagingCount > 0 && columnsMatch && stagingCount <= originalCount) {
        runStatement(db, `drop table ${quoteIdentifier(stagingTable)}`);
        const action = "dropped_partial_staging";
        report.recovered.push({ table: originalTable, action });
        logger?.info("db.rebuild_recovery", { table: originalTable, stagingTable, action });
        continue;
      }

      if (!report.ambiguous.includes(originalTable)) report.ambiguous.push(originalTable);
      logger?.warn("db.rebuild_recovery_ambiguous", {
        table: originalTable,
        stagingTable,
        originalRowCount: originalCount,
        stagingRowCount: stagingCount,
        originalColumns,
        stagingColumns,
      });
    }
  } catch (error) {
    if (!isReadonlyDatabaseError(error)) throw error;
    logger?.warn("db.rebuild_recovery_readonly", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  logger?.info("db.rebuild_recovery_report", report);
  return report;
}

/**
 * Startup safety net: drop every orphaned rebuild staging table that
 * `recoverInterruptedTableRebuilds` did not reconcile before the retrofit
 * passes run.
 *
 * `rebuildTableInTransaction` issues a bare `CREATE TABLE __ade_crr_repair_<name>`,
 * so any surviving orphan (one left by a pre-fix build, or a rebuild whose
 * process was killed) makes every retrofit throw "table already exists" and
 * wedges the sync host in an infinite repair loop. Sweeping the orphans here —
 * after recovery has salvaged interrupted renames and dropped safe-to-discard
 * staging — guarantees the retrofit CREATE cannot collide. Original tables are
 * untouched, so no user data is lost.
 *
 * Ambiguous bases are skipped: recovery deliberately preserves staging tables it
 * could not classify so a later pass can inspect them, and retrofit already
 * skips those base tables, so they never trigger the CREATE collision.
 *
 * Resilient by construction: every drop uses `if exists` and the whole sweep is
 * wrapped so a failure (including a readonly database) never throws out of open.
 */
export function sweepOrphanedRepairStagingTables(
  db: DatabaseSyncType,
  ambiguousTables: ReadonlySet<string>,
  logger?: Logger,
): void {
  try {
    // Enumerate only base repair staging tables, not their cr-sqlite shadow
    // siblings (`<staging>__crsql_clock`/`__crsql_pks`) — those also match the
    // `__ade_crr_repair_%` prefix, but stripping the prefix yields
    // `<base>__crsql_clock` (not `<base>`), so the ambiguous-preservation check
    // would miss them and drop the shadow tables of a deliberately-preserved
    // ambiguous base. dropRepairStagingTable() drops each base's siblings.
    const orphans = allRows<{ name: string }>(
      db,
      `select name from sqlite_master
         where type = 'table'
           and (name like '__ade_crr_repair_%' or name like '__ade_fk_repair_%')
           and name not like '%__crsql_clock'
           and name not like '%__crsql_pks'`,
    );
    let dropped = 0;
    for (const { name } of orphans) {
      // SQLite treats `_` in LIKE as a single-char wildcard, so the query above
      // can match a legitimately-named table that only coincidentally fits the
      // pattern. Require a LITERAL prefix before dropping anything — never delete
      // a table that doesn't actually start with our repair-staging prefixes.
      const isCrr = name.startsWith("__ade_crr_repair_");
      const isFk = name.startsWith("__ade_fk_repair_");
      if (!isCrr && !isFk) continue;
      const base = isCrr
        ? name.slice("__ade_crr_repair_".length)
        : name.slice("__ade_fk_repair_".length);
      if (ambiguousTables.has(base)) continue;
      try {
        dropRepairStagingTable(db, name);
        dropped += 1;
      } catch (error) {
        logger?.warn("db.repair_staging_sweep_drop_failed", {
          table: name,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (dropped > 0) {
      logger?.info("db.repair_staging_sweep", { dropped });
    }
  } catch (error) {
    logger?.warn("db.repair_staging_sweep_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

type CrrSchemaSnapshot = {
  tableNames: ReadonlySet<string>;
  /** CRR triggers per table, counted as `listCrrTriggers` counts them. */
  crrTriggerCounts: ReadonlyMap<string, number>;
};

/**
 * Every table name in the main schema, in one scan of `sqlite_master`.
 * `sqlite_master` has no index, so a pass that asks about each of its tables
 * one lookup at a time scans the whole schema (1,500+ rows on a real project)
 * once per table; the open runs several such passes.
 */
function readTableNames(db: DatabaseSyncType): Set<string> {
  return new Set(
    allRows<{ name: string }>(db, "select name from sqlite_master where type = 'table'").map((row) => row.name),
  );
}

/** The schema facts the CRR passes check per table, read in two queries. */
function readCrrSchemaSnapshot(db: DatabaseSyncType): CrrSchemaSnapshot {
  const tableNames = readTableNames(db);
  const crrTriggerCounts = new Map(
    allRows<{ tbl_name: string; trigger_count: number }>(
      db,
      `select tbl_name, count(*) as trigger_count
         from sqlite_master
        where type = 'trigger'
          and name like tbl_name || '__crsql_%trig'
        group by tbl_name`,
    ).map((row) => [row.tbl_name, Number(row.trigger_count)] as const),
  );
  return { tableNames, crrTriggerCounts };
}

/** Whether `tableName`'s CRR tables exist and how many CRR triggers it has, whether or not the table itself still exists. */
function crrTableState(schema: CrrSchemaSnapshot, tableName: string): { hasClock: boolean; hasPks: boolean; triggerCount: number } {
  return {
    hasClock: schema.tableNames.has(`${tableName}__crsql_clock`),
    hasPks: schema.tableNames.has(`${tableName}__crsql_pks`),
    triggerCount: schema.crrTriggerCounts.get(tableName) ?? 0,
  };
}

function disableCrrTriggersForUnavailableRuntime(db: DatabaseSyncType, logger?: Logger): void {
  const triggers = allRows<{ name: string; tbl_name: string }>(
    db,
    `select name, tbl_name
       from sqlite_master
      where type = 'trigger'
        and name like '%__crsql_%trig'`,
  );
  for (const trigger of triggers) {
    try {
      runStatement(db, `drop trigger if exists ${quoteIdentifier(trigger.name)}`);
    } catch (error) {
      logger?.warn("db.crsqlite_trigger_disable_failed", {
        tableName: trigger.tbl_name,
        triggerName: trigger.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (triggers.length > 0) {
    logger?.warn("db.crsqlite_triggers_disabled", { triggerCount: triggers.length });
  }
}

function rebuildCrrTableWithBackfill(db: DatabaseSyncType, tableName: string): void {
  const tableRow = getRow<{ sql: string | null }>(
    db,
    "select sql from sqlite_master where type = 'table' and name = ? limit 1",
    [tableName],
  );
  const createSql = tableRow?.sql?.trim();
  if (!createSql) {
    throw new Error(`Unable to repair CRR table ${tableName}: create SQL missing.`);
  }

  const columns = allRows<{ name: string }>(db, `pragma table_info('${tableName.replace(/'/g, "''")}')`);
  if (columns.length === 0) {
    throw new Error(`Unable to repair CRR table ${tableName}: no columns found.`);
  }

  const stageTable = `__ade_crr_stage_${tableName}`;
  const columnsSql = columns.map((column) => quoteIdentifier(column.name)).join(", ");
  const indexSqls = allRows<{ sql: string | null }>(
    db,
    "select sql from sqlite_master where type = 'index' and tbl_name = ? and sql is not null order by name asc",
    [tableName],
  )
    .map((row) => row.sql?.trim() ?? "")
    .filter((sql) => sql.length > 0);

  runStatement(db, "pragma foreign_keys = off");
  runStatement(db, "BEGIN IMMEDIATE");
  try {
    runStatement(
      db,
      `create temp table ${quoteIdentifier(stageTable)} as select ${columnsSql} from ${quoteIdentifier(tableName)}`,
    );
    runStatement(db, `drop table ${quoteIdentifier(tableName)}`);
    if (rawHasTable(db, `${tableName}__crsql_clock`)) {
      runStatement(db, `drop table ${quoteIdentifier(`${tableName}__crsql_clock`)}`);
    }
    if (rawHasTable(db, `${tableName}__crsql_pks`)) {
      runStatement(db, `drop table ${quoteIdentifier(`${tableName}__crsql_pks`)}`);
    }
    runStatement(db, createSql);
    for (const indexSql of indexSqls) {
      runStatement(db, indexSql);
    }
    getRow(db, "select crsql_as_crr(?) as ok", [tableName]);
    runStatement(
      db,
      `insert into ${quoteIdentifier(tableName)} (${columnsSql}) select ${columnsSql} from ${quoteIdentifier(stageTable)}`,
    );
    runStatement(db, `drop table ${quoteIdentifier(stageTable)}`);
    runStatement(db, "commit");
  } catch (error) {
    runStatement(db, "rollback");
    throw error;
  } finally {
    runStatement(db, "pragma foreign_keys = on");
  }
}

/**
 * True when the table's own schema is one `crsql_as_crr` refuses: a non-PK
 * unique index, a nullable primary key, a checked foreign key, or a NOT NULL
 * column without a default. These are the shapes the schema retrofit exists to
 * remove, so seeing one here means the retrofit could not rewrite this table.
 */
function hasCrrRefusedSchema(db: DatabaseSyncType, tableName: string): boolean {
  const quoted = tableName.replace(/'/g, "''");
  const hasUniqueIndex = allRows<{ unique: number; origin: string }>(db, `pragma index_list('${quoted}')`)
    .some((index) => Number(index.unique) === 1 && index.origin !== "pk");
  if (hasUniqueIndex) return true;
  const columns = allRows<{ notnull: number; dflt_value: string | null; pk: number }>(db, `pragma table_info('${quoted}')`);
  const hasRefusedColumn = columns.some((column) =>
    column.pk > 0 ? Number(column.notnull) === 0 : Number(column.notnull) === 1 && column.dflt_value == null);
  return hasRefusedColumn || allRows(db, `pragma foreign_key_list('${quoted}')`).length > 0;
}

function ensureCrrTables(db: DatabaseSyncType, logger?: Logger): void {
  removeOrphanedCrrMetadata(db, logger);
  removeExcludedCrrMetadata(db, logger);

  const repairTargets = new Set<string>(PHONE_CRITICAL_CRR_TABLES);
  /**
   * Turn one table into a CRR, or repair the triggers of one that already is.
   *
   * `crsql_as_crr` refuses a table whose schema the retrofit could not rewrite
   * (`hasCrrRefusedSchema`): a rebuild SQLite rejected, or one a sibling
   * process's open raced. That must not abort the whole database open: this
   * table loses replication until an open whose retrofit succeeds, and says so
   * in the log, while a runtime that cannot start loses everything. A
   * phone-critical table still throws, because a phone whose core tables
   * silently stop replicating is worse than an open that fails loudly.
   */
  const convertToCrr = (tableName: string): void => {
    try {
      getRow(db, "select crsql_as_crr(?) as ok", [tableName]);
    } catch (error) {
      if (isSqliteBusyOrLockedError(error)) throw error;
      if (repairTargets.has(tableName)) throw error;
      // Swallow only the refusals named above, read from the table's schema.
      // An I/O error or a busy lock is not a one-table problem, and swallowing
      // it would turn a loud failure into a table that silently stops
      // replicating.
      if (!hasCrrRefusedSchema(db, tableName)) throw error;
      logger?.warn("db.crr_conversion_failed", {
        tableName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  // One read of the schema for the whole pass instead of a full sqlite_master
  // scan per table. Converting table T only adds T's own clock, pks and
  // triggers, and each table is looked up once, before its own conversion, so
  // the answers match reading the schema live.
  const crrSchema = readCrrSchemaSnapshot(db);
  for (const tableName of listEligibleCrrTables(db)) {
    const state = crrTableState(crrSchema, tableName);
    if (state.hasClock) {
      if (state.triggerCount < 3) {
        convertToCrr(tableName);
      }
      if (!repairTargets.has(tableName)) {
        continue;
      }
    } else {
      convertToCrr(tableName);
    }

    if (!repairTargets.has(tableName)) {
      continue;
    }

    const mismatch = tableNeedsCrrRepair(db, tableName);
    if (!mismatch) {
      continue;
    }

    logger?.warn("db.crr_integrity_mismatch", {
      tableName,
      baseRowCount: mismatch.baseRowCount,
      pkRowCount: mismatch.pkRowCount,
    });
    try {
      rebuildCrrTableWithBackfill(db, tableName);
      const remainingMismatch = tableNeedsCrrRepair(db, tableName);
      if (remainingMismatch) {
        logger?.warn("db.crr_integrity_repair_incomplete", {
          tableName,
          baseRowCount: remainingMismatch.baseRowCount,
          pkRowCount: remainingMismatch.pkRowCount,
        });
      } else {
        logger?.info("db.crr_integrity_repaired", { tableName, rowCount: mismatch.baseRowCount });
      }
    } catch (error) {
      // A lock is the sibling process, not a failed repair: the caller waits and
      // runs the whole pass again.
      if (isSqliteBusyOrLockedError(error)) throw error;
      logger?.warn("db.crr_integrity_repair_failed", {
        tableName,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

function ensureLocalSiteIdFile(dbPath: string): string {
  const siteIdPath = path.join(path.dirname(dbPath), "secrets", "sync-site-id");
  ensureParentDir(siteIdPath);
  if (!fs.existsSync(siteIdPath)) {
    fs.writeFileSync(siteIdPath, randomBytes(16).toString("hex"));
  }
  return fs.readFileSync(siteIdPath, "utf8").trim().toLowerCase();
}

function forceSiteId(db: DatabaseSyncType, siteId: string): void {
  if (!rawHasTable(db, "crsql_site_id")) return;
  runStatement(
    db,
    "insert into crsql_site_id(site_id, ordinal) values (?, 0) on conflict(ordinal) do update set site_id = excluded.site_id",
    [Buffer.from(siteId, "hex")]
  );
}

/**
 * Write the local site id before cr-sqlite loads. The extension reads
 * `crsql_site_id` once, at load, so an id written after it (a project copied
 * from another machine, or a new `sync-site-id` file) only takes effect after
 * closing the connection and loading the extension again. Writing it first
 * makes that reopen unnecessary. A database without the table yet is left to
 * the extension, which creates it, and a peer holding the lock is not waited
 * for: the write after the load, and its reopen, still settle the id.
 */
function presetSiteIdBeforeCrsqliteLoad(db: DatabaseSyncType, siteId: string): void {
  try {
    withAttemptBusyTimeout(db, () => {
      const row = getRow<{ site_id: string }>(
        db,
        "select lower(hex(site_id)) as site_id from crsql_site_id where ordinal = 0",
      );
      if (row?.site_id !== siteId) forceSiteId(db, siteId);
    });
  } catch (error) {
    if (!isSqliteBusyOrLockedError(error)) throw error;
  }
}

function readCurrentSiteId(db: DatabaseSyncType): string | null {
  const row = getRow<{ site_id: string }>(db, "select lower(hex(crsql_site_id())) as site_id");
  return row?.site_id ?? null;
}

function encodeSyncScalar(value: unknown): SyncScalar {
  if (value === undefined) {
    return null;
  }
  if (value == null || typeof value === "string" || typeof value === "number") {
    return value;
  }
  if (value instanceof Uint8Array) {
    return {
      type: "bytes",
      base64: Buffer.from(value).toString("base64"),
    };
  }
  throw new Error(`Unsupported sync scalar type: ${typeof value}`);
}

function isSyncScalarBytes(value: SyncScalar): value is { type: "bytes"; base64: string } {
  return Boolean(
    value
    && typeof value === "object"
    && "type" in value
    && value.type === "bytes"
    && typeof value.base64 === "string"
  );
}

function packedCrsqlPrimaryKey(value: SyncScalar): SyncScalar | null {
  if (isSyncScalarBytes(value)) {
    const bytes = Buffer.from(value.base64, "base64");
    return bytes.length >= 2 && bytes[0] > 0 ? value : null;
  }

  if (typeof value === "string") {
    const textBytes = Buffer.from(value, "utf8");
    if (textBytes.length > 0xff) return null;
    return {
      type: "bytes",
      base64: Buffer.concat([Buffer.from([0x01, 0x0b, textBytes.length]), textBytes]).toString("base64"),
    };
  }

  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) return null;
    if (value === 0) return { type: "bytes", base64: Buffer.from([0x01, 0x08]).toString("base64") };
    if (value === 1) return { type: "bytes", base64: Buffer.from([0x01, 0x09]).toString("base64") };
    if (value >= -0x80 && value <= 0x7f) {
      const bytes = Buffer.alloc(3);
      bytes[0] = 0x01;
      bytes[1] = 0x01;
      bytes.writeInt8(value, 2);
      return { type: "bytes", base64: bytes.toString("base64") };
    }
    if (value >= -0x8000 && value <= 0x7fff) {
      const bytes = Buffer.alloc(4);
      bytes[0] = 0x01;
      bytes[1] = 0x02;
      bytes.writeInt16BE(value, 2);
      return { type: "bytes", base64: bytes.toString("base64") };
    }
    if (value >= -0x80000000 && value <= 0x7fffffff) {
      const bytes = Buffer.alloc(6);
      bytes[0] = 0x01;
      bytes[1] = 0x04;
      bytes.writeInt32BE(value, 2);
      return { type: "bytes", base64: bytes.toString("base64") };
    }
    const bytes = Buffer.alloc(10);
    bytes[0] = 0x01;
    bytes[1] = 0x06;
    bytes.writeBigInt64BE(BigInt(value), 2);
    return { type: "bytes", base64: bytes.toString("base64") };
  }

  return null;
}

/**
 * Keep a change for a column this build lacks, for `replayDeferredColumnChanges`.
 * One row per cell per peer: a later write from the same peer replaces the
 * kept one (cr-sqlite's order, causal length then column version), so the
 * table cannot grow with every write while this device waits for an update.
 * Peers are kept apart because cr-sqlite breaks an exact tie by value and site,
 * not by arrival; the replay hands every peer's change to cr-sqlite to decide.
 */
function deferColumnChange(db: DatabaseSyncType, change: CrsqlChangeRow): void {
  const changeKey = JSON.stringify([change.table, change.pk, change.cid, change.site_id]);
  runStatement(
    db,
    `insert into ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE}(change_key, table_name, cid, cl, col_version, change_json, deferred_at)
     values (?, ?, ?, ?, ?, ?, ?)
     on conflict(change_key) do update set
       cl = excluded.cl,
       col_version = excluded.col_version,
       change_json = excluded.change_json,
       deferred_at = excluded.deferred_at
     where excluded.cl > ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE}.cl
        or (excluded.cl = ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE}.cl
            and excluded.col_version >= ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE}.col_version)`,
    [changeKey, change.table, change.cid, change.cl, change.col_version, JSON.stringify(change), new Date().toISOString()],
  );
}

/** A lock, busy timeout or read-only database: the write may work later. */
function isTransientSqliteError(error: unknown): boolean {
  return isSqliteBusyOrLockedError(error) || isReadonlyDatabaseError(error);
}

/** Whether `table` has column `cid`, with one `pragma table_info` per table. */
function createTableColumnLookup(db: DatabaseSyncType): (tableName: string, columnName: string) => boolean {
  const columnsByTable = new Map<string, Set<string>>();
  return (tableName, columnName) => {
    let columns = columnsByTable.get(tableName);
    if (!columns) {
      columns = new Set(
        allRows<{ name: string }>(db, `pragma table_info('${tableName.replace(/'/g, "''")}')`).map((column) => column.name),
      );
      columnsByTable.set(tableName, columns);
    }
    return columns.has(columnName);
  };
}

/**
 * Apply one peer change through cr-sqlite. `insert or ignore` because a change
 * that loses to the local clock (a re-delivered batch) is dropped, not an error.
 * Returns how many rows SQLite reported changed.
 */
function applyCrsqlChange(db: DatabaseSyncType, rawChange: CrsqlChangeRow): number {
  const change = normalizeIncomingCrsqlChange(db, rawChange);
  return runStatement(
    db,
    `insert or ignore into crsql_changes ([table], pk, cid, val, col_version, db_version, site_id, cl, seq)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      change.table,
      change.pk,
      change.cid,
      change.val,
      change.col_version,
      change.db_version,
      Buffer.from(change.site_id, "hex"),
      change.cl,
      change.seq,
    ],
  ).changes;
}

/**
 * Apply the changes kept by `deferColumnChange` whose column now exists (this
 * build added it). Same insert as a live batch, so cr-sqlite's clocks decide:
 * a value written here since then wins over the older deferred one. A change
 * for a column still missing stays kept. Each row runs in its own savepoint: a
 * row that cannot be read or applied is dropped (logged), so one bad row never
 * blocks the rest. Never throws.
 */
function replayDeferredColumnChanges(db: DatabaseSyncType, logger: Logger): void {
  if (!rawHasTable(db, SYNC_DEFERRED_COLUMN_CHANGES_TABLE)) return;
  const rows = allRows<{ changeKey: string; tableName: string; cid: string; changeJson: string }>(
    db,
    `select change_key as changeKey, table_name as tableName, cid, change_json as changeJson
     from ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE}`,
  );
  if (!rows.length) return;
  const hasColumn = createTableColumnLookup(db);
  const ready = rows.filter((row) => rawHasTable(db, row.tableName) && hasColumn(row.tableName, row.cid));
  if (!ready.length) return;
  let replayed = 0;
  let dropped = 0;
  try {
    for (const row of ready) {
      runStatement(db, "savepoint ade_replay_deferred_column");
      try {
        applyCrsqlChange(db, JSON.parse(row.changeJson) as CrsqlChangeRow);
        replayed += 1;
      } catch (error) {
        // A busy or read-only database is not this row's fault: stop, and
        // keep it and the rest for the next open.
        if (isTransientSqliteError(error)) throw error;
        runStatement(db, "rollback to ade_replay_deferred_column");
        dropped += 1;
        logger.warn("sync.deferred_column_replay_dropped", { table: row.tableName, column: row.cid, err: String(error) });
      }
      runStatement(db, `delete from ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE} where change_key = ?`, [row.changeKey]);
      runStatement(db, "release ade_replay_deferred_column");
    }
  } catch (error) {
    // The bookkeeping itself failed (a locked or read-only database). What was
    // released is applied; the rest stays kept for the next open.
    try {
      runStatement(db, "rollback to ade_replay_deferred_column");
      runStatement(db, "release ade_replay_deferred_column");
    } catch {
      // No open savepoint left to unwind.
    }
    logger.warn("sync.deferred_columns_replay_failed", { replayed, err: String(error) });
    return;
  }
  logger.info("sync.deferred_columns_replayed", { replayed, dropped });
}

function normalizeIncomingCrsqlChange(db: DatabaseSyncType, change: CrsqlChangeRow): CrsqlChangeRow {
  const tableInfo = allRows<{ pk: number }>(
    db,
    `pragma table_info('${change.table.replace(/'/g, "''")}')`
  );
  const primaryKeyColumns = tableInfo.filter((column) => Number(column.pk) > 0);
  if (isSyncScalarBytes(change.pk)) {
    if (primaryKeyColumns.length === 0) {
      throw new Error(`Unsupported incoming CRSQL primary key for ${change.table}.${change.cid}: no primary key.`);
    }
    const packedPk = packedCrsqlPrimaryKey(change.pk);
    if (packedPk) return change;
    throw new Error(`Unsupported incoming CRSQL primary key for ${change.table}.${change.cid}: invalid packed key.`);
  }

  if (primaryKeyColumns.length !== 1) {
    const shape = primaryKeyColumns.length === 0
      ? "no primary key"
      : `${primaryKeyColumns.length} primary key columns`;
    throw new Error(`Unsupported incoming CRSQL primary key for ${change.table}.${change.cid}: ${shape}.`);
  }

  const packedPk = packedCrsqlPrimaryKey(change.pk);
  if (packedPk) return { ...change, pk: packedPk };

  throw new Error(`Unsupported incoming CRSQL primary key for ${change.table}.${change.cid}: unsupported scalar shape.`);
}

type MigrationDb = {
  run: (sql: string, params?: SqlValue[]) => void;
  runChanged: (sql: string, params?: SqlValue[]) => number;
  get: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T | null;
  all: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: SqlValue[]) => T[];
};

function parseAlterTableTarget(sql: string): string | null {
  const match = sql.match(/^\s*alter\s+table\s+([`"'[\]A-Za-z0-9_]+)\s+add\s+column\s+/i);
  if (!match?.[1]) return null;
  return unquoteSqlIdentifier(match[1]);
}

function parseAlterTableAddColumn(sql: string): { tableName: string; columnName: string } | null {
  const identifier = String.raw`(?:"[^"]+"|'[^']+'|` + "`[^`]+`" + String.raw`|\[[^\]]+\]|[A-Za-z0-9_]+)`;
  const match = sql.match(new RegExp(String.raw`^\s*alter\s+table\s+(${identifier})\s+add\s+column\s+(${identifier})\b`, "i"));
  if (!match?.[1] || !match[2]) return null;
  return {
    tableName: unquoteSqlIdentifier(match[1]),
    columnName: unquoteSqlIdentifier(match[2]),
  };
}

function migrationHasColumn(db: MigrationDb, tableName: string, columnName: string): boolean {
  return Boolean(db.get(HAS_COLUMN_SQL, [tableName, columnName]));
}

function isDuplicateColumnError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /duplicate column name/i.test(message);
}

function safeAddColumn(db: MigrationDb, sql: string): boolean {
  const parsed = parseAlterTableAddColumn(sql);
  if (!parsed) {
    db.run(sql);
    return true;
  }
  if (migrationHasColumn(db, parsed.tableName, parsed.columnName)) return false;
  try {
    db.run(sql);
    return true;
  } catch (error) {
    if (isDuplicateColumnError(error) && migrationHasColumn(db, parsed.tableName, parsed.columnName)) {
      return false;
    }
    console.warn("kvDb.migrate.add_column_failed", {
      tableName: parsed.tableName,
      columnName: parsed.columnName,
      sql: sql.replace(/\s+/g, " ").trim(),
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

function makeCrrAwareDb({
  getDb,
  isCrsqliteLoaded,
  logger,
}: {
  getDb: () => DatabaseSyncType;
  isCrsqliteLoaded: () => boolean;
  logger?: Logger;
}): MigrationDb {
  // A table whose sync metadata is broken loses it, takes the ALTER as a plain
  // table, and becomes a CRR again at once. Without this a project whose one
  // table is broken never opens: cr-sqlite's `crsql_commit_alter` fails
  // ("failed compacting tables post alteration"), rolls the ALTER back, and
  // the next open repeats it.
  //
  // `crsql_as_crr` gives every row a fresh clock at column version 1, and the
  // table's tombstones are gone. A peer holding a higher version of a cell
  // keeps its value until this machine writes that cell past it. The old
  // versions can't be kept: they are keyed through the pks table, which is
  // missing or broken here.
  const alterAsPlainTable = (db: DatabaseSyncType, tableName: string, sql: string, params: SqlValue[], reason: string): void => {
    stripCrrMetadata(db, tableName, logger);
    logger?.warn("db.crr_alter_metadata_reset", { tableName, reason });
    // Rare, and it resets the table's column versions, so a repeat must reach
    // an issue (the warn line above only lands in Logs).
    captureProblem("CRR table sync metadata reset for an ALTER", {
      level: "warning",
      fingerprint: ["db", "crr_alter_metadata_reset"],
      tags: { table: tableName },
      extra: { reason },
    });
    runStatement(db, sql, params);
    try {
      getRow(db, "select crsql_as_crr(?) as ok", [tableName]);
    } catch (error) {
      if (isSqliteBusyOrLockedError(error)) throw error;
      // `ensureCrrTables` converts it on the next open, or reports why it can't.
      logger?.warn("db.crr_alter_reconvert_failed", { tableName, error: error instanceof Error ? error.message : String(error) });
      captureError(error, { level: "warning", fingerprint: ["db", "crr_alter_reconvert_failed"], tags: { table: tableName } });
    }
  };
  return {
    run: (sql: string, params: SqlValue[] = []) => {
      const db = getDb();
      const alterTable = parseAlterTableTarget(sql);
      if (alterTable && isCrsqliteLoaded()) {
        if (rawHasTable(db, `${alterTable}__crsql_clock`)) {
          // cr-sqlite's alter compacts the clock against the pks table; with
          // the clock alone its commit always fails.
          if (!rawHasTable(db, `${alterTable}__crsql_pks`)) {
            alterAsPlainTable(db, alterTable, sql, params, "pks_table_missing");
            return;
          }
          // A failed commit rolls back the whole transaction, not only its own
          // savepoint, so inside a caller's transaction the fallback can't run.
          const inCallerTransaction = db.isTransaction;
          getRow(db, "select crsql_begin_alter(?) as ok", [alterTable]);
          try {
            runStatement(db, sql, params);
          } catch (error) {
            // Commit the alter even on failure so the CRR state stays consistent,
            // then re-throw so callers can handle duplicate-column upgrades.
            getRow(db, "select crsql_commit_alter(?) as ok", [alterTable]);
            throw error;
          }
          try {
            getRow(db, "select crsql_commit_alter(?) as ok", [alterTable]);
          } catch (error) {
            // A lock is the sibling process: the open waits and runs again. A
            // failing disk or a full one is not broken metadata, and stripping
            // would throw away clocks and tombstones that are still good.
            if (
              isSqliteBusyOrLockedError(error)
              || isSqliteIoError(error)
              || sqliteErrorClass(error) === "sqlite_full"
              || inCallerTransaction
            ) throw error;
            alterAsPlainTable(db, alterTable, sql, params, error instanceof Error ? error.message : String(error));
          }
          return;
        }
      }
      runStatement(db, sql, params);
    },
    runChanged: (sql: string, params: SqlValue[] = []) => runStatement(getDb(), sql, params).changes,
    get: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: SqlValue[] = []) => {
      return getRow<T>(getDb(), sql, params);
    },
    all: <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: SqlValue[] = []) => {
      return allRows<T>(getDb(), sql, params);
    },
  };
}

function migrate(db: MigrationDb, rawDb: DatabaseSyncType) {
  // Keep KV for UI layout persistence.
  db.run("create table if not exists kv (key text primary key, value text not null)");

  db.run(`
    create table if not exists local_crr_change_suppressions (
      table_name text not null,
      site_id text not null,
      through_db_version integer not null,
      created_at text not null,
      primary key(table_name, site_id)
    )
  `);

  // Changes a newer peer sent for a column this build lacks. Kept, not dropped:
  // cr-sqlite syncs per column, so a value written once (at row creation)
  // would otherwise never arrive after this device gains the column.
  // `replayDeferredColumnChanges` applies them on open once the column exists.
  db.run(`
    create table if not exists ${SYNC_DEFERRED_COLUMN_CHANGES_TABLE} (
      change_key text primary key,
      table_name text not null,
      cid text not null,
      cl integer not null,
      col_version integer not null,
      change_json text not null,
      deferred_at text not null
    )
  `);

  // The host's own record of how far it has actually delivered changesets to
  // each sync peer. Local-only on purpose: it describes THIS host's send
  // progress, it is keyed by the host's site id, and replicating it would ship
  // one machine's send progress to another that never sent those rows.
  // v1 of this table used `peer_device_id text primary key`, which let a
  // device's row for one host site overwrite its row for another: a brain that
  // switches project DBs has a different site id and a different db_version
  // sequence, so the surviving row described a delivery that never happened
  // for the site being read. The table is local-only bookkeeping, so the
  // migration just drops it — the cost is one extra changeset replay per peer.
  const peerWatermarkTable = db.get<{ sql: string }>(
    "select sql from sqlite_master where type = 'table' and name = 'sync_peer_changeset_watermarks'",
  );
  if (peerWatermarkTable?.sql && !/primary\s+key\s*\(/i.test(peerWatermarkTable.sql)) {
    db.run("drop table sync_peer_changeset_watermarks");
  }
  db.run(`
    create table if not exists sync_peer_changeset_watermarks (
      peer_device_id text not null,
      host_site_id text not null,
      db_version integer not null,
      updated_at text not null,
      primary key (peer_device_id, host_site_id)
    )
  `);

  // Phase 0 + Phase 1 tables.
  db.run(`
    create table if not exists projects (
      id text primary key,
      root_path text not null,
      display_name text not null,
      default_base_ref text not null,
      created_at text not null,
      last_opened_at text not null
    )
  `);

  db.run(`
    create table if not exists lanes (
      id text primary key,
      project_id text not null,
      name text not null,
      description text,
      lane_type text not null default 'worktree',
      base_ref text not null,
      branch_ref text not null,
      worktree_path text not null,
      attached_root_path text,
      is_edit_protected integer not null default 0,
      parent_lane_id text,
      color text,
      icon text,
      tags_json text,
      folder text,
      status text not null,
      created_at text not null,
      archived_at text,
      foreign key(project_id) references projects(id),
      foreign key(parent_lane_id) references lanes(id)
    )
  `);
  // Who made the lane (`LaneCreator` JSON: person / agent / automation / cli),
  // written once at creation; null for unknown. `lanes` is a phone-critical
  // CRR, so the column is only ever added (cr-sqlite's begin/commit alter in
  // `safeAddColumn`), never in the create above, and iOS adds the same
  // nullable column (DatabaseBootstrap.sql + Database.swift `ensureColumn`):
  // a phone without it fails to apply the lane changes that carry it.
  safeAddColumn(db, "alter table lanes add column created_by_json text");
  db.run("create index if not exists idx_lanes_project_id on lanes(project_id)");
  db.run("create index if not exists idx_lanes_project_type on lanes(project_id, lane_type)");
  db.run("create index if not exists idx_lanes_project_parent on lanes(project_id, parent_lane_id)");

  db.run(`
    create table if not exists lane_linear_issues (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      issue_id text not null,
      issue_json text not null,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade,
      foreign key(lane_id) references lanes(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_lane_linear_issues_lane on lane_linear_issues(project_id, lane_id)");
  db.run("create index if not exists idx_lane_linear_issues_issue on lane_linear_issues(project_id, issue_id)");
  // Drop a previously-created UNIQUE index on (project_id, lane_id) — it
  // existed briefly in development builds but conflicts with cr-sqlite's
  // `crsql_as_crr` requirement that CRR tables carry no unique indices
  // besides the primary key.
  try {
    db.run("drop index if exists uniq_lane_linear_issues_lane");
  } catch {
    // best-effort cleanup
  }
  // Each lane is linked to at most one Linear issue. CRR-converted tables
  // cannot carry UNIQUE indices besides the primary key (`crsql_as_crr`
  // rejects them with "Table … has unique indices besides the primary key.
  // This is not allowed for CRRs"), so uniqueness on (project_id, lane_id)
  // is enforced at the application layer inside `attachLinearIssue`
  // (delete-then-insert in a transaction). Coalesce duplicates from older
  // dev builds — keep the most recently updated row per (project, lane)
  // and delete the rest. This runs on every bootstrap so the app-layer
  // guarantee has a clean slate even after a multi-writer race produced
  // extras.
  try {
    db.run(`
      delete from lane_linear_issues
      where rowid not in (
        select rowid from lane_linear_issues as keep
        where keep.id = (
          select id from lane_linear_issues inner_p
          where inner_p.project_id = keep.project_id
            and inner_p.lane_id = keep.lane_id
          order by inner_p.updated_at desc,
                   inner_p.id asc
          limit 1
        )
      )
    `);
  } catch {
    // best-effort migration; duplicates will be coalesced on the next
    // upsert via the existing delete-then-insert path.
  }

  db.run(`
    create table if not exists lane_linear_issue_links (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      issue_id text not null,
      issue_json text not null,
      role text not null,
      source text not null,
      include_in_pr integer not null default 1,
      close_on_merge integer not null default 0,
      evidence_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade,
      foreign key(lane_id) references lanes(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_lane_linear_issue_links_lane on lane_linear_issue_links(project_id, lane_id)");
  db.run("create index if not exists idx_lane_linear_issue_links_issue on lane_linear_issue_links(project_id, issue_id)");
  db.run("create index if not exists idx_lane_linear_issue_links_role on lane_linear_issue_links(project_id, role)");
  // Drop the legacy UNIQUE index on (project_id, lane_id, issue_id, role).
  // CRR-converted tables cannot carry UNIQUE indices besides the primary key
  // (`crsql_as_crr` rejects them with "Table … has unique indices besides the
  // primary key. This is not allowed for CRRs"). Uniqueness on this tuple is
  // enforced at the application layer (same pattern as `lane_linear_issues`
  // above). Without this drop, every existing user DB with the legacy index
  // bricks on `ensureCrrTables` during the next attach.
  try {
    db.run("drop index if exists uq_lane_linear_issue_links_role");
  } catch {
    // best-effort cleanup
  }
  // Coalesce any duplicates that older dev builds may have produced — keep
  // the most recently updated row per (project_id, lane_id, issue_id, role).
  try {
    db.run(`
      delete from lane_linear_issue_links
      where rowid not in (
        select rowid from lane_linear_issue_links as keep
        where keep.id = (
          select id from lane_linear_issue_links inner_p
          where inner_p.project_id = keep.project_id
            and inner_p.lane_id = keep.lane_id
            and inner_p.issue_id = keep.issue_id
            and inner_p.role = keep.role
          order by inner_p.updated_at desc,
                   inner_p.id asc
          limit 1
        )
      )
    `);
  } catch {
    // best-effort migration; duplicates will be coalesced on the next upsert.
  }

  // Session-scoped Linear issue links. A chat (`claude_sessions`) or CLI
  // session (`terminal_sessions`) can attach a Linear issue even when it has
  // no lane (standalone chats, `ade chat` sessions). `session_id` is the chat
  // session id / terminal session id; `lane_id` mirrors the session's lane
  // when one exists (so PR-open linking can fan out from session → lane). The
  // schema mirrors `lane_linear_issue_links` so the two share parse/clone
  // helpers and the same app-layer uniqueness discipline.
  db.run(`
    create table if not exists session_linear_issues (
      id text primary key,
      project_id text not null,
      session_id text not null,
      lane_id text,
      issue_id text not null,
      issue_json text not null,
      role text not null,
      source text not null,
      include_in_pr integer not null default 1,
      close_on_merge integer not null default 0,
      evidence_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_session_linear_issues_session on session_linear_issues(project_id, session_id)");
  db.run("create index if not exists idx_session_linear_issues_lane on session_linear_issues(project_id, lane_id)");
  db.run("create index if not exists idx_session_linear_issues_issue on session_linear_issues(project_id, issue_id)");
  // CRR-converted tables cannot carry UNIQUE indices besides the primary key
  // (`crsql_as_crr` rejects them with "Table … has unique indices besides the
  // primary key. This is not allowed for CRRs"), so uniqueness on
  // (project_id, session_id, issue_id, role) is enforced at the application
  // layer inside `upsertSessionLinearIssueLink` (delete-then-insert in a
  // transaction). Coalesce any duplicates older dev builds may have produced —
  // keep the most recently updated row per tuple and delete the rest.
  try {
    db.run(`
      delete from session_linear_issues
      where rowid not in (
        select rowid from session_linear_issues as keep
        where keep.id = (
          select id from session_linear_issues inner_p
          where inner_p.project_id = keep.project_id
            and inner_p.session_id = keep.session_id
            and inner_p.issue_id = keep.issue_id
            and inner_p.role = keep.role
          order by inner_p.updated_at desc,
                   inner_p.id asc
          limit 1
        )
      )
    `);
  } catch {
    // best-effort migration; duplicates will be coalesced on the next upsert.
  }

  db.run(`
    create table if not exists session_github_issues (
      id text primary key,
      project_id text not null,
      session_id text not null,
      lane_id text,
      issue_id text not null,
      issue_json text not null,
      role text not null,
      source text not null,
      include_in_pr integer not null default 1,
      close_on_merge integer not null default 1,
      evidence_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_session_github_issues_session on session_github_issues(project_id, session_id)");
  db.run("create index if not exists idx_session_github_issues_lane on session_github_issues(project_id, lane_id)");
  db.run("create index if not exists idx_session_github_issues_issue on session_github_issues(project_id, issue_id)");

  db.run(`
    create table if not exists session_jira_issues (
      id text primary key,
      project_id text not null,
      session_id text not null,
      lane_id text,
      issue_id text not null,
      issue_json text not null,
      role text not null,
      source text not null,
      include_in_pr integer not null default 1,
      close_on_merge integer not null default 1,
      evidence_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_session_jira_issues_session on session_jira_issues(project_id, session_id)");
  db.run("create index if not exists idx_session_jira_issues_lane on session_jira_issues(project_id, lane_id)");
  db.run("create index if not exists idx_session_jira_issues_issue on session_jira_issues(project_id, issue_id)");

  db.run(`
    create table if not exists lane_branch_profiles (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      branch_ref text not null,
      normalized_branch_ref text not null,
      base_ref text not null,
      parent_lane_id text,
      source_branch_ref text,
      created_at text not null,
      updated_at text not null,
      last_checked_out_at text,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id),
      foreign key(parent_lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_lane_branch_profiles_lane on lane_branch_profiles(project_id, lane_id)");
  db.run("create index if not exists idx_lane_branch_profiles_project_branch on lane_branch_profiles(project_id, normalized_branch_ref)");
  // NOTE: CRR-converted tables cannot carry UNIQUE indices besides the
  // primary key (`crsql_as_crr` rejects them with "Table … has unique
  // indices besides the primary key. This is not allowed for CRRs"), so
  // uniqueness on (project_id, lane_id, normalized_branch_ref) is enforced
  // at the application layer inside `upsertBranchProfileForRow` (check-then-
  // insert) and via the duplicate sweep below. Coalesce duplicates from
  // older dev builds — keep the most recently updated row per (project,
  // lane, normalized branch) and delete the rest. This runs on every
  // bootstrap so the app-layer check has a clean slate even after a
  // multi-writer race produced extras.
  try {
    db.run(`
      delete from lane_branch_profiles
      where rowid not in (
        select rowid from lane_branch_profiles as keep
        where keep.id = (
          select id from lane_branch_profiles inner_p
          where inner_p.project_id = keep.project_id
            and inner_p.lane_id = keep.lane_id
            and inner_p.normalized_branch_ref = keep.normalized_branch_ref
          order by coalesce(inner_p.last_checked_out_at, inner_p.updated_at) desc,
                   inner_p.updated_at desc,
                   inner_p.id asc
          limit 1
        )
      )
    `);
  } catch {
    // best-effort migration; duplicates will be coalesced on the next
    // upsert via the existing check-then-insert path.
  }

  db.run(`
    create table if not exists lane_state_snapshots (
      lane_id text primary key,
      dirty integer not null default 0,
      ahead integer not null default 0,
      behind integer not null default 0,
      remote_behind integer not null default -1,
      rebase_in_progress integer not null default 0,
      agent_summary_json text,
      updated_at text not null,
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_lane_state_snapshots_updated_at on lane_state_snapshots(updated_at)");

  /**
   * The one Apple simulator a lane owns.
   *
   * `lane_id` is the primary key because the model is one device per lane —
   * and deliberately the ONLY unique index on the table: cr-sqlite refuses a
   * CRR with "unique indices besides the primary key", and a second index on
   * `udid` (tempting, since two lanes must not share a device) would be exactly
   * that. The registry enforces the udid rule in code instead.
   *
   * Excluded from CRR below (`LOCAL_ONLY_CRR_EXCLUDED_TABLES`): a simulator
   * udid names a device inside ONE Mac's CoreSimulator device set, so
   * replicating the row to a second machine or a phone would tell it a lane
   * owns a device that does not exist there.
   */
  db.run(`
    create table if not exists lane_apple_devices (
      lane_id text primary key,
      udid text not null,
      name text not null,
      origin text not null default 'clone',
      family text not null default 'iphone',
      runtime text not null default '',
      created_at text not null,
      template_udid text
    )
  `);
  // Bundle ids ADE installed on an ATTACHED device, as a JSON array. Kept on
  // the local-only row, not in the synced kv table: a udid means nothing on
  // another machine, and the list must not replicate or race across peers.
  safeAddColumn(db, "alter table lane_apple_devices add column ade_installed_bundle_ids text");
  // A lane's EXTRA devices (`device-create --extra`, an iPad beside its iPhone
  // Duo): ADE-made only, keyed by udid, deleted with the lane. Local-only for
  // the same reason as the table above.
  db.run(`
    create table if not exists lane_apple_extra_devices (
      udid text primary key,
      lane_id text not null,
      name text not null,
      family text not null default 'iphone',
      runtime text not null default '',
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_lane_apple_extra_devices_lane on lane_apple_extra_devices(lane_id)");

  /*
   * A lane's Android emulator: one AVD per lane, on this machine only
   * (`androidLaneDeviceStore.ts`). `origin` is `created` (ADE made the AVD
   * and deletes it with the lane) or `attached` (the user's own, only
   * released). `ade_installed_packages` is a JSON array of the apps ADE
   * installed, so release uninstalls only those.
   *
   * Excluded from CRR (`LOCAL_ONLY_CRR_EXCLUDED_TABLES`): an AVD name means a
   * folder in one machine's AVD home, so a replicated row would tell a second
   * machine or a phone that a lane owns an emulator that is not there.
   */
  db.run(`
    create table if not exists lane_android_devices (
      lane_id text primary key,
      avd_name text not null,
      origin text not null default 'created',
      profile_id text,
      system_image text,
      created_at text not null,
      ade_installed_packages text
    )
  `);
  // A lane's EXTRA Android devices (`device-create --extra`), beside its own
  // one: ADE-made only, keyed by AVD name, deleted with the lane. Local-only
  // for the same reason as the table above.
  db.run(`
    create table if not exists lane_android_extra_devices (
      avd_name text primary key,
      lane_id text not null,
      profile_id text,
      system_image text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_lane_android_extra_devices_lane on lane_android_extra_devices(lane_id)");

  db.run(`
    create table if not exists terminal_sessions (
      id text primary key,
      lane_id text not null,
      pty_id text,
      tracked integer not null default 1,
      goal text,
      tool_type text,
      pinned integer not null default 0,
      manually_named integer not null default 0,
      title text not null,
      started_at text not null,
      ended_at text,
      exit_code integer,
      transcript_path text not null,
      head_sha_start text,
      head_sha_end text,
      status text not null,
      last_output_preview text,
      last_output_at text,
      summary text,
      resume_command text,
      resume_metadata_json text,
      archived_at text,
      settled_at text,
      status_note text,
      activity_status_json text,
      activity_status_changed_at text,
      attention_requested_at text,
      attention_message text,
      attention_source text,
      last_turn_failed_at text,
      settle_override text,
      settle_source text,
      settle_nudge_turn_id text,
      settle_nudge_done_probability real,
      settle_nudge_dismissed_turn_id text,
      snoozed_until text,
      snoozed_at text,
      woke_at text,
      woke_reason text,
      chat_session_id text,
      owner_process_started_at text,
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_terminal_sessions_lane_id on terminal_sessions(lane_id)");
  db.run("create index if not exists idx_terminal_sessions_status on terminal_sessions(status)");
  db.run("create index if not exists idx_terminal_sessions_started_at on terminal_sessions(started_at desc)");
  db.run("create index if not exists idx_terminal_sessions_lane_started_at on terminal_sessions(lane_id, started_at desc)");
  db.run("create index if not exists idx_terminal_sessions_lane_tool_started on terminal_sessions(lane_id, tool_type, started_at desc)");
  db.run("create index if not exists idx_terminal_sessions_tool_started on terminal_sessions(tool_type, started_at desc)");

  // Migration: add resume_command to existing databases that pre-date this column.
  safeAddColumn(db, "alter table terminal_sessions add column resume_command text");
  safeAddColumn(db, "alter table terminal_sessions add column resume_metadata_json text");
  safeAddColumn(db, "alter table terminal_sessions add column manually_named integer not null default 0");
  safeAddColumn(db, "alter table terminal_sessions add column archived_at text");
  safeAddColumn(db, "alter table terminal_sessions add column settled_at text");
  safeAddColumn(db, "alter table terminal_sessions add column status_note text");
  safeAddColumn(db, "alter table terminal_sessions add column activity_status_json text");
  safeAddColumn(db, "alter table terminal_sessions add column activity_status_changed_at text");
  safeAddColumn(db, "alter table terminal_sessions add column attention_requested_at text");
  safeAddColumn(db, "alter table terminal_sessions add column attention_message text");
  safeAddColumn(db, "alter table terminal_sessions add column attention_source text");
  safeAddColumn(db, "alter table terminal_sessions add column last_turn_failed_at text");
  // Explicit settle override ('settled' | 'active' | null), the optional
  // per-turn Jev settle nudge, and the snooze visibility overlay
  // (snoozed_until / snoozed_at) with its "woke" marker. All nullable with NO
  // unique index: `terminal_sessions` replicates to iOS through cr-sqlite and
  // `crsql_as_crr` rejects any non-PK unique index. The same columns exist in
  // apps/ios/ADE/Resources/DatabaseBootstrap.sql + Database.swift's
  // ensureColumn migrations — a missing iOS half does not fail here, it
  // surfaces as changeset-apply errors on the phone.
  safeAddColumn(db, "alter table terminal_sessions add column settle_override text");
  safeAddColumn(db, "alter table terminal_sessions add column settle_source text");
  safeAddColumn(db, "alter table terminal_sessions add column settle_nudge_turn_id text");
  safeAddColumn(db, "alter table terminal_sessions add column settle_nudge_done_probability real");
  safeAddColumn(db, "alter table terminal_sessions add column settle_nudge_dismissed_turn_id text");
  safeAddColumn(db, "alter table terminal_sessions add column snoozed_until text");
  safeAddColumn(db, "alter table terminal_sessions add column snoozed_at text");
  safeAddColumn(db, "alter table terminal_sessions add column woke_at text");
  safeAddColumn(db, "alter table terminal_sessions add column woke_reason text");
  safeAddColumn(db, "alter table terminal_sessions add column chat_session_id text");
  try { db.run("create index if not exists idx_terminal_sessions_chat_session_id on terminal_sessions(chat_session_id)"); } catch {}
  // owner_pid identifies the ADE OS process that owns this row's runtime
  // (the one with the live PTY or SDK session). Cross-process dispose /
  // reconcile must check it before sweeping or every concurrent surface
  // would happily mark each other's live sessions dead. Nullable because
  // pre-migration rows pre-date ownership tracking.
  safeAddColumn(db, "alter table terminal_sessions add column owner_pid integer");
  try { db.run("create index if not exists idx_terminal_sessions_owner_pid on terminal_sessions(owner_pid)"); } catch {}
  safeAddColumn(db, "alter table terminal_sessions add column owner_process_started_at text");
  try { db.run("create index if not exists idx_terminal_sessions_owner_process on terminal_sessions(owner_pid, owner_process_started_at)"); } catch {}
  // Machine-local ledger of the shells App Control started, read by
  // `agentShellCleanup` to delete them once they are dead and to pick the shell
  // a relaunch reuses. Local-only (see
  // LOCAL_ONLY_CRR_EXCLUDED_TABLES): it records what this machine's processes
  // launched and saw typed, which no other machine can know.
  db.run(`
    create table if not exists agent_shell_cleanup (
      session_id text primary key,
      launched_at text not null,
      user_input_at text,
      retired_reason text
    )
  `);

  // Machine-local process liveness registry. Every ADE process (desktop main,
  // ade-serve daemon) writes its process incarnation here on boot
  // and refreshes last_seen on a timer. The composite key preserves stale
  // local incarnations when the OS reuses a pid, so reconcile can detach the
  // old owner without treating synced remote-machine rows as local.
  db.run(`
    create table if not exists runtime_processes (
      pid integer not null,
      role text not null,
      project_root text,
      started_at text not null,
      last_seen text not null,
      primary key (pid, started_at)
    )
  `);
  try {
    const runtimeProcessPk = db
      .all<{ name: string; pk: number }>("pragma table_info('runtime_processes')")
      .filter((column) => column.pk > 0)
      .sort((left, right) => left.pk - right.pk)
      .map((column) => column.name);
    if (runtimeProcessPk.join("\0") !== "pid\0started_at") {
      let transactionOpen = false;
      try {
        runStatement(rawDb, "BEGIN IMMEDIATE");
        transactionOpen = true;
        const expectedCount = getRow<{ count: number }>(
          rawDb,
          "select count(*) as count from runtime_processes where started_at is not null and length(trim(started_at)) > 0",
        )?.count;
        runStatement(rawDb, "drop table if exists __ade_runtime_processes_v2");
        runStatement(rawDb, `
          create table __ade_runtime_processes_v2 (
            pid integer not null,
            role text not null,
            project_root text,
            started_at text not null,
            last_seen text not null,
            primary key (pid, started_at)
          )
        `);
        runStatement(rawDb, `
          insert or ignore into __ade_runtime_processes_v2 (pid, role, project_root, started_at, last_seen)
          select pid, role, project_root, started_at, last_seen
            from runtime_processes
           where started_at is not null and length(trim(started_at)) > 0
        `);
        const copiedCount = getRow<{ count: number }>(
          rawDb,
          "select count(*) as count from __ade_runtime_processes_v2",
        )?.count;
        if (expectedCount == null || copiedCount !== expectedCount) {
          throw codedError(
            `Unable to rebuild runtime_processes: copied ${String(copiedCount)} of ${String(expectedCount)} rows.`,
            "migration_incomplete",
          );
        }
        runStatement(rawDb, "drop table runtime_processes");
        runStatement(rawDb, "alter table __ade_runtime_processes_v2 rename to runtime_processes");
        runStatement(rawDb, "commit");
        transactionOpen = false;
      } catch (error) {
        if (transactionOpen) {
          try {
            runStatement(rawDb, "rollback");
          } catch {
            // best effort rollback for this non-critical local table
          }
        }
        throw error;
      }
    }
  } catch {
    // Best-effort local bookkeeping migration; the next process heartbeat will
    // recreate a usable row even if an older malformed table could not migrate.
  }
  db.run("create index if not exists idx_runtime_processes_last_seen on runtime_processes(last_seen)");

  db.run(`
    create table if not exists claude_sessions (
      session_id text primary key,
      lane_id text not null,
      chat_session_id text unique,
      title text,
      tags_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(lane_id) references lanes(id),
      foreign key(chat_session_id) references terminal_sessions(id) on delete set null
    )
  `);
  db.run("create index if not exists idx_claude_sessions_lane_id on claude_sessions(lane_id)");
  db.run("create index if not exists idx_claude_sessions_updated_at on claude_sessions(updated_at desc)");

  // Chats the user deleted, kept so Settings › Recently deleted can reopen
  // them from the agent's own copy of the conversation (which ADE never
  // deletes). `hidden_at` marks a row reopened or removed from the list; the
  // row stays so the Claude backfill (`deletedChats.ts`) never re-adds it.
  // Local-only (LOCAL_ONLY_CRR_EXCLUDED_TABLES): the conversation lives on
  // this machine only.
  db.run(`
    create table if not exists deleted_chats (
      id text primary key,
      lane_id text,
      lane_name text,
      title text,
      provider text not null,
      external_provider text not null,
      external_id text not null,
      model_id text,
      reasoning_effort text,
      instance_id text,
      config_home text,
      cwd text,
      created_at text,
      last_active_at text,
      deleted_at text not null,
      origin text not null,
      hidden_at text,
      hidden_reason text,
      reopened_chat_id text
    )
  `);
  db.run("create index if not exists idx_deleted_chats_deleted_at on deleted_chats(deleted_at desc)");
  // A deleted agent CLI terminal (Claude Code, Codex, …) rides the same list:
  // `kind` 'cli' (null is a chat) and the terminal row it reopens as.
  safeAddColumn(db, "alter table deleted_chats add column kind text");
  safeAddColumn(db, "alter table deleted_chats add column cli_json text");

  // Test suite config and history tables.
  db.run(`
    create table if not exists test_suites (
      id text primary key,
      project_id text not null,
      key text not null,
      name text not null,
      command_json text not null,
      cwd text not null,
      env_json text not null,
      timeout_ms integer,
      tags_json text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_test_suites_project_id on test_suites(project_id)");

  db.run(`
    create table if not exists test_runs (
      id text primary key,
      project_id text not null,
      lane_id text,
      suite_key text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      exit_code integer,
      duration_ms integer,
      summary_json text,
      log_path text not null,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_test_runs_project_suite on test_runs(project_id, suite_key)");
  db.run("create index if not exists idx_test_runs_started_at on test_runs(started_at)");

  // Phase 2.5 + Phase 3 git operations timeline and deterministic packs.
  db.run(`
    create table if not exists operations (
      id text primary key,
      project_id text not null,
      lane_id text,
      kind text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      pre_head_sha text,
      post_head_sha text,
      metadata_json text,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_operations_project_started on operations(project_id, started_at)");
  db.run("create index if not exists idx_operations_lane_started on operations(lane_id, started_at)");
  db.run("create index if not exists idx_operations_kind on operations(kind)");

  db.run(`
    create table if not exists packs_index (
      pack_key text primary key,
      project_id text not null,
      lane_id text,
      pack_type text not null,
      pack_path text not null,
      deterministic_updated_at text not null,
      narrative_updated_at text,
      last_head_sha text,
      metadata_json text,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_packs_index_project on packs_index(project_id)");
  db.run("create index if not exists idx_packs_index_lane on packs_index(lane_id)");

  db.run(`
    create table if not exists session_deltas (
      session_id text primary key,
      project_id text not null,
      lane_id text not null,
      started_at text not null,
      ended_at text,
      head_sha_start text,
      head_sha_end text,
      files_changed integer not null,
      insertions integer not null,
      deletions integer not null,
      touched_files_json text not null,
      failure_lines_json text not null,
      computed_at text not null,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id),
      foreign key(session_id) references terminal_sessions(id)
    )
  `);
  db.run("create index if not exists idx_session_deltas_lane_started on session_deltas(lane_id, started_at)");
  db.run("create index if not exists idx_session_deltas_project_started on session_deltas(project_id, started_at)");

  // Phase 5 conflict radar predictions.
  db.run(`
    create table if not exists conflict_predictions (
      id text primary key,
      project_id text not null,
      lane_a_id text not null,
      lane_b_id text,
      status text not null,
      conflicting_files_json text,
      overlap_files_json text,
      lane_a_sha text,
      lane_b_sha text,
      predicted_at text not null,
      expires_at text,
      foreign key(project_id) references projects(id),
      foreign key(lane_a_id) references lanes(id),
      foreign key(lane_b_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_cp_lane_a on conflict_predictions(lane_a_id)");
  db.run("create index if not exists idx_cp_lane_b on conflict_predictions(lane_b_id)");
  db.run("create index if not exists idx_cp_predicted_at on conflict_predictions(predicted_at)");
  db.run("create index if not exists idx_cp_project_pair_time on conflict_predictions(project_id, lane_a_id, lane_b_id, predicted_at desc)");

  db.run(`
    create table if not exists conflict_proposals (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      peer_lane_id text,
      prediction_id text,
      source text not null,
      confidence real,
      explanation text,
      diff_patch text not null,
      status text not null,
      job_id text,
      artifact_id text,
      applied_operation_id text,
      metadata_json text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id),
      foreign key(peer_lane_id) references lanes(id),
      foreign key(prediction_id) references conflict_predictions(id),
      foreign key(applied_operation_id) references operations(id)
    )
  `);
  db.run("create index if not exists idx_conflict_proposals_lane on conflict_proposals(project_id, lane_id)");
  db.run("create index if not exists idx_conflict_proposals_status on conflict_proposals(project_id, status)");

  db.run(`
    create table if not exists ai_usage_log (
      id text primary key,
      timestamp text not null,
      feature text not null,
      provider text not null,
      model text,
      input_tokens integer,
      output_tokens integer,
      duration_ms integer not null,
      success integer not null default 0,
      session_id text
    )
  `);
  db.run("create index if not exists idx_ai_usage_feature_timestamp on ai_usage_log(feature, timestamp)");
  db.run("create index if not exists idx_ai_usage_timestamp on ai_usage_log(timestamp)");

  // Local-first product interaction ledger. Only meaningful user actions are
  // recorded (session starts/messages, writes, git/PR/lane mutations), never
  // background reads or polling. This makes client-surface comparisons stable
  // while keeping the write rate low.
  db.run(`
    create table if not exists usage_events (
      id text primary key,
      project_id text not null,
      client_surface text not null,
      action text not null,
      feature text not null,
      session_id text,
      occurred_at text not null,
      analytics_exported_at text
    )
  `);
  const analyticsExportColumnAdded = safeAddColumn(db, "alter table usage_events add column analytics_exported_at text");
  if (analyticsExportColumnAdded) {
    // Rows created before anonymous analytics existed were recorded under an
    // explicitly local-only contract. Never retroactively upload them.
    db.run("update usage_events set analytics_exported_at = 'pre_analytics' where analytics_exported_at is null");
  }
  db.run("create index if not exists idx_usage_events_occurred on usage_events(occurred_at)");
  db.run("create index if not exists idx_usage_events_client_occurred on usage_events(client_surface, occurred_at)");
  // `tui` was the command-line surface's name before ADE Code was removed.
  // Runs after the index, so a table with nothing left to rename is not scanned.
  db.run("update usage_events set client_surface = 'cli' where client_surface = 'tui'");
  db.run("create index if not exists idx_usage_events_project_occurred on usage_events(project_id, occurred_at)");
  db.run("create index if not exists idx_usage_events_analytics_pending on usage_events(analytics_exported_at, occurred_at)");

  // Deleting a lane cascades away `terminal_sessions`, `claude_sessions`,
  // `session_deltas` and the lane's `operations` rows, so ADE's "lifetime"
  // counters were really survivor counters. This is the one row that outlives
  // the cascade: integer counters, two calendar-day keys, and a day bitmap that
  // makes active days and streaks reconstructible. Deliberately no lane name,
  // branch, path, transcript or per-day counts — nothing here can describe what
  // the lane was working on.
  //
  // A CRR table, on purpose. The deletes it replaces replicate, so a
  // non-replicating tombstone would leave every other machine short by exactly
  // the rows it lost. The composite primary key is the only unique index —
  // `crsql_as_crr` rejects a second one — and it doubles as the idempotency
  // key: a repeated or retried delete rewrites the same row instead of adding.
  db.run(`
    create table if not exists lane_usage_tombstones (
      project_id text not null,
      lane_id text not null,
      created_day text,
      deleted_day text not null,
      lanes_created integer not null default 0,
      chat_sessions integer not null default 0,
      terminal_sessions integer not null default 0,
      files_changed integer not null default 0,
      insertions integer not null default 0,
      deletions integer not null default 0,
      commits_created integer not null default 0,
      push_operations integer not null default 0,
      pr_landings integer not null default 0,
      artifacts_captured integer not null default 0,
      longest_session_ms integer not null default 0,
      first_active_day text,
      last_active_day text,
      active_day_bits text,
      primary key (project_id, lane_id)
    )
  `);
  db.run("create index if not exists idx_lane_usage_tombstones_days on lane_usage_tombstones(project_id, first_active_day, last_active_day)");

  // Phase 7 GitHub PR tracking (lane -> PR mapping).
  db.run(`
    create table if not exists pull_requests (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      repo_owner text not null,
      repo_name text not null,
      github_pr_number integer not null,
      github_url text not null,
      github_node_id text,
      title text,
      state text not null,
      base_branch text not null,
      head_branch text not null,
      checks_status text,
      review_status text,
      additions integer not null default 0,
      deletions integer not null default 0,
      last_synced_at text,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_pull_requests_lane_id on pull_requests(lane_id)");
  db.run("create index if not exists idx_pull_requests_project_id on pull_requests(project_id)");
  db.run("create index if not exists idx_pull_requests_project_state on pull_requests(project_id, state)");

  // A PR can be opened from more than one chat over the lifetime of a lane,
  // and a chat can move on to more than one PR. Keep that relationship in a
  // separate CRR-friendly table instead of widening `pull_requests`: the latter
  // is phone-critical and cannot be rebuilt with a nullable foreign key change.
  // Tuple uniqueness is enforced by the service because CRR tables cannot carry
  // unique indexes other than their primary key.
  db.run(`
    create table if not exists pull_request_chat_sessions (
      id text primary key,
      project_id text not null,
      pr_id text not null,
      lane_id text not null,
      session_id text not null,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_pull_request_chat_sessions_pr on pull_request_chat_sessions(project_id, pr_id)");
  db.run("create index if not exists idx_pull_request_chat_sessions_session on pull_request_chat_sessions(project_id, session_id)");
  db.run("create index if not exists idx_pull_request_chat_sessions_lane on pull_request_chat_sessions(project_id, lane_id)");

  // Unlink is a tombstone, not a missing edge: a zero-edge chat may display
  // unedged current-branch PRs, and a deleted edge would otherwise revive.
  // CRR-friendly PK-only table; tuple uniqueness is enforced by the service.
  db.run(`
    create table if not exists pull_request_chat_session_dismissals (
      id text primary key,
      project_id text not null,
      pr_id text not null,
      session_id text not null,
      created_at text not null,
      updated_at text not null,
      foreign key(project_id) references projects(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_pull_request_chat_session_dismissals_pr on pull_request_chat_session_dismissals(project_id, pr_id)");
  db.run("create index if not exists idx_pull_request_chat_session_dismissals_session on pull_request_chat_session_dismissals(project_id, session_id)");

  // A lane created from a PR may have exactly one review chat explicitly
  // associated with that PR. This pending origin is consumed by the first
  // agent chat created on that lane; it is machine-local so two runtimes cannot
  // race to attach different chats from replicated copies of the same marker.
  db.run(`
    create table if not exists pull_request_lane_chat_origins (
      project_id text not null,
      lane_id text not null,
      pr_id text not null,
      created_at text not null,
      claimed_session_id text,
      claimed_at text,
      merge_followup_pending integer not null default 0,
      primary key (project_id, lane_id),
      foreign key(project_id) references projects(id) on delete cascade,
      foreign key(lane_id) references lanes(id) on delete cascade
    )
  `);
  db.run("create index if not exists idx_pull_request_lane_chat_origins_pr on pull_request_lane_chat_origins(project_id, pr_id)");
  db.run("create index if not exists idx_pull_request_lane_chat_origins_pending_page on pull_request_lane_chat_origins(project_id, merge_followup_pending, created_at, lane_id)");
  db.run("create index if not exists idx_pull_request_lane_chat_origins_pending_session on pull_request_lane_chat_origins(project_id, claimed_session_id, merge_followup_pending)");

  // PR Watch / Ship (`prChatWatchStore.ts`). Machine-local: see
  // LOCAL_ONLY_CRR_EXCLUDED_TABLES.
  db.run(`
    create table if not exists pull_request_chat_watches (
      id text primary key,
      project_id text not null,
      pr_id text not null,
      session_id text not null,
      mode text not null,
      armed_by text not null,
      state_json text not null,
      started_at text not null,
      stopped_at text,
      stop_reason text,
      last_told_at text,
      last_told_summary text,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_pull_request_chat_watches_session on pull_request_chat_watches(project_id, session_id)");
  db.run("create index if not exists idx_pull_request_chat_watches_pr on pull_request_chat_watches(project_id, pr_id)");
  db.run(`
    create table if not exists pull_request_ade_comments (
      comment_key text primary key,
      project_id text not null,
      pr_id text not null,
      comment_id text not null,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_pull_request_ade_comments_pr on pull_request_ade_comments(project_id, pr_id)");
  safeAddColumn(db, "alter table pull_requests add column last_polled_at text");
  safeAddColumn(db, "alter table pull_requests add column head_sha text");
  safeAddColumn(db, "alter table pull_requests add column creation_strategy text");
  // The per-PR "include Open in DAEX link" choice from the create form or
  // `daex prs create --no-daex-link`/`--daex-link`. 1 = opted out, 0 = forced
  // on, null = follow github.prDeeplinkFooter. Read by PR body repair and later
  // linking so a chat's `gh pr edit --body` cannot undo a per-PR opt-out.
  safeAddColumn(db, "alter table pull_requests add column deeplink_footer_opted_out integer");
  safeAddColumn(db, "alter table pull_requests add column merge_conflicts integer");
  safeAddColumn(db, "alter table pull_requests add column behind_base_by integer");
  safeAddColumn(db, "alter table pull_requests add column merged_at text");
  // Soft detach: a merged PR whose lane was deleted keeps its row so ADE does not
  // forget the work was ours. `lane_id` deliberately stays pointing at the dead
  // lane — CRR strips FK constraints at retrofit, so the dangling id is harmless
  // and doubles as a stable provenance key. `detached_at` is the "is detached"
  // flag; making `lane_id` nullable instead would require rebuilding a
  // PHONE_CRITICAL_CRR_TABLES member, which cr-sqlite cannot do via ALTER.
  safeAddColumn(db, "alter table pull_requests add column detached_at text");
  safeAddColumn(db, "alter table pull_requests add column detached_lane_name text");
  safeAddColumn(db, "alter table pull_requests add column detached_lane_color text");
  // JSON { chats, artifacts, checkpoints } counted at detach time. These cannot be
  // recomputed later: the lane's sessions, proof artifacts and checkpoints are all
  // hard-deleted with the lane, and there is no commits table.
  safeAddColumn(db, "alter table pull_requests add column detached_provenance text");
  // Merge outcome. GitHub knows these but ADE never persisted them, so a merged PR
  // could not describe how it shipped. Captured at land() and on the poller's
  // transition to merged; null for PRs merged before this shipped.
  safeAddColumn(db, "alter table pull_requests add column merged_by_login text");
  // The head commit a PR had when it merged. A lane whose history holds it is
  // "built on merged work" and needs a rebase (see conflictService rebase needs).
  safeAddColumn(db, "alter table pull_requests add column merged_head_sha text");
  safeAddColumn(db, "alter table pull_requests add column merged_by_avatar_url text");
  safeAddColumn(db, "alter table pull_requests add column merge_method text");
  // Denormalized so the merged view survives the snapshot purge on detach.
  safeAddColumn(db, "alter table pull_requests add column commit_count integer");
  safeAddColumn(db, "alter table pull_requests add column changed_files integer");
  // ADE-135: one sentence explaining a non-obvious checks rollup, so every
  // surface can say *why* CI is not green without re-deriving the logic.
  safeAddColumn(db, "alter table pull_requests add column checks_reason text");
  // Required contexts observed to have never reported, JSON-encoded, used to
  // render ghost rows in the PR detail check list.
  safeAddColumn(db, "alter table pull_requests add column checks_missing_required text");

  db.run("drop table if exists github_pr_cache");

  db.run(`
    create table if not exists github_webhook_deliveries (
      id text primary key,
      project_id text not null,
      delivery_id text,
      event_name text not null,
      repo_owner text,
      repo_name text,
      github_pr_number integer,
      payload_hash text not null,
      status text not null,
      reason text,
      received_at text not null,
      processed_at text,
      raw_payload_json text,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run(`
    create unique index if not exists idx_github_webhook_deliveries_project_delivery
      on github_webhook_deliveries(project_id, delivery_id)
      where delivery_id is not null and delivery_id <> ''
  `);
  db.run("create index if not exists idx_github_webhook_deliveries_project_received on github_webhook_deliveries(project_id, received_at desc)");

  db.run(`
    create table if not exists github_pr_projections (
      project_id text not null,
      repo_owner text not null,
      repo_name text not null,
      github_pr_number integer not null,
      github_node_id text,
      github_url text,
      title text not null,
      state text not null,
      is_draft integer not null default 0,
      base_branch text,
      head_branch text,
      head_repo_owner text,
      head_repo_name text,
      head_sha text,
      base_sha text,
      author text,
      labels_json text not null default '[]',
      is_bot integer not null default 0,
      comment_count integer not null default 0,
      created_at text not null,
      updated_at text not null,
      synced_at text not null,
      last_event_name text,
      last_delivery_id text,
      primary key(project_id, repo_owner, repo_name, github_pr_number),
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_github_pr_projections_project_updated on github_pr_projections(project_id, updated_at desc)");
  db.run("create index if not exists idx_github_pr_projections_project_repo on github_pr_projections(project_id, repo_owner, repo_name)");

  db.run(`
    create table if not exists github_pr_stacks (
      project_id text not null,
      repo_owner text collate nocase not null,
      repo_name text collate nocase not null,
      github_stack_number integer not null,
      github_stack_id text not null,
      github_node_id text,
      base_branch text not null,
      is_open integer not null default 1,
      created_at text not null,
      synced_at text not null,
      last_error text,
      primary key(project_id, repo_owner, repo_name, github_stack_number),
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_github_pr_stacks_project_repo on github_pr_stacks(project_id, repo_owner, repo_name)");
  db.run(`
    create table if not exists github_pr_stack_entries (
      project_id text not null,
      repo_owner text collate nocase not null,
      repo_name text collate nocase not null,
      github_stack_number integer not null,
      github_pr_number integer not null,
      position integer not null,
      state text not null,
      is_draft integer not null default 0,
      merged_at text,
      head_branch text not null,
      head_sha text not null,
      primary key(project_id, repo_owner, repo_name, github_stack_number, github_pr_number),
      foreign key(project_id) references projects(id),
      foreign key(project_id, repo_owner, repo_name, github_stack_number)
        references github_pr_stacks(project_id, repo_owner, repo_name, github_stack_number)
        on delete cascade
    )
  `);
  db.run(`
    create unique index if not exists idx_github_pr_stack_entries_membership
      on github_pr_stack_entries(project_id, repo_owner, repo_name, github_pr_number)
  `);
  db.run("create index if not exists idx_github_pr_stack_entries_pr on github_pr_stack_entries(project_id, repo_owner, repo_name, github_pr_number)");
  db.run("create index if not exists idx_github_pr_stack_entries_position on github_pr_stack_entries(project_id, repo_owner, repo_name, github_stack_number, position)");

  db.run(`
    create table if not exists pr_auto_link_ignores (
      project_id text not null,
      repo_owner text not null,
      repo_name text not null,
      github_pr_number integer not null,
      lane_id text not null,
      head_branch text,
      created_at text not null,
      primary key(project_id, repo_owner, repo_name, github_pr_number, lane_id),
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id)
    )
  `);
  db.run("create index if not exists idx_pr_auto_link_ignores_project_repo on pr_auto_link_ignores(project_id, repo_owner, repo_name)");

  db.run(`
    create table if not exists pull_request_snapshots (
      pr_id text primary key,
      detail_json text,
      status_json text,
      checks_json text,
      reviews_json text,
      comments_json text,
      files_json text,
      updated_at text not null,
      foreign key(pr_id) references pull_requests(id)
    )
  `);
  db.run("create index if not exists idx_pull_request_snapshots_updated_at on pull_request_snapshots(updated_at)");
  safeAddColumn(db, "alter table pull_request_snapshots add column commits_json text");

  db.run(`
    create table if not exists files_workspaces (
      id text primary key,
      kind text not null,
      lane_id text,
      name text not null,
      root_path text not null,
      is_read_only_by_default integer not null default 1,
      mobile_read_only integer not null default 1,
      updated_at text not null
    )
  `);

  db.run(`
    create table if not exists file_directory_snapshots (
      workspace_id text not null,
      parent_path text not null default '',
      include_hidden integer not null default 0,
      nodes_json text not null,
      updated_at text not null,
      primary key(workspace_id, parent_path, include_hidden),
      foreign key(workspace_id) references files_workspaces(id) on delete cascade
    )
  `);

  db.run(`
    create table if not exists file_content_snapshots (
      workspace_id text not null,
      relative_path text not null,
      blob_json text not null,
      updated_at text not null,
      primary key(workspace_id, relative_path),
      foreign key(workspace_id) references files_workspaces(id) on delete cascade
    )
  `);

  db.run(`
    create table if not exists file_diff_snapshots (
      workspace_id text not null,
      relative_path text not null,
      mode text not null,
      diff_json text not null,
      updated_at text not null,
      primary key(workspace_id, relative_path, mode),
      foreign key(workspace_id) references files_workspaces(id) on delete cascade
    )
  `);

  db.run(`
    create table if not exists file_history_snapshots (
      workspace_id text not null,
      relative_path text not null,
      entries_json text not null,
      updated_at text not null,
      primary key(workspace_id, relative_path),
      foreign key(workspace_id) references files_workspaces(id) on delete cascade
    )
  `);

  db.run("create index if not exists idx_file_directory_snapshots_workspace on file_directory_snapshots(workspace_id, updated_at desc)");
  db.run("create index if not exists idx_file_content_snapshots_workspace on file_content_snapshots(workspace_id, updated_at desc)");
  db.run("create index if not exists idx_file_diff_snapshots_workspace on file_diff_snapshots(workspace_id, updated_at desc)");
  db.run("create index if not exists idx_file_history_snapshots_workspace on file_history_snapshots(workspace_id, updated_at desc)");

  // Phase 8 pack versioning + checkpoints.
  db.run(`
    create table if not exists checkpoints (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      session_id text,
      sha text not null,
      diff_stat_json text,
      pack_event_ids_json text,
      created_at text not null,
      foreign key(project_id) references projects(id),
      foreign key(lane_id) references lanes(id),
      foreign key(session_id) references terminal_sessions(id)
    )
  `);
  db.run("create index if not exists idx_checkpoints_project_created on checkpoints(project_id, created_at)");
  db.run("create index if not exists idx_checkpoints_lane_created on checkpoints(lane_id, created_at)");

  db.run(`
    create table if not exists pack_events (
      id text primary key,
      project_id text not null,
      pack_key text not null,
      event_type text not null,
      payload_json text,
      created_at text not null,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_pack_events_project_created on pack_events(project_id, created_at)");
  db.run("create index if not exists idx_pack_events_pack_key_created on pack_events(project_id, pack_key, created_at)");

  db.run(`
    create table if not exists pack_versions (
      id text primary key,
      project_id text not null,
      pack_key text not null,
      version_number integer not null,
      content_hash text not null,
      rendered_path text not null,
      created_at text not null,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_pack_versions_project_pack on pack_versions(project_id, pack_key)");
  db.run(
    "create index if not exists idx_pack_versions_project_pack_version on pack_versions(project_id, pack_key, version_number)"
  );

  db.run(`
    create table if not exists pack_heads (
      project_id text not null,
      pack_key text not null,
      current_version_id text not null,
      updated_at text not null,
      primary key(project_id, pack_key),
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_pack_heads_project on pack_heads(project_id)");

  // Phase 8 automations run logs.
  db.run(`
    create table if not exists automation_runs (
      id text primary key,
      project_id text not null,
      automation_id text not null,
      trigger_type text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      actions_completed integer not null default 0,
      actions_total integer not null,
      error_message text,
      trigger_metadata text,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_automation_runs_project_started on automation_runs(project_id, started_at)");
  db.run("create index if not exists idx_automation_runs_project_automation on automation_runs(project_id, automation_id)");

  ensureAutomationScheduleOccurrenceSchema(db);

  db.run(`
    create table if not exists automation_action_results (
      id text primary key,
      project_id text not null,
      run_id text not null,
      action_index integer not null,
      action_type text not null,
      started_at text not null,
      ended_at text,
      status text not null,
      error_message text,
      output text,
      foreign key(project_id) references projects(id),
      foreign key(run_id) references automation_runs(id)
    )
  `);
  db.run("create index if not exists idx_automation_action_results_project_run on automation_action_results(project_id, run_id)");

  // Must stay in lockstep with the defensive DDL in automationService.ts —
  // whichever runs first wins the `if not exists`, so a column drift between
  // them breaks the other's queries at startup.
  db.run(`
    create table if not exists automation_scheduled_cleanups (
      id text primary key,
      project_id text not null,
      rule_id text not null,
      run_id text not null,
      lane_id text not null,
      due_at text not null,
      options_json text not null,
      status text not null,
      created_at text not null,
      executed_at text,
      error text,
      foreign key(project_id) references projects(id)
    )
  `);
  // Heal databases created while the base migration lacked project_id (the
  // table shipped nowhere, so dropping any stray rows is safe). Must run
  // BEFORE the index below — it references project_id and would throw on the
  // legacy shape.
  const scheduledCleanupColumns = db.all<{ name: string }>("pragma table_info(automation_scheduled_cleanups)");
  if (!scheduledCleanupColumns.some((column) => column.name === "project_id")) {
    db.run("drop table automation_scheduled_cleanups");
    db.run(`
      create table automation_scheduled_cleanups (
        id text primary key,
        project_id text not null,
        rule_id text not null,
        run_id text not null,
        lane_id text not null,
        due_at text not null,
        options_json text not null,
        status text not null,
        created_at text not null,
        executed_at text,
        error text,
        foreign key(project_id) references projects(id)
      )
    `);
  }
  db.run("create index if not exists idx_automation_scheduled_cleanups_due on automation_scheduled_cleanups(project_id, status, due_at)");

  db.run(`
    create table if not exists computer_use_artifacts (
      id text primary key,
      project_id text not null,
      artifact_kind text not null,
      backend_style text not null,
      backend_name text not null,
      source_tool_name text,
      original_type text,
      title text not null,
      description text,
      uri text not null,
      storage_kind text not null,
      mime_type text,
      metadata_json text not null default '{}',
      created_at text not null,
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_computer_use_artifacts_project_created on computer_use_artifacts(project_id, created_at)");
  db.run("create index if not exists idx_computer_use_artifacts_project_kind on computer_use_artifacts(project_id, artifact_kind)");
  // Lane a capture belongs to, so deleting a lane can delete its proof instead
  // of orphaning rows behind a removed worktree. Nullable and backfill-free:
  // pre-existing rows keep `null` ("unknown lane") and are only reachable
  // through the explicit prune/delete paths. Non-unique index only — a CRR
  // table cannot carry a UNIQUE index besides its primary key.
  safeAddColumn(db, "alter table computer_use_artifacts add column lane_id text");
  db.run("create index if not exists idx_computer_use_artifacts_lane on computer_use_artifacts(project_id, lane_id)");

  db.run(`
    create table if not exists computer_use_artifact_links (
      id text primary key,
      artifact_id text not null,
      project_id text not null,
      owner_kind text not null,
      owner_id text not null,
      relation text not null default 'attached_to',
      metadata_json text,
      created_at text not null,
      foreign key(artifact_id) references computer_use_artifacts(id),
      foreign key(project_id) references projects(id)
    )
  `);
  db.run("create index if not exists idx_computer_use_artifact_links_owner on computer_use_artifact_links(project_id, owner_kind, owner_id, created_at)");
  db.run("create index if not exists idx_computer_use_artifact_links_artifact on computer_use_artifact_links(artifact_id)");

  // Deliberate composer drafts shared by every desktop connected to this
  // project's runtime, plus the scheduled sends armed from them. The table is
  // PK-only so cr-sqlite can replicate it across independent synced machines.
  //
  // The name stays `prompt_stashes` even though the feature is "Drafts":
  // cr-sqlite will not rename a CRR wholesale (the migration path only wraps
  // added columns in crsql_begin_alter), and every paired machine holds this
  // table, so a rename would strand peers on the old schema.
  db.run(`
    create table if not exists prompt_stashes (
      id text primary key,
      text text not null,
      attachments_json text not null default '[]',
      attachment_origin_site_id text,
      provider text,
      model_id text,
      created_at text not null
    )
  `);
  safeAddColumn(db, "alter table prompt_stashes add column attachments_json text not null default '[]'");
  safeAddColumn(db, "alter table prompt_stashes add column attachment_origin_site_id text");
  // Scheduled-send columns. All nullable so an older peer's rows stay valid and
  // a newer peer's values still sync into this build.
  safeAddColumn(db, "alter table prompt_stashes add column updated_at text");
  safeAddColumn(db, "alter table prompt_stashes add column kind text");
  safeAddColumn(db, "alter table prompt_stashes add column status text");
  safeAddColumn(db, "alter table prompt_stashes add column scheduled_at text");
  safeAddColumn(db, "alter table prompt_stashes add column delivery_policy text");
  safeAddColumn(db, "alter table prompt_stashes add column grace_seconds integer");
  safeAddColumn(db, "alter table prompt_stashes add column target_kind text");
  safeAddColumn(db, "alter table prompt_stashes add column target_session_id text");
  safeAddColumn(db, "alter table prompt_stashes add column target_lane_id text");
  safeAddColumn(db, "alter table prompt_stashes add column target_machine_key text");
  safeAddColumn(db, "alter table prompt_stashes add column origin_session_id text");
  safeAddColumn(db, "alter table prompt_stashes add column model text");
  safeAddColumn(db, "alter table prompt_stashes add column permission_mode text");
  safeAddColumn(db, "alter table prompt_stashes add column thinking text");
  safeAddColumn(db, "alter table prompt_stashes add column scheduled_by text");
  safeAddColumn(db, "alter table prompt_stashes add column scheduled_by_session_id text");
  safeAddColumn(db, "alter table prompt_stashes add column fired_at text");
  safeAddColumn(db, "alter table prompt_stashes add column last_error text");
  safeAddColumn(db, "alter table prompt_stashes add column move_away_held_at text");
  // The CRR site id of the runtime that armed a send. Only that runtime
  // delivers a send that names no machine, so two synced machines holding the
  // same row cannot both fire it.
  safeAddColumn(db, "alter table prompt_stashes add column armed_by_site_id text");
  // Lane sharing: who wrote the draft, as `AdeMessageAuthor` JSON. Set only by
  // the host; null on every older row, which reads as the host's own user. A
  // nullable column, so an older peer defers it like the columns above.
  safeAddColumn(db, "alter table prompt_stashes add column author_json text");
  // 1 when the person wrote the draft on a person's surface (the desktop, a
  // paired phone or web client), so its delivery counts as theirs. Set only
  // by the host from the caller's connection; an edit from anywhere else
  // clears it. Nullable, so an older peer defers it like the columns above.
  safeAddColumn(db, "alter table prompt_stashes add column created_by_person integer");
  // Local-only (LOCAL_ONLY_CRR_EXCLUDED_TABLES): the host's own lane share rights.
  ensureLaneShareRightsSchema(db);
  db.run("create index if not exists idx_prompt_stashes_created on prompt_stashes(created_at)");
  db.run("create index if not exists idx_prompt_stashes_scheduled on prompt_stashes(scheduled_at)");


  // CTO persistent identity/core-continuity/session-log state.
  db.run(`
    create table if not exists cto_identity_state (
      project_id text primary key,
      version integer not null,
      payload_json text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_cto_identity_state_updated on cto_identity_state(updated_at)");

  db.run(`
    create table if not exists cto_session_logs (
      id text primary key,
      project_id text not null,
      session_id text not null,
      summary text not null,
      started_at text not null,
      ended_at text,
      provider text not null,
      model_id text,
      capability_mode text not null,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_cto_session_logs_project_created on cto_session_logs(project_id, created_at)");
  db.run("create index if not exists idx_cto_session_logs_session on cto_session_logs(project_id, session_id)");

  // WS7 Agent identities table (schema placeholder for future).
  db.run(`
    create table if not exists agent_identities (
      id text primary key,
      project_id text not null,
      name text not null,
      profile_json text not null default '{}',
      persona_json text not null default '{}',
      tool_policy_json text not null default '{}',
      user_preferences_json text not null default '{}',
      heartbeat_json text,
      model_preference text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_agent_identities_project on agent_identities(project_id)");

  // Context compaction engine — transcript persistence for SDK agent sessions.
  db.run(`
    create table if not exists attempt_transcripts (
      id text primary key,
      project_id text not null,
      attempt_id text not null,
      run_id text not null,
      step_id text not null,
      messages_json text not null,
      token_count integer default 0,
      compacted_at text,
      compaction_summary text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_attempt_transcripts_attempt on attempt_transcripts(attempt_id)");
  db.run("create index if not exists idx_attempt_transcripts_run on attempt_transcripts(run_id)");

  // Phase 6 W3: Multi-device desktop registry and brain authority state.
  db.run(`
    create table if not exists devices (
      device_id text primary key,
      site_id text not null,
      name text not null,
      platform text not null,
      device_type text not null,
      created_at text not null,
      updated_at text not null,
      last_seen_at text,
      last_host text,
      last_port integer,
      tailscale_ip text,
      ip_addresses_json text not null default '[]',
      metadata_json text not null default '{}'
    )
  `);
  db.run("create index if not exists idx_devices_site_id on devices(site_id)");
  db.run("create index if not exists idx_devices_last_seen_at on devices(last_seen_at)");

  db.run(`
    create table if not exists sync_cluster_state (
      cluster_id text primary key,
      brain_device_id text not null,
      brain_epoch integer not null default 1,
      updated_at text not null,
      updated_by_device_id text not null
    )
  `);

  // Phase 4 W2: Worker agents org chart
  db.run(`
    create table if not exists worker_agents (
      id text primary key,
      project_id text not null,
      slug text not null,
      name text not null,
      role text not null default 'generalist',
      title text,
      reports_to text,
      capabilities_json text not null default '[]',
      status text not null default 'idle',
      adapter_type text not null default 'claude-local',
      adapter_config_json text not null default '{}',
      runtime_config_json text not null default '{}',
      linear_identity_json text not null default '{}',
      budget_monthly_cents integer not null default 0,
      spent_monthly_cents integer not null default 0,
      last_heartbeat_at text,
      created_at text not null,
      updated_at text not null,
      deleted_at text
    )
  `);
  safeAddColumn(db, "alter table worker_agents add column linear_identity_json text not null default '{}'");
  db.run("create index if not exists idx_worker_agents_project on worker_agents(project_id)");
  db.run("create index if not exists idx_worker_agents_project_active on worker_agents(project_id, deleted_at)");

  db.run(`
    create table if not exists linear_ingress_state (
      project_id text primary key,
      local_webhook_json text not null default '{}',
      relay_json text not null default '{}',
      reconciliation_json text not null default '{}',
      updated_at text not null
    )
  `);

  db.run(`
    create table if not exists linear_ingress_events (
      id text primary key,
      project_id text not null,
      source text not null,
      delivery_id text not null,
      event_id text not null,
      entity_type text not null,
      action text,
      issue_id text,
      issue_identifier text,
      summary text not null,
      payload_json text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_ingress_events_project_created on linear_ingress_events(project_id, created_at desc)");
  db.run("create index if not exists idx_linear_ingress_events_project_event on linear_ingress_events(project_id, event_id)");

  db.run(`
    create table if not exists cursor_cloud_ingress_events (
      id text primary key,
      project_id text not null,
      source text not null,
      delivery_id text not null,
      event_id text not null,
      agent_id text,
      status text,
      summary text not null,
      payload_json text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_cursor_cloud_ingress_events_project_created on cursor_cloud_ingress_events(project_id, created_at desc)");
  db.run("create index if not exists idx_cursor_cloud_ingress_events_project_event on cursor_cloud_ingress_events(project_id, event_id)");

  // Custom webhook URLs. The token is what makes a URL secret, so it stays on
  // the machine that made it (local-only; see LOCAL_ONLY_CRR_EXCLUDED_TABLES).
  db.run(`
    create table if not exists automation_webhook_hooks (
      hook_id text primary key,
      project_id text not null,
      token text not null,
      created_at text not null,
      rotated_at text,
      relay_registered_at text,
      relay_error text
    )
  `);
  db.run("create index if not exists idx_automation_webhook_hooks_project on automation_webhook_hooks(project_id, created_at)");

  // The last 50 requests per webhook URL, with headers and body, so the user
  // can see what arrived and why it ran or not. Local-only: bodies can hold
  // anything the sender put in them.
  db.run(`
    create table if not exists automation_webhook_deliveries (
      id text primary key,
      project_id text not null,
      hook_id text not null,
      rule_id text,
      via text not null,
      method text not null,
      received_at text not null,
      outcome text not null,
      detail text,
      signature text not null,
      event_label text,
      dedupe_key text,
      event_key text,
      ingress_event_id text,
      headers_json text,
      query_json text,
      content_type text,
      body_text text,
      body_truncated integer not null default 0,
      prompt_text text
    )
  `);
  db.run("create index if not exists idx_automation_webhook_deliveries_hook on automation_webhook_deliveries(project_id, hook_id, received_at desc)");

  // Phase 4 W2: Worker agent config revisions (audit trail)
  db.run(`
    create table if not exists worker_agent_revisions (
      id text primary key,
      project_id text not null,
      agent_id text not null,
      before_json text not null,
      after_json text not null,
      changed_keys_json text not null default '[]',
      had_redactions integer not null default 0,
      actor text not null default 'user',
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_worker_agent_revisions_agent on worker_agent_revisions(project_id, agent_id)");

  // Phase 4 W2: Worker agent task sessions (persistent per-agent task context)
  db.run(`
    create table if not exists worker_agent_task_sessions (
      id text primary key,
      project_id text not null,
      agent_id text not null,
      adapter_type text not null,
      task_key text not null,
      payload_json text not null default '{}',
      cleared_at text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_worker_agent_task_sessions_lookup on worker_agent_task_sessions(project_id, agent_id, adapter_type, task_key)");

  // Phase 4 W3: Worker agent heartbeat runs
  db.run(`
    create table if not exists worker_agent_runs (
      id text primary key,
      project_id text not null,
      agent_id text not null,
      status text not null default 'pending',
      wakeup_reason text not null default 'timer',
      task_key text,
      issue_key text,
      execution_run_id text,
      execution_locked_at text,
      context_json text not null default '{}',
      result_json text,
      error_message text,
      started_at text,
      finished_at text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_worker_agent_runs_agent on worker_agent_runs(project_id, agent_id)");
  db.run("create index if not exists idx_worker_agent_runs_status on worker_agent_runs(project_id, status)");

  // Phase 4 W2: Worker agent cost events (budget tracking)
  db.run(`
    create table if not exists worker_agent_cost_events (
      id text primary key,
      project_id text not null,
      agent_id text not null,
      run_id text,
      session_id text,
      provider text not null,
      model_id text,
      input_tokens integer,
      output_tokens integer,
      cost_cents integer not null default 0,
      estimated integer not null default 0,
      source text not null default 'manual',
      occurred_at text not null,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_worker_agent_cost_events_agent on worker_agent_cost_events(project_id, agent_id)");
  db.run("create index if not exists idx_worker_agent_cost_events_month on worker_agent_cost_events(project_id, agent_id, occurred_at)");

  // Phase 4 W4: Linear sync loop state (heartbeat + health)
  db.run(`
    create table if not exists linear_sync_state (
      project_id text primary key,
      enabled integer not null default 0,
      running integer not null default 0,
      last_poll_at text,
      last_success_at text,
      last_error text,
      health_json text not null default '{}',
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_sync_state_updated on linear_sync_state(updated_at)");

  // Phase 4 W4: Latest normalized Linear issue snapshots for de-dup/reconciliation.
  db.run(`
    create table if not exists linear_issue_snapshots (
      id text primary key,
      project_id text not null,
      issue_id text not null,
      identifier text not null,
      state_type text not null,
      assignee_id text,
      updated_at_linear text not null,
      payload_json text not null,
      hash text not null,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_issue_snapshots_project_updated_linear on linear_issue_snapshots(project_id, updated_at_linear)");

  // Phase 4 W4: Queue for dispatch/escalation/retry.
  db.run(`
    create table if not exists linear_dispatch_queue (
      id text primary key,
      project_id text not null,
      issue_id text not null,
      identifier text not null,
      title text not null,
      status text not null,
      action text not null,
      worker_id text,
      worker_slug text,
      route_json text not null default '{}',
      attempt_count integer not null default 0,
      next_attempt_at text,
      last_error text,
      note text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run(
    "create index if not exists idx_linear_dispatch_queue_lookup on linear_dispatch_queue(project_id, status, next_attempt_at, created_at)"
  );
  db.run("create index if not exists idx_linear_dispatch_queue_issue on linear_dispatch_queue(project_id, issue_id, status)");

  // Phase 4 W4: Atomic issue claim lock for dispatch.
  db.run(`
    create table if not exists linear_issue_claims (
      id text primary key,
      project_id text not null,
      issue_id text not null,
      queue_item_id text,
      worker_id text,
      worker_slug text,
      linear_assignee_id text,
      status text not null default 'active',
      claimed_at text not null,
      released_at text,
      updated_at text not null
    )
  `);
  db.run("drop index if exists idx_linear_issue_claims_unique");
  db.run(
    "create index if not exists idx_linear_issue_claims_active_unique on linear_issue_claims(project_id, issue_id) where status = 'active'"
  );
  db.run("create index if not exists idx_linear_issue_claims_lookup on linear_issue_claims(project_id, issue_id, status)");

  // Phase 4 W4: Persistent issue workpad mapping (single comment per issue).
  db.run(`
    create table if not exists linear_workpads (
      id text primary key,
      project_id text not null,
      issue_id text not null,
      comment_id text not null,
      last_body_hash text,
      last_body text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_workpads_project_issue on linear_workpads(project_id, issue_id)");

  // Phase 4 W4: Sync event/audit log.
  db.run(`
    create table if not exists linear_sync_events (
      id text primary key,
      project_id text not null,
      issue_id text,
      queue_item_id text,
      event_type text not null,
      status text,
      message text,
      payload_json text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_sync_events_project_created on linear_sync_events(project_id, created_at)");
  db.run("create index if not exists idx_linear_sync_events_issue_created on linear_sync_events(project_id, issue_id, created_at)");

  db.run(`
    create table if not exists linear_workflow_runs (
      id text primary key,
      project_id text not null,
      issue_id text not null,
      identifier text not null,
      title text not null,
      workflow_id text not null,
      workflow_name text not null,
      workflow_version text not null,
      source text not null default 'repo',
      target_type text not null,
      status text not null,
      current_step_index integer not null default 0,
      current_step_id text,
      execution_lane_id text,
      linked_session_id text,
      linked_worker_run_id text,
      linked_pr_id text,
      review_state text,
      supervisor_identity_key text,
      review_ready_reason text,
      pr_state text,
      pr_checks_status text,
      pr_review_status text,
      latest_review_note text,
      retry_count integer not null default 0,
      retry_after text,
      closeout_state text not null default 'pending',
      terminal_outcome text,
      last_error text,
      route_context_json text,
      execution_context_json text,
      source_issue_snapshot_json text not null default '{}',
      created_at text not null,
      updated_at text not null
    )
  `);
  safeAddColumn(db, "alter table linear_workflow_runs add column execution_lane_id text");
  safeAddColumn(db, "alter table linear_workflow_runs add column supervisor_identity_key text");
  safeAddColumn(db, "alter table linear_workflow_runs add column review_ready_reason text");
  safeAddColumn(db, "alter table linear_workflow_runs add column pr_state text");
  safeAddColumn(db, "alter table linear_workflow_runs add column pr_checks_status text");
  safeAddColumn(db, "alter table linear_workflow_runs add column pr_review_status text");
  safeAddColumn(db, "alter table linear_workflow_runs add column latest_review_note text");
  safeAddColumn(db, "alter table linear_workflow_runs add column route_context_json text");
  safeAddColumn(db, "alter table linear_workflow_runs add column execution_context_json text");
  db.run("create index if not exists idx_linear_workflow_runs_project_status on linear_workflow_runs(project_id, status, updated_at)");
  db.run("create index if not exists idx_linear_workflow_runs_issue on linear_workflow_runs(project_id, issue_id, updated_at)");

  db.run(`
    create table if not exists linear_workflow_run_steps (
      id text primary key,
      project_id text not null,
      run_id text not null,
      workflow_step_id text not null,
      type text not null,
      status text not null,
      started_at text,
      completed_at text,
      payload_json text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_workflow_run_steps_run on linear_workflow_run_steps(project_id, run_id, created_at)");

  db.run(`
    create table if not exists linear_workflow_run_events (
      id text primary key,
      project_id text not null,
      run_id text not null,
      event_type text not null,
      status text,
      message text,
      payload_json text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_linear_workflow_run_events_run on linear_workflow_run_events(project_id, run_id, created_at)");

  // Phase 4 W4: Active flow policy snapshot and immutable revision history.
  db.run(`
    create table if not exists cto_flow_policies (
      project_id text primary key,
      policy_json text not null,
      active_revision_id text,
      updated_at text not null,
      updated_by text not null
    )
  `);
  db.run("create index if not exists idx_cto_flow_policies_updated on cto_flow_policies(updated_at)");

  db.run(`
    create table if not exists cto_flow_policy_revisions (
      id text primary key,
      project_id text not null,
      actor text not null,
      policy_json text not null,
      diff_json text,
      created_at text not null
    )
  `);
  db.run("create index if not exists idx_cto_flow_policy_revisions_project_created on cto_flow_policy_revisions(project_id, created_at)");

  // W5 automation budget cap: cumulative usage tracking per scope per week.
  db.run(`
    create table if not exists budget_usage_records (
      id text primary key,
      scope text not null,
      scope_id text not null,
      provider text not null,
      tokens_used integer not null default 0,
      cost_usd real not null default 0,
      week_key text not null,
      recorded_at text not null
    )
  `);
  db.run("create index if not exists idx_budget_usage_records_scope_week on budget_usage_records(scope, scope_id, week_key)");
  db.run("create index if not exists idx_budget_usage_records_week on budget_usage_records(week_key)");
  db.run("create index if not exists idx_budget_usage_records_provider_week on budget_usage_records(provider, week_key)");

  // Machine-local cleanup debt for lane delete residual directories. Absolute
  // worktree paths are local machine state and must not replicate to phones or
  // peer desktops.
  db.run(`
    create table if not exists local_worktree_residual_cleanups (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      branch_ref text,
      worktree_path text not null,
      reason text not null default 'delete_residual',
      attempts integer not null default 0,
      last_error text,
      created_at text not null,
      updated_at text not null
    )
  `);
  db.run("create unique index if not exists idx_local_worktree_residual_cleanups_path on local_worktree_residual_cleanups(project_id, worktree_path)");
  db.run("create index if not exists idx_local_worktree_residual_cleanups_updated on local_worktree_residual_cleanups(project_id, updated_at)");

  // Machine-local lane storage lifecycle state. Worktree paths, reclaim
  // failures, and retry counts describe this checkout only and must never
  // replicate to another desktop or phone.
  db.run(`
    create table if not exists local_lane_storage_state (
      lane_id text primary key,
      project_id text not null,
      worktree_path text not null,
      reclaim_state text not null default 'kept',
      last_known_bytes integer not null default 0,
      attempts integer not null default 0,
      last_error text,
      reclaimed_at text,
      updated_at text not null
    )
  `);
  db.run("create index if not exists idx_local_lane_storage_state_project on local_lane_storage_state(project_id, updated_at desc)");
  // A reclaim that found the folder still in use: when it was first kept, so
  // the storage doctor finishes the removal later without an error.
  safeAddColumn(db, "alter table local_lane_storage_state add column pending_removal_at text");
  db.run(`
    create table if not exists local_storage_lifecycle_runs (
      project_id text primary key,
      last_scan_at text,
      next_scan_at text,
      archived_automatically integer not null default 0,
      updated_at text not null
    )
  `);
  // When the idle-lane build output cleanup last looked at this project's lanes.
  safeAddColumn(db, "alter table local_storage_lifecycle_runs add column build_output_checked_at text");
  // When the archive rules last started a scan (finished or not), so a scan
  // that fails backs off instead of rerunning every minute, and what the last
  // scan did per lane (JSON), for Settings' "Last run".
  safeAddColumn(db, "alter table local_storage_lifecycle_runs add column last_attempt_at text");
  safeAddColumn(db, "alter table local_storage_lifecycle_runs add column last_run_json text");
  // Machine-local record of build output (node_modules, dist, ...) removed
  // from idle lane folders: what went, when, how much it freed, and why a
  // folder could not be removed. Paths and results describe this checkout only.
  db.run(`
    create table if not exists local_lane_build_output_cleanups (
      id text primary key,
      project_id text not null,
      lane_id text not null,
      run_id text not null,
      folder text not null,
      bytes integer not null default 0,
      partial integer not null default 0,
      error text,
      removed_at text not null
    )
  `);
  db.run("create index if not exists idx_local_lane_build_output_cleanups_project on local_lane_build_output_cleanups(project_id, removed_at desc)");
  // The folder as it was when its removal failed (inode and change time), so
  // a failed folder is retried only once something changed it.
  safeAddColumn(db, "alter table local_lane_build_output_cleanups add column fingerprint text");
  // Machine-local full size of each lane folder, measured in the background
  // by the storage doctor (no entry cap), so Settings shows a lane's real size
  // and when it was measured instead of a capped walk's lower bound.
  db.run(`
    create table if not exists local_lane_size_measurements (
      lane_id text primary key,
      project_id text not null,
      worktree_path text not null,
      bytes integer not null default 0,
      file_count integer not null default 0,
      last_modified_at text,
      measured_at text not null,
      duration_ms integer not null default 0
    )
  `);

  // Host-local concurrency token for the session settle lifecycle. Every
  // mutation of the settle tuple (`settled_at` / `settle_override` /
  // `settle_source`) bumps the row's revision in the same transaction, so a
  // settle decision taken at t0 can be applied conditionally on nothing having
  // moved since.
  //
  // Deliberately LOCAL-ONLY rather than a column on `terminal_sessions`: that
  // table is a CRR, its settle row is rewritten per terminal output chunk, and
  // cr-sqlite clocks are per column — a revision column would add a clock entry
  // to the highest-frequency write in the product, for a value no other device
  // can use. Only the host runs the chokepoint, so only the host needs the
  // token. Keyed by session id alone so the bump stays one atomic statement.
  db.run(`
    create table if not exists session_lifecycle_revisions (
      session_id text primary key,
      revision integer not null default 0
    )
  `);


  // Machine-local runtime guard for PR automation. This table intentionally
  // has no PRIMARY KEY so cr-sqlite does not register it as a CRR table.
  db.run(`
    create table if not exists lane_worktree_locks (
      worktree_key text not null unique,
      worktree_path text not null,
      lane_id text not null,
      owner_kind text not null,
      owner_pr_id text,
      owner_session_id text,
      owner_proposal_id text,
      owner_label text not null,
      token text not null,
      created_at text not null,
      heartbeat_at text not null,
      expires_at text not null
    )
  `);
  try {
    db.run("delete from lane_worktree_locks where worktree_key is null or trim(worktree_key) = ''");
    db.run(`
      delete from lane_worktree_locks
      where rowid not in (
        select max(rowid)
        from lane_worktree_locks
        group by worktree_key
      )
    `);
  } catch (error) {
    if (!isReadonlyDatabaseError(error)) throw error;
  }
  db.run("create unique index if not exists idx_lane_worktree_locks_worktree_key_unique on lane_worktree_locks(worktree_key)");
  db.run("create index if not exists idx_lane_worktree_locks_lane on lane_worktree_locks(lane_id)");
  db.run("create index if not exists idx_lane_worktree_locks_session on lane_worktree_locks(owner_session_id)");
  db.run("create index if not exists idx_lane_worktree_locks_expires on lane_worktree_locks(expires_at)");
  // Path to Merge is removed; clear orphaned locks so conflict_resolution can acquire immediately.
  try {
    db.run("delete from lane_worktree_locks where owner_kind in ('path_to_merge', 'pr_issue_resolution')");
  } catch (error) {
    if (!isReadonlyDatabaseError(error)) throw error;
  }

  // Model-picker favorites + recents. Per-project (the DB instance is the
  // scope, so no project_id column is needed) and CRR-replicated so desktop
  // and iOS converge on the same set for a project. PK-only by design:
  // CRR-converted tables cannot carry any UNIQUE index besides the primary key
  // (`crsql_as_crr` rejects them with "Table … has unique indices besides the
  // primary key. This is not allowed for CRRs"), so the model_id PK is the
  // only uniqueness constraint and the recents cap is enforced in app code
  // (see modelPickerStore.ts). `ensureCrrTables` auto-discovers these via
  // `listEligibleCrrTables` (PK present, not excluded) and runs
  // `crsql_as_crr` on each, so no explicit conversion call is needed here.
  db.run(`
    create table if not exists model_picker_favorites (
      model_id text primary key,
      created_at text not null
    )
  `);
  db.run(`
    create table if not exists model_picker_recents (
      model_id text primary key,
      used_at text not null
    )
  `);

  // Account-wide usage rollups. Each machine publishes its own day × provider ×
  // model aggregate here and CRR replication carries it to the others, so the
  // Usage page can total the account even while half the machines are asleep —
  // the rollup is the durable floor, and a live refresh of whoever is reachable
  // only sharpens it.
  //
  // Aggregates only: no transcript record, session id, prompt, or file path is
  // ever written to these tables. A year of heavy use is a few thousand small
  // rows per machine.
  //
  // Uniqueness lives entirely in the composite primary key
  // (machine_key, day, provider, model). That is deliberate and required: a
  // CRR-converted table may not carry any UNIQUE index besides its primary key
  // — `crsql_as_crr` rejects it outright — so the key must itself be the
  // uniqueness constraint rather than a rowid with a unique index bolted on.
  // Writers upsert on that key and skip no-op updates, so a republish of
  // unchanged history does not churn the CRR clock.
  db.run(`
    create table if not exists usage_machine_rollups (
      machine_key text not null,
      day text not null,
      provider text not null,
      model text not null,
      input_tokens integer not null default 0,
      output_tokens integer not null default 0,
      cached_tokens integer not null default 0,
      total_tokens integer not null default 0,
      cost_usd real not null default 0,
      calls integer not null default 0,
      primary key (machine_key, day, provider, model)
    )
  `);
  // Non-unique lookup index. Safe on a CRR (only UNIQUE indices are rejected)
  // and needed because the read path always filters by day range.
  db.run("create index if not exists idx_usage_machine_rollups_day on usage_machine_rollups(day)");
  // One row per machine: who it is, when it last scanned, and which transcript
  // source it read — the last of which is what lets the merge notice that two
  // machines share a synced home directory and count those tokens once.
  db.run(`
    create table if not exists usage_machine_rollup_meta (
      machine_key text primary key,
      label text not null default '',
      platform text,
      captured_at text not null default '',
      source_id text,
      source_roots text not null default '[]',
      content_digest text not null default '',
      source_window text not null default ''
    )
  `);
  // `content_digest` is retired: it fed a token-level comparison of two
  // machines' recent history that `isSameTranscriptSource` no longer runs
  // (dedupe is marker-then-roots, nothing else). `source_window` was retired
  // the same way and now carries the machine's per-day activity JSON
  // (`accountUsageRollupStore.ts` says why reusing it is the safe route). The
  // columns stay in the schema rather than being dropped — a `not null
  // default ''` column costs an empty string per machine, while dropping one
  // from a cr-sqlite CRR table means rewriting the table and its clocks under
  // every peer on the account. The `add column`s are kept so a database
  // created before either column still matches the `create table` above.
  safeAddColumn(db, "alter table usage_machine_rollup_meta add column content_digest text not null default ''");
  safeAddColumn(db, "alter table usage_machine_rollup_meta add column source_window text not null default ''");
}

function loadCrsqlite(db: DatabaseSyncType, extensionPath: string): void {
  db.enableLoadExtension(true);
  db.loadExtension(extensionPath);
}

function mapExportedChangeRows(rows: ExportedChangeRow[]): CrsqlChangeRow[] {
  return rows.map((row) => ({
    table: row.table_name,
    pk: encodeSyncScalar(row.pk),
    cid: row.cid,
    val: encodeSyncScalar(row.val),
    col_version: Number(row.col_version),
    db_version: Number(row.db_version),
    site_id: Buffer.from(row.site_id).toString("hex"),
    cl: Number(row.cl),
    seq: Number(row.seq),
  }));
}

export type OpenKvDbOptions = {
  /** Conservative by default: compaction is unsafe unless zero sync peers is proven. */
  hasSyncPeers?: () => boolean;
  /**
   * The version of the app or brain opening the file. With it, the file is
   * copied before the first open by a new version and `<db>.compat.json` is
   * written after the migrations (`dbCompatRecord.ts`). Without it (tests,
   * tools), neither happens.
   */
  appVersion?: string | null;
};

function sqliteFootprintBytes(dbPath: string): number {
  let total = 0;
  for (const filePath of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      total += fs.statSync(filePath).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return total;
}

/**
 * Whole-open retries when a sibling ADE process holds the project database.
 *
 * Only the WAL and CRR conversions wait out a peer's lock in short attempts;
 * every other open step (the site-id preset, the migrations, the retrofits)
 * waits the connection's 5,000 ms busy timeout once and then failed the whole
 * project open with `database is locked`. Every step of the open is
 * idempotent, and a busy failure closes the handle before it escapes, so the
 * open simply runs again from the start: the same thing a person's "try again"
 * does, a bounded number of times.
 */
const OPEN_BUSY_ATTEMPTS = 3;
const OPEN_BUSY_RETRY_DELAY_MS = 1_000;

export async function openKvDb(
  dbPath: string,
  logger: Logger,
  options: OpenKvDbOptions = {},
): Promise<AdeDb> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const db = await openKvDbOnce(dbPath, logger, options);
      if (attempt > 1) logger.info("db.open_busy_settled", { attempt });
      return db;
    } catch (error) {
      if (!isSqliteBusyOrLockedError(error)) {
        // Also for a failure before the open's own handler (opening the file,
        // the first metadata read): a drive that stopped answering is this
        // machine's state, not a defect, wherever the open noticed it.
        if (isSqliteIoError(error) && error instanceof Error && !expectedErrorKind(error)) {
          markExpected(error, "environment");
        }
        throw error;
      }
      if (attempt >= OPEN_BUSY_ATTEMPTS) {
        // A peer that never let go is this machine's state, not a defect: a
        // Sentry Log, not an issue. Only the last attempt's failure is news.
        if (error instanceof Error) markExpected(error, "environment");
        logger.error("db.init_failed", { dbPath, error, errorText: String(error) });
        throw error;
      }
      logger.info("db.open_busy_retry", {
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await new Promise<void>((resolve) => { setTimeout(resolve, OPEN_BUSY_RETRY_DELAY_MS); });
  }
}

async function openKvDbOnce(
  dbPath: string,
  logger: Logger,
  options: OpenKvDbOptions,
): Promise<AdeDb> {
  const extensionPath = resolveCrsqliteExtensionPath();
  const hasCrsqlite = extensionPath != null;
  const desiredSiteId = ensureLocalSiteIdFile(dbPath);
  const existedBeforeOpen = fs.existsSync(dbPath);
  let db = openRawDatabase(dbPath);
  let crsqliteLoaded = false;
  const loadCrsqliteIfAvailable = (): boolean => {
    if (crsqliteLoaded) return true;
    if (!extensionPath) return false;
    try {
      loadCrsqlite(db, extensionPath);
      crsqliteLoaded = isCrsqliteRuntimeUsable(db);
      if (!crsqliteLoaded) {
        logger.warn("db.crsqlite_unavailable", { dbPath, reason: "extension loaded but required functions are unavailable" });
      }
    } catch (error) {
      crsqliteLoaded = false;
      logger.warn("db.crsqlite_unavailable", {
        dbPath,
        reason: "extension failed to load",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return crsqliteLoaded;
  };
  const crrAwareDb = makeCrrAwareDb({
    getDb: () => db,
    isCrsqliteLoaded: () => crsqliteLoaded,
    logger,
  });
  const hadCrsqlMetadataBeforeOpen = hasCrsqlMetadataBeforeOpen(db);
  const appVersion = options.appVersion?.trim() || null;

  try {
    // Inside the try so a conversion error that is not a lock still closes the
    // handle and logs `db.init_failed`, exactly as it did from the open.
    await ensureWalJournalMode(db, logger);

    if (existedBeforeOpen && !hadCrsqlMetadataBeforeOpen) {
      writeMigrationBackupIfNeeded(dbPath);
    }
    // Before anything below can change the file: the copy a broken migration
    // is undone from (docs/plans/beta-track.md).
    if (existedBeforeOpen && appVersion) {
      await snapshotDatabaseBeforeVersionChange({ db, dbPath, appVersion, logger });
    }

    if (extensionPath && rawHasTable(db, "crsql_site_id")) {
      presetSiteIdBeforeCrsqliteLoad(db, desiredSiteId);
    }
    // Existing CRR tables install triggers that call cr-sqlite functions on
    // ordinary writes. Load the extension before any migrations or repair
    // updates can touch those tables in source-mode CLI and desktop startup.
    loadCrsqliteIfAvailable();
    const hadCrsqlMetadata = hasCrsqlMetadata(db);
    if (hadCrsqlMetadata && !crsqliteLoaded) {
      disableCrrTriggersForUnavailableRuntime(db, logger);
    }

    // Resolve interrupted table rebuilds BEFORE migrate(): a rebuild that
    // crashed between drop and rename left the data only in the staging
    // table, and migrate()'s `create table if not exists` would recreate the
    // original empty — turning a completable rename into an ambiguous state.
    const rebuildRecovery = recoverInterruptedTableRebuilds(db, logger);
    const ambiguousRebuildTables = new Set(rebuildRecovery.ambiguous);

    migrate(crrAwareDb, db);
    removeExcludedCrrMetadata(db, logger);
    // Tear down the legacy `unified_memories` schema (removed in #329) before
    // any retrofit pass runs — the FTS4 shadow tables cannot be dropped
    // individually and would crash the schema-rewrite loop further down.
    try {
      dropLegacyUnifiedMemoriesSchema(db, logger);
    } catch (error) {
      if (!isReadonlyDatabaseError(error)) throw error;
    }
    try {
      dropRetiredExecutionSchema(db, logger);
    } catch (error) {
      if (!isReadonlyDatabaseError(error)) throw error;
    }
    for (const drop of RETIRED_TABLE_DROPS) {
      try {
        dropRetiredSchema(db, drop, logger);
      } catch (error) {
        if (!isReadonlyDatabaseError(error)) throw error;
      }
    }

    // Clear any orphaned rebuild staging table before the retrofit passes issue
    // their bare `CREATE TABLE __ade_crr_repair_<name>`. A surviving orphan
    // (pre-fix build or killed rebuild) otherwise throws "table already exists"
    // and wedges the sync host in an infinite repair loop. Self-contained and
    // never throws out.
    sweepOrphanedRepairStagingTables(db, ambiguousRebuildTables, logger);

    let retrofittedLegacyPrimaryKeySchema = false;
    try {
      retrofittedLegacyPrimaryKeySchema = retrofitLegacyPrimaryKeyNotNullSchema(db, ambiguousRebuildTables, logger);
    } catch (error) {
      if (!isReadonlyDatabaseError(error)) throw error;
    }
    if (retrofittedLegacyPrimaryKeySchema) {
      closeDatabase(db);
      db = openRawDatabase(dbPath);
      await ensureWalJournalMode(db, logger);
      crsqliteLoaded = false;
      loadCrsqliteIfAvailable();
      if (hasCrsqlMetadata(db) && !crsqliteLoaded) {
        disableCrrTriggersForUnavailableRuntime(db, logger);
      }
      migrate(crrAwareDb, db);
      removeExcludedCrrMetadata(db, logger);
    }

    let retrofittedForeignKeySchema = false;
    try {
      retrofittedForeignKeySchema = retrofitForeignKeyCascadeActions(db, crsqliteLoaded, ambiguousRebuildTables);
    } catch (error) {
      if (!isReadonlyDatabaseError(error)) throw error;
    }
    if (retrofittedForeignKeySchema) {
      closeDatabase(db);
      db = openRawDatabase(dbPath);
      await ensureWalJournalMode(db, logger);
      crsqliteLoaded = false;
      loadCrsqliteIfAvailable();
      if (hasCrsqlMetadata(db) && !crsqliteLoaded) {
        disableCrrTriggersForUnavailableRuntime(db, logger);
      }
      migrate(crrAwareDb, db);
      removeExcludedCrrMetadata(db, logger);
    }

    removeLegacyQueueStorage(db, logger);
    retireLaneStacking(db);

    if (crsqliteLoaded) {
      loadCrsqliteIfAvailable();
      await ensureCrrTablesYielding(db, logger);
      forceSiteId(db, desiredSiteId);
      replayDeferredColumnChanges(db, logger);

      if (readCurrentSiteId(db) !== desiredSiteId) {
        closeDatabase(db);
        db = openRawDatabase(dbPath);
        await ensureWalJournalMode(db, logger);
        crsqliteLoaded = false;
        loadCrsqliteIfAvailable();
        if (hasCrsqlMetadata(db) && !crsqliteLoaded) {
          disableCrrTriggersForUnavailableRuntime(db, logger);
        }
        if (crsqliteLoaded) {
          forceSiteId(db, desiredSiteId);
        }
      }
    } else {
      logger.warn("db.crsqlite_unavailable", {
        dbPath,
        reason: hasCrsqlite ? "extension not usable for this runtime" : "extension not found for this platform",
      });
    }
  } catch (err) {
    try {
      closeDatabase(db);
    } catch {
      // best effort cleanup
    }
    // `openKvDb` runs a busy open again, and reports the last one itself.
    if (isSqliteBusyOrLockedError(err)) throw err;
    // A drive that stopped answering is this machine's state, not a defect: a
    // Sentry Log, not an issue.
    if (isSqliteIoError(err) && err instanceof Error) markExpected(err, "environment");
    // The Error itself, so `logBridge` lifts it into the Sentry event and the
    // issue groups by the real failure; `errorText` keeps the sentence on disk,
    // which `JSON.stringify` writes an Error without.
    logger.error("db.init_failed", { dbPath, error: err, errorText: String(err) });
    throw err;
  }
  if (appVersion) {
    const record = writeDbCompatRecord(dbPath, appVersion, logger);
    // A day after this version first opened the file cleanly, its update
    // copy goes. Reads nothing until then; never throws.
    if (record) clearProvenDatabaseCopies(dbPath, record, logger);
  }

  const getString = (key: string): string | null => {
    const row = getRow<{ value: string }>(db, "select value from kv where key = ? limit 1", [key]);
    return row?.value ?? null;
  };

  const setString = (key: string, value: string) => {
    runStatement(db, "insert into kv(key, value) values (?, ?) on conflict(key) do update set value = excluded.value", [key, value]);
  };

  const run = crrAwareDb.run;
  const runChanged = crrAwareDb.runChanged;
  const all = crrAwareDb.all;
  const get = crrAwareDb.get;

  const unsupportedMaintenanceResult = (): DbMaintenanceResult => ({
    itemsAffected: 0,
    bytesReclaimed: 0,
    skippedReason: "unsupported",
  });

  const runMaintenanceSafely = (
    action: keyof DbMaintenanceApi,
    operation: () => DbMaintenanceResult,
  ): DbMaintenanceResult => {
    try {
      return operation();
    } catch (error) {
      if (isCodedError(error, "db_path_changed")) throw error;
      logger.warn("db.maintenance_failed", {
        action,
        error: error instanceof Error ? error.message : String(error),
      });
      return unsupportedMaintenanceResult();
    }
  };

  /**
   * Log and rethrow, so the storage doctor records a real failure.
   *
   * Deliberately unlike the synchronous `runMaintenanceSafely` above, which
   * swallows into an `unsupported` result. "Unsupported" means "this handle
   * does not implement the step" — reporting a locked database or a malformed
   * table that way makes the maintenance journal, the analytics event, and the
   * Settings run summary all show a tidy completed sweep. `runStep` already
   * catches and records `error` per action, so rethrowing is what surfaces it,
   * and a failing step still does not abort the rest of the run.
   *
   * Rows deleted before the throw stay deleted; the next sweep continues from
   * there. That is why a partial multi-table prune is safe to report as failed
   * rather than as a partial success nobody looks at.
   */
  const runMaintenanceSafelyAsync = async (
    action: keyof DbMaintenanceApi,
    operation: () => Promise<DbMaintenanceResult>,
  ): Promise<DbMaintenanceResult> => {
    try {
      return await operation();
    } catch (error) {
      if (isCodedError(error, "db_path_changed")) throw error;
      logger.warn("db.maintenance_failed", {
        action,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };

  const vacuumIfFragmented = (threshold: number): DbMaintenanceResult => {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      throw new Error(`Invalid fragmentation threshold: ${String(threshold)}`);
    }

    const beforeBytes = sqliteFootprintBytes(dbPath);
    const pageCount = Number(getRow<{ page_count: number }>(db, "pragma page_count")?.page_count ?? 0);
    const freePagesBefore = Number(getRow<{ freelist_count: number }>(db, "pragma freelist_count")?.freelist_count ?? 0);
    const fragmentation = pageCount > 0 ? freePagesBefore / pageCount : 0;
    const autoVacuum = Number(getRow<{ auto_vacuum: number }>(db, "pragma auto_vacuum")?.auto_vacuum ?? 0);
    const AUTO_VACUUM_INCREMENTAL = 2;
    // Bounded per-call incremental budget: at most 25 chunks * 2,000 pages =
    // 50k pages reclaimed without ever running a blocking full VACUUM again.
    const INCREMENTAL_VACUUM_CHUNK_PAGES = 2_000;
    const INCREMENTAL_VACUUM_MAX_ITERATIONS = 25;
    let itemsAffected = 0;
    let skippedReason: DbMaintenanceResult["skippedReason"] = null;
    let mode: "full" | "incremental" | "none" = "none";

    const readFreePages = (): number =>
      Number(getRow<{ freelist_count: number }>(db, "pragma freelist_count")?.freelist_count ?? 0);
    const readFragmentation = (freePages: number): number => {
      const pages = Number(getRow<{ page_count: number }>(db, "pragma page_count")?.page_count ?? 0);
      return pages > 0 ? freePages / pages : 0;
    };

    if (autoVacuum === AUTO_VACUUM_INCREMENTAL) {
      // Incremental auto-vacuum is already active: never run a blocking full
      // VACUUM again. Reclaim the freelist in bounded chunks until it drops
      // below the threshold fraction or the per-call budget is exhausted.
      if (freePagesBefore > 0) {
        mode = "incremental";
        let freeNow = freePagesBefore;
        for (let iteration = 0; iteration < INCREMENTAL_VACUUM_MAX_ITERATIONS && freeNow > 0; iteration += 1) {
          db.exec(`PRAGMA incremental_vacuum(${INCREMENTAL_VACUUM_CHUNK_PAGES})`);
          freeNow = readFreePages();
          if (readFragmentation(freeNow) < threshold) break;
        }
        itemsAffected = Math.max(0, freePagesBefore - freeNow);
      } else {
        skippedReason = "below_threshold";
      }
    } else if (pageCount > 0 && fragmentation >= threshold) {
      // Not yet incremental: a one-time full VACUUM rebuilds the file and, via
      // the preceding pragma, activates incremental auto-vacuum so every later
      // sweep uses the bounded path above instead of another full VACUUM.
      db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      db.exec("VACUUM");
      itemsAffected = freePagesBefore;
      mode = "full";
    } else {
      skippedReason = "below_threshold";
    }

    getRow(db, "pragma wal_checkpoint(TRUNCATE)");
    const afterBytes = sqliteFootprintBytes(dbPath);
    const bytesReclaimed = Math.max(0, beforeBytes - afterBytes);
    logger.info("db.maintenance_vacuum", {
      mode,
      fragmentation,
      threshold,
      freePagesBefore,
      itemsAffected,
      bytesReclaimed,
    });
    return { itemsAffected, bytesReclaimed, skippedReason };
  };

  const maintenance: DbMaintenanceApi = {
    pruneIngressEvents: () => runMaintenanceSafely("pruneIngressEvents", () => {
      if (!rawHasTable(db, "automation_ingress_events")) return unsupportedMaintenanceResult();
      const cutoff = new Date(Date.now() - INGRESS_EVENT_RETENTION_MS).toISOString();
      let itemsAffected = runStatement(
        db,
        "delete from automation_ingress_events where received_at < ?",
        [cutoff],
      ).changes;
      const projects = allRows<{ project_id: string }>(
        db,
        "select distinct project_id from automation_ingress_events",
      );
      for (const project of projects) {
        // Active cap (newest non-dispatched rows) + hard cap (TOTAL rows), in the
        // shared helper so this maintenance mirror and the automation ingress
        // writer can't drift.
        itemsAffected += pruneIngressEventRowsForProject(
          (sql, params) => runStatement(db, sql, params).changes,
          project.project_id,
        );
      }
      return { itemsAffected, bytesReclaimed: 0, skippedReason: null };
    }),
    prunePrSnapshots: () => runMaintenanceSafely("prunePrSnapshots", () => {
      if (!rawHasTable(db, "pull_request_snapshots")) return unsupportedMaintenanceResult();
      const cutoff = new Date(
        Date.now() - PR_SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
      ).toISOString();
      const itemsAffected = runStatement(
        db,
        "delete from pull_request_snapshots where updated_at < ?",
        [cutoff],
      ).changes;
      return { itemsAffected, bytesReclaimed: 0, skippedReason: null };
    }),
    pruneEventLogs: () => runMaintenanceSafelyAsync("pruneEventLogs", async () => {
      const cutoff = new Date(
        Date.now() - EVENT_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
      ).toISOString();
      let itemsAffected = 0;
      let supported = false;
      for (const [table, column] of RETAINED_EVENT_LOG_TABLES) {
        if (!rawHasTable(db, table)) continue;
        supported = true;
        itemsAffected += await pruneRowsInBatches({
          table,
          // Compare only against values that are actually ISO-shaped dates.
          // A `text`-affinity column stores an epoch number as its digits, and
          // '1767225600000' < '2026-...' is true as a string — so a numeric
          // timestamp would be born expired. CRR repair also appends
          // `default ''` to NOT NULL text columns, and '' sorts before every
          // cutoff. Neither should be read as "older than the cutoff".
          where: `${column} like '____-__-__%' and ${column} < ?`,
          params: [cutoff],
          deleteRows: (sql, params) => runStatement(db, sql, params as string[]).changes,
        });
      }
      if (!supported) return unsupportedMaintenanceResult();
      return { itemsAffected, bytesReclaimed: 0, skippedReason: null };
    }),
    compactCrsqlTombstones: () => runMaintenanceSafely("compactCrsqlTombstones", () => {
      const hasSyncPeers = options.hasSyncPeers ?? (() => true);
      if (hasSyncPeers()) {
        return { itemsAffected: 0, bytesReclaimed: 0, skippedReason: "has_peers" };
      }
      if (
        !crsqliteLoaded
        || !rawHasTable(db, "operations")
        || !rawHasTable(db, "operations__crsql_pks")
        || !rawHasTable(db, "operations__crsql_clock")
      ) {
        return unsupportedMaintenanceResult();
      }

      const shadowRowsBefore = Number(getRow<{ count: number }>(
        db,
        `select
           (select count(*) from operations__crsql_pks)
           + (select count(*) from operations__crsql_clock) as count`,
      )?.count ?? 0);
      rebuildCrrTableWithBackfill(db, "operations");
      const shadowRowsAfter = Number(getRow<{ count: number }>(
        db,
        `select
           (select count(*) from operations__crsql_pks)
           + (select count(*) from operations__crsql_clock) as count`,
      )?.count ?? 0);
      const vacuumResult = vacuumIfFragmented(0);
      const itemsAffected = Math.max(0, shadowRowsBefore - shadowRowsAfter);
      logger.info("db.maintenance_crsql_compacted", {
        tableName: "operations",
        shadowRowsBefore,
        shadowRowsAfter,
        bytesReclaimed: vacuumResult.bytesReclaimed,
      });
      return {
        itemsAffected,
        bytesReclaimed: vacuumResult.bytesReclaimed,
        skippedReason: null,
      };
    }),
    vacuumIfFragmented: (threshold) => runMaintenanceSafely(
      "vacuumIfFragmented",
      () => vacuumIfFragmented(threshold),
    ),
  };

  // Registered by the session layer once the settle chokepoint exists.
  let remoteSettleTupleHandler: ((changes: RemoteSettleTupleChange[]) => void) | null = null;
  /** Columns a newer peer sent that this build lacks; each is logged once per process. */
  const deferredUnknownSyncColumns = new Set<string>();
  // The export helper: a second connection, with cr-sqlite loaded, in a worker
  // thread. Started on first use (after this open has settled the site id, which
  // cr-sqlite reads when it loads) and closed with the database.
  let exportHelper: ExportHelper | null = null;
  let exportHelperDisabled = false;
  const startExportHelper = (): ExportHelper | null => {
    try {
      exportHelper = createExportHelper(dbPath, extensionPath!, DEFAULT_BUSY_TIMEOUT_MS, logger);
      return exportHelper;
    } catch (error) {
      exportHelperDisabled = true;
      logger.warn("db.export_helper_failed", {
        error: error instanceof Error ? error.message : String(error),
        fallback: "main_connection",
      });
      return null;
    }
  };
  const stopExportHelper = (waitForRelease: boolean): void => {
    const helper = exportHelper;
    exportHelper = null;
    helper?.close(waitForRelease);
  };

  const sync: AdeDbSyncApi = {
    isAvailable: () => crsqliteLoaded,
    getSiteId: () => desiredSiteId,
    getDbVersion: () => {
      if (!crsqliteLoaded) return 0;
      const row = get<{ db_version: number }>("select crsql_db_version() as db_version");
      return Number(row?.db_version ?? 0);
    },
    exportChangesSince: (version: number, options?: ExportChangesOptions) => {
      if (!crsqliteLoaded) return [];
      const plan = exportChangesPlan(version, options, desiredSiteId);
      let openedSnapshotTxn = false;
      try {
        let step = plan.next();
        while (!step.done) {
          const query = step.value;
          if (query === EXPORT_PLAN_BEGIN_SNAPSHOT) {
            try {
              runStatement(db, "BEGIN");
              openedSnapshotTxn = true;
            } catch {
              // Already inside a caller-managed transaction — its snapshot works too.
            }
            step = plan.next([]);
          } else {
            step = plan.next(allRows<ExportedChangeRow>(db, query.sql, query.params));
          }
        }
        return mapExportedChangeRows(step.value);
      } finally {
        if (openedSnapshotTxn) {
          try {
            runStatement(db, "COMMIT");
          } catch {
            try { runStatement(db, "ROLLBACK"); } catch {}
          }
        }
      }
    },
    exportChangesSinceOffThread: async (version: number, options?: ExportChangesOptions) => {
      if (!crsqliteLoaded) return [];
      const helper = exportHelper ?? (exportHelperDisabled || !extensionPath ? null : startExportHelper());
      if (!helper) return sync.exportChangesSince(version, options);
      try {
        return mapExportedChangeRows(await helper.run(exportChangesPlan(version, options, desiredSiteId)));
      } catch (error) {
        if (isCodedError(error, CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE)) throw error;
        // The helper is an optimisation: any failure of its own is logged once
        // and every later export runs on this connection, as before.
        logger.warn("db.export_helper_failed", {
          error: error instanceof Error ? error.message : String(error),
          fallback: "main_connection",
        });
        exportHelperDisabled = true;
        stopExportHelper(false);
        return sync.exportChangesSince(version, options);
      }
    },
    setRemoteSettleTupleHandler: (handler: ((changes: RemoteSettleTupleChange[]) => void) | null) => {
      remoteSettleTupleHandler = handler;
    },
    applyChanges: (changes: CrsqlChangeRow[]) => {
      if (!crsqliteLoaded) return { appliedCount: 0, dbVersion: 0, touchedTables: [], rebuiltFts: false };
      let appliedCount = 0;
      const touchedTables = new Set<string>();
      // Settle-tuple writes APPLY normally and are then reported to the
      // session layer, which re-asserts them through the settle chokepoint.
      //
      // An earlier version held them out of `crsql_changes` and rebuilt the
      // intent afterwards. That is wrong, and measurably so: cr-sqlite merges
      // last-writer-wins on a per-column `col_version`, and a column that never
      // enters `crsql_changes` never raises the local counter. The host then
      // stays behind the peer forever, so its NEXT genuine decision — a user
      // unsettle, a keep-active pin — carries a lower version and is rejected
      // by every peer. Two hosts disagree permanently, which is far worse than
      // the bypass being fixed. Let CRR converge the values; the chokepoint's
      // job here is the lifecycle revision, which is what makes an in-flight
      // settle notice and abort.
      const candidateSettleTuple: RemoteSettleTupleChange[] = [];
      const settleTupleBefore = new Map<string, string | null>();
      // One `pragma table_info` per table per batch, not per change.
      const hasIncomingColumn = createTableColumnLookup(db);
      runStatement(db, "BEGIN IMMEDIATE");
      try {
        for (const rawChange of changes) {
          if (!rawHasTable(db, rawChange.table)) {
            if (isRetiredIncomingSyncTable(rawChange.table)) continue;
            throw new Error(`unknown_sync_table:${rawChange.table}`);
          }
          // A local-only table still exists as a plain table here, so the check
          // above passes — but cr-sqlite has no schema record for it and
          // `insert into crsql_changes` throws "could not find the schema
          // information". That rolls back the whole BEGIN IMMEDIATE, and a
          // batch is ordered by db_version, so one usage row would take a
          // peer's chats, lanes, and commits down with it. The peer then
          // re-exports the same poisoned range forever, because its outbound
          // cursor only advances on an ok ack.
          //
          // Reachable whenever a table is moved local-only while a paired peer
          // is still on a build that replicates it — i.e. during every rollout.
          if (LOCAL_ONLY_CRR_EXCLUDED_TABLES.has(rawChange.table)) continue;
          // A column this build does not have (a newer peer added it) is
          // kept aside, not applied. cr-sqlite rejects the insert with "SQL
          // logic error", which rolls back the whole batch; the peer's outbound
          // cursor only advances on an ok ack, so every later batch replays
          // the same poison and ALL sync with that peer stops until this
          // machine updates. Deferring keeps every other change flowing, and
          // the kept change is applied on the first open of a build that has
          // the column (`replayDeferredColumnChanges`). cr-sqlite syncs per
          // column, so without that a value written once (at creation) would
          // never arrive. `-1` is cr-sqlite's row sentinel (create/delete),
          // never a real column.
          if (rawChange.cid !== "-1" && !hasIncomingColumn(rawChange.table, rawChange.cid)) {
            deferColumnChange(db, rawChange);
            const key = `${rawChange.table}.${rawChange.cid}`;
            if (!deferredUnknownSyncColumns.has(key)) {
              deferredUnknownSyncColumns.add(key);
              logger.warn("sync.unknown_column_deferred", { table: rawChange.table, column: rawChange.cid });
            }
            continue;
          }
          // Decoded before the apply, reported only after it: an undecodable
          // key still applies, it is simply not reconciled.
          let settleTupleChange: RemoteSettleTupleChange | null = null;
          if (remoteSettleTupleHandler && isSettleTupleChange(rawChange)) {
            const sessionId = decodeSingleTextCrsqlPrimaryKey(rawChange.pk);
            if (sessionId) {
              settleTupleChange = { sessionId, column: rawChange.cid };
              const key = settleTupleKey(settleTupleChange);
              if (!settleTupleBefore.has(key)) {
                settleTupleBefore.set(key, readSettleTupleColumn(db, sessionId, rawChange.cid));
              }
            }
          }
          appliedCount += applyCrsqlChange(db, rawChange);
          touchedTables.add(rawChange.table);
          // `insert or ignore` silently drops a change whose col_version does
          // not beat the local clock, which is exactly what a re-delivered
          // batch looks like. Reporting one of those would bump the revision
          // and abandon an in-flight settle over a duplicate packet.
          if (settleTupleChange) candidateSettleTuple.push(settleTupleChange);
        }
        if (purgeRetiredTerminalSessions(db) > 0) {
          touchedTables.add("terminal_sessions");
        }
        runStatement(db, "commit");
      } catch (err) {
        runStatement(db, "rollback");
        throw err;
      }

      // AFTER the commit on purpose: the handler writes, and re-entering a
      // write inside this `BEGIN IMMEDIATE` would risk rolling back a peer's
      // whole batch over one session row. The values already landed, so a
      // failure here costs the revision bump, not the peer's decision.
      // Only report a column whose VALUE actually moved.
      //
      // `sqlite3_changes` cannot answer this: `crsql_changes` is a virtual
      // table, so SQLite counts the xUpdate call whether or not cr-sqlite
      // discarded the row as a losing merge — `insert or ignore` never engages.
      // Measured: re-applying an identical changeset still reports 1 change.
      // Without a value comparison a re-delivered batch (the peer's outbound
      // cursor only advances on an ok ack, so a dropped ack re-sends the same
      // range) would bump the revision AND trip the abort, killing a user's
      // in-flight settle over a duplicate packet carrying nothing new.
      const remoteSettleTuple = candidateSettleTuple.filter((candidate) => {
        const after = readSettleTupleColumn(db, candidate.sessionId, candidate.column);
        return after !== (settleTupleBefore.get(settleTupleKey(candidate)) ?? null);
      });
      if (remoteSettleTuple.length && remoteSettleTupleHandler) {
        try {
          remoteSettleTupleHandler(remoteSettleTuple);
        } catch (error) {
          logger.warn("sync.settle_tuple_reconcile_failed", {
            count: remoteSettleTuple.length,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      return {
        appliedCount,
        dbVersion: sync.getDbVersion(),
        touchedTables: Array.from(touchedTables).sort(),
        rebuiltFts: false,
      };
    },
    discardUnpublishedChangesForTables: (tableNames: string[]) => {
      const normalizedTableNames = Array.from(new Set(tableNames.map((tableName) => tableName.trim()).filter(Boolean)));
      if (!crsqliteLoaded || normalizedTableNames.length === 0) return;
      runStatement(db, "BEGIN IMMEDIATE");
      try {
        const throughDbVersion = sync.getDbVersion();
        const createdAt = new Date().toISOString();
        for (const tableName of normalizedTableNames) {
          runStatement(
            db,
            `insert into ${LOCAL_CRR_CHANGE_SUPPRESSIONS_TABLE}(table_name, site_id, through_db_version, created_at)
             values (?, ?, ?, ?)
             on conflict(table_name, site_id) do update set
               through_db_version = max(${LOCAL_CRR_CHANGE_SUPPRESSIONS_TABLE}.through_db_version, excluded.through_db_version),
               created_at = excluded.created_at`,
            [tableName, desiredSiteId, throughDbVersion, createdAt]
          );
        }
        runStatement(db, "commit");
      } catch (err) {
        runStatement(db, "rollback");
        throw err;
      }
    },
  };

  // Open databases, for the brain's write-ahead-log sampling (`dbActivity.ts`).
  noteDbOpened(dbPath);
  let closed = false;
  return {
    getJson: <T,>(key: string): T | null => {
      const raw = getString(key);
      if (raw == null) return null;
      return safeJsonParse<T | null>(raw, null);
    },
    setJson: (key: string, value: unknown) => {
      setString(key, JSON.stringify(value));
    },
    run,
    runChanged,
    all,
    get,
    sync,
    maintenance,
    flushNow: () => {
      getRow(db, "pragma wal_checkpoint(TRUNCATE)");
    },
    releaseMemory: () => {
      if (closed) return;
      // Each statement is finalized when the garbage collector frees it.
      statementCaches.get(db)?.clear();
      try {
        db.exec("PRAGMA shrink_memory");
      } catch {
        // Memory only: a busy or closing connection keeps its cache.
      }
      const helper = exportHelper;
      exportHelper = null;
      void helper?.retire().catch(() => undefined);
    },
    close: () => {
      if (!closed) {
        closed = true;
        noteDbClosed(dbPath);
      }
      stopExportHelper(true);
      closeDatabase(db);
    },
  };
}
