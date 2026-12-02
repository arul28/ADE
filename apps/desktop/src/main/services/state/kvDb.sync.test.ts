import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE } from "../../../shared/types/sync";
import { openKvDb } from "./kvDb";
import { isCrsqliteAvailable } from "./crsqliteExtension";

const require = createRequire(import.meta.url);

function createLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  } as const;
}

function makeDbPath(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return path.join(root, ".ade", "kv.sqlite");
}

function packedTextPrimaryKey(text: string): { type: "bytes"; base64: string } {
  const textBytes = Buffer.from(text, "utf8");
  return {
    type: "bytes",
    base64: Buffer.concat([Buffer.from([0x01, 0x0b, textBytes.length]), textBytes]).toString("base64"),
  };
}

function syncPrimaryKeyMatchesText(value: unknown, text: string): boolean {
  if (value === text) return true;
  return Boolean(
    value
    && typeof value === "object"
    && "type" in value
    && (value as { type?: unknown }).type === "bytes"
    && "base64" in value
    && (value as { base64?: unknown }).base64 === packedTextPrimaryKey(text).base64,
  );
}

describe.skipIf(!isCrsqliteAvailable())("kvDb sync foundation", () => {
  it("persists a stable local site id and marks CRR tables", async () => {
    const dbPath = makeDbPath("ade-kvdb-sync-site-");
    const db = await openKvDb(dbPath, createLogger() as any);
    const firstSiteId = db.sync.getSiteId();

    expect(firstSiteId).toMatch(/^[0-9a-f]{32}$/);
    expect(
      db.get<{ name: string }>(
        "select name from sqlite_master where type = 'table' and name = 'lanes__crsql_clock' limit 1"
      )?.name
    ).toBe("lanes__crsql_clock");
    expect(
      db.get<{ name: string }>(
        "select name from sqlite_master where type = 'table' and name = 'devices__crsql_clock' limit 1"
      )?.name
    ).toBe("devices__crsql_clock");
    expect(
      db.get<{ name: string }>(
        "select name from sqlite_master where type = 'table' and name = 'sync_cluster_state__crsql_clock' limit 1"
      )?.name
    ).toBe("sync_cluster_state__crsql_clock");
    db.close();

    const reopened = await openKvDb(dbPath, createLogger() as any);
    expect(reopened.sync.getSiteId()).toBe(firstSiteId);
    expect(fs.existsSync(path.join(path.dirname(dbPath), "secrets", "sync-site-id"))).toBe(true);
    reopened.close();
  });

  // cr-sqlite reads its site id once, when the extension loads, and every
  // change this machine exports carries it. The `secrets/sync-site-id` file is
  // the source of truth, including for a database copied from another machine.
  it.each(["fresh", "stored id matches the file", "stored id differs from the file"] as const)(
    "cr-sqlite uses the file's site id on open and in exported changes (%s)",
    async (state) => {
      const dbPath = makeDbPath("ade-kvdb-sync-site-file-");
      const siteIdFile = path.join(path.dirname(dbPath), "secrets", "sync-site-id");
      if (state !== "fresh") {
        const seed = await openKvDb(dbPath, createLogger() as any);
        seed.close();
        if (state === "stored id differs from the file") {
          fs.writeFileSync(siteIdFile, "0123456789abcdef0123456789abcdef");
        }
      }

      const db = await openKvDb(dbPath, createLogger() as any);
      const fileSiteId = fs.readFileSync(siteIdFile, "utf8").trim();
      const versionBefore = db.sync.getDbVersion();
      db.run(
        `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
         values (?, ?, ?, ?, ?, ?)`,
        ["project-site", "/repo/site", "Site", "main", "2026-10-27T00:00:00.000Z", "2026-10-27T00:00:00.000Z"],
      );

      expect(db.get<{ site_id: string }>("select lower(hex(crsql_site_id())) as site_id")?.site_id).toBe(fileSiteId);
      const exported = db.sync.exportChangesSince(versionBefore).filter((change) => change.table === "projects");
      expect(exported.length).toBeGreaterThan(0);
      expect(new Set(exported.map((change) => change.site_id))).toEqual(new Set([fileSiteId]));
      db.close();
    },
  );

  it("exports and applies CRDT changes across two databases", async () => {
    const db1 = await openKvDb(makeDbPath("ade-kvdb-sync-a-"), createLogger() as any);
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-b-"), createLogger() as any);

    db1.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
      ["project-1", "/repo/a", "Repo A", "main", "2026-03-15T00:00:00.000Z", "2026-03-15T00:00:00.000Z"]
    );
    // `created_by_json` (who made the lane) is a column the lanes CRR gained
    // after it shipped: it must exist on both peers and travel with the row.
    const createdBy = JSON.stringify({ kind: "agent", label: "Fix sync", chatSessionId: "chat-1", provider: "codex" });
    db1.run(
      `insert into lanes(
        id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path, attached_root_path,
        is_edit_protected, parent_lane_id, color, icon, tags_json, folder, status, created_at, archived_at, created_by_json
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "lane-1",
        "project-1",
        "Lane 1",
        null,
        "worktree",
        "main",
        "feature/sync",
        "/repo/a/.ade/worktrees/lane-1",
        null,
        0,
        null,
        null,
        null,
        null,
        null,
        "active",
        "2026-03-15T00:00:00.000Z",
        null,
        createdBy,
      ]
    );

    const changes = db1.sync.exportChangesSince(0);
    expect(changes.length).toBeGreaterThan(0);

    const result = db2.sync.applyChanges(changes);
    expect(result.appliedCount).toBe(changes.length);
    expect(result.touchedTables).toEqual(expect.arrayContaining(["projects", "lanes"]));
    expect(db2.sync.getDbVersion()).toBeGreaterThan(0);
    expect(db2.get<{ name: string; created_by_json: string | null }>("select name, created_by_json from lanes where id = ?", ["lane-1"]))
      .toEqual({ name: "Lane 1", created_by_json: createdBy });

    db1.close();
    db2.close();
  });

  it("exports a compact current-state reseed that converges an existing replica", async () => {
    const db1 = await openKvDb(makeDbPath("ade-kvdb-sync-reseed-a-"), createLogger() as any);
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-reseed-b-"), createLogger() as any);

    db1.run("insert into kv(key, value) values (?, ?)", ["reseed-key", "version-1"]);
    db2.sync.applyChanges(db1.sync.exportChangesSince(0));
    db1.run("update kv set value = ? where key = ?", ["version-2", "reseed-key"]);
    db1.run("update kv set value = ? where key = ?", ["version-3", "reseed-key"]);

    const reseed = db1.sync.exportChangesSince(0);
    const reseedKeyChanges = reseed.filter((change) =>
      change.table === "kv" && syncPrimaryKeyMatchesText(change.pk, "reseed-key")
    );
    expect(reseedKeyChanges).toHaveLength(1);
    expect(reseedKeyChanges[0]?.val).toBe("version-3");

    db2.sync.applyChanges(reseed);
    expect(db2.get<{ value: string }>("select value from kv where key = ?", ["reseed-key"])?.value).toBe("version-3");

    db1.run("delete from kv where key = ?", ["reseed-key"]);
    const deletionReseed = db1.sync.exportChangesSince(0);
    const deletion = deletionReseed.find((change) =>
      change.table === "kv" && syncPrimaryKeyMatchesText(change.pk, "reseed-key")
    );
    expect(deletion?.cid).toBe("-1");
    db2.sync.applyChanges(deletionReseed);
    expect(db2.get("select value from kv where key = ?", ["reseed-key"])).toBeNull();

    db1.close();
    db2.close();
  });

  it("bounds compact exports before materializing excluded tables or oversized version groups", async () => {
    const db = await openKvDb(makeDbPath("ade-kvdb-sync-reseed-bounds-"), createLogger() as any);

    db.run("begin immediate");
    for (let index = 0; index < 20; index += 1) {
      db.run("insert into kv(key, value) values (?, ?)", [`bounded-${index}`, `value-${index}`]);
    }
    db.run("commit");

    expect(db.sync.exportChangesSince(0, {
      maxRows: 10,
      excludeTables: ["kv"],
      rejectOversizedVersionGroup: true,
    }).some((change) => change.table === "kv")).toBe(false);

    let exportError: unknown = null;
    try {
      db.sync.exportChangesSince(0, {
        maxRows: 10,
        rejectOversizedVersionGroup: true,
      });
    } catch (error) {
      exportError = error;
    }
    expect((exportError as { code?: unknown } | null)?.code).toBe(
      CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE,
    );

    db.close();
  });

  it("reads the same export on the off-thread helper connection as on the main one, then lets the file go on close", async () => {
    const dbPath = makeDbPath("ade-kvdb-sync-offthread-");
    const warnings: string[] = [];
    const db = await openKvDb(dbPath, { ...createLogger(), warn: (event: string) => { warnings.push(event); } } as any);
    for (let batch = 0; batch < 4; batch += 1) {
      db.run("begin immediate");
      for (let index = 0; index < 5; index += 1) {
        db.run("insert into kv(key, value) values (?, ?)", [`offthread-${batch}-${index}`, `value-${index}`]);
      }
      db.run("commit");
    }
    // Suppressed local rows and a later change, so the filter and the
    // keep-scanning-past-filtered-rows paths both run.
    db.sync.discardUnpublishedChangesForTables(["kv"]);
    db.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
      ["project-offthread", "/repo/offthread", "Offthread", "main", "2026-10-26T00:00:00.000Z", "2026-10-26T00:00:00.000Z"],
    );
    const through = db.sync.getDbVersion();
    const shapes = [
      {},
      { maxRows: 10 },
      { maxRows: 3, throughDbVersion: through },
      { excludeTables: ["projects"], throughDbVersion: through },
    ];
    expect(db.sync.exportChangesSinceOffThread).toBeTypeOf("function");
    for (const options of shapes) {
      const onMain = db.sync.exportChangesSince(0, options);
      expect(await db.sync.exportChangesSinceOffThread!(0, options)).toEqual(onMain);
    }
    expect(db.sync.exportChangesSince(0, { maxRows: 10 }).some((change) => change.table === "projects")).toBe(true);

    const errorCode = async (run: () => unknown): Promise<unknown> => {
      try {
        await run();
        return null;
      } catch (error) {
        return (error as { code?: unknown }).code;
      }
    };
    db.run("begin immediate");
    for (let index = 0; index < 20; index += 1) db.run("insert into kv(key, value) values (?, ?)", [`big-${index}`, "v"]);
    db.run("commit");
    const oversized = { maxRows: 5, throughDbVersion: db.sync.getDbVersion(), rejectOversizedVersionGroup: true };
    const from = db.sync.getDbVersion() - 1;
    expect(await errorCode(() => db.sync.exportChangesSinceOffThread!(from, oversized)))
      .toBe(CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE);
    expect(await errorCode(() => db.sync.exportChangesSince(from, oversized)))
      .toBe(CRSQL_EXPORT_VERSION_GROUP_TOO_LARGE_CODE);

    // The helper answered every export itself; a fallback to the main
    // connection would also match, and logs this.
    expect(warnings).not.toContain("db.export_helper_failed");

    // Close finalizes the helper too: the file can be moved (Windows refuses
    // while any connection holds it) and opened again with every change.
    const versionBeforeClose = db.sync.getDbVersion();
    db.close();
    fs.renameSync(dbPath, `${dbPath}.moved`);
    const reopened = await openKvDb(`${dbPath}.moved`, createLogger() as any);
    expect(reopened.sync.getDbVersion()).toBe(versionBeforeClose);
    reopened.close();
  });

  it("normalizes legacy text primary keys before applying remote CRDT changes", async () => {
    const db1 = await openKvDb(makeDbPath("ade-kvdb-sync-legacy-pk-a-"), createLogger() as any);
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-legacy-pk-b-"), createLogger() as any);

    db1.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
      ["project-legacy", "/repo/legacy", "Legacy", "main", "2026-03-15T00:00:00.000Z", "2026-03-15T00:00:00.000Z"]
    );
    db1.run(
      `insert into lanes(
        id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path, attached_root_path,
        is_edit_protected, parent_lane_id, color, icon, tags_json, folder, status, created_at, archived_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "lane-legacy",
        "project-legacy",
        "Legacy Lane",
        null,
        "worktree",
        "main",
        "feature/legacy",
        "/repo/legacy/.ade/worktrees/lane-legacy",
        null,
        0,
        null,
        null,
        null,
        null,
        null,
        "active",
        "2026-03-15T00:00:00.000Z",
        null,
      ]
    );

    const legacyChanges = db1.sync.exportChangesSince(0).map((change) => {
      if (change.table === "projects") return { ...change, pk: "project-legacy" };
      if (change.table === "lanes") return { ...change, pk: "lane-legacy" };
      return change;
    });

    expect(() => db2.sync.applyChanges(legacyChanges)).not.toThrow();
    expect(db2.get<{ name: string }>("select name from lanes where id = ?", ["lane-legacy"])?.name).toBe("Legacy Lane");

    db1.close();
    db2.close();
  });


  it("repairs a legacy projects unique constraint before CRR marking", async () => {
    const dbPath = makeDbPath("ade-kvdb-sync-projects-legacy-");
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => { exec: (sql: string) => void; close: () => void } };
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      create table projects (
        id text primary key,
        root_path text not null unique,
        display_name text not null,
        default_base_ref text not null,
        created_at text not null,
        last_opened_at text not null
      );
    `);
    rawDb.close();

    const repaired = await openKvDb(dbPath, createLogger() as any);
    const indexes = repaired.all<{ name: string; unique: number; origin: string }>("pragma index_list('projects')");
    expect(indexes.filter((index) => Number(index.unique) === 1 && index.origin !== "pk")).toHaveLength(0);
    expect(
      repaired.get<{ name: string }>(
        "select name from sqlite_master where type = 'table' and name = 'projects__crsql_clock' limit 1",
      )?.name,
    ).toBe("projects__crsql_clock");
    repaired.close();
  });

  it("continues a bounded export past suppressed rows instead of returning an empty truncated window", async () => {
    const db = await openKvDb(makeDbPath("ade-kvdb-sync-suppressed-scan-"), createLogger() as any);
    const siteId = db.sync.getSiteId();

    // A backlog of own-site kv writes, then a suppression covering all of them.
    for (let index = 0; index < 50; index += 1) {
      db.run("insert into kv(key, value) values (?, ?)", [`suppressed-${index}`, `value-${index}`]);
    }
    db.run(
      `insert into local_crr_change_suppressions(table_name, site_id, through_db_version, created_at)
       values (?, ?, ?, ?)`,
      ["kv", siteId, db.sync.getDbVersion(), "2026-06-10T00:00:00.000Z"],
    );
    // One legitimate change AFTER the suppressed backlog.
    db.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
      ["project-after-suppression", "/repo/after", "After", "main", "2026-06-10T00:00:00.000Z", "2026-06-10T00:00:00.000Z"],
    );

    // maxRows is small enough that the first scan window holds only suppressed
    // rows. Consumers treat an empty export as "the whole range was scanned"
    // and advance their watermark to the range end, so the export must keep
    // scanning until it surfaces the projects change (or truly exhausts the range).
    const exported = db.sync.exportChangesSince(0, { maxRows: 10 });
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.some((change) => change.table === "projects")).toBe(true);
    expect(exported.some((change) => change.table === "kv")).toBe(false);

    db.close();
  });

  it("ignores CRDT changes for tables removed from the local schema", async () => {
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-mem-skip-"), createLogger() as any);
    const legacyChanges = [
      "unified_memories",
      "unified_memories_fts_content",
      "process_definitions",
      "process_runtime",
      "process_runs",
      "stack_buttons",
    ].map((table, index) => ({
      table,
      pk: Buffer.from([0x01, 0x06, 0, 0, 0, 0, 0, index + 1]).toString("base64"),
      cid: "id",
      val: null,
      col_version: 1,
      db_version: index + 1,
      site_id: "a".repeat(32),
      cl: 1,
      seq: index,
    }));

    const beforeVersion = db2.sync.getDbVersion();
    const result = db2.sync.applyChanges(legacyChanges as any);
    expect(result.appliedCount).toBe(0);
    expect(result.touchedTables).toEqual([]);
    expect(db2.sync.getDbVersion()).toBe(beforeVersion);

    db2.close();
  });

  it("purges retired terminal sessions sent by an older peer", async () => {
    const db1 = await openKvDb(makeDbPath("ade-kvdb-sync-retired-session-a-"), createLogger() as any);
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-retired-session-b-"), createLogger() as any);

    db1.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at)
       values (?, ?, ?, ?, ?, ?)`,
      ["project-1", "/repo/a", "Repo A", "main", "2026-07-27T00:00:00.000Z", "2026-07-27T00:00:00.000Z"],
    );
    db1.run(
      `insert into lanes(
         id, project_id, name, description, lane_type, base_ref, branch_ref, worktree_path,
         attached_root_path, is_edit_protected, parent_lane_id, color, icon, tags_json,
         folder, status, created_at, archived_at
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "lane-1", "project-1", "Lane 1", null, "worktree", "main", "feature/legacy",
        "/repo/a/.ade/worktrees/lane-1", null, 0, null, null, null, null, null,
        "active", "2026-07-27T00:00:00.000Z", null,
      ],
    );
    db1.run(
      `insert into terminal_sessions(
         id, lane_id, tracked, tool_type, pinned, manually_named, title, started_at,
         transcript_path, status
       ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["session-legacy", "lane-1", 1, "run-shell", 0, 0, "Legacy", "2026-07-27T00:00:00.000Z", "/tmp/legacy.log", "completed"],
    );

    const result = db2.sync.applyChanges(db1.sync.exportChangesSince(0));
    expect(result.touchedTables).toContain("terminal_sessions");
    expect(db2.get("select 1 as present from terminal_sessions where id = ?", ["session-legacy"])).toBeNull();

    db1.close();
    db2.close();
  });

  it("keeps a newer peer's change for a column this build lacks and applies it once the column exists", async () => {
    const newer = await openKvDb(makeDbPath("ade-kvdb-sync-new-col-a-"), createLogger() as any);
    const olderPath = makeDbPath("ade-kvdb-sync-new-col-b-");
    let older = await openKvDb(olderPath, createLogger() as any);
    newer.run("alter table projects add column extra_note text");
    newer.run(
      `insert into projects(id, root_path, display_name, default_base_ref, created_at, last_opened_at, extra_note)
       values (?, ?, ?, ?, ?, ?, ?)`,
      ["project-1", "/repo/a", "Repo A", "main", "2026-03-15T00:00:00.000Z", "2026-03-15T00:00:00.000Z", "written once"],
    );
    const changes = newer.sync.exportChangesSince(0);
    expect(changes.some((change) => change.cid === "extra_note")).toBe(true);

    // The older build applies the rest of the batch instead of failing it,
    // and a re-delivered batch does not pile up copies of the kept change.
    older.sync.applyChanges(changes);
    older.sync.applyChanges(changes);
    expect(older.get<{ name: string }>("select display_name as name from projects where id = 'project-1'")?.name).toBe("Repo A");
    expect(older.get<{ count: number }>("select count(*) as count from sync_deferred_column_changes")?.count).toBe(1);

    // The value was written once, so no later change will carry it again:
    // only the kept change can deliver it after this device gains the column.
    older.run("alter table projects add column extra_note text");
    older.close();
    older = await openKvDb(olderPath, createLogger() as any);
    expect(older.get<{ note: string }>("select extra_note as note from projects where id = 'project-1'")?.note).toBe("written once");
    expect(older.get<{ count: number }>("select count(*) as count from sync_deferred_column_changes")?.count).toBe(0);

    newer.close();
    older.close();
  });

  it("rejects CRDT changes for unknown future tables", async () => {
    const db2 = await openKvDb(makeDbPath("ade-kvdb-sync-future-table-"), createLogger() as any);
    const futureChange = {
      table: "missing_future_table",
      pk: "row-1",
      cid: "name",
      val: "future",
      col_version: 1,
      db_version: 1,
      site_id: "a".repeat(32),
      cl: 1,
      seq: 1,
    };

    const beforeVersion = db2.sync.getDbVersion();
    expect(() => db2.sync.applyChanges([futureChange as any])).toThrow(/unknown_sync_table:missing_future_table/);
    expect(db2.sync.getDbVersion()).toBe(beforeVersion);

    db2.close();
  });

  it("ignores CRDT changes for the retired review tables", async () => {
    const db = await openKvDb(makeDbPath("ade-kvdb-sync-retired-review-"), createLogger() as any);
    const retiredChange = {
      table: "review_findings",
      pk: "finding-1",
      cid: "title",
      val: "legacy finding",
      col_version: 1,
      db_version: 1,
      site_id: "a".repeat(32),
      cl: 1,
      seq: 1,
    };

    const beforeVersion = db.sync.getDbVersion();
    const result = db.sync.applyChanges([retiredChange as any]);
    expect(result.appliedCount).toBe(0);
    expect(result.touchedTables).not.toContain("review_findings");
    expect(db.sync.getDbVersion()).toBe(beforeVersion);

    db.close();
  });

  it.each([
    ["review", ["review_runs", "review_findings"]],
    ["PR workflow", ["pr_groups", "pr_group_members", "integration_proposals", "rebase_dismissed", "rebase_deferred"]],
    ["project notes", ["project_agent_notes"]],
  ])("drops the retired %s schema from an upgraded database without rewinding db_version", async (_label, tables) => {
    const dbPath = makeDbPath("ade-kvdb-sync-retired-drop-");
    const first = await openKvDb(dbPath, createLogger() as any);
    // An upgraded database still holds the tables the previous release
    // created — as CRRs, with triggers and shadow tables — and the next open
    // has to retire them locally.
    for (const table of tables) {
      first.run(`create table if not exists ${table} (id text primary key not null, project_id text not null default '')`);
      first.run(`insert into ${table}(id, project_id) values ('row-1', 'project-1')`);
      first.get("select crsql_as_crr(?)", [table]);
      // The retired table holds the newest change, so dropping its clock is
      // what would rewind db_version below what peers have already been sent.
      first.run(`update ${table} set project_id = 'project-2' where id = 'row-1'`);
    }
    const versionBeforeDrop = first.sync.getDbVersion();
    first.close();

    const second = await openKvDb(dbPath, createLogger() as any);
    for (const table of tables) {
      expect(second.get("select name from sqlite_master where name = ? or name like ?", [table, `${table}__crsql_%`])).toBeNull();
    }
    expect(second.sync.getDbVersion()).toBeGreaterThanOrEqual(versionBeforeDrop);
    second.close();
  });

});
