/**
 * Moves a CLI's dead saved login out of its way for a fresh sign-in, and
 * back when that sign-in does not finish. Never deletes a login it has not
 * replaced.
 *
 * Droid has no login command: with a login on disk its TUI opens a session,
 * not the Login menu, so a login Factory no longer takes has to leave before
 * Droid will sign in again. The files are renamed into a backup folder next
 * to them (same volume, so each move is one rename):
 *
 *   const aside = setAsideLoginFiles(files);   // null when none was there
 *   ...the CLI signs in...
 *   aside?.drop();      // a fresh login landed: the backup goes
 *   aside?.restore();   // cancelled or failed: the old files come back
 *
 * `restore` never writes over a file the CLI made meanwhile: then the old
 * login stays in the backup folder and nothing is deleted.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { processIsAlive } from "../../../../../ade-cli/src/services/runtime/parentDeathWatchdog";

/** The backup folder's name starts with this, in the login's own folder. */
export const LOGIN_BACKUP_PREFIX = ".ade-signin-backup-";
/** A backup that is settled: its login never comes back by itself. */
const KEPT_PREFIX = `${LOGIN_BACKUP_PREFIX}kept-`;
/** `<prefix><time>-<process id>-<random>`: the process that runs the sign-in. */
const IN_USE_PATTERN = /-(\d+)-[0-9a-f]{6}$/;
/** Longer than any sign-in, so a process id that is used again means nothing. */
const IN_USE_MS = 60 * 60_000;
const RESTORE_MS = 24 * 60 * 60_000;

/**
 * A sign-in, in this process or another one of DAEX's, has moved this missing
 * login file aside: its absence says nothing. A sign-in whose process ended
 * before it could put the file back gets that done here.
 */
export function isLoginSetAside(file: string): boolean {
  const dir = path.dirname(file);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  for (const name of names) {
    if (!name.startsWith(LOGIN_BACKUP_PREFIX) || name.startsWith(KEPT_PREFIX)) continue;
    const folder = path.join(dir, name);
    const moved = path.join(folder, path.basename(file));
    const pid = Number(IN_USE_PATTERN.exec(name)?.[1] ?? 0);
    try {
      const ageMs = Date.now() - fs.statSync(folder).mtimeMs;
      if (!pid || ageMs > RESTORE_MS || !exists(moved)) continue;
      if (ageMs < IN_USE_MS && processIsAlive(pid)) return true;
      // The whole login or none of it.
      const files = fs.readdirSync(folder);
      if (files.some((entry) => exists(path.join(dir, entry)))) continue;
      for (const entry of files) fs.renameSync(path.join(folder, entry), path.join(dir, entry));
      fs.rmdirSync(folder);
      return true;
    } catch {
      // Gone or in use: the next look tries again.
    }
  }
  return false;
}

export type LoginSetAside = {
  /** The backup folder the files are in until `drop` or `restore`. */
  folder: string;
  /** Put the old files back. False when the CLI wrote one meanwhile: the backup then stays. */
  restore(): boolean;
  /** A fresh login replaced the old one: remove the backup. */
  drop(): void;
};

function isFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function exists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Renames each of `files` that is there into one new backup folder beside
 * them. Null when none is there. A move that fails puts back the ones already
 * moved and throws. Every file must sit in the same folder.
 */
export function setAsideLoginFiles(files: readonly string[], now: Date = new Date()): LoginSetAside | null {
  const present = files.filter(isFile);
  if (!present.length) return null;
  const dir = path.dirname(present[0]!);
  if (present.some((file) => path.dirname(file) !== dir)) {
    throw new Error("A saved login's files must be in one folder to be moved aside.");
  }
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const folder = path.join(dir, `${LOGIN_BACKUP_PREFIX}${stamp}-${process.pid}-${randomBytes(3).toString("hex")}`);
  fs.mkdirSync(folder, { mode: 0o700 });
  const moved: Array<{ from: string; to: string }> = [];
  try {
    for (const from of present) {
      const to = path.join(folder, path.basename(from));
      fs.renameSync(from, to);
      moved.push({ from, to });
    }
  } catch (error) {
    for (const { from, to } of moved.reverse()) {
      try {
        if (!exists(from)) fs.renameSync(to, from);
      } catch {
        // Left in the backup folder; never deleted.
      }
    }
    try {
      fs.rmdirSync(folder);
    } catch {
      // Not empty: a file that could not go back stays there.
    }
    throw error;
  }
  let settled = false;
  /** Out of `isLoginSetAside`'s sight. */
  const keep = (): string => {
    const kept = path.join(dir, path.basename(folder).replace(LOGIN_BACKUP_PREFIX, KEPT_PREFIX));
    fs.renameSync(folder, kept);
    return kept;
  };
  return {
    folder,
    restore(): boolean {
      if (settled) return true;
      // The CLI wrote a login file meanwhile: keep both, the old one in the backup.
      if (moved.some(({ from }) => exists(from))) {
        settled = true;
        keep();
        return false;
      }
      for (const { from, to } of moved) fs.renameSync(to, from);
      settled = true;
      try {
        fs.rmdirSync(folder);
      } catch {
        // Something else was put in it; it stays.
      }
      return true;
    },
    drop(): void {
      if (settled) return;
      settled = true;
      fs.rmSync(keep(), { recursive: true, force: true });
    },
  };
}
