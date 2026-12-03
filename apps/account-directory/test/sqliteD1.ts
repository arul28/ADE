import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * D1 over node:sqlite with every migration in `../migrations` applied, for
 * suites that need the real schema and SQL. A batch is one transaction, as on
 * D1. Older suites carry their own copy of this; new ones import it.
 */

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
};
// Loaded at run time: the test runner's resolver does not know `node:sqlite`.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string, options?: { limits?: { column?: number } }) => { exec(sql: string): void; prepare(sql: string): SqliteStatement };
};

/**
 * D1's own SQLite limit: 100 columns, in a table and in a query's result
 * (`too many columns in result set`). SQLite's default is 2000, so a query
 * past D1's cap passes here and fails in production without it.
 */
export const D1_LIMITS = { limits: { column: 100 } };

export function sqliteD1() {
  const db = new DatabaseSync(":memory:", D1_LIMITS);
  const dir = path.join(__dirname, "../migrations");
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  const statement = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
    first: async <T>() => (db.prepare(sql).get(...params) ?? null) as T | null,
    all: async <T>() => ({ success: true, results: db.prepare(sql).all(...params) as T[] }),
    // As in D1, a read in a batch answers its rows.
    apply: () => (/^\s*select\b/i.test(sql)
      ? { success: true, results: db.prepare(sql).all(...params), meta: { changes: 0 } }
      : { success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  const DB = {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: Array<ReturnType<typeof statement>>) => {
      db.exec("begin");
      try {
        const results = statements.map((entry) => entry.apply());
        db.exec("commit");
        return results;
      } catch (error) {
        db.exec("rollback");
        throw error;
      }
    },
  } as unknown as D1Database;
  return {
    DB,
    exec: (sql: string, ...params: unknown[]) => { db.prepare(sql).run(...params); },
    rows: (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params).map((row) => ({ ...row })),
  };
}
