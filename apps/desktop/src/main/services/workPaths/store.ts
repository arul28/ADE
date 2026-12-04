import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveProjectAdeDir } from "../../../shared/adeDirNames";
import type { StoredWorkPathRun } from "../../../shared/workPathEngine";

export const WORK_PATH_LEDGER_FILE = "work-path-runs.sqlite";
export type Opening = { open: boolean; messageId: string; delivery?: "pending" | "sent" | "uncertain"; error?: string };
export type Entry = StoredWorkPathRun & {
  pathDirectory?: string;
  lastCode?: { value: string; label: string; sha: string };
  viewDigest?: string;
  openings: Record<string, Opening>;
};
export type State = Record<string, Entry>;
export type Snapshot = { raw: string | null; state: State };

/** The project KV table syncs across devices. Path runs and opening claims belong to this copy. */
export function workPathStore(projectRoot: string) {
  const file = path.join(resolveProjectAdeDir(projectRoot), WORK_PATH_LEDGER_FILE);
  function load(): Snapshot {
    try {
      fs.accessSync(file, fs.constants.R_OK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { raw: null, state: {} };
      throw error;
    }
    const db = new DatabaseSync(file, { timeout: 200 });
    try {
      // The first writer creates the table and row in one transaction.
      if (!db.prepare("select 1 from sqlite_schema where name = 'path_run_state'").get()) return { raw: null, state: {} };
      const raw = db.prepare("select value from path_run_state where id = 1").get()?.value;
      if (raw === undefined) return { raw: null, state: {} };
      if (typeof raw !== "string") throw new Error("Could not read the saved Path runs.");
      const state: unknown = JSON.parse(raw);
      if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("The saved Path runs are invalid.");
      return { raw, state: state as State };
    } finally {
      db.close();
    }
  }
  function save(before: Snapshot): void {
    const value = JSON.stringify(before.state);
    if (value === before.raw || (before.raw === null && value === "{}")) return;
    const db = new DatabaseSync(file, { timeout: 200 });
    try {
      db.exec("begin immediate");
      try {
        db.exec("create table if not exists path_run_state (id integer primary key check (id = 1), value text not null)");
        const result = before.raw === null
          ? db.prepare("insert into path_run_state values (1, ?) on conflict(id) do nothing").run(value)
          : db.prepare("update path_run_state set value = ? where id = 1 and value = ?").run(value, before.raw);
        if (result.changes !== 1) throw new Error("Another DAEX runtime changed these Path runs. Refresh and try again.");
        db.exec("commit");
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
    } finally {
      db.close();
    }
  }
  return { exists: () => fs.existsSync(file), load, save };
}
