import fs from "node:fs";
import path from "node:path";
import { devinConfigDir, devinCredentialFiles } from "../shared/providerConfigHomes";
import { hasTable, openReadOnlyDatabase } from "../projects/readOnlySqlite";
import { pathsEqual } from "../shared/pathCompare";

/**
 * Devin's CLI takes no session id at launch; at exit it prints "devin -r <id>"
 * and, on the next line, "resumes this session", which
 * `extractResumeCommandFromOutput` reads and
 * is the first proof. Its sessions live in `<data dir>/devin/cli/sessions.db`
 * (`%APPDATA%\devin\cli` on Windows, 3000.15.14), and
 * `session_locks/<id>.lock` holds the pid of the process that has the session
 * open. Where the lock names the terminal's own process, that is the second
 * proof. On Windows it rarely does: Devin keeps the file locked while it runs,
 * and after exit it names the child `devin.exe acp --process-model=in-process`.
 * A DAEX chat in the same folder holds its sessions from its own `devin acp`
 * process, never the terminal's pid.
 */
export type DevinSessionCandidate = {
  id: string;
  workingDirectory: string;
  createdAtMs: number;
  lockPid: number | null;
};

/** Folders that can hold Devin's `sessions.db`, the first existing one wins. */
export function devinSessionStoreDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = [
    ...devinCredentialFiles({ env }).map((file) => path.join(path.dirname(file), "cli")),
    path.join(devinConfigDir({ env }), "cli"),
  ];
  return [...new Set(dirs)];
}

function readLockPid(storeDir: string, id: string): number | null {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return null;
  try {
    const raw = fs.readFileSync(path.join(storeDir, "session_locks", `${id}.lock`), "utf8").trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Sessions Devin created in `cwd` since `sinceMs`, with their lock pids. */
export function listDevinSessionCandidates(args: {
  cwd: string;
  sinceMs: number;
  env?: NodeJS.ProcessEnv;
}): DevinSessionCandidate[] {
  for (const storeDir of devinSessionStoreDirs(args.env)) {
    const dbPath = path.join(storeDir, "sessions.db");
    if (!fs.existsSync(dbPath)) continue;
    let db: ReturnType<typeof openReadOnlyDatabase> | null = null;
    try {
      db = openReadOnlyDatabase(dbPath);
      db.exec("PRAGMA busy_timeout = 50");
      if (!hasTable(db, "sessions")) return [];
      // `created_at` is in seconds.
      const rows = db.prepare(
        "select id, working_directory, created_at from sessions where created_at >= ? order by created_at desc limit 50",
      ).all<{ id?: unknown; working_directory?: unknown; created_at?: unknown }>(Math.floor(args.sinceMs / 1000) - 5);
      const candidates: DevinSessionCandidate[] = [];
      for (const row of rows) {
        if (typeof row.id !== "string" || typeof row.working_directory !== "string") continue;
        if (!pathsEqual(row.working_directory, args.cwd)) continue;
        const createdAt = typeof row.created_at === "number" ? row.created_at : Number(row.created_at);
        candidates.push({
          id: row.id,
          workingDirectory: row.working_directory,
          createdAtMs: Number.isFinite(createdAt) ? createdAt * 1000 : 0,
          lockPid: readLockPid(storeDir, row.id),
        });
      }
      return candidates;
    } catch {
      return [];
    } finally {
      try {
        db?.close();
      } catch {
        // Already closed.
      }
    }
  }
  return [];
}

/**
 * The session this terminal's process holds. Without the terminal's pid there
 * is no proof, and a guess could resume a chat's or another terminal's
 * conversation, so nothing is picked.
 */
export function selectDevinLaunchSession(args: {
  candidates: DevinSessionCandidate[];
  ptyPid: number | null;
  excludedIds: Set<string>;
}): DevinSessionCandidate | null {
  if (!args.ptyPid) return null;
  const owned = args.candidates
    .filter((candidate) => candidate.lockPid === args.ptyPid && !args.excludedIds.has(candidate.id))
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  return owned[0] ?? null;
}

/**
 * The last resort, for a terminal that ended with no exit hint and no lock
 * proof: the one session Devin opened in this folder since the launch. Only
 * when exactly one unclaimed candidate exists and no other Devin chat or
 * terminal ran in the lane meanwhile; anything else could be theirs.
 */
export function selectDevinSoleSession(args: {
  candidates: DevinSessionCandidate[];
  excludedIds: Set<string>;
  otherDevinRanHere: boolean;
}): DevinSessionCandidate | null {
  if (args.otherDevinRanHere) return null;
  const unclaimed = args.candidates.filter((candidate) => !args.excludedIds.has(candidate.id));
  return unclaimed.length === 1 ? unclaimed[0]! : null;
}
