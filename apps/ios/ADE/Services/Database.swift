import Foundation
import SQLite3
import os

private let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
private let localDeleteColumnId = "-1"
private let legacyDeleteColumnId = "__ade_deleted"

extension Notification.Name {
  static let adeDatabaseDidChange = Notification.Name("ADE.DatabaseDidChange")
}

enum ADEDatabaseChangeNotification {
  static let touchedTablesUserInfoKey = "touchedTables"
  /// Lane ids whose local `lane_detail_snapshots` cache row changed, when known.
  /// Only the phone-local detail write path can attribute a change to a lane, so
  /// this lets subscribers invalidate a single lane detail instead of all.
  static let laneDetailIdsUserInfoKey = "laneDetailIds"
}

final class DatabaseService {
  private struct SyncColumnInfo {
    let name: String
    let declaredType: String
    let notNull: Bool
    let defaultValue: String?
    let pkIndex: Int
  }

  private struct SyncTableInfo {
    let name: String
    let columns: [SyncColumnInfo]

    var primaryKeyColumn: String? {
      primaryKeyColumns.first
    }

    var primaryKeyColumns: [String] {
      columns.filter { $0.pkIndex > 0 }.sorted { $0.pkIndex < $1.pkIndex }.map(\.name)
    }
  }

  private struct AlterTableAddColumnTarget {
    let tableName: String
    let columnName: String
  }

  private struct LaneRow {
    let id: String
    let projectId: String?
    let name: String
    let description: String?
    let laneType: String
    let baseRef: String
    let branchRef: String
    let worktreePath: String
    let attachedRootPath: String?
    let isEditProtected: Bool
    let color: String?
    let icon: LaneIcon?
    let emoji: String?
    let tags: [String]
    let folder: String?
    let createdAt: String
    let archivedAt: String?
    let dirty: Bool
    let ahead: Int
    let behind: Int
    let remoteBehind: Int
    let rebaseInProgress: Bool
    /// `lanes.created_by_json`; nil for unknown.
    let createdBy: LaneCreator?
  }

  private struct SessionRow {
    let id: String
    let laneId: String
    let laneName: String
    let ptyId: String?
    let tracked: Bool
    let pinned: Bool
    let manuallyNamed: Bool
    let goal: String?
    let toolType: String?
    let title: String
    let status: String
    let startedAt: String
    let endedAt: String?
    let exitCode: Int?
    let transcriptPath: String
    let headShaStart: String?
    let headShaEnd: String?
    let lastOutputPreview: String?
    let summary: String?
    let runtimeState: String
    let resumeCommand: String?
    let resumeMetadata: TerminalResumeMetadata?
    /// The column's lineage on its own: the brain stores lineage alone for a
    /// CLI with no resume record (a Devin CLI), which `resumeMetadata` cannot read.
    let spawnLineage: TerminalSpawnLineage?
    let chatIdleSinceAt: String?
    let chatSessionId: String?
    let pendingInputItemId: String?
    let archivedAt: String?
    let settledAt: String?
    let statusNote: String?
    let attentionRequestedAt: String?
    let attentionMessage: String?
    let attentionSource: String?
    let lastTurnFailedAt: String?
    let settleOverride: String?
    let settleSource: String?
    let snoozedUntil: String?
    let snoozedAt: String?
    let wokeAt: String?
    let wokeReason: String?
    let activityStatus: SessionActivityReport?
    let activityStatusChangedAt: String?
    let lastActivityAt: String?
  }

  private struct ComputerUseArtifactRow {
    let id: String
    let artifactKind: String
    let backendStyle: String
    let backendName: String
    let sourceToolName: String?
    let originalType: String?
    let title: String
    let description: String?
    let uri: String
    let storageKind: String
    let mimeType: String?
    let metadataJson: String?
    let laneId: String?
    let createdAt: String
    let ownerKind: String
    let ownerId: String
    let relation: String
  }

  private struct LaneListSnapshotRow {
    let laneId: String
    let snapshotJson: String
    let updatedAt: String
  }

  private struct LaneDetailSnapshotRow {
    let laneId: String
    let detailJson: String
    let updatedAt: String
  }

  private struct PullRequestSnapshotRow {
    let detailJson: String?
    let statusJson: String?
    let checksJson: String?
    let reviewsJson: String?
    let commentsJson: String?
    let filesJson: String?
    let commitsJson: String?
  }

  private struct PullRequestListItemRow {
    let id: String
    let laneId: String
    let laneName: String?
    let projectId: String
    let repoOwner: String
    let repoName: String
    let githubPrNumber: Int
    let githubUrl: String
    let title: String
    let state: String
    let baseBranch: String
    let headBranch: String
    let checksStatus: String
    let reviewStatus: String
    let additions: Int
    let deletions: Int
    let lastSyncedAt: String?
    let createdAt: String
    let updatedAt: String
    let groupId: String?
    let groupType: String?
    let groupName: String?
    let groupPosition: Int?
    let groupCount: Int
    let workflowDisplayState: String?
    let cleanupState: String?
    let linkedWorkflowGroupId: String?
  }

  // Serializes ALL public DatabaseService access (one raw SQLite connection,
  // FULLMUTEX) so the off-main SyncService apply Task and every @MainActor
  // read/write are mutually exclusive. Without this, concurrent BEGIN/commit on
  // the single connection throw "cannot start a transaction within a
  // transaction" and cross-rollback data, race shouldCaptureLocalChanges, and
  // collide on the non-atomic localDbVersion increment.
  //
  // CRITICAL: accessQueue.sync is NOT reentrant. Only the PUBLIC entry points
  // acquire the lock; private helpers (exec/execute/run/query and the
  // *Locked workers) run with the queue already held. The sqlite trigger
  // callbacks (ade_capture_local_changes/ade_next_db_version/ade_local_site_id)
  // run INSIDE sqlite3_step while the queue is held, so they touch the backing
  // vars directly and never call withLock.
  private let accessQueue = DispatchQueue(label: "com.ade.database", qos: .userInitiated)

  private func withLock<T>(_ body: () throws -> T) rethrows -> T {
    guard Thread.isMainThread, DatabaseService.mainThreadWaitReporter != nil else {
      return try accessQueue.sync(execute: body)
    }
    // Diagnostics: how long the main thread waited for the queue (a
    // background changeset apply holds it for a whole batch).
    let start = CFAbsoluteTimeGetCurrent()
    var waitedMs = 0.0
    let result = try accessQueue.sync { () throws -> T in
      waitedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000
      return try body()
    }
    if waitedMs > 8 {
      let caller = Thread.callStackSymbols.dropFirst(2).prefix(2).joined(separator: " | ")
      DatabaseService.mainThreadWaitReporter?(waitedMs, String(caller.prefix(300)))
    }
    return result
  }

  /// Set by scroll diagnostics; nil (the default) costs nothing.
  nonisolated(unsafe) static var mainThreadWaitReporter: ((Double, String) -> Void)?

  private var db: OpaquePointer?
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()
  private let fileManager: FileManager
  private let appURL: URL
  private let dbURL: URL
  private let siteIdURL: URL
  private let bootstrapSQLOverride: String?
  private var localDbVersion = 0 {
    didSet { publishedDbVersion.withLock { $0 = localDbVersion } }
  }
  /// `localDbVersion`, readable without the access queue. A changeset apply
  /// holds that queue for the whole batch, and the main actor reads the
  /// version on every relay tick and heartbeat: through the queue it waited
  /// for the apply (55-120 ms frames).
  private let publishedDbVersion = OSAllocatedUnfairLock(initialState: 0)
  /// Moves on each `resetReplica`, inside the access queue. A write whose
  /// rows came before an account change passes the epoch it read; the write
  /// is dropped inside the queue when the replica was reset in between, so
  /// the former account's rows cannot reach the new, empty replica.
  /// Readable without the access queue, like `publishedDbVersion`.
  private let replicaEpochState = OSAllocatedUnfairLock(initialState: 0)
  var replicaEpoch: Int { replicaEpochState.withLock { $0 } }
  private var cachedSiteIdHex = ""
  private var cachedSiteIdBlob = Data()
  private var shouldCaptureLocalChanges = true
  private var syncTableInfoCache: [String: SyncTableInfo] = [:]
  private var activeProjectIdOverride: String?
  private(set) var initializationError: NSError?

  var isReady: Bool {
    initializationError == nil && db != nil
  }

  init(baseURL: URL? = nil, bootstrapSQL: String? = nil, fileManager: FileManager = .default) {
    self.fileManager = fileManager
    let resolvedBaseURL = baseURL ?? fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    appURL = resolvedBaseURL.appendingPathComponent("ADE", isDirectory: true)
    dbURL = appURL.appendingPathComponent("ade.db")
    siteIdURL = appURL.appendingPathComponent("secrets", isDirectory: true).appendingPathComponent("sync-site-id")
    bootstrapSQLOverride = bootstrapSQL
    cachedSiteIdHex = localSiteId()
    cachedSiteIdBlob = Data(hex: cachedSiteIdHex) ?? Data()

    do {
      try fileManager.createDirectory(at: appURL, withIntermediateDirectories: true)
      try resetLegacyCacheDatabaseIfNeeded()
      try resetDisposableDatabaseIfNeeded(at: dbURL)
      try openConnection(at: dbURL)
      try migrateAndPrepare()
    } catch {
      close()
      initializationError = error as NSError
      return
    }
    // Off the caller's thread, but first in line on the access queue, so every
    // read after init sees the replayed values.
    accessQueue.async { [self] in
      let touchedTables = replayPendingColumnChangesLocked()
      if !touchedTables.isEmpty {
        notifyDidChange(touchedTables: touchedTables)
      }
    }
  }

  deinit {
    close()
  }

  func close() {
    withLock { closeLocked() }
  }

  private func closeLocked() {
    if let db {
      sqlite3_close(db)
      self.db = nil
    }
  }

  /// Deletes this phone's replica and opens an empty one under a new site id,
  /// as a fresh install does. Used when an account leaves the phone: every
  /// row its computers synced (sessions, chats, lanes, PRs, file caches) goes
  /// at once. A file delete writes no change rows, so nothing of it can sync
  /// back to a machine; a machine still paired by code sends its data again
  /// to the new site.
  func resetReplica() throws {
    try withLock {
      replicaEpochState.withLock { $0 &+= 1 }
      closeLocked()
      for suffix in ["", "-wal", "-shm"] {
        let url = URL(fileURLWithPath: dbURL.path + suffix)
        if fileManager.fileExists(atPath: url.path) {
          try fileManager.removeItem(at: url)
        }
      }
      if fileManager.fileExists(atPath: siteIdURL.path) {
        try fileManager.removeItem(at: siteIdURL)
      }
      syncTableInfoCache = [:]
      activeProjectIdOverride = nil
      shouldCaptureLocalChanges = true
      skippedUnknownSyncTables = []
      do {
        try openConnection(at: dbURL)
        try migrateAndPrepare()
        initializationError = nil
      } catch {
        closeLocked()
        initializationError = error as NSError
        throw error
      }
    }
    notifyDidChange()
  }

  func localSiteId() -> String {
    if let cached = try? String(contentsOf: siteIdURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
       cached.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil {
      return cached
    }
    let fresh = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) }).map { String(format: "%02x", $0) }.joined()
    try? fileManager.createDirectory(at: siteIdURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? fresh.write(to: siteIdURL, atomically: true, encoding: .utf8)
    return fresh
  }

  func currentDbVersion() -> Int {
    publishedDbVersion.withLock { $0 }
  }

  func exportChangesSince(version: Int) -> [CrsqlChangeRow] {
    withLock { exportChangesSinceLocked(version: version) }
  }

  /// Reads a bounded window of phone-authored changes without materializing
  /// the entire local backlog. Once `rowLimit` is reached, finish the current
  /// db_version transaction and stop before the next one so callers can safely
  /// advance a version cursor without splitting a logical CRDT write.
  func exportLocalChangesSince(version: Int, rowLimit: Int) -> [CrsqlChangeRow] {
    withLock {
      guard let db else { return [] }
      let sql = """
        select [table], pk, cid, val, col_version, db_version, site_id, cl, seq
          from crsql_changes
         where db_version > ? and site_id = ?
         order by db_version asc, cl asc, seq asc
      """
      var statement: OpaquePointer?
      guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK,
            let statement else { return [] }
      defer { sqlite3_finalize(statement) }
      sqlite3_bind_int64(statement, 1, sqlite3_int64(version))
      do {
        try bindHexBlob(cachedSiteIdHex, to: statement, index: 2)
      } catch {
        return []
      }

      let boundedRowLimit = max(1, rowLimit)
      var rows: [CrsqlChangeRow] = []
      while sqlite3_step(statement) == SQLITE_ROW {
        let dbVersion = Int(sqlite3_column_int64(statement, 5))
        if rows.count >= boundedRowLimit,
           let finalVersion = rows.last?.dbVersion,
           dbVersion != finalVersion {
          break
        }
        let table = stringValue(statement, index: 0) ?? ""
        let rawPk = scalarValue(statement, index: 1)
        let change = CrsqlChangeRow(
          table: table,
          pk: encodeOutgoingCrsqlPrimaryKey(table: table, pk: rawPk),
          cid: stringValue(statement, index: 2) ?? "",
          val: scalarValue(statement, index: 3),
          colVersion: Int(sqlite3_column_int64(statement, 4)),
          dbVersion: dbVersion,
          siteId: blobHexValue(statement, index: 6) ?? "",
          cl: Int(sqlite3_column_int64(statement, 7)),
          seq: Int(sqlite3_column_int64(statement, 8)),
        )
        rows.append(change)
      }
      return rows
    }
  }

  private func exportChangesSinceLocked(version: Int) -> [CrsqlChangeRow] {
    guard let db else { return [] }
    let sql = """
      select [table], pk, cid, val, col_version, db_version, site_id, cl, seq
        from crsql_changes
       where db_version > ?
       order by db_version asc, cl asc, seq asc
    """
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else { return [] }
    defer { sqlite3_finalize(statement) }
    sqlite3_bind_int64(statement, 1, sqlite3_int64(version))

    var rows: [CrsqlChangeRow] = []
    while sqlite3_step(statement) == SQLITE_ROW {
      let table = stringValue(statement, index: 0) ?? ""
      let rawPk = scalarValue(statement, index: 1)
      let change = CrsqlChangeRow(
        table: table,
        pk: encodeOutgoingCrsqlPrimaryKey(table: table, pk: rawPk),
        cid: stringValue(statement, index: 2) ?? "",
        val: scalarValue(statement, index: 3),
        colVersion: Int(sqlite3_column_int64(statement, 4)),
        dbVersion: Int(sqlite3_column_int64(statement, 5)),
        siteId: blobHexValue(statement, index: 6) ?? "",
        cl: Int(sqlite3_column_int64(statement, 7)),
        seq: Int(sqlite3_column_int64(statement, 8)),
      )
      rows.append(change)
    }
    return rows
  }

  /// `replicaEpoch`: the epoch read when the batch was accepted. A batch of a
  /// connection from before a `resetReplica` throws `CancellationError`.
  func applyChanges(_ changes: [CrsqlChangeRow], replicaEpoch: Int? = nil) throws -> ApplyRemoteChangesResult {
    try withLock {
      try requireReplicaEpochLocked(replicaEpoch)
      return try applyChangesLocked(changes)
    }
  }

  private func requireReplicaEpochLocked(_ expected: Int?) throws {
    guard let expected, expected != replicaEpoch else { return }
    throw CancellationError()
  }

  private func applyChangesLocked(_ changes: [CrsqlChangeRow]) throws -> ApplyRemoteChangesResult {
    guard db != nil else {
      return ApplyRemoteChangesResult(appliedCount: 0, dbVersion: 0, touchedTables: [], rebuiltFts: false)
    }
    var appliedCount = 0
    var touchedTables = Set<String>()
    var acceptedChanges: [CrsqlChangeRow] = []
    let shouldRestoreForeignKeys = (queryInt64("pragma foreign_keys") ?? 0) != 0
    if shouldRestoreForeignKeys {
      try exec("pragma foreign_keys = off")
    }
    defer {
      if shouldRestoreForeignKeys {
        try? exec("pragma foreign_keys = on")
      }
    }
    try exec("begin")
    do {
      // A host change the log already holds is ignored by the unique index. A
      // host change that a newer write from the same site already superseded
      // is ignored too: `pruneSupersededSyncChanges` deletes such rows, and a
      // host can resend one (a retried batch), which must stay a no-op rather
      // than roll the row back to the older value.
      let sql = """
        insert or ignore into crsql_changes ([table], pk, cid, val, col_version, db_version, site_id, cl, seq)
        select ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
         where ?7 = ?10 or not \(Self.newerSameSiteChangeExists(
           table: "?1", pk: "?2", cid: "?3", colVersion: "?5", dbVersion: "?6",
           siteId: "?7", cl: "?8", seq: "?9", requireClockAdvance: true
         ))
      """
      for rawChange in changes {
        if shouldIgnoreIncomingSyncTable(rawChange.table) {
          continue
        }
        // A table this build doesn't know (a newer desktop added it) must NOT
        // fail the batch: a thrown error here nacks the whole changeset, the
        // host's cursor never advances past it, and every future batch
        // replays the same poison — freezing ALL sync for the device until an
        // app update ships. Skip the unknown table's rows and let the rest of
        // the data keep flowing; the table's data arrives after the phone
        // updates and re-pairs/backfills.
        if !hasTable(named: rawChange.table) {
          skippedUnknownSyncTables.insert(rawChange.table)
          continue
        }
        let change = normalizeIncomingChange(rawChange)
        let changed = try execute(sql) { statement in
          try bindText(change.table, to: statement, index: 1)
          try bindScalar(change.pk, to: statement, index: 2)
          try bindText(change.cid, to: statement, index: 3)
          try bindScalar(change.val, to: statement, index: 4)
          sqlite3_bind_int64(statement, 5, sqlite3_int64(change.colVersion))
          sqlite3_bind_int64(statement, 6, sqlite3_int64(change.dbVersion))
          try bindHexBlob(change.siteId, to: statement, index: 7)
          sqlite3_bind_int64(statement, 8, sqlite3_int64(change.cl))
          sqlite3_bind_int64(statement, 9, sqlite3_int64(change.seq))
          try bindHexBlob(cachedSiteIdHex, to: statement, index: 10)
        }
        appliedCount += changed
        if changed > 0 {
          acceptedChanges.append(change)
          touchedTables.insert(change.table)
          localDbVersion = max(localDbVersion, change.dbVersion)
        }
      }
      try applyAcceptedRemoteChanges(acceptedChanges)
      // A replicated lane carries the machine's project id. It can arrive
      // after hydration and undo the active id that hydration wrote.
      var candidateProjectIds = Set<String>()
      for change in acceptedChanges {
        if change.table == "projects", case .string(let projectId) = decodeCrsqlPk(change.pk) {
          candidateProjectIds.insert(projectId)
        } else if change.table == "lanes", change.cid == "project_id", case .string(let projectId) = change.val {
          candidateProjectIds.insert(projectId)
        }
      }
      if !candidateProjectIds.isEmpty, try reconcileLaneProjectScopeLocked(candidateProjectIds: candidateProjectIds) {
        touchedTables.insert("lanes")
      }
      if try purgeRetiredTerminalSessions() > 0 {
        touchedTables.insert("terminal_sessions")
      }
      try exec("commit")
    } catch {
      try? exec("rollback")
      throw error
    }

    let rebuiltFts = false

    if appliedCount > 0 {
      notifyDidChange(touchedTables: touchedTables)
    }

    return ApplyRemoteChangesResult(
      appliedCount: appliedCount,
      dbVersion: localDbVersion,
      touchedTables: touchedTables.sorted(),
      rebuiltFts: rebuiltFts,
    )
  }

  /// SQL that is true when the log holds a newer change from the same site for
  /// the same cell (`table`, `pk`, `cid`) as the candidate, whose columns or
  /// bound parameters are named by the arguments. "Newer" is the order every
  /// reader of the log uses: (db_version, cl, seq). With
  /// `requireClockAdvance`, the newer change must also carry a later CRDT
  /// clock, (cl, col_version), so a change merely numbered higher by another
  /// host's version space never counts. A null value supersedes only a delete
  /// marker: materialization reads "every stored value is null" as a deleted
  /// row, so older non-null values of a cell whose newest value is null stay.
  private static func newerSameSiteChangeExists(
    table: String,
    pk: String,
    cid: String,
    colVersion: String,
    dbVersion: String,
    siteId: String,
    cl: String,
    seq: String,
    requireClockAdvance: Bool
  ) -> String {
    let clockAdvance = requireClockAdvance
      ? "and (n.cl, n.col_version) > (\(cl), \(colVersion))"
      : ""
    return """
      exists (
        select 1
          from crsql_changes n
         where n.[table] = \(table)
           and n.pk = \(pk)
           and n.cid = \(cid)
           and n.site_id = \(siteId)
           and (n.db_version, n.cl, n.seq) > (\(dbVersion), \(cl), \(seq))
           \(clockAdvance)
           and (n.val is not null or n.cid in ('\(localDeleteColumnId)', '\(legacyDeleteColumnId)'))
      )
      """
  }

  /// Deletes change-log rows no reader can need again, scanning at most
  /// `scanLimit` rows after `afterRowId` in one transaction (ADE-IOS-1C: the
  /// log only ever grew).
  ///
  /// The log is read by: the outbound export (this phone's own rows above the
  /// acked cursor), row materialization and column replay (the newest change
  /// per cell and the newest delete), `readMaxDbVersion`, and the unique index
  /// that makes a host resend a no-op. A row is deleted only when a newer
  /// change from the same site exists for its cell, so the newest change per
  /// cell, the newest delete, and the max db_version all stay. On top of that:
  /// - this phone's row must be at or below `localAckedThroughDbVersion`, the
  ///   lowest cursor any host acknowledged, so an unsent change is never lost;
  /// - a host row must be behind the newer one's clock (cl, col_version). Its
  ///   host can never send it again as current state, and a stale resend is
  ///   rejected by the same check in `applyChangesLocked`.
  ///
  /// Returns the rows deleted and the rowid to continue from (0 once the
  /// scan reached the end of the log). `failed` is true when the window's
  /// delete was rolled back; `nextRowId` is then the window's own start, so a
  /// later run retries it.
  func pruneSupersededSyncChanges(
    localAckedThroughDbVersion: Int,
    afterRowId: Int64,
    scanLimit: Int
  ) -> (deletedCount: Int, nextRowId: Int64, failed: Bool) {
    withLock {
      guard db != nil, hasTable(named: "crsql_changes") else { return (0, 0, false) }
      let window = querySingle("""
        select count(*), coalesce(max(rowid), 0)
          from (select rowid from crsql_changes where rowid > ? order by rowid limit ?)
      """, bind: { statement in
        sqlite3_bind_int64(statement, 1, afterRowId)
        sqlite3_bind_int64(statement, 2, sqlite3_int64(max(1, scanLimit)))
      }) { statement in
        (count: Int(sqlite3_column_int64(statement, 0)), endRowId: sqlite3_column_int64(statement, 1))
      }
      guard let window, window.count > 0 else { return (0, 0, false) }

      let sameSiteNewer = { (requireClockAdvance: Bool) in
        Self.newerSameSiteChangeExists(
          table: "c.[table]", pk: "c.pk", cid: "c.cid", colVersion: "c.col_version",
          dbVersion: "c.db_version", siteId: "c.site_id", cl: "c.cl", seq: "c.seq",
          requireClockAdvance: requireClockAdvance
        )
      }
      let sql = """
        delete from crsql_changes
         where rowid in (
           select c.rowid
             from crsql_changes c
            where c.rowid > ?1 and c.rowid <= ?2
              and (
                (c.site_id = ?3 and c.db_version <= ?4 and \(sameSiteNewer(false)))
                or (c.site_id <> ?3 and \(sameSiteNewer(true)))
              )
         )
      """
      var deleted = 0
      do {
        try exec("begin")
        deleted = try execute(sql) { statement in
          sqlite3_bind_int64(statement, 1, afterRowId)
          sqlite3_bind_int64(statement, 2, window.endRowId)
          try bindHexBlob(cachedSiteIdHex, to: statement, index: 3)
          sqlite3_bind_int64(statement, 4, sqlite3_int64(max(0, localAckedThroughDbVersion)))
        }
        try exec("commit")
      } catch {
        try? exec("rollback")
        return (0, afterRowId, true)
      }
      let reachedEnd = window.count < max(1, scanLimit)
      return (deleted, reachedEnd ? 0 : window.endRowId, false)
    }
  }

  /// Deletes every change-log row authored by `siteIdHex`, in one transaction,
  /// for a host whose own history went backwards (its ade.db was recreated or
  /// restored from an older copy while its site id, kept outside the
  /// database, stayed the same). Those rows carry clocks and db_versions from
  /// the lost history, so the apply guard in `applyChangesLocked` would keep
  /// ignoring the host's new writes for every cell they cover. Materialized
  /// rows are kept: the host's full replay that follows overwrites them.
  /// The phone's own site is never cleared. Returns the rows deleted, or nil
  /// when the delete failed and was rolled back.
  func discardSyncChanges(fromSiteId siteIdHex: String) -> Int? {
    withLock {
      guard db != nil, hasTable(named: "crsql_changes") else { return 0 }
      let site = siteIdHex.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      guard !site.isEmpty, site != cachedSiteIdHex.lowercased() else { return 0 }
      do {
        try exec("begin")
        let deleted = try execute("delete from crsql_changes where site_id = ?") { statement in
          try bindHexBlob(site, to: statement, index: 1)
        }
        try exec("commit")
        return deleted
      } catch {
        try? exec("rollback")
        return nil
      }
    }
  }

  /// Move the WAL back into the database file and truncate it, as the chat
  /// log store does, after a prune freed pages.
  func checkpointWalTruncate() {
    withLock { try? exec("pragma wal_checkpoint(truncate)") }
  }

  func fetchLanes(includeArchived: Bool) -> [LaneSummary] {
    withLock { fetchLanesLocked(includeArchived: includeArchived) }
  }

  private func fetchLanesLocked(includeArchived: Bool) -> [LaneSummary] {
    let projectId = currentProjectIdLocked()
    if projectId == nil && projectCount() > 0 {
      return []
    }
    let projectPredicate = projectId == nil ? "" : "l.project_id = ? and"
    let sql = """
      select l.id, l.name, l.description, l.lane_type, l.base_ref, l.branch_ref, l.worktree_path,
             l.attached_root_path, l.is_edit_protected, l.color, l.icon, l.tags_json, l.folder,
             l.created_at, l.archived_at,
             coalesce(s.dirty, 0) as dirty,
             coalesce(s.ahead, 0) as ahead,
             coalesce(s.behind, 0) as behind,
             coalesce(s.remote_behind, -1) as remote_behind,
             coalesce(s.rebase_in_progress, 0) as rebase_in_progress,
             l.project_id,
             l.created_by_json
        from lanes l
        left join lane_state_snapshots s on s.lane_id = l.id
       where \(projectPredicate) (? = 1 or l.archived_at is null)
       order by l.created_at asc
    """
    let rows = query(sql, bind: { [self] statement in
      if let projectId {
        try self.bindText(projectId, to: statement, index: 1)
        sqlite3_bind_int(statement, 2, includeArchived ? 1 : 0)
      } else {
        sqlite3_bind_int(statement, 1, includeArchived ? 1 : 0)
      }
    }) { statement in
      LaneRow(
        id: stringValue(statement, index: 0) ?? "",
        projectId: stringValue(statement, index: 20),
        name: stringValue(statement, index: 1) ?? "",
        description: stringValue(statement, index: 2),
        laneType: stringValue(statement, index: 3) ?? "worktree",
        baseRef: stringValue(statement, index: 4) ?? "",
        branchRef: stringValue(statement, index: 5) ?? "",
        worktreePath: stringValue(statement, index: 6) ?? "",
        attachedRootPath: stringValue(statement, index: 7),
        isEditProtected: sqlite3_column_int(statement, 8) == 1,
        color: stringValue(statement, index: 9),
        icon: stringValue(statement, index: 10).flatMap(LaneIcon.init(rawValue:)),
        emoji: laneEmoji(fromStoredIcon: stringValue(statement, index: 10)),
        tags: decodeJson(stringValue(statement, index: 11), as: [String].self) ?? [],
        folder: stringValue(statement, index: 12),
        createdAt: stringValue(statement, index: 13) ?? "",
        archivedAt: stringValue(statement, index: 14),
        dirty: sqlite3_column_int(statement, 15) == 1,
        ahead: Int(sqlite3_column_int64(statement, 16)),
        behind: Int(sqlite3_column_int64(statement, 17)),
        remoteBehind: Int(sqlite3_column_int64(statement, 18)),
        rebaseInProgress: sqlite3_column_int(statement, 19) == 1,
        createdBy: decodeJson(stringValue(statement, index: 21), as: LaneCreator.self).flatMap { $0.isKnown ? $0 : nil }
      )
    }

    // Harden against duplicate ids arriving from sync merges: last writer wins.
    var rowOrder: [String] = []
    var rowsById: [String: LaneRow] = [:]
    for row in rows {
      if rowsById[row.id] == nil {
        rowOrder.append(row.id)
      }
      rowsById[row.id] = row
    }
    let dedupedRows = rowOrder.compactMap { rowsById[$0] }

    return dedupedRows
      .filter { includeArchived || $0.archivedAt == nil }
      .map { row in
        LaneSummary(
          id: row.id,
          projectId: row.projectId,
          name: row.name,
          description: row.description,
          laneType: row.laneType,
          baseRef: row.baseRef,
          branchRef: row.branchRef,
          worktreePath: row.worktreePath,
          attachedRootPath: row.attachedRootPath,
          isEditProtected: row.isEditProtected,
          status: LaneStatus(
            dirty: row.dirty,
            ahead: row.ahead,
            behind: row.behind,
            remoteBehind: row.remoteBehind,
            rebaseInProgress: row.rebaseInProgress
          ),
          color: row.color,
          icon: row.icon,
          emoji: row.emoji,
          tags: row.tags,
          folder: row.folder,
          createdAt: row.createdAt,
          archivedAt: row.archivedAt,
          createdBy: row.createdBy
        )
      }
  }

  func replaceLaneSnapshots(
    _ lanes: [LaneSummary],
    snapshots: [LaneListSnapshot]? = nil,
    expectedProjectId: String? = nil
  ) throws {
    try withLock {
      try replaceLaneSnapshotsLocked(
        lanes,
        snapshots: snapshots,
        expectedProjectId: expectedProjectId
      )
    }
  }

  private func replaceLaneSnapshotsLocked(
    _ lanes: [LaneSummary],
    snapshots: [LaneListSnapshot]? = nil,
    expectedProjectId: String? = nil
  ) throws {
    guard db != nil else { return }
    guard let projectId = currentProjectIdLocked() else {
      throw sqliteError(SyncHydrationMessaging.waitingForProjectData)
    }
    if let expectedProjectId, projectId != expectedProjectId {
      throw CancellationError()
    }

    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = true }

    let orderedLanes = lanes.sorted { $0.createdAt < $1.createdAt }
    let orderedLaneIds = Set(orderedLanes.map(\.id))
    let snapshotUpdatedAt = ISO8601DateFormatter().string(from: Date())
    let hydratedSnapshots = (snapshots ?? orderedLanes.map { lane in
      LaneListSnapshot(
        lane: lane,
        runtime: LaneRuntimeSummary(bucket: "none", runningCount: 0, awaitingInputCount: 0, endedCount: 0, sessionCount: 0),
        conflictStatus: nil,
        stateSnapshot: nil
      )
    }).filter { orderedLaneIds.contains($0.lane.id) }

    if laneSnapshotHydrationMatchesExisting(hydratedSnapshots) {
      return
    }

    try exec("begin")
    do {
      try exec("pragma defer_foreign_keys = on")
      _ = try execute("""
        delete from lane_state_snapshots
         where lane_id in (select id from lanes where project_id = ?)
      """) { statement in
        try bindText(projectId, to: statement, index: 1)
      }
      _ = try execute("""
        delete from lane_list_snapshots
         where lane_id in (select id from lanes where project_id = ?)
      """) { statement in
        try bindText(projectId, to: statement, index: 1)
      }
      if orderedLaneIds.isEmpty {
        _ = try execute("""
          update lanes
             set status = 'archived',
                 archived_at = coalesce(archived_at, ?)
           where project_id = ?
        """) { statement in
          try bindText(snapshotUpdatedAt, to: statement, index: 1)
          try bindText(projectId, to: statement, index: 2)
        }
      } else {
        try prepareTemporaryIdTable(named: "temp_hydrated_lane_ids", ids: orderedLaneIds.sorted())
        _ = try execute("""
          update lanes
             set status = 'archived',
                 archived_at = coalesce(archived_at, ?)
           where not exists (
             select 1
               from temp_hydrated_lane_ids hydrated
              where hydrated.id = lanes.id
           )
             and project_id = ?
        """) { statement in
          try bindText(snapshotUpdatedAt, to: statement, index: 1)
          try bindText(projectId, to: statement, index: 2)
        }
      }

      for lane in orderedLanes {
        _ = try execute("""
          insert into lanes (
            id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
            attached_root_path, is_edit_protected, color, icon, tags_json, folder,
            status, created_at, archived_at, created_by_json
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            -- A list from an older brain carries no creator; keep the one stored.
            created_by_json = coalesce(excluded.created_by_json, lanes.created_by_json),
            project_id = excluded.project_id,
            name = excluded.name,
            description = excluded.description,
            lane_type = excluded.lane_type,
            base_ref = excluded.base_ref,
            branch_ref = excluded.branch_ref,
            worktree_path = excluded.worktree_path,
            attached_root_path = excluded.attached_root_path,
            is_edit_protected = excluded.is_edit_protected,
            color = excluded.color,
            icon = excluded.icon,
            tags_json = excluded.tags_json,
            folder = excluded.folder,
            status = excluded.status,
            created_at = excluded.created_at,
            archived_at = excluded.archived_at
        """) { statement in
          try bindText(lane.id, to: statement, index: 1)
          try bindText(projectId, to: statement, index: 2)
          try bindText(lane.name, to: statement, index: 3)
          if let description = lane.description {
            try bindText(description, to: statement, index: 4)
          } else {
            sqlite3_bind_null(statement, 4)
          }
          try bindText(lane.laneType, to: statement, index: 5)
          try bindText(lane.baseRef, to: statement, index: 6)
          try bindText(lane.branchRef, to: statement, index: 7)
          try bindText(lane.worktreePath, to: statement, index: 8)
          if let attachedRootPath = lane.attachedRootPath {
            try bindText(attachedRootPath, to: statement, index: 9)
          } else {
            sqlite3_bind_null(statement, 9)
          }
          sqlite3_bind_int(statement, 10, lane.isEditProtected ? 1 : 0)
          if let color = lane.color {
            try bindText(color, to: statement, index: 11)
          } else {
            sqlite3_bind_null(statement, 11)
          }
          if let icon = lane.icon?.rawValue ?? lane.emoji {
            try bindText(icon, to: statement, index: 12)
          } else {
            sqlite3_bind_null(statement, 12)
          }
          if lane.tags.isEmpty {
            sqlite3_bind_null(statement, 13)
          } else {
            try bindOptionalJson(lane.tags, to: statement, index: 13)
          }
          if let folder = lane.folder {
            try bindText(folder, to: statement, index: 14)
          } else {
            sqlite3_bind_null(statement, 14)
          }
          try bindText(lane.archivedAt == nil ? "active" : "archived", to: statement, index: 15)
          try bindText(lane.createdAt, to: statement, index: 16)
          if let archivedAt = lane.archivedAt {
            try bindText(archivedAt, to: statement, index: 17)
          } else {
            sqlite3_bind_null(statement, 17)
          }
          try bindOptionalJson(lane.createdBy, to: statement, index: 18)
        }

        _ = try execute("""
          insert into lane_state_snapshots (
            lane_id, dirty, ahead, behind, remote_behind, rebase_in_progress,
            agent_summary_json, updated_at
          ) values (?, ?, ?, ?, ?, ?, null, ?)
          on conflict(lane_id) do update set
            dirty = excluded.dirty,
            ahead = excluded.ahead,
            behind = excluded.behind,
            remote_behind = excluded.remote_behind,
            rebase_in_progress = excluded.rebase_in_progress,
            agent_summary_json = excluded.agent_summary_json,
            updated_at = excluded.updated_at
        """) { statement in
          try bindText(lane.id, to: statement, index: 1)
          sqlite3_bind_int(statement, 2, lane.status.dirty ? 1 : 0)
          sqlite3_bind_int64(statement, 3, sqlite3_int64(lane.status.ahead))
          sqlite3_bind_int64(statement, 4, sqlite3_int64(lane.status.behind))
          sqlite3_bind_int64(statement, 5, sqlite3_int64(lane.status.remoteBehind))
          sqlite3_bind_int(statement, 6, lane.status.rebaseInProgress ? 1 : 0)
          try bindText(snapshotUpdatedAt, to: statement, index: 7)
        }
      }

      for snapshot in hydratedSnapshots {
        let encodedSnapshot = try encodeJsonString(snapshot)
        _ = try execute("""
          insert into lane_list_snapshots(
            lane_id, snapshot_json, updated_at
          ) values (?, ?, ?)
          on conflict(lane_id) do update set
            snapshot_json = excluded.snapshot_json,
            updated_at = excluded.updated_at
        """) { statement in
          try bindText(snapshot.lane.id, to: statement, index: 1)
          try bindText(encodedSnapshot, to: statement, index: 2)
          try bindText(snapshotUpdatedAt, to: statement, index: 3)
        }
      }

      let laneIds = orderedLanes.map(\.id)
      if laneIds.isEmpty {
        try exec("delete from lane_detail_snapshots")
      } else {
        try exec("""
          delete from lane_detail_snapshots
           where not exists (
             select 1
               from temp_hydrated_lane_ids hydrated
              where hydrated.id = lane_detail_snapshots.lane_id
           )
        """)
      }
      try exec("drop table if exists temp_hydrated_lane_ids")

      try exec("commit")
      notifyDidChange(touchedTables: ["lanes", "lane_state_snapshots", "lane_list_snapshots", "lane_detail_snapshots"])
    } catch {
      try? exec("rollback")
      try? exec("drop table if exists temp_hydrated_lane_ids")
      throw error
    }
  }

  func fetchLaneListSnapshots(includeArchived: Bool) -> [LaneListSnapshot] {
    withLock { fetchLaneListSnapshotsLocked(includeArchived: includeArchived) }
  }

  private func fetchLaneListSnapshotsLocked(includeArchived: Bool) -> [LaneListSnapshot] {
    guard let projectId = currentProjectIdLocked() else { return [] }
    let sql = """
      select s.lane_id, s.snapshot_json, s.updated_at
        from lane_list_snapshots s
        join lanes l on l.id = s.lane_id
       where l.project_id = ?
         and (? = 1 or l.archived_at is null)
       order by l.created_at desc
    """
    return query(sql, bind: { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
      sqlite3_bind_int(statement, 2, includeArchived ? 1 : 0)
    }) { statement in
      LaneListSnapshotRow(
        laneId: stringValue(statement, index: 0) ?? "",
        snapshotJson: stringValue(statement, index: 1) ?? "",
        updatedAt: stringValue(statement, index: 2) ?? ""
      )
    }.compactMap { row in
      decodeJson(row.snapshotJson, as: LaneListSnapshot.self)
    }
  }

  func replaceLaneDetail(
    _ detail: LaneDetailPayload,
    expectedProjectId: String? = nil
  ) throws {
    try withLock {
      try replaceLaneDetailLocked(detail, expectedProjectId: expectedProjectId)
    }
  }

  private func replaceLaneDetailLocked(
    _ detail: LaneDetailPayload,
    expectedProjectId: String? = nil
  ) throws {
    guard db != nil else { return }
    if let expectedProjectId, currentProjectIdLocked() != expectedProjectId {
      throw CancellationError()
    }
    guard fetchLaneDetailLocked(laneId: detail.lane.id) != detail else { return }

    let encodedDetail = try encodeJsonString(detail)
    let updatedAt = ISO8601DateFormatter().string(from: Date())
    _ = try execute("""
      insert into lane_detail_snapshots(
        lane_id, detail_json, updated_at
      ) values (?, ?, ?)
      on conflict(lane_id) do update set
        detail_json = excluded.detail_json,
        updated_at = excluded.updated_at
    """) { statement in
      try bindText(detail.lane.id, to: statement, index: 1)
      try bindText(encodedDetail, to: statement, index: 2)
      try bindText(updatedAt, to: statement, index: 3)
    }
    notifyDidChange(touchedTables: ["lane_detail_snapshots"], laneDetailIds: [detail.lane.id])
  }

  private func laneSnapshotHydrationMatchesExisting(_ snapshots: [LaneListSnapshot]) -> Bool {
    let existingSnapshots = fetchLaneListSnapshotsLocked(includeArchived: true)
    guard existingSnapshots.count == snapshots.count else { return false }
    let existingByLaneId = Dictionary(uniqueKeysWithValues: existingSnapshots.map { ($0.lane.id, $0) })
    guard Set(existingByLaneId.keys) == Set(snapshots.map(\.lane.id)) else { return false }

    for snapshot in snapshots {
      guard existingByLaneId[snapshot.lane.id] == snapshot else {
        return false
      }
    }
    return true
  }

  func fetchLaneDetail(laneId: String) -> LaneDetailPayload? {
    withLock { fetchLaneDetailLocked(laneId: laneId) }
  }

  private func fetchLaneDetailLocked(laneId: String) -> LaneDetailPayload? {
    let sql = """
      select lane_id, detail_json, updated_at
        from lane_detail_snapshots
       where lane_id = ?
       limit 1
    """
    guard let row = querySingle(sql, bind: { [self] statement in
      try self.bindText(laneId, to: statement, index: 1)
    }, map: { statement in
      LaneDetailSnapshotRow(
        laneId: stringValue(statement, index: 0) ?? "",
        detailJson: stringValue(statement, index: 1) ?? "",
        updatedAt: stringValue(statement, index: 2) ?? ""
      )
    }) else {
      return nil
    }
    return decodeJson(row.detailJson, as: LaneDetailPayload.self)
  }

  func replaceTerminalSessions(
    _ sessions: [TerminalSessionSummary],
    expectedProjectId: String? = nil,
    pruneAbsent: Bool = true
  ) throws {
    try withLock {
      try replaceTerminalSessionsLocked(sessions, expectedProjectId: expectedProjectId, pruneAbsent: pruneAbsent)
    }
  }

  private func replaceTerminalSessionsLocked(
    _ sessions: [TerminalSessionSummary],
    expectedProjectId: String? = nil,
    /// False for a partial list (a first connect's head rows): rows it does
    /// not name are kept, with their deltas, checkpoints and links.
    pruneAbsent: Bool = true
  ) throws {
    guard db != nil else { return }
    guard let projectId = currentProjectIdLocked() else {
      throw sqliteError(SyncHydrationMessaging.waitingForProjectData)
    }
    if let expectedProjectId, projectId != expectedProjectId {
      throw CancellationError()
    }

    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = true }

    let laneIds = Set(query("select id from lanes where project_id = ?", bind: { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
    }) { statement in
      stringValue(statement, index: 0) ?? ""
    })
    let hydratableSessions = sessions.filter { laneIds.contains($0.laneId) }
    let sessionIds = hydratableSessions.map(\.id)

    let shouldRestoreForeignKeys = (queryInt64("pragma foreign_keys") ?? 0) != 0
    if shouldRestoreForeignKeys {
      try exec("pragma foreign_keys = off")
    }
    defer {
      if shouldRestoreForeignKeys {
        try? exec("pragma foreign_keys = on")
      }
    }

    try exec("begin")
    do {
      try prepareTemporaryIdTable(named: "temp_project_lane_ids", ids: laneIds.sorted())
      if !sessionIds.isEmpty {
        try prepareTemporaryIdTable(named: "temp_hydrated_session_ids", ids: sessionIds)
      }
      if pruneAbsent, hasTable(named: "session_deltas") {
        _ = try execute("delete from session_deltas where project_id = ?") { statement in
          try bindText(projectId, to: statement, index: 1)
        }
      }
      if pruneAbsent, hasTable(named: "checkpoints") {
        if sessionIds.isEmpty {
          try exec("""
            update checkpoints
               set session_id = null
             where session_id in (
               select terminal_sessions.id
                 from terminal_sessions
                where exists (
                  select 1
                    from temp_project_lane_ids project_lanes
                   where project_lanes.id = terminal_sessions.lane_id
                )
             )
          """)
        } else {
          try exec("""
            update checkpoints
               set session_id = null
             where session_id is not null
               and session_id in (
                 select terminal_sessions.id
                   from terminal_sessions
                  where exists (
                    select 1
                      from temp_project_lane_ids project_lanes
                     where project_lanes.id = terminal_sessions.lane_id
                  )
               )
               and not exists (
                 select 1
                   from temp_hydrated_session_ids hydrated
                  where hydrated.id = checkpoints.session_id
               )
          """)
        }
      }
      if pruneAbsent, hasTable(named: "claude_sessions") {
        if sessionIds.isEmpty {
          try exec("""
            update claude_sessions
               set chat_session_id = null
             where chat_session_id in (
               select terminal_sessions.id
                 from terminal_sessions
                where exists (
                  select 1
                    from temp_project_lane_ids project_lanes
                   where project_lanes.id = terminal_sessions.lane_id
                )
             )
          """)
        } else {
          try exec("""
            update claude_sessions
               set chat_session_id = null
             where chat_session_id is not null
               and chat_session_id in (
                 select terminal_sessions.id
                   from terminal_sessions
                  where exists (
                    select 1
                      from temp_project_lane_ids project_lanes
                     where project_lanes.id = terminal_sessions.lane_id
                  )
               )
               and not exists (
                 select 1
                   from temp_hydrated_session_ids hydrated
                  where hydrated.id = claude_sessions.chat_session_id
               )
          """)
        }
      }

      for session in hydratableSessions {
        _ = try execute("""
          insert into terminal_sessions(
            id, lane_id, lane_name, pty_id, tracked, goal, tool_type, pinned, title, started_at, ended_at,
            exit_code, transcript_path, head_sha_start, head_sha_end, status, last_output_preview,
            last_output_at, summary, runtime_state, resume_command, resume_metadata_json, manually_named, chat_idle_since_at, chat_session_id,
            pending_input_item_id, archived_at, settled_at, status_note, attention_requested_at, attention_message, attention_source, last_turn_failed_at,
            settle_override, settle_source, snoozed_until, snoozed_at, woke_at, woke_reason, activity_status_json, activity_status_changed_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            lane_id = excluded.lane_id,
            lane_name = excluded.lane_name,
            pty_id = excluded.pty_id,
            tracked = excluded.tracked,
            goal = excluded.goal,
            tool_type = excluded.tool_type,
            pinned = excluded.pinned,
            title = excluded.title,
            started_at = excluded.started_at,
            ended_at = excluded.ended_at,
            exit_code = excluded.exit_code,
            transcript_path = excluded.transcript_path,
            head_sha_start = excluded.head_sha_start,
            head_sha_end = excluded.head_sha_end,
            status = excluded.status,
            last_output_preview = excluded.last_output_preview,
            last_output_at = excluded.last_output_at,
            summary = excluded.summary,
            runtime_state = excluded.runtime_state,
            resume_command = excluded.resume_command,
            resume_metadata_json = excluded.resume_metadata_json,
            manually_named = excluded.manually_named,
            chat_idle_since_at = excluded.chat_idle_since_at,
            chat_session_id = excluded.chat_session_id,
            pending_input_item_id = excluded.pending_input_item_id,
            archived_at = excluded.archived_at,
            settled_at = excluded.settled_at,
            status_note = excluded.status_note,
            attention_requested_at = excluded.attention_requested_at,
            attention_message = excluded.attention_message,
            attention_source = excluded.attention_source,
            last_turn_failed_at = excluded.last_turn_failed_at,
            settle_override = excluded.settle_override,
            settle_source = excluded.settle_source,
            snoozed_until = excluded.snoozed_until,
            snoozed_at = excluded.snoozed_at,
            woke_at = excluded.woke_at,
            woke_reason = excluded.woke_reason,
            activity_status_json = excluded.activity_status_json,
            activity_status_changed_at = excluded.activity_status_changed_at
        """) { statement in
          try bindText(session.id, to: statement, index: 1)
          try bindText(session.laneId, to: statement, index: 2)
          try bindText(session.laneName, to: statement, index: 3)
          if let ptyId = session.ptyId {
            try bindText(ptyId, to: statement, index: 4)
          } else {
            sqlite3_bind_null(statement, 4)
          }
          sqlite3_bind_int(statement, 5, session.tracked ? 1 : 0)
          if let goal = session.goal {
            try bindText(goal, to: statement, index: 6)
          } else {
            sqlite3_bind_null(statement, 6)
          }
          if let toolType = session.toolType {
            try bindText(toolType, to: statement, index: 7)
          } else {
            sqlite3_bind_null(statement, 7)
          }
          sqlite3_bind_int(statement, 8, session.pinned ? 1 : 0)
          try bindText(session.title, to: statement, index: 9)
          try bindText(session.startedAt, to: statement, index: 10)
          if let endedAt = session.endedAt {
            try bindText(endedAt, to: statement, index: 11)
          } else {
            sqlite3_bind_null(statement, 11)
          }
          if let exitCode = session.exitCode {
            sqlite3_bind_int64(statement, 12, sqlite3_int64(exitCode))
          } else {
            sqlite3_bind_null(statement, 12)
          }
          try bindText(session.transcriptPath, to: statement, index: 13)
          if let headShaStart = session.headShaStart {
            try bindText(headShaStart, to: statement, index: 14)
          } else {
            sqlite3_bind_null(statement, 14)
          }
          if let headShaEnd = session.headShaEnd {
            try bindText(headShaEnd, to: statement, index: 15)
          } else {
            sqlite3_bind_null(statement, 15)
          }
          try bindText(session.status, to: statement, index: 16)
          if let preview = session.lastOutputPreview {
            try bindText(preview, to: statement, index: 17)
          } else {
            sqlite3_bind_null(statement, 17)
          }
          if let lastActivityAt = session.lastActivityAt {
            try bindText(lastActivityAt, to: statement, index: 18)
          } else {
            sqlite3_bind_null(statement, 18)
          }
          if let summary = session.summary {
            try bindText(summary, to: statement, index: 19)
          } else {
            sqlite3_bind_null(statement, 19)
          }
          try bindText(session.runtimeState, to: statement, index: 20)
          if let resumeCommand = session.resumeCommand {
            try bindText(resumeCommand, to: statement, index: 21)
          } else {
            sqlite3_bind_null(statement, 21)
          }
          if let metadata = persistableResumeMetadata(from: session) {
            try bindOptionalJson(metadata, to: statement, index: 22)
          } else {
            try bindOptionalJson(persistableSpawnLineage(from: session), to: statement, index: 22)
          }
          sqlite3_bind_int(statement, 23, session.manuallyNamed == true ? 1 : 0)
          if let chatIdleSinceAt = session.chatIdleSinceAt {
            try bindText(chatIdleSinceAt, to: statement, index: 24)
          } else {
            sqlite3_bind_null(statement, 24)
          }
          if let chatSessionId = session.chatSessionId, !chatSessionId.isEmpty {
            try bindText(chatSessionId, to: statement, index: 25)
          } else {
            sqlite3_bind_null(statement, 25)
          }
          if let pendingInputItemId = session.pendingInputItemId, !pendingInputItemId.isEmpty {
            try bindText(pendingInputItemId, to: statement, index: 26)
          } else {
            sqlite3_bind_null(statement, 26)
          }
          if let archivedAt = session.archivedAt {
            try bindText(archivedAt, to: statement, index: 27)
          } else {
            sqlite3_bind_null(statement, 27)
          }
          if let settledAt = session.settledAt {
            try bindText(settledAt, to: statement, index: 28)
          } else {
            sqlite3_bind_null(statement, 28)
          }
          if let statusNote = session.statusNote {
            try bindText(statusNote, to: statement, index: 29)
          } else {
            sqlite3_bind_null(statement, 29)
          }
          if let attentionRequestedAt = session.attentionRequestedAt {
            try bindText(attentionRequestedAt, to: statement, index: 30)
          } else {
            sqlite3_bind_null(statement, 30)
          }
          if let attentionMessage = session.attentionMessage {
            try bindText(attentionMessage, to: statement, index: 31)
          } else {
            sqlite3_bind_null(statement, 31)
          }
          if let attentionSource = session.attentionSource {
            try bindText(attentionSource, to: statement, index: 32)
          } else {
            sqlite3_bind_null(statement, 32)
          }
          if let lastTurnFailedAt = session.lastTurnFailedAt {
            try bindText(lastTurnFailedAt, to: statement, index: 33)
          } else {
            sqlite3_bind_null(statement, 33)
          }
          if let settleOverride = session.settleOverride {
            try bindText(settleOverride, to: statement, index: 34)
          } else {
            sqlite3_bind_null(statement, 34)
          }
          if let settleSource = session.settleSource {
            try bindText(settleSource, to: statement, index: 35)
          } else {
            sqlite3_bind_null(statement, 35)
          }
          if let snoozedUntil = session.snoozedUntil {
            try bindText(snoozedUntil, to: statement, index: 36)
          } else {
            sqlite3_bind_null(statement, 36)
          }
          if let snoozedAt = session.snoozedAt {
            try bindText(snoozedAt, to: statement, index: 37)
          } else {
            sqlite3_bind_null(statement, 37)
          }
          if let wokeAt = session.wokeAt {
            try bindText(wokeAt, to: statement, index: 38)
          } else {
            sqlite3_bind_null(statement, 38)
          }
          if let wokeReason = session.wokeReason {
            try bindText(wokeReason, to: statement, index: 39)
          } else {
            sqlite3_bind_null(statement, 39)
          }
          try bindOptionalJson(session.activityStatus, to: statement, index: 40)
          if let changedAt = session.activityStatusChangedAt ?? session.activityStatus?.updatedAt {
            try bindText(changedAt, to: statement, index: 41)
          } else {
            sqlite3_bind_null(statement, 41)
          }
        }
      }

      if !pruneAbsent {
        // A partial list: nothing it leaves out is removed.
      } else if sessionIds.isEmpty {
        try exec("""
          delete from terminal_sessions
           where exists (
             select 1
               from temp_project_lane_ids project_lanes
              where project_lanes.id = terminal_sessions.lane_id
           )
        """)
      } else {
        try exec("""
          delete from terminal_sessions
           where exists (
             select 1
               from temp_project_lane_ids project_lanes
              where project_lanes.id = terminal_sessions.lane_id
           )
             and not exists (
             select 1
               from temp_hydrated_session_ids hydrated
              where hydrated.id = terminal_sessions.id
           )
        """)
      }
      try exec("drop table if exists temp_hydrated_session_ids")
      try exec("drop table if exists temp_project_lane_ids")

      try exec("commit")
      notifyDidChange(touchedTables: ["terminal_sessions", "session_deltas", "checkpoints", "claude_sessions"])
    } catch {
      try? exec("rollback")
      try? exec("drop table if exists temp_hydrated_session_ids")
      try? exec("drop table if exists temp_project_lane_ids")
      throw error
    }
  }

  func replacePullRequestHydration(
    _ payload: PullRequestRefreshPayload,
    pruneStale: Bool = true,
    expectedProjectId: String? = nil
  ) throws {
    try withLock {
      try replacePullRequestHydrationLocked(
        payload,
        pruneStale: pruneStale,
        expectedProjectId: expectedProjectId
      )
    }
  }

  private func replacePullRequestHydrationLocked(
    _ payload: PullRequestRefreshPayload,
    pruneStale: Bool = true,
    expectedProjectId: String? = nil
  ) throws {
    guard db != nil else { return }
    guard let projectId = currentProjectIdLocked() else {
      throw sqliteError(SyncHydrationMessaging.waitingForProjectData)
    }
    if let expectedProjectId, projectId != expectedProjectId {
      throw CancellationError()
    }

    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = true }

    try exec("begin")
    do {
      try exec("pragma defer_foreign_keys = on")
      let incomingLaneIds = Array(Set(payload.prs.map(\.laneId))).sorted()
      let availableLaneIds: Set<String>
      if incomingLaneIds.isEmpty {
        availableLaneIds = []
      } else {
        let placeholders = Array(repeating: "?", count: incomingLaneIds.count).joined(separator: ", ")
        availableLaneIds = Set(query("""
          select id
            from lanes
           where project_id = ?
             and id in (\(placeholders))
        """, bind: { [self] statement in
          try self.bindText(projectId, to: statement, index: 1)
          for (index, laneId) in incomingLaneIds.enumerated() {
            try self.bindText(laneId, to: statement, index: Int32(index + 2))
          }
        }) { statement in
          stringValue(statement, index: 0) ?? ""
        })
      }
      let hydratablePrs = payload.prs.filter { availableLaneIds.contains($0.laneId) }
      let hydratablePrIds = Set(hydratablePrs.map(\.id))
      // A bounded refresh (open PRs and live lanes only) says nothing about
      // the snapshots it left out; clearing those would wipe every merged PR's
      // cached detail on each hydration.
      let snapshotClearPrIds = payload.coversEveryListedSnapshot
        ? hydratablePrIds
        : hydratablePrIds.intersection(payload.snapshots.map(\.prId))

      if !snapshotClearPrIds.isEmpty {
        let placeholders = Array(repeating: "?", count: snapshotClearPrIds.count).joined(separator: ", ")
        _ = try execute("""
          delete from pull_request_snapshots
           where pr_id in (\(placeholders))
        """) { statement in
          for (index, prId) in snapshotClearPrIds.sorted().enumerated() {
            try bindText(prId, to: statement, index: Int32(index + 1))
          }
        }
      }

      for pr in hydratablePrs {
        _ = try execute("""
          insert into pull_requests(
            id, project_id, lane_id, repo_owner, repo_name, github_pr_number, github_url, github_node_id,
            title, state, base_branch, head_branch, checks_status, review_status, additions, deletions,
            last_synced_at, created_at, updated_at, merged_at, checks_reason, checks_missing_required
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            project_id = excluded.project_id,
            lane_id = excluded.lane_id,
            repo_owner = excluded.repo_owner,
            repo_name = excluded.repo_name,
            github_pr_number = excluded.github_pr_number,
            github_url = excluded.github_url,
            github_node_id = excluded.github_node_id,
            title = excluded.title,
            state = excluded.state,
            base_branch = excluded.base_branch,
            head_branch = excluded.head_branch,
            checks_status = excluded.checks_status,
            review_status = excluded.review_status,
            additions = excluded.additions,
            deletions = excluded.deletions,
            last_synced_at = excluded.last_synced_at,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            merged_at = coalesce(excluded.merged_at, merged_at),
            -- Plain assignment, like checks_status: the reason legitimately clears
            -- when a later rollup no longer needs to explain itself.
            checks_reason = excluded.checks_reason,
            checks_missing_required = excluded.checks_missing_required
        """) { statement in
          try bindText(pr.id, to: statement, index: 1)
          try bindText(projectId, to: statement, index: 2)
          try bindText(pr.laneId, to: statement, index: 3)
          try bindText(pr.repoOwner, to: statement, index: 4)
          try bindText(pr.repoName, to: statement, index: 5)
          sqlite3_bind_int64(statement, 6, sqlite3_int64(pr.githubPrNumber))
          try bindText(pr.githubUrl, to: statement, index: 7)
          if let githubNodeId = pr.githubNodeId {
            try bindText(githubNodeId, to: statement, index: 8)
          } else {
            sqlite3_bind_null(statement, 8)
          }
          try bindText(pr.title, to: statement, index: 9)
          try bindText(pr.state, to: statement, index: 10)
          try bindText(pr.baseBranch, to: statement, index: 11)
          try bindText(pr.headBranch, to: statement, index: 12)
          try bindText(pr.checksStatus, to: statement, index: 13)
          try bindText(pr.reviewStatus, to: statement, index: 14)
          sqlite3_bind_int64(statement, 15, sqlite3_int64(pr.additions))
          sqlite3_bind_int64(statement, 16, sqlite3_int64(pr.deletions))
          if let lastSyncedAt = pr.lastSyncedAt {
            try bindText(lastSyncedAt, to: statement, index: 17)
          } else {
            sqlite3_bind_null(statement, 17)
          }
          try bindText(pr.createdAt, to: statement, index: 18)
          try bindText(pr.updatedAt, to: statement, index: 19)
          if let mergedAt = pr.mergedAt {
            try bindText(mergedAt, to: statement, index: 20)
          } else {
            sqlite3_bind_null(statement, 20)
          }
          if let checksReason = pr.checksReason {
            try bindText(checksReason, to: statement, index: 21)
          } else {
            sqlite3_bind_null(statement, 21)
          }
          try bindOptionalJson(pr.checksMissingRequired, to: statement, index: 22)
        }

        _ = try execute("""
          insert into pull_request_stack_snapshots(pr_id, stack_json)
          values (?, ?)
          on conflict(pr_id) do update set
            stack_json = excluded.stack_json
        """) { statement in
          try bindText(pr.id, to: statement, index: 1)
          try bindOptionalJson(pr.stack, to: statement, index: 2)
        }
      }

      for snapshot in payload.snapshots {
        guard hydratablePrIds.contains(snapshot.prId) else { continue }
        _ = try execute("""
          insert into pull_request_snapshots(
            pr_id, detail_json, status_json, checks_json, reviews_json, comments_json, files_json, commits_json, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
          on conflict(pr_id) do update set
            detail_json = excluded.detail_json,
            status_json = excluded.status_json,
            checks_json = excluded.checks_json,
            reviews_json = excluded.reviews_json,
            comments_json = excluded.comments_json,
            files_json = excluded.files_json,
            commits_json = excluded.commits_json,
            updated_at = excluded.updated_at
        """) { statement in
          try bindText(snapshot.prId, to: statement, index: 1)
          try bindOptionalJson(snapshot.detail, to: statement, index: 2)
          try bindOptionalJson(snapshot.status, to: statement, index: 3)
          try bindOptionalJson(snapshot.checks, to: statement, index: 4)
          try bindOptionalJson(snapshot.reviews, to: statement, index: 5)
          try bindOptionalJson(snapshot.comments, to: statement, index: 6)
          try bindOptionalJson(snapshot.files, to: statement, index: 7)
          try bindOptionalJson(snapshot.commits, to: statement, index: 8)
          try bindText(snapshot.updatedAt ?? ISO8601DateFormatter().string(from: Date()), to: statement, index: 9)
        }
      }

      if pruneStale {
        try deleteStalePullRequestRows(projectId: projectId, keeping: payload.prs.map(\.id))
      }

      try exec("commit")
      notifyDidChange(touchedTables: [
        "pull_requests",
        "pull_request_snapshots",
        "pull_request_stack_snapshots",
      ])
    } catch {
      try? exec("rollback")
      throw error
    }
  }

  func listWorkspaces() -> [FilesWorkspace] {
    withLock { listWorkspacesLocked() }
  }

  private func listWorkspacesLocked() -> [FilesWorkspace] {
    let projectId = currentProjectIdLocked()
    let hasProjects = projectCount() > 0
    let projectRoot = projectId.flatMap { id in
      queryString("select root_path from projects where id = ? limit 1", bind: { [self] statement in
        try self.bindText(id, to: statement, index: 1)
      })
    }
    let activeLaneIds: Set<String>? = projectId == nil && !hasProjects ? nil : Set(query("select id from lanes where project_id = ?", bind: { [self] statement in
      if let projectId {
        try self.bindText(projectId, to: statement, index: 1)
      } else {
        sqlite3_bind_null(statement, 1)
      }
    }) { statement in
      stringValue(statement, index: 0) ?? ""
    })
    if tableExists("files_workspaces") {
      let cached = query(
        """
        select id, kind, lane_id, name, root_path, is_read_only_by_default
          from files_workspaces
         order by case when kind = 'primary' then 0 else 1 end, name collate nocase asc
        """
      ) { statement in
        FilesWorkspace(
          id: stringValue(statement, index: 0) ?? "",
          kind: stringValue(statement, index: 1) ?? "",
          laneId: stringValue(statement, index: 2),
          name: stringValue(statement, index: 3) ?? "",
          rootPath: stringValue(statement, index: 4) ?? "",
          isReadOnlyByDefault: sqlite3_column_int(statement, 5) == 1
        )
      }
      let scoped = cached.filter { workspace in
        if let laneId = workspace.laneId {
          return activeLaneIds?.contains(laneId) ?? true
        }
        guard workspace.kind == "primary" else { return false }
        guard let projectRoot else { return !hasProjects }
        return workspace.rootPath == projectRoot
      }
      if !scoped.isEmpty {
        return scoped
      }
    }

    return fetchLanesLocked(includeArchived: false).map { lane in
      FilesWorkspace(
        id: lane.id,
        kind: lane.laneType,
        laneId: lane.id,
        name: lane.name,
        rootPath: lane.attachedRootPath ?? lane.worktreePath,
        // Edit-protection no longer gates file editing; workspaces are always editable.
        isReadOnlyByDefault: false
      )
    }
  }

  func replaceFilesWorkspaces(
    _ workspaces: [FilesWorkspace],
    expectedProjectId: String? = nil
  ) throws {
    try withLock {
      try replaceFilesWorkspacesLocked(
        workspaces,
        expectedProjectId: expectedProjectId
      )
    }
  }

  private func replaceFilesWorkspacesLocked(
    _ workspaces: [FilesWorkspace],
    expectedProjectId: String? = nil
  ) throws {
    guard tableExists("files_workspaces") else { return }
    let projectId = currentProjectIdLocked()
    if let expectedProjectId, projectId != expectedProjectId {
      throw CancellationError()
    }
    let hasProjects = projectCount() > 0
    let projectRoot = projectId.flatMap { id in
      queryString("select root_path from projects where id = ? limit 1", bind: { [self] statement in
        try self.bindText(id, to: statement, index: 1)
      })
    }
    let activeLaneIds: Set<String>? = projectId == nil && !hasProjects ? nil : Set(query("select id from lanes where project_id = ?", bind: { [self] statement in
      if let projectId {
        try self.bindText(projectId, to: statement, index: 1)
      } else {
        sqlite3_bind_null(statement, 1)
      }
    }) { statement in
      stringValue(statement, index: 0) ?? ""
    })
    try exec("begin immediate")
    do {
      let incomingIds = Set(workspaces.map(\.id))
      let existingIds = query("select id, kind, lane_id, root_path from files_workspaces") { statement in
        (
          id: stringValue(statement, index: 0) ?? "",
          kind: stringValue(statement, index: 1) ?? "",
          laneId: stringValue(statement, index: 2),
          rootPath: stringValue(statement, index: 3) ?? ""
        )
      }
      let scopedExistingIds = existingIds.filter { row in
        if let laneId = row.laneId {
          return activeLaneIds?.contains(laneId) ?? true
        }
        guard row.kind == "primary" else { return false }
        guard let projectRoot else { return !hasProjects }
        return row.rootPath == projectRoot
      }.map(\.id)
      let staleIds = scopedExistingIds.filter { !incomingIds.contains($0) }
      let snapshotTables = [
        "file_directory_snapshots",
        "file_content_snapshots",
        "file_diff_snapshots",
        "file_history_snapshots",
      ]

      for staleId in staleIds {
        for table in snapshotTables where tableExists(table) {
          _ = try execute("delete from \(table) where workspace_id = ?") { statement in
            try bindText(staleId, to: statement, index: 1)
          }
        }
        _ = try execute("delete from files_workspaces where id = ?") { statement in
          try bindText(staleId, to: statement, index: 1)
        }
      }

      let timestamp = ISO8601DateFormatter().string(from: Date())
      for workspace in workspaces {
        _ = try execute(
          """
          insert into files_workspaces(
            id, kind, lane_id, name, root_path, is_read_only_by_default, updated_at
          ) values (?, ?, ?, ?, ?, ?, ?)
          on conflict(id) do update set
            kind = excluded.kind,
            lane_id = excluded.lane_id,
            name = excluded.name,
            root_path = excluded.root_path,
            is_read_only_by_default = excluded.is_read_only_by_default,
            updated_at = excluded.updated_at
          """
        ) { statement in
          try bindText(workspace.id, to: statement, index: 1)
          try bindText(workspace.kind, to: statement, index: 2)
          if let laneId = workspace.laneId {
            try bindText(laneId, to: statement, index: 3)
          } else {
            sqlite3_bind_null(statement, 3)
          }
          try bindText(workspace.name, to: statement, index: 4)
          try bindText(workspace.rootPath, to: statement, index: 5)
          sqlite3_bind_int(statement, 6, workspace.isReadOnlyByDefault ? 1 : 0)
          try bindText(timestamp, to: statement, index: 7)
        }
      }
      try exec("commit")
      notifyDidChange(touchedTables: [
        "files_workspaces",
        "file_directory_snapshots",
        "file_content_snapshots",
        "file_diff_snapshots",
        "file_history_snapshots",
      ])
    } catch {
      try? exec("rollback")
      throw error
    }
  }

  func cacheDirectorySnapshot(workspaceId: String, parentPath: String, includeHidden: Bool, nodes: [FileTreeNode]) throws {
    try withLock { try cacheDirectorySnapshotLocked(workspaceId: workspaceId, parentPath: parentPath, includeHidden: includeHidden, nodes: nodes) }
  }

  private func cacheDirectorySnapshotLocked(workspaceId: String, parentPath: String, includeHidden: Bool, nodes: [FileTreeNode]) throws {
    guard tableExists("file_directory_snapshots") else { return }
    let json = try encodeJsonString(nodes)
    _ = try execute(
      """
      insert into file_directory_snapshots(workspace_id, parent_path, include_hidden, nodes_json, updated_at)
      values (?, ?, ?, ?, ?)
      on conflict(workspace_id, parent_path, include_hidden) do update set
        nodes_json = excluded.nodes_json,
        updated_at = excluded.updated_at
      """
    ) { statement in
      try bindText(workspaceId, to: statement, index: 1)
      try bindText(parentPath, to: statement, index: 2)
      sqlite3_bind_int(statement, 3, includeHidden ? 1 : 0)
      try bindText(json, to: statement, index: 4)
      try bindText(ISO8601DateFormatter().string(from: Date()), to: statement, index: 5)
    }
  }

  func fetchDirectorySnapshot(workspaceId: String, parentPath: String, includeHidden: Bool) -> [FileTreeNode]? {
    withLock { fetchDirectorySnapshotLocked(workspaceId: workspaceId, parentPath: parentPath, includeHidden: includeHidden) }
  }

  private func fetchDirectorySnapshotLocked(workspaceId: String, parentPath: String, includeHidden: Bool) -> [FileTreeNode]? {
    guard tableExists("file_directory_snapshots") else { return nil }
    let sql = """
      select nodes_json
        from file_directory_snapshots
       where workspace_id = ? and parent_path = ? and include_hidden = ?
       limit 1
    """
    let rows = query(sql, bind: { [self] statement in
      try self.bindText(workspaceId, to: statement, index: 1)
      try self.bindText(parentPath, to: statement, index: 2)
      sqlite3_bind_int(statement, 3, includeHidden ? 1 : 0)
    }) { statement in
      return stringValue(statement, index: 0)
    }
    guard let raw = rows.first else { return nil }
    return decodeJson(raw, as: [FileTreeNode].self)
  }

  func cacheFileContentSnapshot(workspaceId: String, path: String, blob: SyncFileBlob) throws {
    try withLock { try cacheFileContentSnapshotLocked(workspaceId: workspaceId, path: path, blob: blob) }
  }

  private func cacheFileContentSnapshotLocked(workspaceId: String, path: String, blob: SyncFileBlob) throws {
    guard tableExists("file_content_snapshots") else { return }
    let json = try encodeJsonString(blob)
    _ = try execute(
      """
      insert into file_content_snapshots(workspace_id, relative_path, blob_json, updated_at)
      values (?, ?, ?, ?)
      on conflict(workspace_id, relative_path) do update set
        blob_json = excluded.blob_json,
        updated_at = excluded.updated_at
      """
    ) { statement in
      try bindText(workspaceId, to: statement, index: 1)
      try bindText(path, to: statement, index: 2)
      try bindText(json, to: statement, index: 3)
      try bindText(ISO8601DateFormatter().string(from: Date()), to: statement, index: 4)
    }
  }

  func fetchFileContentSnapshot(workspaceId: String, path: String) -> SyncFileBlob? {
    withLock { fetchFileContentSnapshotLocked(workspaceId: workspaceId, path: path) }
  }

  private func fetchFileContentSnapshotLocked(workspaceId: String, path: String) -> SyncFileBlob? {
    guard tableExists("file_content_snapshots") else { return nil }
    let sql = """
      select blob_json
        from file_content_snapshots
       where workspace_id = ? and relative_path = ?
       limit 1
    """
    let rows = query(sql, bind: { [self] statement in
      try self.bindText(workspaceId, to: statement, index: 1)
      try self.bindText(path, to: statement, index: 2)
    }) { statement in
      return stringValue(statement, index: 0)
    }
    guard let raw = rows.first else { return nil }
    return decodeJson(raw, as: SyncFileBlob.self)
  }

  func cacheFileDiffSnapshot(workspaceId: String, path: String, mode: String, diff: FileDiff) throws {
    try withLock { try cacheFileDiffSnapshotLocked(workspaceId: workspaceId, path: path, mode: mode, diff: diff) }
  }

  private func cacheFileDiffSnapshotLocked(workspaceId: String, path: String, mode: String, diff: FileDiff) throws {
    guard tableExists("file_diff_snapshots") else { return }
    let json = try encodeJsonString(diff)
    _ = try execute(
      """
      insert into file_diff_snapshots(workspace_id, relative_path, mode, diff_json, updated_at)
      values (?, ?, ?, ?, ?)
      on conflict(workspace_id, relative_path, mode) do update set
        diff_json = excluded.diff_json,
        updated_at = excluded.updated_at
      """
    ) { statement in
      try bindText(workspaceId, to: statement, index: 1)
      try bindText(path, to: statement, index: 2)
      try bindText(mode, to: statement, index: 3)
      try bindText(json, to: statement, index: 4)
      try bindText(ISO8601DateFormatter().string(from: Date()), to: statement, index: 5)
    }
  }

  func fetchFileDiffSnapshot(workspaceId: String, path: String, mode: String) -> FileDiff? {
    withLock { fetchFileDiffSnapshotLocked(workspaceId: workspaceId, path: path, mode: mode) }
  }

  private func fetchFileDiffSnapshotLocked(workspaceId: String, path: String, mode: String) -> FileDiff? {
    guard tableExists("file_diff_snapshots") else { return nil }
    let sql = """
      select diff_json
        from file_diff_snapshots
       where workspace_id = ? and relative_path = ? and mode = ?
       limit 1
    """
    let rows = query(sql, bind: { [self] statement in
      try self.bindText(workspaceId, to: statement, index: 1)
      try self.bindText(path, to: statement, index: 2)
      try self.bindText(mode, to: statement, index: 3)
    }) { statement in
      return stringValue(statement, index: 0)
    }
    guard let raw = rows.first else { return nil }
    return decodeJson(raw, as: FileDiff.self)
  }

  func cacheFileHistorySnapshot(workspaceId: String, path: String, entries: [GitFileHistoryEntry]) throws {
    try withLock { try cacheFileHistorySnapshotLocked(workspaceId: workspaceId, path: path, entries: entries) }
  }

  private func cacheFileHistorySnapshotLocked(workspaceId: String, path: String, entries: [GitFileHistoryEntry]) throws {
    guard tableExists("file_history_snapshots") else { return }
    let json = try encodeJsonString(entries)
    _ = try execute(
      """
      insert into file_history_snapshots(workspace_id, relative_path, entries_json, updated_at)
      values (?, ?, ?, ?)
      on conflict(workspace_id, relative_path) do update set
        entries_json = excluded.entries_json,
        updated_at = excluded.updated_at
      """
    ) { statement in
      try bindText(workspaceId, to: statement, index: 1)
      try bindText(path, to: statement, index: 2)
      try bindText(json, to: statement, index: 3)
      try bindText(ISO8601DateFormatter().string(from: Date()), to: statement, index: 4)
    }
  }

  func fetchFileHistorySnapshot(workspaceId: String, path: String) -> [GitFileHistoryEntry]? {
    withLock { fetchFileHistorySnapshotLocked(workspaceId: workspaceId, path: path) }
  }

  private func fetchFileHistorySnapshotLocked(workspaceId: String, path: String) -> [GitFileHistoryEntry]? {
    guard tableExists("file_history_snapshots") else { return nil }
    let sql = """
      select entries_json
        from file_history_snapshots
       where workspace_id = ? and relative_path = ?
       limit 1
    """
    let rows = query(sql, bind: { [self] statement in
      try self.bindText(workspaceId, to: statement, index: 1)
      try self.bindText(path, to: statement, index: 2)
    }) { statement in
      return stringValue(statement, index: 0)
    }
    guard let raw = rows.first else { return nil }
    return decodeJson(raw, as: [GitFileHistoryEntry].self)
  }

  func fetchSessions() -> [TerminalSessionSummary] {
    withLock { fetchSessionsLocked() }
  }

  func fetchSession(id sessionId: String) -> TerminalSessionSummary? {
    withLock { fetchSessionLocked(id: sessionId) }
  }

  private func fetchSessionsLocked() -> [TerminalSessionSummary] {
    guard let projectId = currentProjectIdLocked() else { return [] }
    let sql = """
      select s.id, s.lane_id, coalesce(nullif(s.lane_name, ''), l.name, s.lane_id), s.pty_id, s.tracked, s.pinned, s.manually_named, s.goal, s.tool_type,
             s.title, s.status, s.started_at, s.ended_at, s.exit_code, s.transcript_path,
             s.head_sha_start, s.head_sha_end, s.last_output_preview, s.summary, s.runtime_state,
             s.resume_command, s.resume_metadata_json, s.chat_idle_since_at, s.chat_session_id, s.pending_input_item_id, s.archived_at,
             s.settled_at, s.status_note, s.attention_requested_at, s.attention_message, s.attention_source, s.last_turn_failed_at,
             s.settle_override, s.settle_source, s.snoozed_until, s.snoozed_at, s.woke_at, s.woke_reason,
             s.activity_status_json, s.activity_status_changed_at, s.last_output_at
        from terminal_sessions s
        left join lanes l on l.id = s.lane_id
       where l.project_id = ?
       order by s.started_at desc
       limit 200
    """

    return query(sql, bind: { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
    }) { statement in
      sessionRow(from: statement)
    }.map(terminalSessionSummary(from:))
  }

  private func fetchSessionLocked(id sessionId: String) -> TerminalSessionSummary? {
    let trimmedId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedId.isEmpty else { return nil }
    guard let projectId = currentProjectIdLocked() else { return nil }
    let sql = """
      select s.id, s.lane_id, coalesce(nullif(s.lane_name, ''), l.name, s.lane_id), s.pty_id, s.tracked, s.pinned, s.manually_named, s.goal, s.tool_type,
             s.title, s.status, s.started_at, s.ended_at, s.exit_code, s.transcript_path,
             s.head_sha_start, s.head_sha_end, s.last_output_preview, s.summary, s.runtime_state,
             s.resume_command, s.resume_metadata_json, s.chat_idle_since_at, s.chat_session_id, s.pending_input_item_id, s.archived_at,
             s.settled_at, s.status_note, s.attention_requested_at, s.attention_message, s.attention_source, s.last_turn_failed_at,
             s.settle_override, s.settle_source, s.snoozed_until, s.snoozed_at, s.woke_at, s.woke_reason,
             s.activity_status_json, s.activity_status_changed_at, s.last_output_at
        from terminal_sessions s
        left join lanes l on l.id = s.lane_id
       where s.id = ? and (l.project_id = ? or l.id is null)
       limit 1
    """
    return query(sql, bind: { [self] statement in
      try self.bindText(trimmedId, to: statement, index: 1)
      try self.bindText(projectId, to: statement, index: 2)
    }) { statement in
      terminalSessionSummary(from: sessionRow(from: statement))
    }.first
  }

  private func sessionRow(from statement: OpaquePointer) -> SessionRow {
    SessionRow(
      id: stringValue(statement, index: 0) ?? "",
      laneId: stringValue(statement, index: 1) ?? "",
      laneName: stringValue(statement, index: 2) ?? "",
      ptyId: stringValue(statement, index: 3),
      tracked: sqlite3_column_int(statement, 4) == 1,
      pinned: sqlite3_column_int(statement, 5) == 1,
      manuallyNamed: sqlite3_column_int(statement, 6) == 1,
      goal: stringValue(statement, index: 7),
      toolType: stringValue(statement, index: 8),
      title: stringValue(statement, index: 9) ?? "",
      status: stringValue(statement, index: 10) ?? "unknown",
      startedAt: stringValue(statement, index: 11) ?? "",
      endedAt: stringValue(statement, index: 12),
      exitCode: columnIsNull(statement, index: 13) ? nil : Int(sqlite3_column_int64(statement, 13)),
      transcriptPath: stringValue(statement, index: 14) ?? "",
      headShaStart: stringValue(statement, index: 15),
      headShaEnd: stringValue(statement, index: 16),
      lastOutputPreview: stringValue(statement, index: 17),
      summary: stringValue(statement, index: 18),
      runtimeState: stringValue(statement, index: 19) ?? runtimeState(for: stringValue(statement, index: 10) ?? "unknown"),
      resumeCommand: stringValue(statement, index: 20),
      resumeMetadata: decodeJson(stringValue(statement, index: 21), as: TerminalResumeMetadata.self),
      spawnLineage: decodeJson(stringValue(statement, index: 21), as: TerminalSpawnLineage.self),
      chatIdleSinceAt: stringValue(statement, index: 22),
      chatSessionId: stringValue(statement, index: 23),
      pendingInputItemId: stringValue(statement, index: 24),
      archivedAt: stringValue(statement, index: 25),
      settledAt: stringValue(statement, index: 26),
      statusNote: stringValue(statement, index: 27),
      attentionRequestedAt: stringValue(statement, index: 28),
      attentionMessage: stringValue(statement, index: 29),
      attentionSource: stringValue(statement, index: 30),
      lastTurnFailedAt: stringValue(statement, index: 31),
      settleOverride: stringValue(statement, index: 32),
      settleSource: stringValue(statement, index: 33),
      snoozedUntil: stringValue(statement, index: 34),
      snoozedAt: stringValue(statement, index: 35),
      wokeAt: stringValue(statement, index: 36),
      wokeReason: stringValue(statement, index: 37),
      activityStatus: decodeJson(stringValue(statement, index: 38), as: SessionActivityReport.self),
      activityStatusChangedAt: stringValue(statement, index: 39),
      lastActivityAt: stringValue(statement, index: 40)
    )
  }

  private func terminalSessionSummary(from row: SessionRow) -> TerminalSessionSummary {
    TerminalSessionSummary(
      id: row.id,
      laneId: row.laneId,
      laneName: row.laneName,
      ptyId: row.ptyId,
      tracked: row.tracked,
      pinned: row.pinned,
      manuallyNamed: row.manuallyNamed,
      goal: row.goal,
      toolType: row.toolType,
      title: row.title,
      status: row.status,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      lastActivityAt: row.lastActivityAt,
      archivedAt: row.archivedAt,
      settledAt: row.settledAt,
      statusNote: row.statusNote,
      activityStatus: row.activityStatus,
      activityStatusChangedAt: row.activityStatusChangedAt ?? row.activityStatus?.updatedAt,
      attentionRequestedAt: row.attentionRequestedAt,
      attentionMessage: row.attentionMessage,
      attentionSource: row.attentionSource,
      lastTurnFailedAt: row.lastTurnFailedAt,
      settleOverride: row.settleOverride,
      settleSource: row.settleSource,
      snoozedUntil: row.snoozedUntil,
      snoozedAt: row.snoozedAt,
      wokeAt: row.wokeAt,
      wokeReason: row.wokeReason,
      exitCode: row.exitCode,
      transcriptPath: row.transcriptPath,
      headShaStart: row.headShaStart,
      headShaEnd: row.headShaEnd,
      lastOutputPreview: row.lastOutputPreview,
      summary: row.summary,
      runtimeState: row.runtimeState,
      resumeCommand: row.resumeCommand,
      resumeMetadata: row.resumeMetadata,
      chatIdleSinceAt: row.chatIdleSinceAt,
      chatSessionId: row.chatSessionId,
      pendingInputItemId: row.pendingInputItemId,
      orchestrationParentSessionId: row.resumeMetadata?.orchestrationParentSessionId
        ?? row.spawnLineage?.orchestrationParentSessionId,
      launchedBySessionId: row.resumeMetadata?.launchedBySessionId ?? row.spawnLineage?.launchedBySessionId,
      spawnKind: row.resumeMetadata?.spawnKind ?? row.spawnLineage?.spawnKind
    )
  }

  /// Host projection carries lineage on the session row; SQLite only has the
  /// resume-metadata JSON blob. Copy session-level spawn fields into that blob
  /// so a tracked CLI `--type subagent` still nests after hydration.
  private func persistableResumeMetadata(from session: TerminalSessionSummary) -> TerminalResumeMetadata? {
    guard var metadata = session.resumeMetadata else { return nil }
    metadata.orchestrationParentSessionId =
      session.orchestrationParentSessionId ?? metadata.orchestrationParentSessionId
    metadata.launchedBySessionId = session.launchedBySessionId ?? metadata.launchedBySessionId
    metadata.spawnKind = session.spawnKind ?? metadata.spawnKind
    return metadata
  }

  /// A session with no resume metadata keeps its lineage alone in the column,
  /// the shape the brain writes (`serializeResumeMetadata`), so a Devin CLI
  /// launched by a chat still nests under it after hydration.
  private func persistableSpawnLineage(from session: TerminalSessionSummary) -> TerminalSpawnLineage? {
    guard session.resumeMetadata == nil else { return nil }
    let lineage = TerminalSpawnLineage(
      orchestrationParentSessionId: session.orchestrationParentSessionId,
      launchedBySessionId: session.launchedBySessionId,
      spawnKind: session.spawnKind
    )
    return lineage.isEmpty ? nil : lineage
  }

  func updateSessionTitle(sessionId: String, title: String) throws {
    try updateSessionMeta(sessionId: sessionId, title: title)
  }

  func setSessionPinned(sessionId: String, pinned: Bool) throws {
    try updateSessionMeta(sessionId: sessionId, pinned: pinned)
  }

  func updateSessionMeta(
    sessionId: String,
    title: String? = nil,
    pinned: Bool? = nil,
    manuallyNamed: Bool? = nil
  ) throws {
    try withLock {
      try updateSessionMetaLocked(sessionId: sessionId, title: title, pinned: pinned, manuallyNamed: manuallyNamed)
    }
  }

  private func updateSessionMetaLocked(
    sessionId: String,
    title: String? = nil,
    pinned: Bool? = nil,
    manuallyNamed: Bool? = nil
  ) throws {
    guard db != nil else { return }
    let trimmedSessionId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedSessionId.isEmpty else { return }

    var assignments: [String] = []
    var binders: [((OpaquePointer, Int32) throws -> Void)] = []

    if let title {
      let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
      // Skip just the title write when it's blank — other field updates
      // (pinned, manually_named) must still apply on the same call.
      if !trimmedTitle.isEmpty {
        assignments.append("title = ?")
        binders.append { statement, index in
          try self.bindText(trimmedTitle, to: statement, index: index)
        }
      }
    }

    if let pinned {
      assignments.append("pinned = ?")
      binders.append { statement, index in
        sqlite3_bind_int(statement, index, pinned ? 1 : 0)
      }
    }

    if let manuallyNamed {
      assignments.append("manually_named = ?")
      binders.append { statement, index in
        sqlite3_bind_int(statement, index, manuallyNamed ? 1 : 0)
      }
    }

    guard !assignments.isEmpty else { return }
    _ = try execute("update terminal_sessions set \(assignments.joined(separator: ", ")) where id = ?") { statement in
      for (offset, binder) in binders.enumerated() {
        try binder(statement, Int32(offset + 1))
      }
      try self.bindText(trimmedSessionId, to: statement, index: Int32(binders.count + 1))
    }
    notifyDidChange(touchedTables: ["terminal_sessions"])
  }

  /// Optimistic local write for the snooze visibility overlay (`snoozed_until`,
  /// `snoozed_at`) and the woke marker. The phone is a controller and never owns
  /// these values — the host's remote command is the source of truth and
  /// reconciles over sync — but writing locally first keeps the row from
  /// flickering back for a round trip.
  ///
  /// The settle columns (`settled_at`, `settle_override`, `settle_source`) are
  /// deliberately NOT writable from here — they are host-authoritative and a
  /// replicating write can defeat a host rejection by CRDT merge. See
  /// `PendingSessionSettleStates.swift` for the replacement.
  ///
  /// Each parameter is a two-level optional so "leave alone" and "clear" are
  /// distinguishable: `nil` skips the column, `.some(nil)` sets it to NULL,
  /// `.some(value)` writes the value.
  func updateSessionSnoozeOverlay(
    sessionId: String,
    snoozedUntil: String?? = nil,
    snoozedAt: String?? = nil,
    wokeAt: String?? = nil,
    wokeReason: String?? = nil
  ) throws {
    try withLock {
      try updateSessionSnoozeOverlayLocked(
        sessionId: sessionId,
        snoozedUntil: snoozedUntil,
        snoozedAt: snoozedAt,
        wokeAt: wokeAt,
        wokeReason: wokeReason
      )
    }
  }

  private func updateSessionSnoozeOverlayLocked(
    sessionId: String,
    snoozedUntil: String?? = nil,
    snoozedAt: String?? = nil,
    wokeAt: String?? = nil,
    wokeReason: String?? = nil
  ) throws {
    guard db != nil else { return }
    let trimmedSessionId = sessionId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedSessionId.isEmpty else { return }

    var assignments: [String] = []
    var values: [String?] = []

    func assign(_ column: String, _ update: String??) {
      guard let update else { return }
      assignments.append("\(column) = ?")
      values.append(update)
    }

    assign("snoozed_until", snoozedUntil)
    assign("snoozed_at", snoozedAt)
    assign("woke_at", wokeAt)
    assign("woke_reason", wokeReason)

    guard !assignments.isEmpty else { return }
    _ = try execute("update terminal_sessions set \(assignments.joined(separator: ", ")) where id = ?") { statement in
      for (offset, value) in values.enumerated() {
        let index = Int32(offset + 1)
        if let value {
          try self.bindText(value, to: statement, index: index)
        } else {
          sqlite3_bind_null(statement, index)
        }
      }
      try self.bindText(trimmedSessionId, to: statement, index: Int32(values.count + 1))
    }
    notifyDidChange(touchedTables: ["terminal_sessions"])
  }

  func fetchComputerUseArtifacts(ownerKind: String, ownerId: String) -> [ComputerUseArtifactSummary] {
    withLock { fetchComputerUseArtifactsLocked(filter: .owner(kind: ownerKind, id: ownerId)) }
  }

  /// One proof record by id, from any owner in the current project. An answer
  /// can cite proof another chat in the same project filed.
  func fetchComputerUseArtifact(id artifactId: String) -> ComputerUseArtifactSummary? {
    withLock { fetchComputerUseArtifactsLocked(filter: .artifact(id: artifactId)).first }
  }

  private enum ComputerUseArtifactFilter {
    case owner(kind: String, id: String)
    case artifact(id: String)
  }

  private func fetchComputerUseArtifactsLocked(filter: ComputerUseArtifactFilter) -> [ComputerUseArtifactSummary] {
    let projectIds = currentProjectScopeIds()
    guard !projectIds.isEmpty else { return [] }
    let projectPlaceholders = Array(repeating: "?", count: projectIds.count).joined(separator: ", ")
    let filterClause: String
    switch filter {
    case .owner:
      filterClause = "and l.owner_kind = ? and l.owner_id = ?"
    case .artifact:
      filterClause = "and a.id = ?"
    }

    let sql = """
      select a.id, a.artifact_kind, a.backend_style, a.backend_name, a.source_tool_name, a.original_type,
             a.title, a.description, a.uri, a.storage_kind, a.mime_type, a.metadata_json, a.lane_id, a.created_at,
             l.owner_kind, l.owner_id, l.relation
        from computer_use_artifacts a
        inner join computer_use_artifact_links l on l.artifact_id = a.id
       where a.project_id in (\(projectPlaceholders))
         and l.project_id in (\(projectPlaceholders))
         \(filterClause)
       order by a.created_at asc
    """

    return query(sql, bind: { [self] statement in
      var index: Int32 = 1
      for projectId in projectIds {
        try self.bindText(projectId, to: statement, index: index)
        index += 1
      }
      for projectId in projectIds {
        try self.bindText(projectId, to: statement, index: index)
        index += 1
      }
      switch filter {
      case .owner(let kind, let id):
        try self.bindText(kind, to: statement, index: index)
        index += 1
        try self.bindText(id, to: statement, index: index)
      case .artifact(let id):
        try self.bindText(id, to: statement, index: index)
      }
    }, map: { statement in
      ComputerUseArtifactRow(
        id: stringValue(statement, index: 0) ?? "",
        artifactKind: stringValue(statement, index: 1) ?? "",
        backendStyle: stringValue(statement, index: 2) ?? "",
        backendName: stringValue(statement, index: 3) ?? "",
        sourceToolName: stringValue(statement, index: 4),
        originalType: stringValue(statement, index: 5),
        title: stringValue(statement, index: 6) ?? "",
        description: stringValue(statement, index: 7),
        uri: stringValue(statement, index: 8) ?? "",
        storageKind: stringValue(statement, index: 9) ?? "",
        mimeType: stringValue(statement, index: 10),
        metadataJson: stringValue(statement, index: 11),
        laneId: stringValue(statement, index: 12),
        createdAt: stringValue(statement, index: 13) ?? "",
        ownerKind: stringValue(statement, index: 14) ?? "",
        ownerId: stringValue(statement, index: 15) ?? "",
        relation: stringValue(statement, index: 16) ?? "attached_to"
      )
    }).map { row in
      let reviewMetadata = decodeJson(row.metadataJson, as: ComputerUseArtifactReviewMetadata.self)
      return ComputerUseArtifactSummary(
        id: row.id,
        artifactKind: row.artifactKind,
        backendStyle: row.backendStyle,
        backendName: row.backendName,
        sourceToolName: row.sourceToolName,
        originalType: row.originalType,
        title: row.title,
        description: row.description,
        uri: row.uri,
        storageKind: row.storageKind,
        mimeType: row.mimeType,
        metadataJson: row.metadataJson,
        laneId: row.laneId,
        createdAt: row.createdAt,
        ownerKind: row.ownerKind,
        ownerId: row.ownerId,
        relation: row.relation,
        reviewState: reviewMetadata?.reviewState,
        workflowState: reviewMetadata?.workflowState,
        reviewNote: reviewMetadata?.reviewNote
      )
    }
  }

  func fetchPullRequests() -> [PrSummary] {
    withLock { fetchPullRequestsLocked() }
  }

  private func fetchPullRequestsLocked() -> [PrSummary] {
    guard let projectId = currentProjectIdLocked() else { return [] }
    let sql = """
      select pr.id, pr.lane_id, pr.project_id, pr.repo_owner, pr.repo_name, pr.github_pr_number,
             pr.github_url, pr.github_node_id,
             title, state, base_branch, head_branch, checks_status, review_status, additions, deletions,
             last_synced_at, created_at, updated_at, merged_at, stack_snapshot.stack_json,
             pr.checks_reason, pr.checks_missing_required
        from pull_requests pr
        left join pull_request_stack_snapshots stack_snapshot on stack_snapshot.pr_id = pr.id
       where pr.project_id = ?
       order by pr.updated_at desc
    """
    return query(sql, bind: { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
    }) { statement in
      PrSummary(
        id: stringValue(statement, index: 0) ?? "",
        laneId: stringValue(statement, index: 1) ?? "",
        projectId: stringValue(statement, index: 2) ?? "",
        repoOwner: stringValue(statement, index: 3) ?? "",
        repoName: stringValue(statement, index: 4) ?? "",
        githubPrNumber: Int(sqlite3_column_int64(statement, 5)),
        githubUrl: stringValue(statement, index: 6) ?? "",
        githubNodeId: stringValue(statement, index: 7),
        title: stringValue(statement, index: 8) ?? "",
        state: stringValue(statement, index: 9) ?? "open",
        baseBranch: stringValue(statement, index: 10) ?? "",
        headBranch: stringValue(statement, index: 11) ?? "",
        checksStatus: stringValue(statement, index: 12) ?? "none",
        reviewStatus: stringValue(statement, index: 13) ?? "none",
        additions: Int(sqlite3_column_int64(statement, 14)),
        deletions: Int(sqlite3_column_int64(statement, 15)),
        lastSyncedAt: stringValue(statement, index: 16),
        createdAt: stringValue(statement, index: 17) ?? "",
        updatedAt: stringValue(statement, index: 18) ?? "",
        mergedAt: stringValue(statement, index: 19),
        stack: decodeJson(
          stringValue(statement, index: 20),
          as: GitHubPrStackMembership.self
        ),
        checksReason: stringValue(statement, index: 21),
        checksMissingRequired: decodeJson(stringValue(statement, index: 22), as: [String].self)
      )
    }
  }

  func fetchPullRequestListItems() -> [PullRequestListItem] {
    fetchPullRequestListItems(forLane: nil)
  }

  func fetchPullRequestListItems(forLane laneId: String?) -> [PullRequestListItem] {
    withLock { fetchPullRequestListItemsLocked(forLane: laneId) }
  }

  private func fetchPullRequestListItemsLocked(forLane laneId: String?) -> [PullRequestListItem] {
    guard let projectId = currentProjectIdLocked() else { return [] }
    // The chat-link table arrived with the multi-PR-per-chat work; a phone
    // synced against an older host simply has no rows (or no table), and every
    // PR then falls back to the branch rule exactly as it did before.
    let hasChatSessionLinks = hasTable(named: "pull_request_chat_sessions")
      && tableHasColumn(tableName: "pull_request_chat_sessions", columnName: "pr_id")
      && tableHasColumn(tableName: "pull_request_chat_sessions", columnName: "session_id")
      // `project_id` is not optional here: the guarded select filters on
      // `pcs.project_id`, so a table carrying only the other two columns would
      // pass this check and then fail the WHOLE query with "no such column".
      // Every column the select names must be proven before it is spliced in.
      && tableHasColumn(tableName: "pull_request_chat_sessions", columnName: "project_id")

    // Unlink tombstones arrived with stack-link offers; an older host has no
    // table, and every PR then falls back exactly as it did before.
    let hasChatSessionDismissals = hasTable(named: "pull_request_chat_session_dismissals")
      && tableHasColumn(tableName: "pull_request_chat_session_dismissals", columnName: "pr_id")
      && tableHasColumn(tableName: "pull_request_chat_session_dismissals", columnName: "session_id")
      && tableHasColumn(tableName: "pull_request_chat_session_dismissals", columnName: "project_id")

    // A correlated scalar subquery rather than a join: joining a one-to-many
    // table would fan a PR out into one row per linked chat. Order is unspecified
    // and does not matter — every reader tests membership, never position.
    let chatSessionSelect = hasChatSessionLinks
      ? """
             (select group_concat(pcs.session_id, char(10))
                from pull_request_chat_sessions pcs
               where pcs.project_id = pr.project_id
                 and pcs.pr_id = pr.id),
      """
      : """
             null as chat_session_ids,
      """

    let dismissedSessionSelect = hasChatSessionDismissals
      ? """
             (select group_concat(pcs.session_id, char(10))
                from pull_request_chat_session_dismissals pcs
               where pcs.project_id = pr.project_id
                 and pcs.pr_id = pr.id),
      """
      : """
             null as dismissed_chat_session_ids,
      """

    // Linked chats that live on another lane (a stack coordinator linking every
    // layer). Mirrors `PrSummary.crossLaneChatSessionIds`: those links do not
    // take the PR away from the chats on its own lane. The edge's `lane_id` is
    // the PR's lane, so the chat's lane comes from its session row.
    let crossLaneSessionSelect = hasChatSessionLinks
      && hasTable(named: "terminal_sessions")
      && tableHasColumn(tableName: "terminal_sessions", columnName: "id")
      && tableHasColumn(tableName: "terminal_sessions", columnName: "lane_id")
      ? """
             (select group_concat(pcs.session_id, char(10))
                from pull_request_chat_sessions pcs
                join terminal_sessions ts on ts.id = pcs.session_id
               where pcs.project_id = pr.project_id
                 and pcs.pr_id = pr.id
                 and ts.lane_id is not null
                 and ts.lane_id <> pr.lane_id)
      """
      : """
             null as cross_lane_chat_session_ids
      """

    let sql = """
      select pr.id,
             pr.lane_id,
             l.name,
             pr.project_id,
             pr.repo_owner,
             pr.repo_name,
             pr.github_pr_number,
             pr.github_url,
             pr.title,
             pr.state,
             pr.base_branch,
             pr.head_branch,
             pr.checks_status,
             pr.review_status,
             pr.additions,
             pr.deletions,
             pr.last_synced_at,
             pr.created_at,
             pr.updated_at,
             stack_snapshot.stack_json,
             pr.checks_reason,
             pr.checks_missing_required,
    \(chatSessionSelect)
             null, null, null, null, 0, null, null, null,
    \(dismissedSessionSelect)
    \(crossLaneSessionSelect)
        from pull_requests pr
        left join lanes l on l.id = pr.lane_id and l.project_id = pr.project_id
        left join pull_request_stack_snapshots stack_snapshot on stack_snapshot.pr_id = pr.id
    """
    let filteredSQL: String
    if laneId == nil {
      filteredSQL = sql + " where pr.project_id = ? order by pr.updated_at desc"
    } else {
      filteredSQL = sql + " where pr.project_id = ? and pr.lane_id = ? order by pr.updated_at desc"
    }

    let bindFn: (OpaquePointer) throws -> Void = { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
      if let laneId {
        try self.bindText(laneId, to: statement, index: 2)
      }
    }

    return query(filteredSQL, bind: bindFn) { statement in
      let row = PullRequestListItemRow(
        id: stringValue(statement, index: 0) ?? "",
        laneId: stringValue(statement, index: 1) ?? "",
        laneName: stringValue(statement, index: 2),
        projectId: stringValue(statement, index: 3) ?? "",
        repoOwner: stringValue(statement, index: 4) ?? "",
        repoName: stringValue(statement, index: 5) ?? "",
        githubPrNumber: Int(sqlite3_column_int64(statement, 6)),
        githubUrl: stringValue(statement, index: 7) ?? "",
        title: stringValue(statement, index: 8) ?? "",
        state: stringValue(statement, index: 9) ?? "open",
        baseBranch: stringValue(statement, index: 10) ?? "",
        headBranch: stringValue(statement, index: 11) ?? "",
        checksStatus: stringValue(statement, index: 12) ?? "none",
        reviewStatus: stringValue(statement, index: 13) ?? "none",
        additions: Int(sqlite3_column_int64(statement, 14)),
        deletions: Int(sqlite3_column_int64(statement, 15)),
        lastSyncedAt: stringValue(statement, index: 16),
        createdAt: stringValue(statement, index: 17) ?? "",
        updatedAt: stringValue(statement, index: 18) ?? "",
        groupId: stringValue(statement, index: 23),
        groupType: stringValue(statement, index: 24),
        groupName: stringValue(statement, index: 25),
        groupPosition: columnIsNull(statement, index: 26) ? nil : Int(sqlite3_column_int64(statement, 26)),
        groupCount: Int(sqlite3_column_int64(statement, 27)),
        workflowDisplayState: stringValue(statement, index: 28),
        cleanupState: stringValue(statement, index: 29),
        linkedWorkflowGroupId: stringValue(statement, index: 30)
      )

      return PullRequestListItem(
        id: row.id,
        laneId: row.laneId,
        laneName: row.laneName,
        projectId: row.projectId,
        repoOwner: row.repoOwner,
        repoName: row.repoName,
        githubPrNumber: row.githubPrNumber,
        githubUrl: row.githubUrl,
        title: row.title,
        state: row.state,
        baseBranch: row.baseBranch,
        headBranch: row.headBranch,
        checksStatus: row.checksStatus,
        reviewStatus: row.reviewStatus,
        additions: row.additions,
        deletions: row.deletions,
        lastSyncedAt: row.lastSyncedAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        adeKind: "single",
        linkedGroupId: row.linkedWorkflowGroupId ?? row.groupId,
        linkedGroupType: row.groupType,
        linkedGroupName: row.groupName,
        linkedGroupPosition: row.groupPosition,
        linkedGroupCount: row.groupCount,
        workflowDisplayState: row.workflowDisplayState,
        cleanupState: row.cleanupState,
        stack: decodeJson(
          stringValue(statement, index: 19),
          as: GitHubPrStackMembership.self
        ),
        checksReason: stringValue(statement, index: 20),
        checksMissingRequired: decodeJson(stringValue(statement, index: 21), as: [String].self),
        chatSessionIds: newlineSeparatedIds(statement, index: 22),
        dismissedChatSessionIds: newlineSeparatedIds(statement, index: 31),
        crossLaneChatSessionIds: newlineSeparatedIds(statement, index: 32)
      )
    }
  }

  func fetchPullRequestSnapshot(prId: String) -> PullRequestSnapshot? {
    withLock { fetchPullRequestSnapshotLocked(prId: prId) }
  }

  private func fetchPullRequestSnapshotLocked(prId: String) -> PullRequestSnapshot? {
    guard let projectId = currentProjectIdLocked() else { return nil }
    let sql = """
      select s.detail_json, s.status_json, s.checks_json, s.reviews_json, s.comments_json, s.files_json, s.commits_json
        from pull_request_snapshots s
        join pull_requests pr on pr.id = s.pr_id
       where s.pr_id = ?
         and pr.project_id = ?
       limit 1
    """
    guard let row = querySingle(sql, bind: { [self] statement in
      try self.bindText(prId, to: statement, index: 1)
      try self.bindText(projectId, to: statement, index: 2)
    }, map: { statement in
      PullRequestSnapshotRow(
        detailJson: stringValue(statement, index: 0),
        statusJson: stringValue(statement, index: 1),
        checksJson: stringValue(statement, index: 2),
        reviewsJson: stringValue(statement, index: 3),
        commentsJson: stringValue(statement, index: 4),
        filesJson: stringValue(statement, index: 5),
        commitsJson: stringValue(statement, index: 6)
      )
    }) else {
      return nil
    }

    let checks = decodeJson(row.checksJson, as: [PrCheck].self)
    let reviews = decodeJson(row.reviewsJson, as: [PrReview].self)
    let comments = decodeJson(row.commentsJson, as: [PrComment].self)
    let files = decodeJson(row.filesJson, as: [PrFile].self)
    var populated: Set<String> = []
    if checks != nil { populated.insert("checks") }
    if reviews != nil { populated.insert("reviews") }
    if comments != nil { populated.insert("comments") }
    if files != nil { populated.insert("files") }
    return PullRequestSnapshot(
      detail: decodeJson(row.detailJson, as: PrDetail.self),
      status: decodeJson(row.statusJson, as: PrStatus.self),
      checks: checks ?? [],
      reviews: reviews ?? [],
      comments: comments ?? [],
      files: files ?? [],
      commits: decodeJson(row.commitsJson, as: [PrCommit].self),
      populatedArrayParts: populated
    )
  }

  /// Caches a live-fetched snapshot for a mapped PR in `pull_request_snapshots`
  /// without emitting local CRR changes or bumping the PR list projection
  /// revision (which would re-trigger the detail screen's reload task).
  func savePullRequestSnapshot(prId: String, snapshot: PullRequestSnapshot) throws {
    try withLock {
      guard db != nil, let projectId = currentProjectIdLocked() else { return }
      let exists = querySingle(
        "select 1 from pull_requests where id = ? and project_id = ? limit 1",
        bind: { [self] statement in
          try self.bindText(prId, to: statement, index: 1)
          try self.bindText(projectId, to: statement, index: 2)
        },
        map: { _ in true }
      ) == true
      guard exists else { return }

      let previousCaptureState = shouldCaptureLocalChanges
      shouldCaptureLocalChanges = false
      defer { shouldCaptureLocalChanges = previousCaptureState }

      let checksToStore: [PrCheck]? = snapshot.populatedArrayParts == nil || snapshot.hasPopulatedArrayPart("checks") ? snapshot.checks : nil
      let reviewsToStore: [PrReview]? = snapshot.populatedArrayParts == nil || snapshot.hasPopulatedArrayPart("reviews") ? snapshot.reviews : nil
      let commentsToStore: [PrComment]? = snapshot.populatedArrayParts == nil || snapshot.hasPopulatedArrayPart("comments") ? snapshot.comments : nil
      let filesToStore: [PrFile]? = snapshot.populatedArrayParts == nil || snapshot.hasPopulatedArrayPart("files") ? snapshot.files : nil

      _ = try execute("""
        insert into pull_request_snapshots(
          pr_id, detail_json, status_json, checks_json, reviews_json, comments_json, files_json, commits_json, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(pr_id) do update set
          detail_json = coalesce(excluded.detail_json, pull_request_snapshots.detail_json),
          status_json = coalesce(excluded.status_json, pull_request_snapshots.status_json),
          checks_json = coalesce(excluded.checks_json, pull_request_snapshots.checks_json),
          reviews_json = coalesce(excluded.reviews_json, pull_request_snapshots.reviews_json),
          comments_json = coalesce(excluded.comments_json, pull_request_snapshots.comments_json),
          files_json = coalesce(excluded.files_json, pull_request_snapshots.files_json),
          commits_json = coalesce(excluded.commits_json, pull_request_snapshots.commits_json),
          updated_at = excluded.updated_at
      """) { statement in
        try bindText(prId, to: statement, index: 1)
        try bindOptionalJson(snapshot.detail, to: statement, index: 2)
        try bindOptionalJson(snapshot.status, to: statement, index: 3)
        try bindOptionalJson(checksToStore, to: statement, index: 4)
        try bindOptionalJson(reviewsToStore, to: statement, index: 5)
        try bindOptionalJson(commentsToStore, to: statement, index: 6)
        try bindOptionalJson(filesToStore, to: statement, index: 7)
        try bindOptionalJson(snapshot.commits, to: statement, index: 8)
        try bindText(ISO8601DateFormatter().string(from: Date()), to: statement, index: 9)
      }
    }
  }

  func executeSqlForTesting(_ sql: String) throws {
    try withLock {
      try exec(sql)
      notifyDidChange()
    }
  }

  func hasHydratedControllerData() -> Bool {
    withLock { hasHydratedControllerDataLocked() }
  }

  private func hasHydratedControllerDataLocked() -> Bool {
    let laneCount = hasTable(named: "lanes") ? (queryInt64("select count(*) from lanes") ?? 0) : 0
    let sessionCount = hasTable(named: "terminal_sessions") ? (queryInt64("select count(*) from terminal_sessions") ?? 0) : 0
    let pullRequestCount = hasTable(named: "pull_requests") ? (queryInt64("select count(*) from pull_requests") ?? 0) : 0
    return laneCount > 0 || sessionCount > 0 || pullRequestCount > 0
  }

  private func migrateAndPrepare() throws {
    try exec("pragma journal_mode = wal")
    try exec("pragma synchronous = normal")
    try exec("pragma busy_timeout = 5000")

    // Before the bootstrap: its `alter table ... add column` steps record
    // the columns whose stored changes need a replay.
    try run("""
      create table if not exists \(DatabaseService.pendingColumnReplaysTable) (
        table_name text not null,
        column_name text not null,
        primary key (table_name, column_name)
      )
    """)
    let bootstrapSQL = try loadBootstrapSQL()
    try executeBootstrapSQL(bootstrapSQL)
    try ensureHydrationProjectionColumns()
    try ensureSyncMetadataTables()
    try ensureCrrTables()
    try repairPullRequestProjectionIntegrity()

    let desiredSiteId = localSiteId()
    cachedSiteIdHex = desiredSiteId
    cachedSiteIdBlob = Data(hex: desiredSiteId) ?? Data()
    try forceSiteId(desiredSiteId)
    if readCurrentSiteId() != desiredSiteId {
      closeLocked()
      try openConnection(at: dbURL)
      try exec("pragma journal_mode = wal")
      try exec("pragma synchronous = normal")
      try exec("pragma busy_timeout = 5000")
      try ensureSyncMetadataTables()
      try forceSiteId(desiredSiteId)
    }
    localDbVersion = readMaxDbVersion()
  }

  private func repairPullRequestProjectionIntegrity() throws {
    guard hasTable(named: "pull_requests") else { return }

    let previousCaptureState = shouldCaptureLocalChanges
    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = previousCaptureState }

    for tableName in [
      "pull_request_snapshots",
      "pull_request_chat_sessions",
      "pull_request_chat_session_dismissals",
    ] where hasTable(named: tableName) && tableHasColumn(tableName: tableName, columnName: "pr_id") {
      try exec("""
        delete from \(tableName)
         where pr_id is not null
           and not exists (
             select 1
               from pull_requests
              where pull_requests.id = \(tableName).pr_id
           )
      """)
    }
  }

  private func ensureHydrationProjectionColumns() throws {
    // A desktop can write this CRR column while pausing a scheduled send for a
    // chat that continues on another machine. The phone must accept it even
    // though it does not read the value.
    try ensureColumn(
      tableName: "prompt_stashes",
      columnName: "move_away_held_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "attached_root_path",
      definition: "text"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "is_edit_protected",
      definition: "integer not null default 0"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "color",
      definition: "text"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "icon",
      definition: "text"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "tags_json",
      definition: "text"
    )
    try ensureColumn(
      tableName: "lanes",
      columnName: "folder",
      definition: "text"
    )
    // Who made the lane (`LaneCreator` JSON; null is unknown). The brain writes
    // it at creation; a changeset that carries it fails to apply without it.
    try ensureColumn(
      tableName: "lanes",
      columnName: "created_by_json",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "lane_name",
      definition: "text not null default ''"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "resume_command",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "resume_metadata_json",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "manually_named",
      definition: "integer not null default 0"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "runtime_state",
      definition: "text not null default 'running'"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "chat_idle_since_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "chat_session_id",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "pending_input_item_id",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "archived_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settled_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "status_note",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "activity_status_json",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "activity_status_changed_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "attention_requested_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "attention_message",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "attention_source",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "last_turn_failed_at",
      definition: "text"
    )
    // Settle override, the optional per-turn Jev hint, and snooze visibility
    // overlay. Must mirror the desktop schema (kvDb.ts): `terminal_sessions` replicates through
    // cr-sqlite, and a column the phone does not know about surfaces as a
    // changeset-apply error here rather than failing on desktop. All nullable
    // with no unique index — `crsql_as_crr` rejects non-PK unique indices.
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settle_override",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settle_source",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settle_nudge_turn_id",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settle_nudge_done_probability",
      definition: "real"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "settle_nudge_dismissed_turn_id",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "snoozed_until",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "snoozed_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "woke_at",
      definition: "text"
    )
    try ensureColumn(
      tableName: "terminal_sessions",
      columnName: "woke_reason",
      definition: "text"
    )
    // `computer_use_artifacts` is CRR-synced. Desktop captures now stamp their
    // owning lane, so the phone must know the nullable column before applying
    // that changeset. Older hosts simply leave it null.
    try ensureColumn(
      tableName: "computer_use_artifacts",
      columnName: "lane_id",
      definition: "text"
    )
    if hasTable(named: "computer_use_artifacts") {
      try exec(
        "create index if not exists idx_computer_use_artifacts_lane on computer_use_artifacts(project_id, lane_id)"
      )
    }
    try exec("""
      create table if not exists lane_list_snapshots (
        lane_id text primary key,
        snapshot_json text not null,
        updated_at text not null,
        foreign key(lane_id) references lanes(id)
      )
    """)
    try exec("create index if not exists idx_lane_list_snapshots_updated_at on lane_list_snapshots(updated_at)")
    try exec("""
      create table if not exists lane_detail_snapshots (
        lane_id text primary key,
        detail_json text not null,
        updated_at text not null,
        foreign key(lane_id) references lanes(id)
      )
    """)
    try exec("create index if not exists idx_lane_detail_snapshots_updated_at on lane_detail_snapshots(updated_at)")
    try ensurePullRequestProjectionTables()

    for col in [
      "execution_lane_id", "supervisor_identity_key", "review_ready_reason",
      "pr_state", "pr_checks_status", "pr_review_status",
      "latest_review_note", "route_context_json", "execution_context_json",
    ] {
      try ensureColumn(tableName: "linear_workflow_runs", columnName: col, definition: "text")
    }


    try exec("create index if not exists idx_pull_requests_project_updated on pull_requests(project_id, updated_at desc)")
    try ensureColumn(tableName: "worker_agents", columnName: "linear_identity_json", definition: "text not null default '{}'")
  }

  private func ensurePullRequestProjectionTables() throws {
    try exec("""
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
        merged_at text,
        last_polled_at text,
        head_sha text
      )
    """)
    // `pull_requests` replicates through cr-sqlite, and a column the phone does not know
    // about surfaces as a changeset-apply error here rather than failing on desktop —
    // which nacks the whole batch and freezes sync for this device until an app update
    // ships. Every column desktop can write MUST be mirrored below, whether or not any
    // Swift view reads it. All nullable with no unique index: `crsql_as_crr` rejects
    // non-PK unique indices.
    try ensureColumn(tableName: "pull_requests", columnName: "last_polled_at", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "head_sha", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "creation_strategy", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "merged_at", definition: "text")
    // Desktop has written these two since the merge-conflict/behind-base work, but they
    // were never mirrored here — an unrelated pre-existing gap, fixed while we are in
    // this block for the same reason.
    try ensureColumn(tableName: "pull_requests", columnName: "merge_conflicts", definition: "integer")
    try ensureColumn(tableName: "pull_requests", columnName: "behind_base_by", definition: "integer")
    // Soft detach: a merged PR keeps its row after its lane is deleted, so the phone's
    // merged list can show `was: <lane>` instead of an anonymous GitHub row.
    try ensureColumn(tableName: "pull_requests", columnName: "detached_at", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "detached_lane_name", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "detached_lane_color", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "detached_provenance", definition: "text")
    // How the PR shipped.
    try ensureColumn(tableName: "pull_requests", columnName: "merged_by_login", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "merged_by_avatar_url", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "merge_method", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "commit_count", definition: "integer")
    try ensureColumn(tableName: "pull_requests", columnName: "changed_files", definition: "integer")
    // ADE-135: the checks rollup now carries its own explanation and the required
    // contexts that never reported, so "CI passed" can no longer stand in for
    // "nothing ran". `checks_missing_required` is a JSON array of context names.
    try ensureColumn(tableName: "pull_requests", columnName: "checks_reason", definition: "text")
    try ensureColumn(tableName: "pull_requests", columnName: "checks_missing_required", definition: "text")
    // The head commit a PR had when it merged, so a lane built on that work can be told to rebase.
    try ensureColumn(tableName: "pull_requests", columnName: "merged_head_sha", definition: "text")
    try exec("""
      create table if not exists pull_request_chat_sessions (
        id text primary key,
        project_id text not null,
        pr_id text not null,
        lane_id text not null,
        session_id text not null,
        created_at text not null,
        updated_at text not null
      )
    """)
    try exec("create index if not exists idx_pull_request_chat_sessions_pr on pull_request_chat_sessions(project_id, pr_id)")
    try exec("create index if not exists idx_pull_request_chat_sessions_session on pull_request_chat_sessions(project_id, session_id)")
    try exec("create index if not exists idx_pull_request_chat_sessions_lane on pull_request_chat_sessions(project_id, lane_id)")
    try exec("""
      create table if not exists pull_request_chat_session_dismissals (
        id text primary key,
        project_id text not null,
        pr_id text not null,
        session_id text not null,
        created_at text not null,
        updated_at text not null
      )
    """)
    try exec("create index if not exists idx_pull_request_chat_session_dismissals_pr on pull_request_chat_session_dismissals(project_id, pr_id)")
    try exec("create index if not exists idx_pull_request_chat_session_dismissals_session on pull_request_chat_session_dismissals(project_id, session_id)")
    try exec("""
      create table if not exists pull_request_snapshots (
        pr_id text primary key,
        detail_json text,
        status_json text,
        checks_json text,
        reviews_json text,
        comments_json text,
        files_json text,
        updated_at text not null
      )
    """)
    try exec("create index if not exists idx_pull_request_snapshots_updated_at on pull_request_snapshots(updated_at)")
    try ensureColumn(tableName: "pull_request_snapshots", columnName: "commits_json", definition: "text")
    try exec("""
      create table if not exists pull_request_stack_snapshots (
        pr_id text primary key,
        stack_json text
      )
    """)
    // The desktop no longer writes AI PR summaries; drop the old empty cache.
    try exec("drop table if exists pull_request_ai_summaries")
  }

  private func ensureColumn(tableName: String, columnName: String, definition: String) throws {
    guard hasTable(named: tableName), !tableHasColumn(tableName: tableName, columnName: columnName) else { return }
    try exec("alter table \(tableName) add column \(columnName) \(definition)")
  }

  private func openConnection(at url: URL) throws {
    var opened: OpaquePointer?
    let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
    guard sqlite3_open_v2(url.path, &opened, flags, nil) == SQLITE_OK, let opened else {
      let message = sqlite3_errmsg(opened).map { String(cString: $0) } ?? "Unable to open SQLite database."
      sqlite3_close(opened)
      throw sqliteError(message)
    }
    db = opened
    try exec("pragma foreign_keys = on")
    try registerInternalFunctions()
    localDbVersion = readMaxDbVersion()
  }

  private func deleteStalePullRequestRows(projectId: String, keeping prIds: [String]) throws {
    let childTables = [
      "pull_request_snapshots",
      "pull_request_stack_snapshots",
      "pull_request_chat_sessions",
      "pull_request_chat_session_dismissals",
    ]

    if prIds.isEmpty {
      for table in childTables where hasTable(named: table) {
        _ = try execute("delete from \(table) where pr_id in (select id from pull_requests where project_id = ?)") { statement in
          try bindText(projectId, to: statement, index: 1)
        }
      }
      _ = try execute("delete from pull_requests where project_id = ?") { statement in
        try bindText(projectId, to: statement, index: 1)
      }
      return
    }

    let placeholders = Array(repeating: "?", count: prIds.count).joined(separator: ", ")
    func bindProjectAndPrIds(_ statement: OpaquePointer) throws {
      try bindText(projectId, to: statement, index: 1)
      for (index, prId) in prIds.enumerated() {
        try bindText(prId, to: statement, index: Int32(index + 2))
      }
    }

    for table in childTables where hasTable(named: table) {
      _ = try execute("""
        delete from \(table)
         where pr_id in (
           select id from pull_requests
            where project_id = ?
              and id not in (\(placeholders))
         )
      """, bind: bindProjectAndPrIds)
    }

    _ = try execute("""
      delete from pull_requests
       where project_id = ?
         and id not in (\(placeholders))
    """, bind: bindProjectAndPrIds)
  }

  private func loadBootstrapSQL() throws -> String {
    if let bootstrapSQLOverride {
      return bootstrapSQLOverride
    }
    let bundles = [Bundle.main, Bundle(for: DatabaseService.self)]
    for bundle in bundles {
      if let url = bundle.url(forResource: "DatabaseBootstrap", withExtension: "sql"),
         let sql = try? String(contentsOf: url, encoding: .utf8),
         !sql.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        return sql
      }
    }
    throw sqliteError("Database bootstrap SQL resource is missing.")
  }

  private func executeBootstrapSQL(_ sql: String) throws {
    var currentStatement = ""
    for line in sql.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
      currentStatement.append(contentsOf: line)
      currentStatement.append("\n")

      let trimmed = currentStatement.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { continue }

      let isComplete = trimmed.withCString { sqlite3_complete($0) == 1 }
      guard isComplete else { continue }

      try runBootstrapStatement(trimmed)
      currentStatement.removeAll(keepingCapacity: true)
    }

    let trailing = currentStatement.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trailing.isEmpty {
      throw sqliteError("Database bootstrap SQL ended with an incomplete statement.")
    }
  }

  private func runBootstrapStatement(_ sql: String) throws {
    if let target = parseAlterTableAddColumnTarget(sql),
       hasTable(named: target.tableName),
       tableHasColumn(tableName: target.tableName, columnName: target.columnName) {
      return
    }

    do {
      // Keep bootstrap ADD COLUMN migrations on existing CRRs inside the same
      // begin/commit alter path used by the rest of the database adapter.
      try exec(sql)
    } catch {
      let lowered = sql.lowercased()
      let message = (error as NSError).localizedDescription.lowercased()
      // Desktop wraps `alter table ... add column` in try/catch for idempotency;
      // the extracted bootstrap loses that context, so tolerate the re-run here.
      if lowered.contains("alter table"), lowered.contains("add column"),
         message.contains("duplicate column name") {
        return
      }
      throw error
    }
  }

  private func ensureCrrTables() throws {
    // One-time cleanup: excluded cache/snapshot tables should not participate
    // in phone-side CRDT at all. Drop their CRR metadata and pending changes
    // so they only flow through explicit hydration commands.
    for cacheTable in DatabaseService.excludedCrrTables where hasTable(named: "\(cacheTable)__crsql_clock") || hasTable(named: "\(cacheTable)__crsql_pks") {
      try dropCrrTriggers(for: cacheTable)
      try exec("drop table if exists \(quoteIdentifier("\(cacheTable)__crsql_clock"))")
      try exec("drop table if exists \(quoteIdentifier("\(cacheTable)__crsql_pks"))")
      _ = try execute("delete from crsql_master where tbl_name = ?") { statement in
        try bindText(cacheTable, to: statement, index: 1)
      }
      _ = try execute("delete from crsql_changes where [table] = ?") { statement in
        try bindText(cacheTable, to: statement, index: 1)
      }
    }

    if DatabaseService.retiredExecutionTables.contains(where: { hasTable(named: $0) }) {
      _ = try? purgeRetiredTerminalSessions()
    }

    // Older schemas shipped tables that have since been removed. Drop them
    // outright before CRR discovery so upgraded installs cannot export them.
    // Best-effort: `listEligibleCrrTables` already skips missing base tables,
    // so a failed drop here can never block connect.
    for orphan in DatabaseService.droppedIncomingSyncTables where hasTable(named: orphan) {
      try? dropCrrTriggers(for: orphan)
      try? exec("drop table if exists \(quoteIdentifier(orphan))")
      try? exec("drop table if exists \(quoteIdentifier("\(orphan)__crsql_clock"))")
      try? exec("drop table if exists \(quoteIdentifier("\(orphan)__crsql_pks"))")
      if hasTable(named: "crsql_master") {
        _ = try? execute("delete from crsql_master where tbl_name = ?") { statement in
          try bindText(orphan, to: statement, index: 1)
        }
      }
      if hasTable(named: "crsql_changes") {
        _ = try? execute("delete from crsql_changes where [table] = ?") { statement in
          try bindText(orphan, to: statement, index: 1)
        }
      }
    }

    for tableName in listEligibleCrrTables() {
      if hasTable(named: "\(tableName)__crsql_clock") {
        continue
      }
      try enableCrr(for: tableName)
    }
  }

  @discardableResult
  private func purgeRetiredTerminalSessions() throws -> Int {
    guard hasTable(named: "terminal_sessions") else { return 0 }
    let retiredSessionIds = query(
      "select id from terminal_sessions where tool_type = ?",
      bind: { [self] statement in
        try bindText("run-shell", to: statement, index: 1)
      },
      map: { statement in
        sqlite3_column_text(statement, 0).map { String(cString: $0) } ?? ""
      }
    ).filter { !$0.isEmpty }
    guard !retiredSessionIds.isEmpty else { return 0 }

    let placeholders = retiredSessionIds.map { _ in "?" }.joined(separator: ", ")
    let bindSessionIds: (OpaquePointer) throws -> Void = { [self] statement in
      for (index, sessionId) in retiredSessionIds.enumerated() {
        try bindText(sessionId, to: statement, index: Int32(index + 1))
      }
    }
    if hasTable(named: "session_linear_issues") {
      _ = try execute("delete from session_linear_issues where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "session_github_issues") {
      _ = try execute("delete from session_github_issues where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "session_jira_issues") {
      _ = try execute("delete from session_jira_issues where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "session_deltas") {
      _ = try execute("delete from session_deltas where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "checkpoints") {
      _ = try execute("update checkpoints set session_id = null where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "claude_sessions") {
      _ = try execute("update claude_sessions set chat_session_id = null where chat_session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "pull_request_chat_sessions") {
      _ = try execute("delete from pull_request_chat_sessions where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    if hasTable(named: "pull_request_chat_session_dismissals") {
      _ = try execute("delete from pull_request_chat_session_dismissals where session_id in (\(placeholders))", bind: bindSessionIds)
    }
    _ = try execute("delete from terminal_sessions where id in (\(placeholders))", bind: bindSessionIds)
    return retiredSessionIds.count
  }

  /// Tables that exist on the iOS client only as local read-through caches.
  /// They are populated from sync responses, never edited by the user, and
  /// the host does NOT register them as CRR — so exporting CRDT changes for
  /// them produces "could not find schema information" errors upstream.
  private static let localOnlyCacheTables: Set<String> = [
    "lane_detail_snapshots",
    "lane_list_snapshots",
    "pr_auto_link_ignores",
    DatabaseService.pendingColumnReplaysTable,
  ]

  /// Local bookkeeping: columns an app update added whose stored changes are
  /// not applied yet (see `replayPendingColumnChangesLocked`).
  private static let pendingColumnReplaysTable = "sync_pending_column_replays"

  /// Tables the phone replaces from explicit hydration commands after connect.
  /// Treating them as CRDT tables is redundant and can break first-connect
  /// materialization when the incoming delta stream is not row-complete.
  private static let hydrationOwnedCrrExcludedTables: Set<String> = [
    "files_workspaces",
    "file_directory_snapshots",
    "file_content_snapshots",
    "file_diff_snapshots",
    "file_history_snapshots",
    "lane_state_snapshots",
    "pull_request_snapshots",
  ]

  private static let retiredExecutionTables: [String] = [
    "process_definitions",
    "process_runtime",
    "process_runs",
    "stack_buttons",
  ]

  /// The AI review schema was removed from ADE; older desktop peers may still
  /// export its CRR changesets, so upgraded installs drop the tables outright.
  /// Child-first: an install that never completed CRR conversion still has the
  /// review foreign keys, and a parent drop would fail while children exist.
  private static let retiredReviewTables: [String] = [
    "review_finding_feedback",
    "review_candidate_findings",
    "review_reviewer_runs",
    "review_run_artifacts",
    "review_run_publications",
    "review_findings",
    "review_runs",
    "review_suppressions",
  ]

  /// Tables removed locally that older desktop or phone peers may still export.
  /// Ordered (not a Set) so the drop loop below is deterministic.
  private static let droppedIncomingSyncTables: [String] = retiredExecutionTables
    + retiredReviewTables
    + [
      "queue_landing_state",
      "unified_memories",
      "unified_memories_fts",
      // The PR workflows (rebase tab, integration), children before parents.
      "pr_group_members",
      "pr_groups",
      "integration_proposals",
      "rebase_dismissed",
      "rebase_deferred",
    ]

  private static let excludedCrrTables = localOnlyCacheTables.union(hydrationOwnedCrrExcludedTables)

  private func shouldIgnoreIncomingSyncTable(_ tableName: String) -> Bool {
    // These snapshot tables are fully replaced by explicit hydration after
    // connect, so accepting CRDT deltas for them is redundant and brittle.
    if DatabaseService.hydrationOwnedCrrExcludedTables.contains(tableName) {
      return true
    }
    if DatabaseService.droppedIncomingSyncTables.contains(tableName) {
      return true
    }
    if tableName.hasPrefix("unified_memories_") {
      return true
    }
    return false
  }

  /// Tables seen in incoming changesets that this build's schema lacks.
  /// Their rows are skipped (see applyChanges); exposed so the UI can hint
  /// that an app update unlocks newer data.
  private(set) var skippedUnknownSyncTables: Set<String> = []

  private func listEligibleCrrTables() -> [String] {
    let sql = """
      select name, sql
        from sqlite_master
       where type = 'table'
         and sql is not null
         and name not like 'sqlite_%'
         and name not like 'crsql_%'
         and name not like '%__crsql_clock'
         and name not like '%__crsql_pks'
    """
    let rows = query(sql) { statement in
      (
        name: stringValue(statement, index: 0) ?? "",
        sql: stringValue(statement, index: 1) ?? ""
      )
    }
    // A virtual table (e.g. FTS5) auto-creates hidden "shadow" tables —
    // `<vtab>_data`, `<vtab>_idx`, `<vtab>_docsize`, `<vtab>_config`,
    // `<vtab>_content`. Those are ordinary `type='table'` rows with primary
    // keys, so they slip past the filters above, but SQLite forbids
    // `CREATE TRIGGER` on a shadow table ("cannot create triggers on shadow
    // table") — which is exactly what broke first connect. Mirror SQLite's own
    // `<vtab>_<suffix>` rule and never register CRR on a shadow table.
    let virtualTableNames = rows
      .filter { $0.sql.lowercased().hasPrefix("create virtual table") }
      .map(\.name)
    func isShadowTable(_ name: String) -> Bool {
      virtualTableNames.contains { name.hasPrefix("\($0)_") }
    }
    return rows.filter { row in
      !row.sql.lowercased().hasPrefix("create virtual table")
        && !isShadowTable(row.name)
        && !DatabaseService.excludedCrrTables.contains(row.name)
        && tableHasPrimaryKey(row.name)
    }.map(\.name)
  }

  private func tableHasPrimaryKey(_ tableName: String) -> Bool {
    query("pragma table_info('\(tableName.replacingOccurrences(of: "'", with: "''"))')") { statement in
      sqlite3_column_int(statement, 5) > 0
    }.contains(true)
  }

  private func tableHasColumn(tableName: String, columnName: String) -> Bool {
    let normalizedColumnName = columnName.lowercased()
    return query("pragma table_info('\(tableName.replacingOccurrences(of: "'", with: "''"))')") { statement in
      (stringValue(statement, index: 1) ?? "").lowercased()
    }.contains(normalizedColumnName)
  }

  private func forceSiteId(_ siteId: String) throws {
    guard hasTable(named: "crsql_site_id") else { return }
    let sql = """
      insert into crsql_site_id(site_id, ordinal) values (?, 0)
      on conflict(ordinal) do update set site_id = excluded.site_id
    """
    _ = try execute(sql) { statement in
      try bindHexBlob(siteId, to: statement, index: 1)
    }
  }

  private func readCurrentSiteId() -> String? {
    queryString("select lower(hex(site_id)) from crsql_site_id where ordinal = 0 limit 1")
  }

  private func resetLegacyCacheDatabaseIfNeeded() throws {
    let legacyURL = appURL.appendingPathComponent("ade-ios-local.sqlite")
    guard fileManager.fileExists(atPath: legacyURL.path) else { return }
    let backupURL = appURL.appendingPathComponent("ade-ios-local.sqlite.phase6-backup")
    if !fileManager.fileExists(atPath: backupURL.path) {
      try? fileManager.copyItem(at: legacyURL, to: backupURL)
    }
    try? fileManager.removeItem(at: legacyURL)
    try? fileManager.removeItem(at: URL(fileURLWithPath: "\(legacyURL.path)-shm"))
    try? fileManager.removeItem(at: URL(fileURLWithPath: "\(legacyURL.path)-wal"))
  }

  private func resetDisposableDatabaseIfNeeded(at url: URL) throws {
    guard fileManager.fileExists(atPath: url.path) else { return }
    var scratch: OpaquePointer?
    guard sqlite3_open_v2(url.path, &scratch, SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else {
      sqlite3_close(scratch)
      return
    }
    defer {
      if let scratch {
        sqlite3_close(scratch)
      }
    }

    let tableNames = query(with: scratch, "select name from sqlite_master where type = 'table'") { statement in
      stringValue(statement, index: 0) ?? ""
    }
    let hasCrrMetadata = tableNames.contains(where: { $0 == "crsql_master" || $0 == "crsql_site_id" || $0.hasSuffix("__crsql_clock") })
    let isLegacyCacheOnly = Set(tableNames).isSubset(of: ["cached_json", "sync_metadata", "sqlite_sequence"])
    let hasMalformedReplicaRows = hasMalformedTextPrimaryKeys(in: scratch)
    guard isLegacyCacheOnly || !hasCrrMetadata || hasMalformedReplicaRows else { return }

    let backupURL = url.appendingPathExtension("phase6-backup")
    if !fileManager.fileExists(atPath: backupURL.path) {
      try? fileManager.copyItem(at: url, to: backupURL)
    }
    sqlite3_close(scratch)
    scratch = nil
    try? fileManager.removeItem(at: url)
    try? fileManager.removeItem(at: URL(fileURLWithPath: "\(url.path)-shm"))
    try? fileManager.removeItem(at: URL(fileURLWithPath: "\(url.path)-wal"))
  }

  private func hasMalformedTextPrimaryKeys(in handle: OpaquePointer?) -> Bool {
    let tableNames = query(with: handle, """
      select name
        from sqlite_master
       where type = 'table'
         and name not like 'sqlite_%'
         and name not like 'crsql_%'
         and name not like '%__crsql_clock'
         and name not like '%__crsql_pks'
    """) { statement in
      stringValue(statement, index: 0) ?? ""
    }

    for tableName in tableNames {
      let columns = query(with: handle, "pragma table_info('\(tableName.replacingOccurrences(of: "'", with: "''"))')") { statement in
        (
          name: stringValue(statement, index: 1) ?? "",
          declaredType: (stringValue(statement, index: 2) ?? "").uppercased(),
          pkIndex: Int(sqlite3_column_int(statement, 5))
        )
      }
      guard let primaryKey = columns.sorted(by: { $0.pkIndex < $1.pkIndex }).first(where: { $0.pkIndex > 0 }) else {
        continue
      }
      let looksText = primaryKey.declaredType.isEmpty
        || primaryKey.declaredType.contains("TEXT")
        || primaryKey.declaredType.contains("CHAR")
        || primaryKey.declaredType.contains("CLOB")
      guard looksText else {
        continue
      }

      let malformed = !query(with: handle, """
        select 1
          from \(quoteIdentifier(tableName))
         where typeof(\(quoteIdentifier(primaryKey.name))) = 'blob'
         limit 1
      """) { _ in true }.isEmpty
      if malformed {
        return true
      }
    }

    return false
  }

  private func runtimeState(for status: String) -> String {
    switch status {
    case "running":
      return "running"
    case "disposed":
      return "killed"
    default:
      return "exited"
    }
  }

  func setActiveProjectId(_ projectId: String?) {
    withLock { activeProjectIdOverride = projectId }
  }

  func hasProject(id: String) -> Bool {
    withLock { hasProjectLocked(id: id) }
  }

  private func hasProjectLocked(id: String) -> Bool {
    guard hasTable(named: "projects") else { return false }
    return querySingle(
      "select 1 from projects where id = ? limit 1",
      bind: { [self] statement in
        try self.bindText(id, to: statement, index: 1)
      },
      map: { _ in true }
    ) ?? false
  }

  /// `replicaEpoch`: as for `applyChanges`.
  func upsertMobileProjectCache(_ project: MobileProjectSummary, replicaEpoch: Int? = nil) throws {
    try withLock {
      try requireReplicaEpochLocked(replicaEpoch)
      try upsertMobileProjectCacheLocked(project)
    }
  }

  private func upsertMobileProjectCacheLocked(_ project: MobileProjectSummary) throws {
    guard db != nil else { return }
    guard let rootPath = normalizedProjectCacheRoot(project.rootPath) else {
      throw sqliteError(SyncHydrationMessaging.waitingForProjectData)
    }

    let now = ISO8601DateFormatter().string(from: Date())
    let displayName = nonEmpty(project.displayName)
      ?? rootPath.split(separator: "/").last.map(String.init)
      ?? "Project"
    let defaultBaseRef = nonEmpty(project.defaultBaseRef) ?? "main"
    let lastOpenedAt = nonEmpty(project.lastOpenedAt) ?? now

    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = true }

    _ = try execute("""
      insert into projects (
        id, root_path, display_name, default_base_ref, created_at, last_opened_at
      ) values (?, ?, ?, ?, ?, ?)
      on conflict(id) do update set
        root_path = excluded.root_path,
        display_name = excluded.display_name,
        default_base_ref = excluded.default_base_ref,
        last_opened_at = excluded.last_opened_at
    """) { statement in
      try bindText(project.id, to: statement, index: 1)
      try bindText(rootPath, to: statement, index: 2)
      try bindText(displayName, to: statement, index: 3)
      try bindText(defaultBaseRef, to: statement, index: 4)
      try bindText(now, to: statement, index: 5)
      try bindText(lastOpenedAt, to: statement, index: 6)
    }
    notifyDidChange(touchedTables: ["projects"])
  }

  func listMobileProjects() -> [MobileProjectSummary] {
    withLock { listMobileProjectsLocked() }
  }

  private func listMobileProjectsLocked() -> [MobileProjectSummary] {
    guard hasTable(named: "projects") else { return [] }

    return query("""
      select
        p.id,
        p.display_name,
        p.root_path,
        p.default_base_ref,
        p.last_opened_at,
        coalesce((
          select count(*)
            from lanes l
           where l.project_id = p.id
             and l.archived_at is null
        ), 0) as lane_count
        from projects p
       order by p.last_opened_at desc, p.display_name collate nocase asc
    """) { statement in
      let id = stringValue(statement, index: 0) ?? ""
      let rootPath = stringValue(statement, index: 2)
      let fallbackName = rootPath?
        .split(separator: "/")
        .last
        .map(String.init)
      return MobileProjectSummary(
        id: id,
        displayName: stringValue(statement, index: 1) ?? fallbackName ?? "Project",
        rootPath: rootPath,
        defaultBaseRef: stringValue(statement, index: 3),
        lastOpenedAt: stringValue(statement, index: 4),
        laneCount: Int(sqlite3_column_int64(statement, 5)),
        isAvailable: true,
        isCached: true
      )
    }
  }

  func currentProjectId() -> String? {
    withLock { currentProjectIdLocked() }
  }

  private func currentProjectIdLocked() -> String? {
    if let activeProjectIdOverride {
      return activeProjectIdOverride
    }
    return queryString("select id from projects order by last_opened_at desc, created_at desc limit 1")
  }

  private func currentProjectScopeIds() -> [String] {
    guard let projectId = currentProjectIdLocked() else { return [] }
    let activeRootPath = queryString("select root_path from projects where id = ? limit 1") { [self] statement in
      try self.bindText(projectId, to: statement, index: 1)
    }
    guard let activeRoot = normalizedProjectCacheRoot(activeRootPath) else {
      return [projectId]
    }
    let matchingIds = query("select id, root_path from projects") { statement in
      (
        id: stringValue(statement, index: 0) ?? "",
        rootPath: stringValue(statement, index: 1)
      )
    }
    .filter { row in
      guard !row.id.isEmpty else { return false }
      return normalizedProjectCacheRoot(row.rootPath) == activeRoot
    }
    .map(\.id)

    var ordered = [projectId]
    for id in matchingIds where !ordered.contains(id) {
      ordered.append(id)
    }
    return ordered
  }

  /// Moves lanes from an alias project id to the active project id.
  ///
  /// The phone knows one checkout under two ids. The active id is the catalog
  /// id. Replicated rows carry the machine's own project id. Every lane read
  /// filters by the active id, so a lane with the machine's id is hidden, and
  /// so is every session in it. Hydration writes the active id, but a
  /// replicated change can arrive after hydration and write the machine's id
  /// back.
  ///
  /// Only ids that the current batch names move. The database also keeps the
  /// rows of other paired machines, and an alias matches by root path only.
  /// A wider match can pull another machine's lanes into the active project.
  /// Change capture is off, so this rewrite never goes back to the machine.
  /// Returns true when a row changed.
  private func reconcileLaneProjectScopeLocked(candidateProjectIds: Set<String>) throws -> Bool {
    guard db != nil, !candidateProjectIds.isEmpty, hasTable(named: "lanes") else { return false }
    let scopeIds = currentProjectScopeIds()
    guard let activeId = scopeIds.first else { return false }
    let aliasIds = scopeIds.dropFirst().filter { candidateProjectIds.contains($0) }
    guard !aliasIds.isEmpty else { return false }
    let placeholders = Array(repeating: "?", count: aliasIds.count).joined(separator: ", ")

    let previousCaptureState = shouldCaptureLocalChanges
    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = previousCaptureState }

    let changed = try execute("update lanes set project_id = ? where project_id in (\(placeholders))") { statement in
      try bindText(activeId, to: statement, index: 1)
      for (index, aliasId) in aliasIds.enumerated() {
        try bindText(aliasId, to: statement, index: Int32(index + 2))
      }
    }
    return changed > 0
  }

  private func projectCount() -> Int {
    Int(queryInt64("select count(*) from projects") ?? 0)
  }

  private func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
          !trimmed.isEmpty
    else { return nil }
    return trimmed
  }

  private func normalizedProjectCacheRoot(_ rootPath: String?) -> String? {
    guard var root = nonEmpty(rootPath) else { return nil }
    while root.count > 1, root.hasSuffix("/") {
      root.removeLast()
    }
    return root
  }

  private func hasTable(named tableName: String) -> Bool {
    querySingle(
      "select 1 from sqlite_master where type = 'table' and name = ? limit 1",
      bind: { [self] statement in
        try self.bindText(tableName, to: statement, index: 1)
      },
      map: { _ in true }
    ) ?? false
  }

  private func prepareTemporaryIdTable(named tableName: String, ids: [String]) throws {
    let quotedName = quoteIdentifier(tableName)
    try exec("create temporary table if not exists \(quotedName) (id text primary key)")
    try exec("delete from \(quotedName)")
    for id in ids {
      _ = try execute("insert or ignore into \(quotedName)(id) values (?)") { statement in
        try bindText(id, to: statement, index: 1)
      }
    }
  }

  private func notifyDidChange(touchedTables: Set<String> = [], laneDetailIds: Set<String> = []) {
    let normalizedTables = touchedTables
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
      .filter { !$0.isEmpty }
      .sorted()
    let normalizedLaneDetailIds = laneDetailIds
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    var userInfo: [AnyHashable: Any] = [:]
    if !normalizedTables.isEmpty {
      userInfo[ADEDatabaseChangeNotification.touchedTablesUserInfoKey] = normalizedTables
    }
    if !normalizedLaneDetailIds.isEmpty {
      userInfo[ADEDatabaseChangeNotification.laneDetailIdsUserInfoKey] = normalizedLaneDetailIds
    }
    let payload: [AnyHashable: Any]? = userInfo.isEmpty ? nil : userInfo
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .adeDatabaseDidChange, object: nil, userInfo: payload)
    }
  }

  private func decodeJson<T: Decodable>(_ raw: String?, as type: T.Type) -> T? {
    guard let raw, let data = raw.data(using: .utf8) else { return nil }
    return try? decoder.decode(T.self, from: data)
  }

  private func bindOptionalJson<T: Encodable>(_ value: T?, to statement: OpaquePointer, index: Int32) throws {
    guard let value else {
      sqlite3_bind_null(statement, index)
      return
    }
    let data = try encoder.encode(value)
    guard let json = String(data: data, encoding: .utf8) else {
      throw sqliteError("Unable to encode JSON for local hydration.")
    }
    try bindText(json, to: statement, index: index)
  }

  private func encodeJsonString<T: Encodable>(_ value: T) throws -> String {
    let data = try encoder.encode(value)
    guard let json = String(data: data, encoding: .utf8) else {
      throw sqliteError("Unable to encode JSON for local hydration.")
    }
    return json
  }

  private func run(_ sql: String) throws {
    guard let db else { throw sqliteError("Database is not open.") }
    var errMsg: UnsafeMutablePointer<Int8>?
    if sqlite3_exec(db, sql, nil, nil, &errMsg) != SQLITE_OK {
      let message = errMsg.map { String(cString: $0) } ?? "SQLite exec failed."
      if let errMsg {
        sqlite3_free(errMsg)
      }
      throw sqliteError(message)
    }
  }

  private func exec(_ sql: String) throws {
    let addColumnTarget = parseAlterTableAddColumnTarget(sql)
    if let addColumnTarget {
      recordPendingColumnReplay(addColumnTarget)
    }
    let alterTable = addColumnTarget?.tableName
    if let alterTable, hasTable(named: "\(alterTable)__crsql_clock") {
      var alterError: Error?
      do {
        try beginCrrAlter(tableName: alterTable)
        try run(sql)
      } catch {
        alterError = error
      }

      do {
        try commitCrrAlter(tableName: alterTable)
      } catch {
        // If the ALTER already failed, preserve that original failure instead
        // of replacing it with a secondary trigger-restoration error.
        if let alterError {
          throw alterError
        }
        throw error
      }

      if let alterError {
        throw alterError
      }
      return
    }
    try run(sql)
  }

  private func execute(_ sql: String, bind: (OpaquePointer) throws -> Void) throws -> Int {
    guard let db else { throw sqliteError("Database is not open.") }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
      throw sqliteError(sqliteMessage(db))
    }
    defer { sqlite3_finalize(statement) }
    try bind(statement)
    let result = sqlite3_step(statement)
    guard result == SQLITE_DONE || result == SQLITE_ROW else {
      throw sqliteError(sqliteMessage(db), code: result)
    }
    return Int(sqlite3_changes(db))
  }

  private func query<T>(_ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil, map: (OpaquePointer) -> T) -> [T] {
    query(with: db, sql, bind: bind, map: map)
  }

  private func query<T>(with handle: OpaquePointer?, _ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil, map: (OpaquePointer) -> T) -> [T] {
    guard let handle else { return [] }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(handle, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
      return []
    }
    defer { sqlite3_finalize(statement) }
    do {
      try bind?(statement)
    } catch {
      return []
    }
    var rows: [T] = []
    while sqlite3_step(statement) == SQLITE_ROW {
      rows.append(map(statement))
    }
    return rows
  }

  private func querySingle<T>(_ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil, map: (OpaquePointer) -> T) -> T? {
    query(sql, bind: bind, map: map).first
  }

  private func queryInt64(_ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil) -> Int64? {
    querySingle(sql, bind: bind) { statement in
      sqlite3_column_int64(statement, 0)
    }
  }

  private func queryString(_ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil) -> String? {
    querySingle(sql, bind: bind) { statement in
      stringValue(statement, index: 0) ?? ""
    }
  }

  private func bindText(_ value: String, to statement: OpaquePointer, index: Int32) throws {
    if sqlite3_bind_text(statement, index, (value as NSString).utf8String, -1, sqliteTransient) != SQLITE_OK {
      throw sqliteError(sqliteMessage(db))
    }
  }

  private func bindHexBlob(_ value: String, to statement: OpaquePointer, index: Int32) throws {
    guard let data = Data(hex: value) else {
      throw sqliteError("Invalid hex string for blob binding.")
    }
    try data.withUnsafeBytes { rawBuffer in
      let bytes = rawBuffer.baseAddress
      if sqlite3_bind_blob(statement, index, bytes, Int32(data.count), sqliteTransient) != SQLITE_OK {
        throw sqliteError(sqliteMessage(db))
      }
    }
  }

  private func bindScalar(_ value: SyncScalarValue, to statement: OpaquePointer, index: Int32) throws {
    switch value {
    case .string(let stringValue):
      try bindText(stringValue, to: statement, index: index)
    case .number(let numberValue):
      if let integerValue = safeInt64Value(from: numberValue) {
        sqlite3_bind_int64(statement, index, sqlite3_int64(integerValue))
      } else {
        sqlite3_bind_double(statement, index, numberValue)
      }
    case .bytes(let bytesValue):
      let data = Data(base64Encoded: bytesValue.base64) ?? Data()
      try data.withUnsafeBytes { rawBuffer in
        let bytes = rawBuffer.baseAddress
        if sqlite3_bind_blob(statement, index, bytes, Int32(data.count), sqliteTransient) != SQLITE_OK {
          throw sqliteError(sqliteMessage(db))
        }
      }
    case .null:
      sqlite3_bind_null(statement, index)
    }
  }

  private func safeInt64Value(from numberValue: Double) -> Int64? {
    guard numberValue.isFinite,
          numberValue.rounded(.towardZero) == numberValue,
          numberValue >= Double(Int64.min),
          numberValue < Double(Int64.max) else {
      return nil
    }
    return Int64(numberValue)
  }

  private func scalarValue(_ statement: OpaquePointer, index: Int32) -> SyncScalarValue {
    switch sqlite3_column_type(statement, index) {
    case SQLITE_INTEGER:
      return .number(Double(sqlite3_column_int64(statement, index)))
    case SQLITE_FLOAT:
      return .number(sqlite3_column_double(statement, index))
    case SQLITE_BLOB:
      return .bytes(SyncScalarBytes(type: "bytes", base64: blobBase64Value(statement, index: index) ?? ""))
    case SQLITE_TEXT:
      return .string(stringValue(statement, index: index) ?? "")
    default:
      return .null
    }
  }

  private func blobBase64Value(_ statement: OpaquePointer, index: Int32) -> String? {
    guard let bytes = sqlite3_column_blob(statement, index) else { return nil }
    let count = Int(sqlite3_column_bytes(statement, index))
    return Data(bytes: bytes, count: count).base64EncodedString()
  }

  private func blobHexValue(_ statement: OpaquePointer, index: Int32) -> String? {
    guard let bytes = sqlite3_column_blob(statement, index) else { return nil }
    let count = Int(sqlite3_column_bytes(statement, index))
    return UnsafeRawBufferPointer(start: bytes, count: count).adeLowercaseHex
  }

  private func stringValue(_ statement: OpaquePointer, index: Int32) -> String? {
    guard let raw = sqlite3_column_text(statement, index) else { return nil }
    return String(cString: raw)
  }

  private func laneEmoji(fromStoredIcon value: String?) -> String? {
    switch value {
    case "star": return "⭐"
    case "flag": return "🚩"
    case "bolt": return "⚡"
    case "shield": return "🛡️"
    case "tag": return "🏷️"
    default: return value
    }
  }

  /// A `group_concat(..., char(10))` column as trimmed ids; nil when empty.
  private func newlineSeparatedIds(_ statement: OpaquePointer, index: Int32) -> [String]? {
    let ids = (stringValue(statement, index: index) ?? "")
      .split(separator: "\n")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    return ids.isEmpty ? nil : ids
  }

  private func columnIsNull(_ statement: OpaquePointer, index: Int32) -> Bool {
    sqlite3_column_type(statement, index) == SQLITE_NULL
  }

  private func sqliteError(_ message: String, code: Int32 = SQLITE_ERROR) -> NSError {
    NSError(domain: "ADE.Database", code: Int(code), userInfo: [NSLocalizedDescriptionKey: message])
  }

  private func sqliteMessage(_ db: OpaquePointer?) -> String {
    guard let db, let message = sqlite3_errmsg(db) else {
      return "SQLite operation failed."
    }
    return String(cString: message)
  }

  private func tableExists(_ name: String) -> Bool {
    queryInt64("select 1 from sqlite_master where type = 'table' and name = ? limit 1") { [self] statement in
      try self.bindText(name, to: statement, index: 1)
    } != nil
  }

  private func parseAlterTableTarget(_ sql: String) -> String? {
    parseAlterTableAddColumnTarget(sql)?.tableName
  }

  private func parseAlterTableAddColumnTarget(_ sql: String) -> AlterTableAddColumnTarget? {
    var statement = sql.trimmingCharacters(in: .whitespacesAndNewlines)
    if statement.hasSuffix(";") {
      statement.removeLast()
    }

    let tokens = statement.split(whereSeparator: \.isWhitespace).map(String.init)
    guard tokens.count >= 6,
          tokens[0].caseInsensitiveCompare("alter") == .orderedSame,
          tokens[1].caseInsensitiveCompare("table") == .orderedSame,
          tokens[3].caseInsensitiveCompare("add") == .orderedSame,
          tokens[4].caseInsensitiveCompare("column") == .orderedSame else {
      return nil
    }

    return AlterTableAddColumnTarget(
      tableName: unquoteSqlIdentifier(tokens[2]),
      columnName: unquoteSqlIdentifier(tokens[5])
    )
  }

  private func unquoteSqlIdentifier(_ identifier: String) -> String {
    identifier
      .replacingOccurrences(of: "\"", with: "")
      .replacingOccurrences(of: "'", with: "")
      .replacingOccurrences(of: "`", with: "")
      .replacingOccurrences(of: "[", with: "")
      .replacingOccurrences(of: "]", with: "")
  }

  private func ensureSyncMetadataTables() throws {
    try run("""
      create table if not exists crsql_master (
        tbl_name text primary key,
        created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )
    """)
    try run("""
      create table if not exists crsql_site_id (
        ordinal integer primary key,
        site_id blob not null
      )
    """)
    try run("""
      create table if not exists crsql_changes (
        [table] text not null,
        pk,
        cid text not null,
        val,
        col_version integer not null,
        db_version integer not null,
        site_id blob not null,
        cl integer not null default 0,
        seq integer not null default 0
      )
    """)
    try run("create unique index if not exists idx_crsql_changes_unique on crsql_changes([table], pk, cid, db_version, site_id, cl, seq)")
    try run("create index if not exists idx_crsql_changes_version on crsql_changes(db_version, cl, seq)")
    // `idx_crsql_changes_unique` leads with ([table], pk), so it already serves
    // every per-row lookup; a second index on that prefix only added a B-tree
    // write to every synced change (ADE-IOS-1C).
    try run("drop index if exists idx_crsql_changes_table_pk")
  }

  private func registerInternalFunctions() throws {
    guard let db else { throw sqliteError("Database is not open.") }
    let context = Unmanaged.passUnretained(self).toOpaque()

    guard sqlite3_create_function_v2(
      db,
      "ade_next_db_version",
      0,
      SQLITE_UTF8,
      context,
      { rawContext, _, _ in
        guard let rawContext, let raw = sqlite3_user_data(rawContext) else {
          return
        }
        let service = Unmanaged<DatabaseService>.fromOpaque(raw).takeUnretainedValue()
        sqlite3_result_int64(rawContext, sqlite3_int64(service.nextLocalDbVersion()))
      },
      nil,
      nil,
      nil
    ) == SQLITE_OK else {
      throw sqliteError(sqliteMessage(db))
    }

    guard sqlite3_create_function_v2(
      db,
      "ade_capture_local_changes",
      0,
      SQLITE_UTF8 | SQLITE_DETERMINISTIC,
      context,
      { rawContext, _, _ in
        guard let rawContext, let raw = sqlite3_user_data(rawContext) else {
          return
        }
        let service = Unmanaged<DatabaseService>.fromOpaque(raw).takeUnretainedValue()
        sqlite3_result_int(rawContext, service.shouldCaptureLocalChanges ? 1 : 0)
      },
      nil,
      nil,
      nil
    ) == SQLITE_OK else {
      throw sqliteError(sqliteMessage(db))
    }

    guard sqlite3_create_function_v2(
      db,
      "ade_local_site_id",
      0,
      SQLITE_UTF8 | SQLITE_DETERMINISTIC,
      context,
      { rawContext, _, _ in
        guard let rawContext, let raw = sqlite3_user_data(rawContext) else {
          return
        }
        let service = Unmanaged<DatabaseService>.fromOpaque(raw).takeUnretainedValue()
        service.cachedSiteIdBlob.withUnsafeBytes { rawBuffer in
          let bytes = rawBuffer.baseAddress
          sqlite3_result_blob(rawContext, bytes, Int32(service.cachedSiteIdBlob.count), sqliteTransient)
        }
      },
      nil,
      nil,
      nil
    ) == SQLITE_OK else {
      throw sqliteError(sqliteMessage(db))
    }
  }

  private func nextLocalDbVersion() -> Int {
    localDbVersion += 1
    return localDbVersion
  }

  private func readMaxDbVersion() -> Int {
    Int(queryInt64("select coalesce(max(db_version), 0) from crsql_changes") ?? 0)
  }

  private func enableCrr(for tableName: String) throws {
    try ensureSyncMetadataTables()
    guard let tableInfo = syncTableInfo(for: tableName), let primaryKeyColumn = tableInfo.primaryKeyColumn else { return }

    try run("""
      create table if not exists \(quoteIdentifier("\(tableName)__crsql_clock")) (
        key text primary key,
        col_name text not null,
        col_version integer not null default 0,
        db_version integer not null default 0,
        site_id blob,
        seq integer not null default 0
      )
    """)

    _ = try execute(
      """
      insert into crsql_master(tbl_name) values (?)
      on conflict(tbl_name) do nothing
      """
    ) { statement in
      try bindText(tableName, to: statement, index: 1)
    }

    try dropCrrTriggers(for: tableName)

    let trackedColumns = tableInfo.columns.filter { $0.name != primaryKeyColumn }
    guard !trackedColumns.isEmpty else { return }

    let insertStatements = trackedColumns.map { column in
      """
      insert into crsql_changes([table], pk, cid, val, col_version, db_version, site_id, cl, seq)
      select \(sqlStringLiteral(tableName)), NEW.\(quoteIdentifier(primaryKeyColumn)), \(sqlStringLiteral(column.name)), NEW.\(quoteIdentifier(column.name)), 1, ade_next_db_version(), ade_local_site_id(), 0, 0
      where ade_capture_local_changes() = 1
      """
    }.joined(separator: ";\n")

    let updateStatements = trackedColumns.map { column in
      """
      insert into crsql_changes([table], pk, cid, val, col_version, db_version, site_id, cl, seq)
      select \(sqlStringLiteral(tableName)), NEW.\(quoteIdentifier(primaryKeyColumn)), \(sqlStringLiteral(column.name)), NEW.\(quoteIdentifier(column.name)), 1, ade_next_db_version(), ade_local_site_id(), 0, 0
      where ade_capture_local_changes() = 1 and (OLD.\(quoteIdentifier(column.name)) is not NEW.\(quoteIdentifier(column.name)))
      """
    }.joined(separator: ";\n")

    let deleteStatement = """
      insert into crsql_changes([table], pk, cid, val, col_version, db_version, site_id, cl, seq)
      select \(sqlStringLiteral(tableName)), OLD.\(quoteIdentifier(primaryKeyColumn)), \(sqlStringLiteral(localDeleteColumnId)), null, 1, ade_next_db_version(), ade_local_site_id(), 0, 0
      where ade_capture_local_changes() = 1
      """

    try run("""
      create trigger if not exists \(quoteIdentifier(insertTriggerName(for: tableName)))
      after insert on \(quoteIdentifier(tableName))
      begin
      \(insertStatements);
      end
    """)

    try run("""
      create trigger if not exists \(quoteIdentifier(updateTriggerName(for: tableName)))
      after update on \(quoteIdentifier(tableName))
      begin
      \(updateStatements);
      end
    """)

    try run("""
      create trigger if not exists \(quoteIdentifier(deleteTriggerName(for: tableName)))
      after delete on \(quoteIdentifier(tableName))
      begin
      \(deleteStatement);
      end
    """)
  }

  private func beginCrrAlter(tableName: String) throws {
    try dropCrrTriggers(for: tableName)
  }

  private func commitCrrAlter(tableName: String) throws {
    syncTableInfoCache.removeValue(forKey: tableName)
    try enableCrr(for: tableName)
  }

  private func dropCrrTriggers(for tableName: String) throws {
    try run("drop trigger if exists \(quoteIdentifier(insertTriggerName(for: tableName)))")
    try run("drop trigger if exists \(quoteIdentifier(updateTriggerName(for: tableName)))")
    try run("drop trigger if exists \(quoteIdentifier(deleteTriggerName(for: tableName)))")
  }

  private func insertTriggerName(for tableName: String) -> String {
    "ade_crsql_ai_\(sanitizedIdentifier(tableName))"
  }

  private func updateTriggerName(for tableName: String) -> String {
    "ade_crsql_au_\(sanitizedIdentifier(tableName))"
  }

  private func deleteTriggerName(for tableName: String) -> String {
    "ade_crsql_ad_\(sanitizedIdentifier(tableName))"
  }

  private func sanitizedIdentifier(_ value: String) -> String {
    value.map { $0.isLetter || $0.isNumber ? $0 : "_" }.reduce(into: "") { partialResult, character in
      partialResult.append(character)
    }
  }

  private func quoteIdentifier(_ value: String) -> String {
    "\"\(value.replacingOccurrences(of: "\"", with: "\"\""))\""
  }

  private func sqlStringLiteral(_ value: String) -> String {
    "'\(value.replacingOccurrences(of: "'", with: "''"))'"
  }

  private func syncTableInfo(for tableName: String) -> SyncTableInfo? {
    if let cached = syncTableInfoCache[tableName] {
      return cached
    }
    let rows = query("pragma table_info('\(tableName.replacingOccurrences(of: "'", with: "''"))')") { statement in
      SyncColumnInfo(
        name: stringValue(statement, index: 1) ?? "",
        declaredType: (stringValue(statement, index: 2) ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
        notNull: sqlite3_column_int(statement, 3) == 1,
        defaultValue: stringValue(statement, index: 4),
        pkIndex: Int(sqlite3_column_int(statement, 5))
      )
    }
    guard !rows.isEmpty else { return nil }
    let info = SyncTableInfo(name: tableName, columns: rows)
    syncTableInfoCache[tableName] = info
    return info
  }

  private func applyAcceptedRemoteChanges(_ changes: [CrsqlChangeRow]) throws {
    guard !changes.isEmpty else { return }

    var orderedKeys: [String] = []
    var groups: [String: [CrsqlChangeRow]] = [:]

    for change in changes {
      let key = groupedChangeKey(table: change.table, pk: change.pk)
      if groups[key] == nil {
        orderedKeys.append(key)
        groups[key] = []
      }
      groups[key, default: []].append(change)
    }

    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = true }

    for key in orderedKeys {
      guard let rowChanges = groups[key], let first = rowChanges.first,
            let tableInfo = syncTableInfo(for: first.table),
            let primaryKeyColumn = tableInfo.primaryKeyColumn
      else { continue }

      guard let pkPairs = primaryKeyPairs(for: first.pk, rowChanges: rowChanges, in: tableInfo) else {
        continue // can't decode pk — skip
      }

      let existingRow = try fetchRow(in: tableInfo, pkPairs: pkPairs)
      let materializationChanges = existingRow == nil
        ? persistedChangesForRow(table: first.table, pk: first.pk)
        : rowChanges
      let effectiveRowChanges = materializationChanges.isEmpty ? rowChanges : materializationChanges

      if rowChangesRepresentDeletedRow(effectiveRowChanges, in: tableInfo, primaryKeyColumn: primaryKeyColumn) {
        if existingRow != nil {
          try deleteRow(in: tableInfo, pkPairs: pkPairs)
        }
        continue
      }

      var finalRow = existingRow
      var sawDelete = false

      for change in effectiveRowChanges.sorted(by: sortChanges) {
        if isDeleteColumnId(change.cid) {
          finalRow = nil
          sawDelete = true
          continue
        }
        if finalRow == nil {
          var seed: [String: SyncScalarValue] = [:]
          for (col, val) in pkPairs {
            seed[col] = val
          }
          finalRow = seed
        }
        finalRow?[change.cid] = change.val
      }

      if finalRow == nil {
        if existingRow != nil {
          try deleteRow(in: tableInfo, pkPairs: pkPairs)
        }
        continue
      }

      if existingRow == nil || sawDelete {
        if existingRow != nil {
          try deleteRow(in: tableInfo, pkPairs: pkPairs)
        }
        guard rowHasRequiredInsertColumns(finalRow!, in: tableInfo) else {
          continue
        }
        try insertRow(finalRow!, in: tableInfo)
      } else {
        try updateRow(finalRow!, in: tableInfo, existing: existingRow)
      }
    }
  }

  /// The row's primary key as (column, value) pairs, decoded from a stored
  /// change's `pk`. Nil when the key cannot be decoded.
  private func primaryKeyPairs(
    for pk: SyncScalarValue,
    rowChanges: [CrsqlChangeRow],
    in tableInfo: SyncTableInfo
  ) -> [(String, SyncScalarValue)]? {
    guard let primaryKeyColumn = tableInfo.primaryKeyColumn else { return nil }
    let pkColumns = tableInfo.primaryKeyColumns
    let decodedPkValues: [SyncScalarValue]
    if pkColumns.count == 1 {
      decodedPkValues = [decodeCrsqlPk(pk)]
    } else if let multi = decodeCrsqlPkColumns(pk), multi.count == pkColumns.count {
      decodedPkValues = multi
    } else if pkColumns.count > 1 {
      // Only a single PK value was recorded (e.g. the sender used a
      // single-column encoding for a composite-key table).  Try to
      // recover the full primary key by:
      //   1. Decode the single value via decodeCrsqlPk.
      //   2. Map it to the column indicated by primaryKeyColumn.
      //   3. Fill the remaining PK columns from rowChanges whose cid
      //      matches the column name.
      let singleVal = decodeCrsqlPk(pk)
      guard let knownIdx = pkColumns.firstIndex(of: primaryKeyColumn) else { return nil }
      var assembled = [SyncScalarValue](repeating: .null, count: pkColumns.count)
      assembled[knownIdx] = singleVal
      for (i, col) in pkColumns.enumerated() where i != knownIdx {
        if let match = rowChanges.first(where: { $0.cid == col }) {
          assembled[i] = match.val
        } else {
          break
        }
      }
      guard !assembled.contains(.null) else { return nil }
      decodedPkValues = assembled
    } else {
      return nil
    }
    return Array(zip(pkColumns, decodedPkValues))
  }

  /// Apply the stored changes for columns an app update added (recorded in
  /// `sync_pending_column_replays` just before the `alter table`). Those
  /// changes arrived while the column did not exist, so they sit in
  /// `crsql_changes` but never reached the row. Each pending column runs once:
  /// its record is deleted in the same transaction as its replay.
  ///
  /// The replay only updates rows that exist; it never inserts or resurrects
  /// one. It takes the newest stored change per row, and skips a change that
  /// a later delete of that row superseded. Change capture is off, so nothing
  /// is re-sent to peers. Returns the tables whose rows changed.
  private func replayPendingColumnChangesLocked() -> Set<String> {
    guard db != nil,
          hasTable(named: DatabaseService.pendingColumnReplaysTable),
          hasTable(named: "crsql_changes")
    else { return [] }
    let pending = query("select table_name, column_name from \(DatabaseService.pendingColumnReplaysTable)") { statement in
      (table: stringValue(statement, index: 0) ?? "", column: stringValue(statement, index: 1) ?? "")
    }
    guard !pending.isEmpty else { return [] }

    let previousCaptureState = shouldCaptureLocalChanges
    shouldCaptureLocalChanges = false
    defer { shouldCaptureLocalChanges = previousCaptureState }
    // Same reason as a live apply: the new column may point at a row this
    // phone never received.
    let shouldRestoreForeignKeys = (queryInt64("pragma foreign_keys") ?? 0) != 0
    if shouldRestoreForeignKeys {
      try? exec("pragma foreign_keys = off")
    }
    defer {
      if shouldRestoreForeignKeys {
        try? exec("pragma foreign_keys = on")
      }
    }

    var touchedTables = Set<String>()
    for item in pending {
      // A column whose `alter table` failed stays pending for the next open.
      if hasTable(named: item.table), !tableHasColumn(tableName: item.table, columnName: item.column) {
        continue
      }
      do {
        try exec("begin")
        var updated = 0
        if hasTable(named: item.table) {
          syncTableInfoCache.removeValue(forKey: item.table)
          updated = try replayStoredChanges(table: item.table, column: item.column)
        }
        _ = try execute("delete from \(DatabaseService.pendingColumnReplaysTable) where table_name = ? and column_name = ?") { statement in
          try bindText(item.table, to: statement, index: 1)
          try bindText(item.column, to: statement, index: 2)
        }
        try exec("commit")
        if updated > 0 {
          touchedTables.insert(item.table)
        }
      } catch {
        // Keep the record: a locked or full database may work on the next open.
        try? exec("rollback")
      }
    }
    return touchedTables
  }

  /// Write the newest stored value of `column` into each existing row.
  /// Returns how many rows changed.
  private func replayStoredChanges(table: String, column: String) throws -> Int {
    guard let tableInfo = syncTableInfo(for: table),
          !tableInfo.primaryKeyColumns.contains(column)
    else { return 0 }
    let changes = query("""
      select c.[table], c.pk, c.cid, c.val, c.col_version, c.db_version, c.site_id, c.cl, c.seq
        from crsql_changes c
       where c.[table] = ? and c.cid = ?
         and not exists (
           select 1
             from crsql_changes d
            where d.[table] = c.[table]
              and d.pk = c.pk
              and d.cid in (?, ?)
              and (d.db_version > c.db_version
                or (d.db_version = c.db_version and (d.cl > c.cl or (d.cl = c.cl and d.seq > c.seq))))
         )
       order by c.db_version asc, c.cl asc, c.seq asc
    """, bind: { [self] statement in
      try self.bindText(table, to: statement, index: 1)
      try self.bindText(column, to: statement, index: 2)
      try self.bindText(localDeleteColumnId, to: statement, index: 3)
      try self.bindText(legacyDeleteColumnId, to: statement, index: 4)
    }) { statement in
      CrsqlChangeRow(
        table: stringValue(statement, index: 0) ?? table,
        pk: scalarValue(statement, index: 1),
        cid: stringValue(statement, index: 2) ?? column,
        val: scalarValue(statement, index: 3),
        colVersion: Int(sqlite3_column_int64(statement, 4)),
        dbVersion: Int(sqlite3_column_int64(statement, 5)),
        siteId: blobHexValue(statement, index: 6) ?? "",
        cl: Int(sqlite3_column_int64(statement, 7)),
        seq: Int(sqlite3_column_int64(statement, 8))
      )
    }
    guard !changes.isEmpty else { return 0 }

    // Rows come oldest first, so the last one per row wins.
    var orderedKeys: [String] = []
    var newestByRow: [String: CrsqlChangeRow] = [:]
    for change in changes {
      let key = scalarStorageKey(change.pk)
      if newestByRow[key] == nil {
        orderedKeys.append(key)
      }
      newestByRow[key] = change
    }

    let whereClause = tableInfo.primaryKeyColumns.map { "\(quoteIdentifier($0)) = ?" }.joined(separator: " and ")
    let sql = """
      update \(quoteIdentifier(table))
         set \(quoteIdentifier(column)) = ?
       where \(whereClause)
    """
    var updated = 0
    for key in orderedKeys {
      guard let change = newestByRow[key],
            let pkPairs = primaryKeyPairs(for: change.pk, rowChanges: [change], in: tableInfo)
      else { continue }
      updated += try execute(sql) { statement in
        try bindScalar(change.val, to: statement, index: 1)
        for (offset, pair) in pkPairs.enumerated() {
          try bindScalar(pair.1, to: statement, index: Int32(offset + 2))
        }
      }
    }
    return updated
  }

  /// Before `alter table ... add column` on a table that has rows, note the
  /// column so `replayPendingColumnChangesLocked` applies its stored changes.
  private func recordPendingColumnReplay(_ target: AlterTableAddColumnTarget) {
    guard hasTable(named: DatabaseService.pendingColumnReplaysTable),
          hasTable(named: target.tableName),
          !tableHasColumn(tableName: target.tableName, columnName: target.columnName),
          queryInt64("select exists(select 1 from \(quoteIdentifier(target.tableName)))") == 1
    else { return }
    _ = try? execute("""
      insert or ignore into \(DatabaseService.pendingColumnReplaysTable)(table_name, column_name)
      values (?, ?)
    """) { statement in
      try bindText(target.tableName, to: statement, index: 1)
      try bindText(target.columnName, to: statement, index: 2)
    }
  }

  private func sortChanges(_ lhs: CrsqlChangeRow, _ rhs: CrsqlChangeRow) -> Bool {
    if lhs.dbVersion != rhs.dbVersion {
      return lhs.dbVersion < rhs.dbVersion
    }
    if lhs.cl != rhs.cl {
      return lhs.cl < rhs.cl
    }
    return lhs.seq < rhs.seq
  }

  private func groupedChangeKey(table: String, pk: SyncScalarValue) -> String {
    "\(table)|\(scalarStorageKey(pk))"
  }

  private func persistedChangesForRow(table: String, pk: SyncScalarValue) -> [CrsqlChangeRow] {
    query("""
      select [table], pk, cid, val, col_version, db_version, site_id, cl, seq
        from crsql_changes
       where [table] = ? and pk = ?
       order by db_version asc, cl asc, seq asc
    """, bind: { [self] statement in
      try self.bindText(table, to: statement, index: 1)
      try self.bindScalar(pk, to: statement, index: 2)
    }) { statement in
      CrsqlChangeRow(
        table: stringValue(statement, index: 0) ?? table,
        pk: scalarValue(statement, index: 1),
        cid: stringValue(statement, index: 2) ?? "",
        val: scalarValue(statement, index: 3),
        colVersion: Int(sqlite3_column_int64(statement, 4)),
        dbVersion: Int(sqlite3_column_int64(statement, 5)),
        siteId: blobHexValue(statement, index: 6) ?? "",
        cl: Int(sqlite3_column_int64(statement, 7)),
        seq: Int(sqlite3_column_int64(statement, 8))
      )
    }
  }

  private func rowHasRequiredInsertColumns(_ row: [String: SyncScalarValue], in tableInfo: SyncTableInfo) -> Bool {
    let pkColumns = Set(tableInfo.primaryKeyColumns)
    for column in tableInfo.columns {
      guard column.notNull, column.defaultValue == nil, !pkColumns.contains(column.name) else {
        continue
      }
      guard let value = row[column.name], value != .null else {
        return false
      }
    }
    return true
  }

  private func isDeleteColumnId(_ cid: String) -> Bool {
    cid == localDeleteColumnId || cid == legacyDeleteColumnId
  }

  /// Decode a cr-sqlite packed primary key blob into actual column values.
  /// Format: [num_columns: 1 byte] then per column [type_tag: 1 byte] [data...].
  /// For text (type 0x0b): [0x0b] [length_byte] [utf8_bytes].
  /// For int types: size determined by type tag per SQLite serial type spec.
  /// Returns an array of decoded values, one per pk column.
  private func decodeCrsqlPkColumns(_ pk: SyncScalarValue) -> [SyncScalarValue]? {
    guard case .bytes(let bytesValue) = pk,
          let data = Data(base64Encoded: bytesValue.base64),
          data.count >= 3
    else { return nil }

    let numCols = Int(data[0])
    guard numCols > 0 else { return nil }

    var pos = 1
    var values: [SyncScalarValue] = []

    for _ in 0..<numCols {
      guard pos < data.count else { return nil }
      let typeTag = data[pos]
      pos += 1

      switch typeTag {
      case 0x0b: // text: [length_byte] [utf8_bytes]
        guard pos < data.count else { return nil }
        let length = Int(data[pos])
        pos += 1
        let end = pos + length
        guard end <= data.count else { return nil }
        if let text = String(data: data[pos..<end], encoding: .utf8) {
          values.append(.string(text))
        } else {
          return nil
        }
        pos = end

      case 0x01: // 1-byte signed int
        guard pos < data.count else { return nil }
        values.append(.number(Double(Int8(bitPattern: data[pos]))))
        pos += 1
      case 0x02: // 2-byte BE signed int
        guard pos + 2 <= data.count else { return nil }
        let val = Int16(data[pos]) << 8 | Int16(data[pos + 1])
        values.append(.number(Double(val)))
        pos += 2
      case 0x04: // 4-byte BE signed int
        guard pos + 4 <= data.count else { return nil }
        var val: Int32 = 0
        for i in 0..<4 { val = val << 8 | Int32(data[pos + i]) }
        values.append(.number(Double(val)))
        pos += 4
      case 0x06: // 8-byte BE signed int
        guard pos + 8 <= data.count else { return nil }
        var val: Int64 = 0
        for i in 0..<8 { val = val << 8 | Int64(data[pos + i]) }
        values.append(.number(Double(val)))
        pos += 8
      case 0x08: // integer constant 0
        values.append(.number(0))
      case 0x09: // integer constant 1
        values.append(.number(1))

      default:
        return nil // unknown type — bail
      }
    }

    return values
  }

  /// Convenience: decode single-column pk to a single value.
  private func decodeCrsqlPk(_ pk: SyncScalarValue) -> SyncScalarValue {
    guard let cols = decodeCrsqlPkColumns(pk), cols.count == 1 else { return pk }
    return cols[0]
  }

  private func encodeOutgoingCrsqlPrimaryKey(table: String, pk: SyncScalarValue) -> SyncScalarValue {
    guard let tableInfo = syncTableInfo(for: table),
          tableInfo.primaryKeyColumns.count == 1
    else {
      return pk
    }
    return encodeCrsqlPrimaryKey(pk)
  }

  private func encodeCrsqlPrimaryKey(_ pk: SyncScalarValue) -> SyncScalarValue {
    guard case .bytes = pk else {
      return packedCrsqlPrimaryKey(pk) ?? pk
    }
    return pk
  }

  private func primaryKey(_ value: SyncScalarValue, matchesText text: String) -> Bool {
    if case .string(let stringValue) = value {
      return stringValue == text
    }
    guard case .bytes(let bytesValue) = value,
          case .bytes(let expectedBytes) = packedCrsqlPrimaryKey(.string(text))
    else {
      return false
    }
    return bytesValue.base64 == expectedBytes.base64
  }

  private func packedCrsqlPrimaryKey(_ value: SyncScalarValue) -> SyncScalarValue? {
    var bytes = Data([0x01])

    switch value {
    case .string(let stringValue):
      let utf8 = Array(stringValue.utf8)
      guard utf8.count <= Int(UInt8.max) else { return nil }
      bytes.append(0x0b)
      bytes.append(UInt8(utf8.count))
      bytes.append(contentsOf: utf8)
    case .number(let numberValue):
      guard let integer = safeInt64Value(from: numberValue) else { return nil }
      if integer == 0 {
        bytes.append(0x08)
      } else if integer == 1 {
        bytes.append(0x09)
      } else if integer >= Int64(Int8.min), integer <= Int64(Int8.max) {
        bytes.append(0x01)
        bytes.append(UInt8(bitPattern: Int8(integer)))
      } else if integer >= Int64(Int16.min), integer <= Int64(Int16.max) {
        bytes.append(0x02)
        let value = Int16(integer)
        bytes.append(UInt8(truncatingIfNeeded: value >> 8))
        bytes.append(UInt8(truncatingIfNeeded: value))
      } else if integer >= Int64(Int32.min), integer <= Int64(Int32.max) {
        bytes.append(0x04)
        let value = Int32(integer)
        for shift in stride(from: 24, through: 0, by: -8) {
          bytes.append(UInt8(truncatingIfNeeded: value >> Int32(shift)))
        }
      } else {
        bytes.append(0x06)
        for shift in stride(from: 56, through: 0, by: -8) {
          bytes.append(UInt8(truncatingIfNeeded: integer >> Int64(shift)))
        }
      }
    case .bytes:
      return value
    case .null:
      return nil
    }

    return .bytes(SyncScalarBytes(type: "bytes", base64: bytes.base64EncodedString()))
  }

  private func rowChangesRepresentDeletedRow(
    _ rowChanges: [CrsqlChangeRow],
    in tableInfo: SyncTableInfo,
    primaryKeyColumn: String
  ) -> Bool {
    if let latestChange = rowChanges.sorted(by: sortChanges).last, isDeleteColumnId(latestChange.cid) {
      return true
    }

    let materializedChanges = rowChanges.filter { !isDeleteColumnId($0.cid) }
    guard !materializedChanges.isEmpty else { return false }
    guard materializedChanges.allSatisfy({ $0.val == .null }) else { return false }

    let pkColumnSet = Set(tableInfo.primaryKeyColumns)
    let changedColumns = Set(materializedChanges.map(\.cid))
    let nonPrimaryColumns = Set(tableInfo.columns.map(\.name).filter { !pkColumnSet.contains($0) })
    return changedColumns == nonPrimaryColumns
  }

  private func normalizeIncomingChange(_ change: CrsqlChangeRow) -> CrsqlChangeRow {
    guard let tableInfo = syncTableInfo(for: change.table),
          let primaryKeyColumn = tableInfo.primaryKeyColumn,
          let primaryKeyInfo = tableInfo.columns.first(where: { $0.name == primaryKeyColumn })
    else {
      return change
    }

    let normalizedPk = normalizePrimaryKeyScalar(change.pk, declaredType: primaryKeyInfo.declaredType)
    guard normalizedPk != change.pk else {
      return change
    }

    return CrsqlChangeRow(
      table: change.table,
      pk: normalizedPk,
      cid: change.cid,
      val: change.val,
      colVersion: change.colVersion,
      dbVersion: change.dbVersion,
      siteId: change.siteId,
      cl: change.cl,
      seq: change.seq
    )
  }

  private func normalizePrimaryKeyScalar(_ value: SyncScalarValue, declaredType: String) -> SyncScalarValue {
    guard case .bytes(let bytesValue) = value else { return value }
    guard primaryKeyAffinityLooksText(declaredType) else { return value }
    guard let data = Data(base64Encoded: bytesValue.base64) else { return value }

    if let decodedPackedText = decodePackedTextPrimaryKey(data) {
      return .string(decodedPackedText)
    }
    if let plainText = String(data: data, encoding: .utf8) {
      return .string(plainText)
    }
    return value
  }

  private func primaryKeyAffinityLooksText(_ declaredType: String) -> Bool {
    let normalized = declaredType.uppercased()
    if normalized.isEmpty {
      return true
    }
    return normalized.contains("TEXT") || normalized.contains("CHAR") || normalized.contains("CLOB")
  }

  private func decodePackedTextPrimaryKey(_ data: Data) -> String? {
    let bytes = [UInt8](data)
    guard bytes.count >= 4 else { return nil }
    guard bytes[0] == 0x01, bytes[1] == 0x0b else { return nil }
    let textLength = Int(bytes[2])
    guard bytes.count >= 3 + textLength else { return nil }
    return String(bytes: bytes[3..<(3 + textLength)], encoding: .utf8)
  }

  private func scalarStorageKey(_ value: SyncScalarValue) -> String {
    switch value {
    case .string(let stringValue):
      return "s:\(stringValue)"
    case .number(let numberValue):
      return "n:\(numberValue)"
    case .bytes(let bytesValue):
      return "b:\(bytesValue.base64)"
    case .null:
      return "null"
    }
  }

  private func fetchRow(in tableInfo: SyncTableInfo, pk: SyncScalarValue) throws -> [String: SyncScalarValue]? {
    try fetchRow(in: tableInfo, pkPairs: tableInfo.primaryKeyColumns.map { ($0, pk) }.prefix(1).map { $0 })
  }

  private func fetchRow(in tableInfo: SyncTableInfo, pkPairs: [(String, SyncScalarValue)]) throws -> [String: SyncScalarValue]? {
    guard !pkPairs.isEmpty else { return nil }
    let selectColumns = tableInfo.columns.map { quoteIdentifier($0.name) }.joined(separator: ", ")
    let whereClause = pkPairs.map { "\(quoteIdentifier($0.0)) = ?" }.joined(separator: " and ")
    let sql = """
      select \(selectColumns)
        from \(quoteIdentifier(tableInfo.name))
       where \(whereClause)
       limit 1
    """
    return try querySingleThrowing(sql, bind: { [self] statement in
      for (i, pair) in pkPairs.enumerated() {
        try self.bindScalar(pair.1, to: statement, index: Int32(i + 1))
      }
    }) { statement in
      var row: [String: SyncScalarValue] = [:]
      for (index, column) in tableInfo.columns.enumerated() {
        row[column.name] = scalarValue(statement, index: Int32(index))
      }
      return row
    }
  }

  private func insertRow(_ row: [String: SyncScalarValue], in tableInfo: SyncTableInfo) throws {
    let orderedColumns = tableInfo.columns.map(\.name).filter { row[$0] != nil }
    let placeholders = Array(repeating: "?", count: orderedColumns.count).joined(separator: ", ")
    let sql = """
      insert into \(quoteIdentifier(tableInfo.name)) (\(orderedColumns.map(quoteIdentifier).joined(separator: ", ")))
      values (\(placeholders))
    """
    _ = try execute(sql) { statement in
      for (offset, column) in orderedColumns.enumerated() {
        try bindScalar(row[column] ?? .null, to: statement, index: Int32(offset + 1))
      }
    }
  }

  /// Writes only the columns whose value differs from `existing`, and skips
  /// the statement when none does. The host re-sends rows whose values did not
  /// move (status pings, re-hydrated snapshots), and rewriting each one with
  /// every index on the table was a large part of the phone's sync disk writes
  /// (MetricKit disk-write reports past 1 GB a day, ADE-IOS-1C).
  private func updateRow(
    _ row: [String: SyncScalarValue],
    in tableInfo: SyncTableInfo,
    existing: [String: SyncScalarValue]? = nil
  ) throws {
    let pkCols = Set(tableInfo.primaryKeyColumns)
    let orderedColumns = tableInfo.columns.map(\.name).filter { column in
      guard !pkCols.contains(column), let value = row[column] else { return false }
      guard let existing, let current = existing[column] else { return true }
      return current != value
    }
    guard !orderedColumns.isEmpty else { return }
    let assignments = orderedColumns.map { "\(quoteIdentifier($0)) = ?" }.joined(separator: ", ")
    let whereClause = tableInfo.primaryKeyColumns.map { "\(quoteIdentifier($0)) = ?" }.joined(separator: " and ")
    let sql = """
      update \(quoteIdentifier(tableInfo.name))
         set \(assignments)
       where \(whereClause)
    """
    _ = try execute(sql) { statement in
      var idx: Int32 = 1
      for column in orderedColumns {
        try bindScalar(row[column] ?? .null, to: statement, index: idx)
        idx += 1
      }
      for pkCol in tableInfo.primaryKeyColumns {
        try bindScalar(row[pkCol] ?? .null, to: statement, index: idx)
        idx += 1
      }
    }
  }

  private func deleteRow(in tableInfo: SyncTableInfo, pk: SyncScalarValue) throws {
    try deleteRow(in: tableInfo, pkPairs: tableInfo.primaryKeyColumns.map { ($0, pk) }.prefix(1).map { $0 })
  }

  private func deleteRow(in tableInfo: SyncTableInfo, pkPairs: [(String, SyncScalarValue)]) throws {
    guard !pkPairs.isEmpty else { return }
    let whereClause = pkPairs.map { "\(quoteIdentifier($0.0)) = ?" }.joined(separator: " and ")
    let sql = """
      delete from \(quoteIdentifier(tableInfo.name))
       where \(whereClause)
    """
    _ = try execute(sql) { statement in
      for (i, pair) in pkPairs.enumerated() {
        try bindScalar(pair.1, to: statement, index: Int32(i + 1))
      }
    }
  }

  private func querySingleThrowing<T>(_ sql: String, bind: ((OpaquePointer) throws -> Void)? = nil, map: (OpaquePointer) -> T) throws -> T? {
    guard let db else { throw sqliteError("Database is not open.") }
    var statement: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else {
      throw sqliteError(sqliteMessage(db))
    }
    defer { sqlite3_finalize(statement) }
    try bind?(statement)
    let result = sqlite3_step(statement)
    if result == SQLITE_ROW {
      return map(statement)
    }
    if result == SQLITE_DONE {
      return nil
    }
    throw sqliteError(sqliteMessage(db), code: result)
  }
}

extension Sequence where Element == UInt8 {
  /// Lowercase hex, two digits per byte. `String(format: "%02x")` per byte
  /// runs Foundation's format parser and builds an NSString for every byte;
  /// this runs once per synced change row and on the push-token paths.
  var adeLowercaseHex: String {
    let digits = Array("0123456789abcdef".utf8)
    var out: [UInt8] = []
    out.reserveCapacity(underestimatedCount * 2)
    for byte in self {
      out.append(digits[Int(byte >> 4)])
      out.append(digits[Int(byte & 0x0f)])
    }
    return String(decoding: out, as: UTF8.self)
  }
}

private extension Data {
  init?(hex: String) {
    let value = hex.trimmingCharacters(in: .whitespacesAndNewlines)
    guard value.count % 2 == 0 else { return nil }
    var data = Data(capacity: value.count / 2)
    var index = value.startIndex
    while index < value.endIndex {
      let next = value.index(index, offsetBy: 2)
      guard let byte = UInt8(value[index..<next], radix: 16) else { return nil }
      data.append(byte)
      index = next
    }
    self = data
  }
}
